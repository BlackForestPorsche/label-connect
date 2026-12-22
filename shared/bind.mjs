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
