export const SHOP_ORIGINS = new Set(["https://shop.blackforestautomotive.com"]);

/** Chrome / Edge / Firefox Desk backgrounds send these Origin values on print-ro. */
export function isDeskExtensionOrigin(origin) {
  const value = String(origin || "");
  return value.startsWith("chrome-extension://") || value.startsWith("moz-extension://");
}

/**
 * Read-only status for the shop's /labels tile. Only the shop origin, only
 * GET /api/printer and the dry-run print-ro preview. Real prints stay same-origin
 * or via the Desk extension (Lock/gate never goes through this server).
 *
 * Desk (chrome-extension:// / moz-extension://) may POST live /api/print-ro —
 * that is Create R/O → LabelWriter. Random https Origins stay denied.
 */
export function corsAllowed(origin, method, pathname, query) {
  if (isDeskExtensionOrigin(origin)) {
    if (pathname === "/api/print-ro") return method === "POST" || method === "OPTIONS";
    if (pathname === "/api/printer") return method === "GET" || method === "OPTIONS";
    return false;
  }
  if (!SHOP_ORIGINS.has(origin)) return false;
  if (pathname === "/api/printer") return method === "GET" || method === "OPTIONS";
  if (pathname === "/api/print-ro") {
    const dry = query.get("dryRun") === "1" || query.get("dryRun") === "true";
    return dry && (method === "POST" || method === "OPTIONS");
  }
  return false;
}
