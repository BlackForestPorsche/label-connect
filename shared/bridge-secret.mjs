import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** Folder of this user's Black Forest Tools session file. */
export function toolsDataDir(env = process.env, platform = process.platform, home = homedir()) {
  const base =
    platform === "win32"
      ? env.LOCALAPPDATA || path.join(home, "AppData", "Local")
      : env.XDG_DATA_HOME || path.join(home, ".local", "share");
  return path.join(base, "blackforest-tools");
}

/** Per-user secret that Black Forest Tools keeps next to its session file. */
function bridgeSecretFile() {
  return path.join(toolsDataDir(), "desk-bridge-secret");
}

export function readBridgeSecret(file = bridgeSecretFile()) {
  try {
    const secret = readFileSync(file, "utf8").trim();
    return secret.length >= 32 ? secret : "";
  } catch {
    return "";
  }
}

/** True when the request carries this user's bridge secret. No secret on disk means no. */
export function hasBridgeSecret(req, file) {
  const presented = Buffer.from(String(req.headers["x-blackforest-bridge-secret"] || ""));
  const wanted = Buffer.from(readBridgeSecret(file));
  return wanted.length > 0 && presented.length === wanted.length && timingSafeEqual(presented, wanted);
}

/**
 * Answer to GET /api/prove?nonce=<hex>: proof that this Labels runs for the person who has
 * the secret, for callers that found something on the Labels port. It names the address of
 * this connection, so nobody can pass it on from another port. `null` without a secret.
 */
export function labelsProof(nonce, socket, secret = readBridgeSecret()) {
  if (!secret || !/^[0-9a-f]{32,64}$/.test(String(nonce))) return null;
  const ip = String(socket.localAddress).replace(/^::ffff:/, "");
  const address = `${ip.includes(":") ? `[${ip}]` : ip}:${socket.localPort}`;
  const proof = createHmac("sha256", secret).update(["bf-labels-1", "hello", address, nonce].join("\n")).digest("hex");
  return { ok: true, service: "blackforest-labels", proof };
}
