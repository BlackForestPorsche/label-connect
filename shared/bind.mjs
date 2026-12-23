const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost", "[::1]"]);

function normalizeHost(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
}

/** Loopback on every platform. A non-loopback LABELS_HOST is ignored. */
export function labelsHost(env = process.env) {
  const raw = normalizeHost(env.LABELS_HOST);
  if (!raw) return "127.0.0.1";
  if (raw === "localhost") return "127.0.0.1";
  if (LOOPBACK_HOSTS.has(raw) || LOOPBACK_HOSTS.has(`[${raw}]`)) return raw;
  return "127.0.0.1";
}

/**
 * True when a Host header names this machine's loopback. With `port`, the header must
 * also carry that port. Blocks a website that points its own name at 127.0.0.1.
 */
export function isLoopbackHostHeader(value, port) {
  const match = /^(127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i.exec(String(value || "").trim());
  if (!match) return false;
  return port == null || Number(match[2] || 80) === Number(port);
}
