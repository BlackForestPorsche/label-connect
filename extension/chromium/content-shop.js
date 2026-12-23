/* global chrome, browser */
/**
 * Shop site ↔ Desk:
 * - Capture unlock JSON widgetToken when present
 * - Capture website Lock → site-lock → Tools DELETE + POST /v1/lock
 * - On an unlocked shop page, and on Sync, Desk reads bf_shop_gate and POSTs
 *   /api/widget/session/from-gate with credentials include (the 0.1.42 path).
 *   A signed-out load still asks Tools for a handoff. A shop load must not
 *   delete bf_shop_gate.
 *
 * Live shop Lock (beta 0.1.36+) posts to `/_serverFn/<hash>` — the client bundle has
 * no `lockShop` string. Matching only lockShop|clearGateSession misses that path, so
 * Tools stayed logged in after website Lock (#67 / website-lock-to-tools-fix.md).
 * Detect the known lock hash, and also treat “recent /_serverFn POST → navigate to
 * /unlock” (or sessionStorage bf_shop_gate clear) as Lock (survives hash churn).
 */
(function () {
  const runtime = typeof browser !== "undefined" ? browser : chrome;

  /** Live shop lockShop serverFn id (beta 0.1.36 bundle). Redeploys may change this. */
  const LIVE_LOCK_SERVERFN =
    "462df016712e9460dba3b3206037fe5482e55863b0e6af87f8c2b89dff89fc9a";

  /** Window after a /_serverFn POST during which /unlock navigation means Lock. */
  const SERVERFN_UNLOCK_NAV_MS = 5_000;

  let recentServerFnPostAt = 0;
  /** A website unlock response just landed: never read follow-up /unlock state writes as Lock. */
  let lastUnlockResponseAt = 0;
  const UNLOCK_RESPONSE_QUIET_MS = 15_000;
  let lastPathname = "";
  try {
    lastPathname = location.pathname || "";
  } catch {
    lastPathname = "";
  }
  let lastReportedSiteLockAt = 0;
  let lastReportExplicit = false;
  /** True once this document's own from-gate call saw a shop cookie. */
  let pageGateOk = false;
  let pagePullTimer = 0;
  let handoffLeaving = false;
  const FROM_GATE_PATH = "/api/widget/session/from-gate";
  // Capture before window.fetch is patched below.
  const originalFetch = window.fetch.bind(window);

  function jsonStringField(raw, key) {
    const match = new RegExp(`"${key}"\\s*:\\s*"([^"\\\\]*)"`).exec(String(raw || ""));
    return match ? match[1] : "";
  }

  function widgetSessionFrom(value, depth) {
    if (!value || depth > 8) return null;
    if (typeof value === "string") {
      if (value.indexOf("widgetToken") === -1) return null;
      try {
        return widgetSessionFrom(JSON.parse(value), depth + 1);
      } catch {
        return null;
      }
    }
    if (typeof value !== "object") return null;
    if (typeof value.widgetToken === "string" && value.widgetToken && value.widgetExpiresAt) {
      return {
        token: String(value.widgetToken),
        expiresAt: String(value.widgetExpiresAt),
        person: value.person ? String(value.person) : "",
        source: "shop-site",
      };
    }
    const list = Array.isArray(value) ? value : Object.keys(value).map((key) => value[key]);
    for (const item of list) {
      const found = widgetSessionFrom(item, depth + 1);
      if (found) return found;
    }
    return null;
  }

  function extractUnlock(raw) {
    if (typeof raw !== "string" || raw.indexOf("widgetToken") === -1) return null;
    try {
      const found = widgetSessionFrom(JSON.parse(raw), 0);
      if (found) return found;
    } catch {
      // TanStack framed / seroval bodies are not one JSON value.
    }
    const token = jsonStringField(raw, "widgetToken");
    const expiresAt = jsonStringField(raw, "widgetExpiresAt");
    if (!token || !expiresAt) return null;
    return {
      token,
      expiresAt,
      person: jsonStringField(raw, "person"),
      source: "shop-site",
    };
  }

  function isHandoffUrl(url) {
    try {
      const parsed = new URL(url, location.origin);
      return (
        parsed.origin === location.origin &&
        /^\/api\/widget\/session\/handoff\/[A-Za-z0-9_-]{20,}$/.test(parsed.pathname)
      );
    } catch {
      return false;
    }
  }

  function looksLikeLock(url, method, body) {
    if (String(method || "GET").toUpperCase() !== "POST") return false;
    const urlText = String(url || "");
    const hay = `${urlText}\n${body == null ? "" : String(body)}`;
    // Never treat unlock / session mint as lock.
    if (/unlockShop|widgetToken|widgetExpiresAt|from-gate|gateToken/i.test(hay)) return false;
    if (/widget\/logout/i.test(hay)) return true;
    if (/\/api\/widget\/session/i.test(hay)) return false;
    // Hashed TanStack lock (name not present in minified client) — #67.
    if (new RegExp(`/_serverFn/${LIVE_LOCK_SERVERFN}\\b`, "i").test(urlText)) {
      return true;
    }
    if (/\/_serverFn\/[^/?#]*lockShop/i.test(urlText)) return true;
    // Legacy / string-named server fns + RSC action names.
    return /lockShop|clearGateSession|clear_gate_session|lock_shop|gate\.ts.*lockShop|\/lockShop\b|_serverFn_[^"'\s]*lockShop|action[^"'\s]*lockShop/i.test(
      hay,
    );
  }

  function requestUrl(input) {
    if (typeof input === "string") return input;
    if (input && typeof input.url === "string") return input.url;
    try {
      return String(input);
    } catch {
      return "";
    }
  }

  function bodyText(body) {
    if (body == null) return "";
    if (typeof body === "string") return body;
    if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
      return body.toString();
    }
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      try {
        const parts = [];
        body.forEach((value, key) => {
          parts.push(`${key}=${typeof value === "string" ? value : ""}`);
        });
        return parts.join("&");
      } catch {
        return "FormData";
      }
    }
    if (typeof Blob !== "undefined" && body instanceof Blob) {
      return "";
    }
    try {
      return String(body);
    } catch {
      return "";
    }
  }

  /**
   * Live unlock JSON is {ok, person, mustChange, view} and has no widget token.
   * The isolated fetch hook must not throw on that body.
   */
  function looksLikeShopUnlock(url, text) {
    const raw = typeof text === "string" ? text : "";
    if (!/"ok"\s*:\s*true/.test(raw)) return false;
    if (!/"person"\s*:/.test(raw)) return false;
    if (!/"mustChange"\s*:/.test(raw) && !/"view"\s*:/.test(raw)) return false;
    if (/widgetToken|from-gate|gateToken/i.test(raw)) return false;
    if (/from-gate/i.test(String(url || ""))) return false;
    return true;
  }

  /** lockShop often returns bare {ok:true} with empty body on the request. */
  function looksLikeLockResponse(url, method, text) {
    if (String(method || "GET").toUpperCase() !== "POST") return false;
    if (looksLikeLock(url, method, text || "")) return true;
    const bareOk =
      typeof text === "string" &&
      (/^\s*\{\s*"ok"\s*:\s*true\s*\}\s*$/.test(text) ||
        /^\s*\{\s*"ok"\s*:\s*true\s*,\s*"result"\s*:\s*\{\s*"ok"\s*:\s*true\s*\}\s*\}\s*$/.test(
          text,
        ));
    const urlHay = String(url || "");
    return Boolean(
      bareOk && /lockShop|clearGateSession|clear_gate_session|lock_shop/i.test(urlHay),
    );
  }

  function publish(session) {
    if (!session) return Promise.resolve(null);
    lastUnlockResponseAt = Date.now();
    recentServerFnPostAt = 0;
    pageGateOk = true;
    if (!runtime?.runtime?.sendMessage) return Promise.resolve(null);
    const send = () =>
      runtime.runtime.sendMessage({ type: "shop-site-session", payload: session });
    try {
      // Website unlock JSON → Desk → POST :8788 (site→Tools). Retry once on reject.
      return Promise.resolve(send())
        .catch(() => send())
        .catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  /**
   * `explicit` only when the page itself sent the Lock request: someone pressed Lock. Desk acts
   * on that at once. A lock worked out from navigation or a reply can be the bounce of a fresh
   * sign-in, so Desk still ignores it right after an unlock.
   */
  function reportSiteLock(explicit = false) {
    pageGateOk = false;
    const now = Date.now();
    // Soft-nav + fetch can both fire; debounce so Tools gets one DELETE. An inferred report
    // must not swallow the real one.
    if (now - lastReportedSiteLockAt < 800 && (lastReportExplicit || !explicit)) return;
    lastReportedSiteLockAt = now;
    lastReportExplicit = explicit;
    if (!runtime?.runtime?.sendMessage) return;
    try {
      runtime.runtime.sendMessage({ type: "site-lock", explicit }).catch(() => {});
    } catch {
      // ignore
    }
  }

  function noteServerFnPost(url, method) {
    if (String(method || "GET").toUpperCase() !== "POST") return;
    if (!/\/_serverFn\//i.test(String(url || ""))) return;
    recentServerFnPostAt = Date.now();
  }

  function maybeLockFromUnlockNavigation() {
    try {
      const path = location.pathname || "";
      const previous = lastPathname;
      lastPathname = path;
      if (/\/unlock\b/i.test(previous) && !/\/unlock\b/i.test(path)) {
        pageGateOk = false;
        schedulePagePull(true);
      }
      if (!/\/unlock\b/i.test(path)) return;
      // Only a move INTO /unlock is a Lock. Router state writes while already sitting on
      // /unlock (the unlock form itself) are not.
      if (/\/unlock\b/i.test(previous)) return;
      if (Date.now() - lastUnlockResponseAt < UNLOCK_RESPONSE_QUIET_MS) return;
      if (Date.now() - recentServerFnPostAt > SERVERFN_UNLOCK_NAV_MS) return;
      reportSiteLock();
    } catch {
      // ignore
    }
  }

  function isFromGateDocument() {
    try {
      return String(location.pathname || "").replace(/\/+$/, "") === FROM_GATE_PATH;
    } catch {
      return false;
    }
  }

  /**
   * Page-jar from-gate. Background site-session-import uses the extension cookie
   * jar; Firefox often has the live gate only in the first-party page jar after a
   * PIN unlock or handoff. Asking here is the truth for "is this tab signed in?"
   */
  async function pageFromGate() {
    // Desk drops the session if someone locks between this moment and the answer.
    const requestedAt = Date.now();
    try {
      const response = await originalFetch(`${location.origin}${FROM_GATE_PATH}`, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        credentials: "include",
        body: "{}",
        cache: "no-store",
      });
      if (!response.ok) return null;
      const data = await response.json().catch(() => null);
      const token = data && (data.token || data.accessToken || data.bearer || data.widgetToken);
      if (!token) return null;
      return {
        token: String(token),
        expiresAt: String(data.expiresAt || data.widgetExpiresAt || ""),
        person: data.person ? String(data.person) : "",
        source: "shop-site",
        requestedAt,
      };
    } catch {
      return null;
    }
  }

  /** Signed-in Tools home vs UnlockScreen on `/` — URL alone cannot tell. */
  function homeLooksSignedIn() {
    try {
      if (document.querySelector('a[href="/parts"], a[href="/lot"], a[href="/notes"]')) return true;
      const title = document.querySelector("h1");
      const text = title && title.textContent ? title.textContent : "";
      return /BLACK FOREST TOOLS/i.test(text);
    } catch {
      return false;
    }
  }

  async function askShopSession() {
    if (!runtime?.runtime?.sendMessage || handoffLeaving) return;
    if (isFromGateDocument()) {
      location.replace(`${location.origin}/`);
      return;
    }
    const path = String(location.pathname || "").replace(/\/+$/, "") || "/";
    const onUnlock = /\/unlock\b/i.test(path);
    const onHome = path === "/";
    try {
      if (onUnlock) {
        runtime.runtime.sendMessage({ type: "site-unlock-page" }).catch(() => {});
        const response = await runtime.runtime.sendMessage({
          type: "tools-to-site-unlock",
          forceExchange: false,
          pageSignedIn: false,
          pagePerson: "",
          handoffNavigate: false,
          shopLoad: true,
        });
        if (!response || handoffLeaving) return;
        if (response.handoffUrl && isHandoffUrl(response.handoffUrl)) {
          handoffLeaving = true;
          location.assign(response.handoffUrl);
        }
        return;
      }
      // Page jar first. 0.1.61 handed home off whenever background import failed,
      // even when Cap'n was already on signed-in Tools home — handoff redeem → `/`
      // every couple seconds (Firefox only; Electron Tools has no Desk content script).
      const pageSession = await pageFromGate();
      if (pageSession) {
        pageGateOk = true;
        await publish(pageSession);
        if (handoffLeaving) return;
        await runtime.runtime.sendMessage({
          type: "tools-to-site-unlock",
          forceExchange: false,
          pageSignedIn: true,
          pagePerson: pageSession.person || "",
          shopLoad: true,
        });
        return;
      }
      // Extension-jar import (Chromium / when cookies.get sees the gate).
      const imported = await runtime.runtime.sendMessage({ type: "site-session-import" });
      if (imported && imported.ok) {
        pageGateOk = true;
        if (handoffLeaving) return;
        await runtime.runtime.sendMessage({
          type: "tools-to-site-unlock",
          forceExchange: false,
          pageSignedIn: true,
          pagePerson: typeof imported.person === "string" ? imported.person : "",
          shopLoad: true,
        });
        return;
      }
      // Home `/` hosts UnlockScreen when locked. Only first-party-handoff when the
      // page jar really has no gate — never when the Tools grid is already painted.
      if (onHome) {
        if (homeLooksSignedIn()) {
          pageGateOk = true;
          await runtime.runtime.sendMessage({
            type: "tools-to-site-unlock",
            forceExchange: false,
            pageSignedIn: true,
            pagePerson: "",
            shopLoad: true,
          });
          return;
        }
        const response = await runtime.runtime.sendMessage({
          type: "tools-to-site-unlock",
          forceExchange: false,
          pageSignedIn: false,
          pagePerson: "",
          handoffNavigate: false,
          shopLoad: true,
        });
        if (!response || handoffLeaving) return;
        if (response.handoffUrl && isHandoffUrl(response.handoffUrl)) {
          handoffLeaving = true;
          location.assign(response.handoffUrl);
        }
        return;
      }
      if (handoffLeaving) return;
      await runtime.runtime.sendMessage({
        type: "tools-to-site-unlock",
        forceExchange: false,
        shopLoad: true,
      });
    } catch {
      // ignore
    }
  }

  async function onShopLoadSync() {
    await askShopSession();
  }

  window.fetch = async (...args) => {
    const input = args[0];
    const init = args[1] || {};
    const url = requestUrl(input);
    const method = init.method || (input && input.method) || "GET";
    try {
      // Fire site-lock BEFORE await — /unlock navigation must not beat Tools DELETE.
      if (looksLikeLock(url, method, bodyText(init.body))) {
        reportSiteLock(true);
      } else {
        noteServerFnPost(url, method);
      }
    } catch {
      // ignore
    }
    const requestedAt = Date.now();
    const response = await originalFetch(...args);
    try {
      const clone = response.clone();
      const contentType = clone.headers.get("content-type") || "";
      if (contentType.includes("json") || contentType.includes("text") || !contentType) {
        clone
          .text()
          .then((text) => {
            try {
              if (looksLikeLockResponse(url, method, text)) reportSiteLock();
            } catch {
              // ignore
            }
            const session = extractUnlock(text);
            if (session) publish({ ...session, requestedAt });
            else if (looksLikeShopUnlock(url, text)) schedulePagePull(true);
            // Bare {ok:true} on known lock URL (Tools preload parity / #67).
            if (
              response.ok &&
              looksLikeLock(url, method, "") &&
              typeof text === "string" &&
              /^\s*\{\s*"ok"\s*:\s*true/.test(text)
            ) {
              reportSiteLock();
            }
          })
          .catch(() => {});
      }
    } catch {
      // ignore
    }
    return response;
  };

  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function openPatched(method, url, ...rest) {
    this.__bfMethod = method;
    this.__bfUrl = url;
    return xhrOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function sendPatched(...args) {
    try {
      if (looksLikeLock(this.__bfUrl, this.__bfMethod, args[0])) {
        reportSiteLock(true);
      } else {
        noteServerFnPost(this.__bfUrl, this.__bfMethod);
      }
    } catch {
      // ignore
    }
    const requestedAt = Date.now();
    this.addEventListener("load", function onLoad() {
      try {
        if (looksLikeLockResponse(this.__bfUrl, this.__bfMethod, this.responseText)) {
          reportSiteLock();
        }
        const session = extractUnlock(this.responseText);
        if (session) publish({ ...session, requestedAt });
        else if (looksLikeShopUnlock(this.__bfUrl, this.responseText)) schedulePagePull(true);
      } catch {
        // ignore
      }
    });
    return xhrSend.apply(this, args);
  };

  // Soft SPA Lock: await lockFn(); clear sessionStorage gate; router → /unlock.
  // Only after a recent /_serverFn POST — bare /unlock must not lock Tools
  // (unlock bounce / Tools→site heal).
  try {
    const wrapHistory = (fn) =>
      function patchedHistory(...args) {
        const result = fn.apply(this, args);
        maybeLockFromUnlockNavigation();
        return result;
      };
    if (typeof history !== "undefined") {
      if (typeof history.pushState === "function") {
        history.pushState = wrapHistory(history.pushState.bind(history));
      }
      if (typeof history.replaceState === "function") {
        history.replaceState = wrapHistory(history.replaceState.bind(history));
      }
    }
    window.addEventListener("popstate", () => maybeLockFromUnlockNavigation());
  } catch {
    // ignore
  }

  // sessionStorage bf_shop_gate cleared by Lock (client mirror of gate) — #67.
  try {
    let hadGate = false;
    try {
      hadGate = Boolean(sessionStorage.getItem("bf_shop_gate"));
    } catch {
      hadGate = false;
    }
    const originalRemove = sessionStorage.removeItem.bind(sessionStorage);
    sessionStorage.removeItem = function removeItemPatched(key) {
      const result = originalRemove(key);
      try {
        if (key === "bf_shop_gate" && hadGate) {
          hadGate = false;
          if (
            Date.now() - recentServerFnPostAt < SERVERFN_UNLOCK_NAV_MS &&
            Date.now() - lastUnlockResponseAt >= UNLOCK_RESPONSE_QUIET_MS
          ) {
            reportSiteLock();
          }
        }
      } catch {
        // ignore
      }
      return result;
    };
    const originalSet = sessionStorage.setItem.bind(sessionStorage);
    sessionStorage.setItem = function setItemPatched(key, value) {
      const result = originalSet(key, value);
      if (key === "bf_shop_gate" && value) hadGate = true;
      return result;
    };
  } catch {
    // sessionStorage may be unavailable
  }

  const FUN_MODES = [
    "pirate",
    "west",
    "alien",
    "medieval",
    "odyssey",
    "tron",
    "casino",
    "arcade",
    "dota",
    "race",
    "surfer",
    "seasonal",
  ];

  function applyToolsPersonSettings(message) {
    const person = message && message.person ? String(message.person) : "";
    const settings =
      message && message.settings && typeof message.settings === "object" ? message.settings : null;
    if (!person || !settings) return { ok: false };
    try {
      const key = "bf-person-settings";
      let all = {};
      try {
        all = JSON.parse(localStorage.getItem(key) || "{}") || {};
      } catch {
        all = {};
      }
      if (!all || typeof all !== "object") all = {};
      const prev = all[person] && typeof all[person] === "object" ? all[person] : {};
      all[person] = { ...prev, ...settings };
      localStorage.setItem(key, JSON.stringify(all));
      localStorage.setItem("bf-last-person", person);
      const mode = settings.funMode || "off";
      for (const name of FUN_MODES) {
        document.documentElement.classList.toggle(name, name === mode);
      }
      if (mode === "off") {
        for (const name of FUN_MODES) document.documentElement.classList.remove(name);
      }
      const until = Date.now() + 20_000;
      const stamp = Number(message.updatedAt) || Date.now();
      localStorage.setItem("bf-tools-prefs-at", String(stamp));
      const hold = window.setInterval(() => {
        if (Date.now() > until) {
          window.clearInterval(hold);
          return;
        }
        try {
          const again = JSON.parse(localStorage.getItem(key) || "{}") || {};
          const cur = again[person] && typeof again[person] === "object" ? again[person] : {};
          if (cur.funMode !== mode) {
            again[person] = { ...cur, ...settings, funMode: mode };
            localStorage.setItem(key, JSON.stringify(again));
            for (const name of FUN_MODES) {
              document.documentElement.classList.toggle(name, name === mode);
            }
            if (mode === "off") {
              for (const name of FUN_MODES) document.documentElement.classList.remove(name);
            }
          }
        } catch {
          // ignore
        }
      }, 500);
      return { ok: true, funMode: mode };
    } catch {
      return { ok: false };
    }
  }

  if (runtime?.runtime?.onMessage?.addListener) {
    try {
      runtime.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || message.type !== "apply-tools-person-settings") return false;
        sendResponse(applyToolsPersonSettings(message));
        return false;
      });
    } catch {
      // ignore
    }
  }

  // Immediate website → Tools fun on/off (last user action).
  let prefsPushTimer = 0;
  function pushLocalPrefsToTools() {
    try {
      const person = localStorage.getItem("bf-last-person") || "";
      const all = JSON.parse(localStorage.getItem("bf-person-settings") || "{}") || {};
      const settings = person && all[person] && typeof all[person] === "object" ? all[person] : null;
      if (!person || !settings || !runtime?.runtime?.sendMessage) return;
      const toolsAt = Number(localStorage.getItem("bf-tools-prefs-at") || 0);
      if (toolsAt && Date.now() - toolsAt < 600) return;
      runtime.runtime
        .sendMessage({
          type: "site-person-settings",
          person,
          settings,
        })
        .catch(() => {});
    } catch {
      // ignore
    }
  }
  window.addEventListener("storage", (event) => {
    if (event.key !== "bf-person-settings" && event.key !== "bf-last-person") return;
    window.clearTimeout(prefsPushTimer);
    prefsPushTimer = window.setTimeout(pushLocalPrefsToTools, 50);
  });
  let lastLocalPrefsFp = "";
  window.setInterval(() => {
    try {
      const person = localStorage.getItem("bf-last-person") || "";
      const raw = localStorage.getItem("bf-person-settings") || "";
      const fp = `${person}|${raw}`;
      if (fp === lastLocalPrefsFp) return;
      lastLocalPrefsFp = fp;
      pushLocalPrefsToTools();
    } catch {
      // ignore
    }
  }, 350);

  /**
   * Unlock JSON has no widget token. Ask the page again once the PIN form succeeds.
   */
  function schedulePagePull(force) {
    if (handoffLeaving || isFromGateDocument()) return;
    if (pageGateOk && !force) return;
    window.clearTimeout(pagePullTimer);
    pagePullTimer = window.setTimeout(() => {
      if (handoffLeaving || pageGateOk) return;
      askShopSession();
    }, force ? 200 : 400);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", onShopLoadSync, { once: true });
  } else {
    onShopLoadSync();
  }
})();
