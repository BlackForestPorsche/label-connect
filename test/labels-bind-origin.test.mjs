import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { labelsHost } from "../shared/bind.mjs";
import { labelsProof } from "../shared/bridge-secret.mjs";
import { labelsWriteHeader } from "./helpers/proof.mjs";
import { corsAllowed } from "../shared/cors.mjs";
import { sharedProbe } from "../shared/probe.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SERVER = path.join(root, "server.mjs");
const SHOP = "https://shop.blackforestautomotive.com";
const DESK = "chrome-extension://dghgdpkokecjeffbkghjahhhipdhlnkk";

function request(port, { method = "GET", path: reqPath = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method,
        headers: payload
          ? { "content-type": "application/json", "content-length": payload.length, ...headers }
          : headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = text;
          }
          resolve({ status: res.statusCode, headers: res.headers, body: parsed, text });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.end(payload);
    else req.end();
  });
}

const TEST_SECRET = "0123456789abcdef".repeat(4);

async function withLabels(run) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bf-labels-bind-"));
  const dataHome = fs.mkdtempSync(path.join(os.tmpdir(), "bf-labels-secret-"));
  const secretDir = path.join(dataHome, "blackforest-tools");
  fs.mkdirSync(secretDir, { recursive: true });
  fs.writeFileSync(path.join(secretDir, "desk-bridge-secret"), `${TEST_SECRET}\n`, { mode: 0o600 });
  const child = spawn(process.execPath, [SERVER], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      LABELS_HOST: "0.0.0.0",
      LABELS_DATA_DIR: dataDir,
      XDG_DATA_HOME: dataHome,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Labels did not start: ${stdout}${stderr}`)), 8000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      const match = stdout.match(/Labels listening on 127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Labels exited ${code}: ${stdout}${stderr}`));
    });
  });
  try {
    await run(port, stdout, dataDir);
  } finally {
    child.kill("SIGTERM");
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(dataHome, { recursive: true, force: true });
  }
}

test("Labels binds loopback even when LABELS_HOST asks for every interface", () => {
  assert.equal(labelsHost({}), "127.0.0.1");
  assert.equal(labelsHost({ LABELS_HOST: "" }), "127.0.0.1");
  assert.equal(labelsHost({ LABELS_HOST: "0.0.0.0" }), "127.0.0.1");
  assert.equal(labelsHost({ LABELS_HOST: "192.168.1.20" }), "127.0.0.1");
  assert.equal(labelsHost({ LABELS_HOST: "127.0.0.1" }), "127.0.0.1");
  assert.equal(labelsHost({ LABELS_HOST: "localhost" }), "127.0.0.1");
});

test("Labels print and save refuse no Origin, and Create RO dry-run stays available to installed Desk", async () => {
  await withLabels(async (port, stdout, dataDir) => {
    assert.match(stdout, /Labels listening on 127\.0\.0\.1:\d+/);
    assert.doesNotMatch(stdout, /0\.0\.0\.0/);

    const missingPrint = await request(port, {
      method: "POST",
      path: "/api/print",
      headers: { "content-type": "image/png" },
      body: "not-a-label",
    });
    assert.equal(missingPrint.status, 403);
    assert.equal(missingPrint.body.error, "origin_not_allowed");

    const missingSave = await request(port, {
      method: "PUT",
      path: "/api/labels",
      body: { docs: [], activeId: "" },
    });
    assert.equal(missingSave.status, 403);

    const missingRo = await request(port, {
      method: "POST",
      path: "/api/print-ro?dryRun=1",
      body: { lastName: "Test", model: "911", dryRun: true },
    });
    assert.equal(missingRo.status, 403);

    const missingUpdate = await request(port, {
      method: "POST",
      path: "/api/update-desk-extension",
      body: {},
    });
    assert.equal(missingUpdate.status, 403);

    const foreign = await request(port, {
      method: "POST",
      path: "/api/print-ro?dryRun=1",
      headers: { origin: "chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef" },
      body: { lastName: "Test", model: "911", dryRun: true },
    });
    assert.equal(foreign.status, 403);

    const shopSave = await request(port, {
      method: "PUT",
      path: "/api/labels",
      headers: { origin: SHOP },
      body: { docs: [], activeId: "" },
    });
    assert.equal(shopSave.status, 403);

    const deskBody = { lastName: "Test", model: "911" };
    const deskBare = await request(port, {
      method: "POST",
      path: "/api/print-ro?dryRun=1",
      headers: { origin: DESK },
      body: deskBody,
    });
    assert.equal(deskBare.status, 401);

    const deskDry = await request(port, {
      method: "POST",
      path: "/api/print-ro?dryRun=1",
      headers: {
        origin: DESK,
        "x-blackforest-labels-auth": labelsWriteHeader(TEST_SECRET, {
          address: `127.0.0.1:${port}`,
          method: "POST",
          target: "/api/print-ro?dryRun=1",
          body: JSON.stringify(deskBody),
        }),
      },
      body: deskBody,
    });
    assert.equal(deskDry.status, 200);
    assert.equal(deskDry.body.ok, true);
    assert.equal(deskDry.body.dryRun, true);
    assert.equal(deskDry.body.printed, false);

    const shopDry = await request(port, {
      method: "POST",
      path: "/api/print-ro?dryRun=1",
      headers: { origin: SHOP },
      body: { lastName: "Test", model: "911" },
    });
    assert.equal(shopDry.status, 200);
    assert.equal(shopDry.body.dryRun, true);
    assert.equal(shopDry.body.printed, false);

    const editorBare = await request(port, {
      method: "PUT",
      path: "/api/labels",
      headers: { origin: `http://127.0.0.1:${port}` },
      body: { docs: [], activeId: "" },
    });
    assert.equal(editorBare.status, 401);

    const launch = fs.readFileSync(path.join(dataDir, "page-launch"), "utf8").trim();
    const launched = await request(port, { path: `/?launch=${launch}` });
    assert.equal(launched.status, 302);
    const cookie = String(launched.headers["set-cookie"] || "").split(";")[0];
    const editorSave = await request(port, {
      method: "PUT",
      path: "/api/labels",
      headers: { origin: `http://127.0.0.1:${port}`, cookie },
      body: { docs: [], activeId: "" },
    });
    assert.equal(editorSave.status, 200);
    assert.equal(editorSave.body.ok, true);
  });
});

test("Labels refuses requests addressed to another host name or port", async () => {
  await withLabels(async (port) => {
    for (const host of ["evil.example", `evil.example:${port}`, "127.0.0.1:1", `127.0.0.1.evil.example:${port}`]) {
      const res = await request(port, { path: "/api/labels", headers: { host } });
      assert.equal(res.status, 403, host);
      assert.equal(res.body.error, "host_not_allowed");
    }
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
      assert.equal((await request(port, { path: "/api/labels", headers: { host } })).status, 200, host);
    }
  });
});

test("printer checks refuse other websites", async () => {
  await withLabels(async (port) => {
    const foreign = await request(port, { path: "/api/printer", headers: { origin: "https://evil.example" } });
    assert.equal(foreign.status, 403);
    const noCors = await request(port, { path: "/api/printer", headers: { "sec-fetch-site": "cross-site" } });
    assert.equal(noCors.status, 403);
  });
});

test("printer checks share one probe and reuse its answer briefly", async () => {
  let runs = 0;
  let clock = 0;
  let release;
  const probe = sharedProbe(
    () => {
      runs += 1;
      return new Promise((resolve) => (release = () => resolve(runs)));
    },
    2_000,
    () => clock,
  );
  const waiting = [probe(), probe(), probe()];
  await Promise.resolve();
  release();
  assert.deepEqual(await Promise.all(waiting), [1, 1, 1]);
  clock = 1_999;
  assert.equal(await probe(), 1);
  clock = 2_000;
  const next = probe();
  await Promise.resolve();
  release();
  assert.equal(await next, 2);

  let fails = 0;
  const failing = sharedProbe(async () => {
    fails += 1;
    throw new Error("no printer");
  });
  await assert.rejects(failing());
  await assert.rejects(failing());
  assert.equal(fails, 2, "a failure is not kept");
});

test("the Labels page cannot be framed", async () => {
  await withLabels(async (port) => {
    const page = await request(port, { path: "/" });
    assert.equal(page.status, 200);
    assert.equal(page.headers["x-frame-options"], "DENY");
    assert.equal(page.headers["content-security-policy"], "frame-ancestors 'none'");
  });
});

test("a malformed request address gets a 400 and Labels keeps running", async () => {
  await withLabels(async (port) => {
    const bad = await request(port, { path: "//" });
    assert.equal(bad.status, 400);
    const broken = await request(port, { path: "/%E0%A4%A" });
    assert.equal(broken.status, 400);
    const page = await request(port, { path: "/" });
    assert.equal(page.status, 200);
  });
});

test("another program's page on this computer is refused", async () => {
  await withLabels(async (port) => {
    const read = (origin) => request(port, { path: "/api/labels", headers: { origin } });
    assert.equal((await read("http://localhost:1")).status, 403);
    assert.equal((await read("http://127.0.0.1")).status, 403);
    assert.equal((await read(`http://localhost:${port}`)).status, 200);
  });
});

test("Labels proves itself to Desk, not to a website", () => {
  const nonce = "ab".repeat(16);
  const socket = { localAddress: "127.0.0.1", localPort: 8080 };
  const secret = "0123456789abcdef".repeat(4);
  assert.equal(
    labelsProof(nonce, socket, secret).proof,
    "797d5ebf8dfa8734ed3e17413a3c9e8f464081068c1a6d018c27bf3a501fad8c",
  );
  assert.equal(labelsProof(nonce, { ...socket, localPort: 8081 }, secret).proof.startsWith("797d"), false);
  assert.equal(labelsProof("x", socket, secret), null);
  assert.equal(labelsProof(nonce, socket, ""), null);
  assert.equal(corsAllowed(DESK, "GET", "/api/prove", new URLSearchParams()), true);
  assert.equal(corsAllowed(SHOP, "GET", "/api/prove", new URLSearchParams()), false);
});
