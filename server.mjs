import { createServer } from "node:http";
import { readFile, mkdir, writeFile, chmod } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import { describePrinter } from "./shared/detect.mjs";
import { sharedProbe } from "./shared/probe.mjs";
import { sendPdfToQueue, sendToQueue } from "./shared/print.mjs";
import { safePageKey } from "./shared/media.mjs";
import { corsAllowed, isOtherLocalPage, writeOriginAllowed } from "./shared/cors.mjs";
import { isLoopbackHostHeader, labelsHost } from "./shared/bind.mjs";
import { labelsProof } from "./shared/bridge-secret.mjs";
import {
  LABELS_AUTH_HEADER,
  LABELS_PAGE_COOKIE,
  createLabelsCallerAuth,
  shopDryRunWrite,
  socketAddress,
} from "./shared/labels-auth.mjs";
import { createRoPrintStore } from "./shared/ro-idempotency.mjs";
import { normalizeRoPayload, planRoPrint, renderRoLabelPdf, roLabelLines } from "./shared/ro-label.mjs";
import {
  applyDeskExtensionUpdate,
  isLocalClient,
  readDeskVersion,
  resolveLabelConnectRoot,
} from "./shared/desk-update.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, "public");
const dataDir = process.env.LABELS_DATA_DIR ? path.resolve(process.env.LABELS_DATA_DIR) : path.join(root, "data");
const labelsFile = path.join(dataDir, "labels.json");
const roPrintsFile = path.join(dataDir, "ro-prints.json");
const roPrintStore = createRoPrintStore(roPrintsFile);
const port = Number(process.env.PORT || 8080);
const callerAuth = createLabelsCallerAuth();
// Loopback on every platform. A non-loopback LABELS_HOST is ignored.
const host = labelsHost();

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

let chain = Promise.resolve();
function exclusive(fn) {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => {},
    () => {},
  );
  return run;
}

/** At most one printer check waits in the print queue, however many callers ask. */
const probePrinter = sharedProbe(() => exclusive(() => describePrinter()));

/** Another website's page. Labels' own page and local programs send neither header. */
function fromForeignPage(req, url) {
  const origin = String(req.headers.origin || "");
  if (origin) return !corsAllowed(origin, req.method, url.pathname, url.searchParams);
  return String(req.headers["sec-fetch-site"] || "").toLowerCase() === "cross-site";
}

async function readLabels() {
  try {
    const text = await readFile(labelsFile, "utf8");
    const parsed = JSON.parse(text);
    return Array.isArray(parsed.docs) ? parsed : { docs: [], activeId: "" };
  } catch {
    return { docs: [], activeId: "" };
  }
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  res.writeHead(status, {
    "content-type": type,
    "content-length": payload.length,
    "cache-control": "no-store",
    // No other site may put the label editor in a frame.
    "x-frame-options": "DENY",
    "content-security-policy": "frame-ancestors 'none'",
  });
  res.end(payload);
}

function writeCallerAllowed(req, url, raw) {
  if (shopDryRunWrite(req.headers.origin, req.method, url.pathname, url.searchParams)) return true;
  if (callerAuth.pageCookie(req.headers.cookie)) return true;
  return callerAuth.acceptDesk(req.headers[LABELS_AUTH_HEADER], {
    address: socketAddress(req.socket),
    method: req.method,
    target: url.pathname + url.search,
    body: raw,
  });
}

function applyCors(req, res, url) {
  const origin = String(req.headers.origin || "");
  if (!origin) return false;
  if (!corsAllowed(origin, req.method, url.pathname, url.searchParams)) {
    if (req.method === "OPTIONS") {
      res.writeHead(403, { "cache-control": "no-store" });
      res.end();
      return true;
    }
    // Block random web Origins on mutating routes. Installed Desk may print-ro.
    if (req.method === "POST" || req.method === "PUT") {
      send(res, 403, {
        error: "origin_not_allowed",
        message: "This Labels service does not allow that web origin.",
      });
      return true;
    }
    return false;
  }
  res.setHeader("access-control-allow-origin", origin);
  res.setHeader("vary", "Origin");
  if (req.method !== "OPTIONS") return false;
  res.writeHead(204, {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
    "access-control-allow-headers": "content-type, x-page-size, x-width-pt, x-height-pt, x-copies, x-blackforest-labels-auth",
    "access-control-allow-private-network": "true",
    "access-control-max-age": "600",
    "cache-control": "no-store",
  });
  res.end();
  return true;
}

function readBody(req, limit = 8_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("That label is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function serveStatic(res, urlPath) {
  const rel = urlPath === "/" ? "/index.html" : urlPath;
  const underShared = rel.startsWith("/shared/");
  const base = underShared ? path.join(root, "shared") : publicDir;
  const filePath = path.normalize(path.join(base, underShared ? path.basename(rel) : rel));
  if (!filePath.startsWith(base)) {
    send(res, 404, { error: "Missing" });
    return;
  }
  try {
    const body = await readFile(filePath);
    const ext = path.extname(filePath);
    send(res, 200, body, types[ext] || "application/octet-stream");
  } catch {
    send(res, 404, { error: "Missing" });
  }
}

const server = createServer(async (req, res) => {
  // A website can point its own name at 127.0.0.1; only answer for loopback names.
  if (!isLoopbackHostHeader(req.headers.host, req.socket.localPort)) {
    send(res, 403, { error: "host_not_allowed", message: "Labels only answers on 127.0.0.1 or localhost." });
    return;
  }
  let url;
  try {
    // Fixed base: the Host header is caller input and must not steer the parser.
    url = new URL(req.url || "/", "http://127.0.0.1");
  } catch {
    send(res, 400, { error: "Bad request address." });
    return;
  }
  if (isOtherLocalPage(req.headers.origin, req.socket.localPort)) {
    send(res, 403, { error: "origin_not_allowed", message: "This Labels service does not allow that web origin." });
    return;
  }
  try {
    if (applyCors(req, res, url)) return;
    if (!writeOriginAllowed(req.headers.origin, req.method, url.pathname, url.searchParams)) {
      send(res, 403, {
        error: "origin_not_allowed",
        message: "This Labels service does not allow that web origin.",
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/qr") {
      const text = (url.searchParams.get("text") || " ").slice(0, 80);
      const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
      const size = qr.modules.size;
      const cells = [];
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) cells.push(qr.modules.get(y, x) ? 1 : 0);
      }
      send(res, 200, { size, cells });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/prove") {
      // A page of another site gets no Access-Control headers and cannot read the answer.
      const answer = labelsProof(url.searchParams.get("nonce"), req.socket);
      send(res, answer ? 200 : 503, answer || { error: "no_proof" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/printer") {
      if (fromForeignPage(req, url)) {
        send(res, 403, {
          error: "origin_not_allowed",
          message: "This Labels service does not allow that web origin.",
        });
        return;
      }
      send(res, 200, await probePrinter());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/labels") {
      send(res, 200, await readLabels());
      return;
    }
    if (req.method === "PUT" && url.pathname === "/api/labels") {
      const raw = await readBody(req, 2_000_000);
      if (!writeCallerAllowed(req, url, raw)) {
        send(res, 401, { error: "labels_auth_required" });
        return;
      }
      const parsed = JSON.parse(raw.toString("utf8"));
      const docs = Array.isArray(parsed.docs) ? parsed.docs.slice(0, 40) : [];
      await mkdir(dataDir, { recursive: true });
      await writeFile(labelsFile, JSON.stringify({ docs, activeId: String(parsed.activeId || "") }));
      send(res, 200, { ok: true });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/print") {
      const pageKey = safePageKey(req.headers["x-page-size"]);
      const widthPt = Number(req.headers["x-width-pt"]);
      const heightPt = Number(req.headers["x-height-pt"]);
      const copies = Number(req.headers["x-copies"] || 1);
      if (!pageKey) {
        send(res, 400, { error: "That label size is not on the 550." });
        return;
      }
      const png = await readBody(req);
      if (!writeCallerAllowed(req, url, png)) {
        send(res, 401, { error: "labels_auth_required" });
        return;
      }
      if (png.length < 32) {
        send(res, 400, { error: "Nothing to print." });
        return;
      }
      const result = await exclusive(() => sendToQueue(png, { pageKey, widthPt, heightPt, copies }));
      send(res, 200, result);
      return;
    }
    // Desk extension one-click update (localhost only — never expose shell to LAN).
    if (req.method === "GET" && url.pathname === "/api/desk-extension") {
      if (!isLocalClient(req)) {
        send(res, 403, { error: "localhost_only", message: "Desk updates are only available from this machine." });
        return;
      }
      const connectRoot = await resolveLabelConnectRoot(root);
      const version = await readDeskVersion(connectRoot);
      send(res, 200, {
        ok: true,
        version,
        root: connectRoot,
        updateEndpoint: "/api/update-desk-extension",
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/update-desk-extension") {
      if (!isLocalClient(req)) {
        send(res, 403, { error: "localhost_only", message: "Desk updates are only available from this machine." });
        return;
      }
      const raw = await readBody(req, 64_000);
      if (!writeCallerAllowed(req, url, raw)) {
        send(res, 401, { error: "labels_auth_required" });
        return;
      }
      const result = await exclusive(() => applyDeskExtensionUpdate(root));
      let status = 500;
      if (result.ok) status = 200;
      else if (
        result.mode === "hub_upload" ||
        result.mode === "signed_staged" ||
        result.error === "hub_signed_kept"
      ) {
        // Actionable staging / keep-signed — not a hard server fault.
        status = 200;
      }
      send(res, status, result);
      return;
    }
    // AllData Create RO → real LabelWriter print (last name + model only).
    if (req.method === "POST" && url.pathname === "/api/print-ro") {
      const raw = await readBody(req, 64_000);
      if (!writeCallerAllowed(req, url, raw)) {
        send(res, 401, { error: "labels_auth_required" });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw.toString("utf8") || "{}");
      } catch {
        send(res, 400, { error: "JSON body required." });
        return;
      }
      const dryRunQuery = url.searchParams.get("dryRun") === "1" || url.searchParams.get("dryRun") === "true";
      const body = { ...parsed, dryRun: dryRunQuery || parsed.dryRun === true || parsed.dryRun === "1" };
      const normalized = normalizeRoPayload(body);
      if (!normalized.ok) {
        send(res, 400, { error: normalized.error });
        return;
      }
      const { fields } = normalized;
      const plan = planRoPrint(fields);
      if (!plan.ok) {
        send(res, 400, { error: plan.error });
        return;
      }

      // Idempotency is by concrete RO id only — never by customer/person/name.
      // Extension omits open/baseline RO# so a new Create for the same person always prints.
      if (fields.roNumber && (await roPrintStore.has(fields.roNumber))) {
        send(res, 200, {
          ok: true,
          skipped: true,
          printed: false,
          dryRun: Boolean(fields.dryRun),
          message: `Already printed RO ${fields.roNumber} within 24h.`,
          fields,
          lines: roLabelLines(fields),
          doc: plan.doc,
        });
        return;
      }

      if (fields.dryRun) {
        send(res, 200, {
          ok: true,
          dryRun: true,
          printed: false,
          skipped: false,
          message: plan.message,
          fields,
          lines: plan.lines,
          doc: plan.doc,
        });
        return;
      }

      const { pdf, media } = await renderRoLabelPdf(fields);
      const result = await exclusive(() => sendPdfToQueue(pdf, { pageKey: media.key }));
      if (fields.roNumber) {
        await roPrintStore.mark(fields.roNumber, { lastName: fields.lastName, model: fields.model });
      }
      send(res, 200, {
        ok: true,
        dryRun: false,
        printed: true,
        skipped: false,
        job: result.job || "",
        fields,
        lines: plan.lines,
        doc: plan.doc,
      });
      return;
    }
    if (req.method === "GET") {
      const launch = url.searchParams.get("launch");
      if (url.pathname === "/" && launch) {
        const token = callerAuth.takeLaunch(launch);
        if (!token) {
          send(res, 403, { error: "launch_expired" });
          return;
        }
        res.writeHead(302, {
          location: "/",
          "set-cookie": `${LABELS_PAGE_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`,
          "cache-control": "no-store",
        });
        res.end();
        return;
      }
      let decoded;
      try {
        decoded = decodeURIComponent(url.pathname);
      } catch {
        send(res, 400, { error: "Bad request address." });
        return;
      }
      await serveStatic(res, decoded);
      return;
    }
    send(res, 405, { error: "No" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not finish that.";
    send(res, 500, { error: message });
  }
});

server.listen(port, host, async () => {
  const bound = server.address();
  const boundPort = bound && typeof bound === "object" ? bound.port : port;
  try {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const launchFile = path.join(dataDir, "page-launch");
    await writeFile(launchFile, `${callerAuth.launchValue()}\n`, { mode: 0o600 });
    await chmod(launchFile, 0o600);
  } catch {
    // The page can still open; writes then need Desk's proof.
  }
  console.log(`Labels listening on ${host}:${boundPort}`);
});
