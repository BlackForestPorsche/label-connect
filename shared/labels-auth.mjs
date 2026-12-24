import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { toolsDataDir } from "./bridge-secret.mjs";
import path from "node:path";

export const LABELS_AUTH_HEADER = "x-blackforest-labels-auth";
export const LABELS_PAGE_COOKIE = "bf_labels_page";
const MAX_AGE_MS = 60_000;
const NONCE = /^[0-9a-f]{32,64}$/;

function bridgeSecretFile() {
  return path.join(toolsDataDir(), "desk-bridge-secret");
}

export function readLabelsCallerSecret(file = bridgeSecretFile()) {
  try {
    const secret = readFileSync(file, "utf8").trim();
    return secret.length >= 32 ? secret : "";
  } catch {
    return "";
  }
}

function sameText(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

function mac(secret, lines) {
  return createHmac("sha256", secret).update(lines.join("\n")).digest("hex");
}

function sha256(body) {
  return createHash("sha256").update(body || "").digest("hex");
}

/** Address of this connection, so a proof cannot be replayed onto another port. */
export function socketAddress(socket) {
  const ip = String(socket.localAddress || "").replace(/^::ffff:/, "");
  return `${ip.includes(":") ? `[${ip}]` : ip}:${socket.localPort}`;
}

/**
 * Desk signs a Labels write with the machine secret. The raw secret is not sent.
 * Header: `v1 <time> <nonce> <mac>`.
 */
export function labelsWriteMac(secret, { address, time, nonce, method, target, body }) {
  return mac(secret, ["bf-labels-1", "write", address, time, nonce, method, target, sha256(body)]);
}

export function createLabelsCallerAuth(secret = readLabelsCallerSecret(), { now = Date.now } = {}) {
  const used = new Map();
  const pageToken = randomBytes(24).toString("hex");
  let launch = randomBytes(24).toString("hex");

  function acceptDesk(header, { address, method, target, body }) {
    if (!secret) return false;
    const [version, time, nonce, presented, ...rest] = String(header || "").split(" ");
    if (version !== "v1" || rest.length || !NONCE.test(String(nonce))) return false;
    const at = now();
    if (!/^\d{1,15}$/.test(time) || Math.abs(at - Number(time)) > MAX_AGE_MS) return false;
    const expected = labelsWriteMac(secret, { address, time, nonce, method, target, body });
    if (!sameText(presented, expected)) return false;
    for (const [old, seen] of used) {
      if (Math.abs(at - seen) > 2 * MAX_AGE_MS) used.delete(old);
    }
    if (used.has(nonce) || used.size >= 5_000) return false;
    used.set(nonce, at);
    return true;
  }

  function cookieToken(header) {
    const parts = String(header || "").split(";");
    for (const part of parts) {
      const [name, ...rest] = part.trim().split("=");
      if (name === LABELS_PAGE_COOKIE) return rest.join("=");
    }
    return "";
  }

  /** One-time launch value. The Labels page trades it for an HttpOnly cookie. */
  function takeLaunch(value) {
    if (!launch || !sameText(value, launch)) return "";
    return pageToken;
  }

  function launchValue() {
    return launch;
  }

  function pageCookie(header) {
    const presented = cookieToken(header);
    return Boolean(presented) && sameText(presented, pageToken);
  }

  return { pageToken, takeLaunch, launchValue, pageCookie, acceptDesk, hasSecret: Boolean(secret) };
}

/** Shop dry-run stays a preview. Every other write needs the page cookie or Desk's proof. */
export function shopDryRunWrite(origin, method, pathname, query) {
  if (method !== "POST" || pathname !== "/api/print-ro") return false;
  if (String(origin || "") !== "https://shop.blackforestautomotive.com") return false;
  return query.get("dryRun") === "1" || query.get("dryRun") === "true";
}
