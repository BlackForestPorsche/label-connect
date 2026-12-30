import crypto from "node:crypto";

/** Test-only machine secret. Not a shop secret. */
export const TEST_BRIDGE_SECRET = "0123456789abcdef".repeat(4);

const hash = (body) => crypto.createHash("sha256").update(body || "").digest("hex");
const hmac = (secret, lines) => crypto.createHmac("sha256", secret).update(lines.join("\n")).digest("hex");

export function labelsWriteHeader(secret, { address, method, target, body, now = Date.now() }) {
  const time = String(now);
  const nonce = crypto.randomBytes(16).toString("hex");
  const mac = hmac(secret, ["bf-labels-1", "write", address, time, nonce, method, target, hash(body)]);
  return `v1 ${time} ${nonce} ${mac}`;
}

export function labelsHello(secret, address, nonce) {
  return hmac(secret, ["bf-labels-1", "hello", address, nonce]);
}

/** Answer Desk's Tools proof on a mock bridge. Returns true when the request was handled. */
export function answerToolsProof(req, res, { secret = TEST_BRIDGE_SECRET, instance, address, body = "" }) {
  const url = new URL(req.url, "http://x");
  if (req.method === "GET" && url.pathname === "/v1/hello") {
    const nonce = url.searchParams.get("nonce");
    const proof = hmac(secret, ["bf-bridge-1", "hello", address, nonce, instance]);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, v: 1, instance, proof }));
    return true;
  }
  return false;
}

export function toolsRequestNonce(req, { secret = TEST_BRIDGE_SECRET, instance, address, body = "" }) {
  const header = String(req.headers["x-blackforest-bridge-auth"] || "");
  const [version, forInstance, time, nonce, mac] = header.split(" ");
  const url = new URL(req.url, "http://x");
  const lines = [
    "bf-bridge-1",
    "request",
    address,
    instance,
    time,
    nonce,
    req.method,
    url.pathname + url.search,
    hash(body),
  ];
  if (version !== "v1" || forInstance !== instance || mac !== hmac(secret, lines)) return "";
  return nonce;
}

export function toolsReplyProof(secret, { address, instance, nonce, status, body }) {
  return hmac(secret, ["bf-bridge-1", "reply", address, instance, nonce, String(status), hash(body)]);
}

/** Check a mock Tools request and write a signed JSON reply. Returns false when the caller should stop. */
export async function beginToolsCall(req, res, body, { address, instance, secret = TEST_BRIDGE_SECRET }) {
  if (answerToolsProof(req, res, { secret, instance, address, body })) return null;
  const nonce = toolsRequestNonce(req, { secret, instance, address, body });
  if (!nonce) {
    const text = JSON.stringify({ error: "proof" });
    res.writeHead(401, { "content-type": "application/json" });
    res.end(text);
    return null;
  }
  return nonce;
}

export function endToolsCall(res, status, body, nonce, { address, instance, secret = TEST_BRIDGE_SECRET }) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "x-blackforest-bridge-proof": toolsReplyProof(secret, { address, instance, nonce, status, body: text }),
  });
  res.end(text);
}

export function labelsProveReply(req, res, { secret = TEST_BRIDGE_SECRET, address }) {
  const url = new URL(req.url, "http://x");
  if (req.method !== "GET" || url.pathname !== "/api/prove") return false;
  const nonce = url.searchParams.get("nonce");
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, service: "blackforest-labels", proof: labelsHello(secret, address, nonce) }));
  return true;
}

/** Sign fake fetch replies the way Tools does, for the in-memory Desk world. */
export function signedToolsResponse(secret, { address, instance, nonce, status, body }) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const proof = toolsReplyProof(secret, { address, instance, nonce, status, body: text });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (String(name).toLowerCase() === "x-blackforest-bridge-proof" ? proof : null) },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}
