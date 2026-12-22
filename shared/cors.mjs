import { deskExtensionOrigins, isDeskExtensionOrigin as pinnedDeskOrigin } from "./desk-origins.mjs";

export const SHOP_ORIGINS = new Set(["https://shop.blackforestautomotive.com"]);

/** Installed Desk only. Random chrome-extension:// or moz-extension:// origins stay untrusted. */
export function isDeskExtensionOrigin(origin, deskOrigins = deskExtensionOrigins()) {
  return pinnedDeskOrigin(origin, deskOrigins);
}

/** Labels editor served by this process on loopback. */
export function isLoopbackPageOrigin(origin) {
  try {
    const url = new URL(String(origin || ""));
    if (url.protocol !== "http:") return false;
    const host = url.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

function writePath(pathname) {
  return (
    pathname === "/api/print" ||
    pathname === "/api/print-ro" ||
    pathname === "/api/labels" ||
    pathname === "/api/update-desk-extension"
  );
}

/**
 * Read-only status for the shop's /labels tile. Only the shop origin, only
 * GET /api/printer and the dry-run print-ro preview. Real prints stay on the
 * loopback Labels page or the installed Desk extension.
 *
 * Live Create RO print is the installed Desk origin only. Print and other
 * writes need a trusted Origin. A missing Origin is refused.
 */
export function corsAllowed(
  origin,
  method,
  pathname,
  query,
  deskOrigins = deskExtensionOrigins(),
) {
  const read = method === "GET" || method === "OPTIONS";
  const write = method === "POST" || method === "PUT" || method === "OPTIONS";
  const value = String(origin || "").trim();

  if (isDeskExtensionOrigin(value, deskOrigins)) {
    if (pathname === "/api/print-ro") return write;
    if (pathname === "/api/printer") return read;
    if (pathname === "/api/update-desk-extension") return write;
    return false;
  }

  if (isLoopbackPageOrigin(value)) {
    if (pathname === "/api/printer" || pathname === "/api/qr") return read;
    if (pathname === "/api/labels") return read || method === "PUT" || method === "OPTIONS";
    if (pathname === "/api/print") return write;
    if (pathname === "/api/update-desk-extension") return write;
    return false;
  }

  if (!SHOP_ORIGINS.has(value)) return false;
  if (pathname === "/api/printer") return method === "GET" || method === "OPTIONS";
  if (pathname === "/api/print-ro") {
    const dry = query.get("dryRun") === "1" || query.get("dryRun") === "true";
    return dry && (method === "POST" || method === "OPTIONS");
  }
  return false;
}

/** Print and other writes refuse a caller that sent no Origin. */
export function writeOriginAllowed(
  origin,
  method,
  pathname,
  query,
  deskOrigins = deskExtensionOrigins(),
) {
  if (!writePath(pathname)) return true;
  if (method !== "POST" && method !== "PUT") return true;
  const value = String(origin || "").trim();
  if (!value) return false;
  return corsAllowed(value, method, pathname, query, deskOrigins);
}
