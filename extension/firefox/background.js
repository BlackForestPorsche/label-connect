/* global chrome, browser, AllDataRoLabels */
/**
 * Black Forest Desk background:
 * - AllData Create RO → POST local Labels /api/print-ro
 * - AllData Print Repair Order PDF → capture WorkFile.ashx → Send to tablet (Tools Sign)
 * - AllData RO change → fire-and-forget POST Tools :8788/v1/follow (never blocks labels)
 * - SSF → On the Lot last names (widget lot API, never book-today)
 * - Soft auto-update check against label-connect extension/version.json
 * - Auto unlock: shop from-gate (preferred) then Tools :8788 — no popup / Sync click
 */
(function () {
  const runtime = typeof browser !== "undefined" ? browser : chrome;
  const DEFAULT_BASE = "http://127.0.0.1:8080";
  const DEFAULT_SHOP = "https://shop.blackforestautomotive.com";
  const VERSION_URL =
    "https://raw.githubusercontent.com/BlackForestPorsche/label-connect/main/extension/version.json";
  const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;
  const AUTO_UNLOCK_ALARM = "desk-auto-unlock";
  /** Backup only — Tools↔site sync is edge-driven via :8788 health watch (~1s). */
  const AUTO_UNLOCK_PERIOD_MIN = 5;
  const BRIDGE_WAKE_ALARM = "desk-bridge-wake";
  const IS_CHROMIUM = typeof runtime.runtime.getBrowserInfo !== "function";
  const CHROMIUM_ZIP_NAME = "Black.Forest.Desk-chromium.zip";
  const SHOP_HOST_RE = /^https:\/\/shop\.blackforestautomotive\.com(\/|$)/i;
  /** Create RO listener. The sender key stays in storage.local as dwightCreateRoToken. */
  const DWIGHT_CREATE_RO_URL =
    "https://api2.cursor.sh/automations/webhook/86cb173d-755d-52ef-a156-610001400116";
  /** In-memory PDF captures keyed by captureId — PTEMP.PDF is short-lived. */
  const pdfCaptures = new Map();
  const PDF_CAPTURE_TTL_MS = 10 * 60 * 1000;
  /**
   * Last repair order seen in each tab, so a PDF is never labelled from another tab. Kept in
   * storage.session: the background page sleeps, and tab ids mean nothing after a restart.
   */
  const RO_TABS_KEY = "deskRoFieldsByTab";
  const RO_TABS_MAX = 30;
  const roFieldsByTab = new Map();

  // Chromium MV3 service worker: pull shared helpers.
  if (typeof importScripts === "function") {
    try {
      importScripts("config.js", "lot-names.js");
    } catch {
      // Firefox loads scripts via manifest background.scripts instead.
    }
  }

  const roTabsReady = (async () => {
    try {
      // Older Desks kept one set of customer fields for every tab, on disk.
      void runtime.storage.local.remove?.(["deskLastRoFields"])?.catch?.(() => {});
      const stored = await runtime.storage.session?.get?.([RO_TABS_KEY]);
      for (const [tabId, fields] of (stored && stored[RO_TABS_KEY]) || []) roFieldsByTab.set(tabId, fields);
    } catch {
      // memory only
    }
  })();

  function saveRoTabs() {
    try {
      void runtime.storage.session?.set?.({ [RO_TABS_KEY]: [...roFieldsByTab] })?.catch?.(() => {});
    } catch {
      // memory only
    }
  }

  async function labelsBaseUrl() {
    try {
      const stored = await runtime.storage.local.get(["labelsBaseUrl"]);
      const value = stored && stored.labelsBaseUrl;
      if (typeof value === "string" && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/i.test(value.trim())) {
        return value.trim().replace(/\/$/, "");
      }
    } catch {
      // storage may be unavailable in some test loads
    }
    return DEFAULT_BASE;
  }

  async function printRo(payload) {
    if (!payload || typeof payload !== "object") {
      return { error: "Missing payload." };
    }
    if (payload.event && /update|schedule|assign|new[\s_-]*r\/?o/i.test(String(payload.event))) {
      return { error: "Blocked — only Create R/O may print." };
    }
    const body = {
      ...payload,
      event: "create-ro",
      source: payload.source || "alldata-extension",
    };
    const base = await labelsBaseUrl();
    let response;
    try {
      const target = await globalThis.AllDataRoLabels.labelsTarget(base);
      if (target.error) return { error: target.error };
      const payload = JSON.stringify(body);
      const proof = await globalThis.AllDataRoLabels.signLabelsWrite(target.base, "POST", "/api/print-ro", payload);
      response = await fetch(`${target.base}/api/print-ro`, {
        method: "POST",
        headers: { "content-type": "application/json", ...proof },
        body: payload,
      });
    } catch {
      return { error: `Labels is not reachable at ${base}. Is it running?` };
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const code = data && data.error;
      if (response.status === 401 || response.status === 403) {
        return {
          error:
            "Labels rejected the print request. Confirm Labels is running at 127.0.0.1:8080 (Create RO does not use the desk PIN).",
        };
      }
      return { error: code || `Labels returned ${response.status}.` };
    }
    return data || { ok: true };
  }

  async function readDwightCreateRoToken() {
    try {
      const stored = await runtime.storage.local.get(["dwightCreateRoToken"]);
      const value = stored && stored.dwightCreateRoToken;
      if (typeof value === "string" && value.trim()) return value.trim();
    } catch {
      // storage may be unavailable in some test loads
    }
    return "";
  }

  const DWIGHT_EVENTS = new Set([
    "create_ro",
    "close_ro",
    "cancel_ro",
    "estimate_saved",
    "estimate_emailed",
  ]);
  const DWIGHT_FIELDS = ["ro", "customer", "car", "plate", "vin", "tech"];

  function looksLikePhone(value) {
    const digits = String(value || "").replace(/\D/g, "");
    return digits.length >= 10 && digits.length <= 15 && /^[+\d\s().-]+$/.test(String(value || "").trim());
  }

  // Same rules as scrape.js; this is the last check before anything leaves the PC.
  const PHONE_LABEL = "(?:\\b(?:phone|cell|mobile|tel|home|work|fax)\\b[.:#\\s]*)?";
  const PHONE_EXT = "(?:\\s*(?:x|ext\\.?)\\s*\\d{1,6}\\b)?";
  /** Ten or more digits with only phone punctuation between them, or glued to a word. */
  const PHONE_RUN_RE = new RegExp(
    `${PHONE_LABEL}(?:(?<![A-Za-z0-9])\\+?\\(?\\d(?:[\\s().\\-\\/]*\\d){9,}|\\d{10,}|(?<=[A-Za-z])\\d{3}[.\\-]\\d{3}[.\\-]\\d{4})${PHONE_EXT}`,
    "gi",
  );
  /** A car line can be all numbers ("1999 911 996 3400"), so there only real phone groupings go. */
  const CAR_PHONE_RE = new RegExp(
    `${PHONE_LABEL}(?:\\+\\d(?:[\\s().\\-]*\\d){9,14}|(?<!\\d)(?:\\d{10,15}|(?:1[\\s.\\-]*)?\\(?(?!\\d11)[2-9]\\d{2}\\)?[\\s.\\-]*\\d{3}[\\s.\\-]*\\d{4}))(?!\\d)${PHONE_EXT}`,
    "gi",
  );
  const EMAIL_RE = /(?:\be-?mail\b[:\s]*)?[^\s<>()[\],;:"]+@[^\s<>()[\],;:"]+/gi;

  /** Take phone numbers and email addresses out of a longer value; keep the rest. */
  function stripContact(value, phoneRe = PHONE_RUN_RE) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    const kept = text.replace(EMAIL_RE, " ").replace(phoneRe, " ");
    if (kept === text) return text;
    const paired = kept.split("(").length === kept.split(")").length;
    return kept
      .replace(paired ? /[(<[]\s*[)>\]]/g : /[()<>]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^[\s,;:|\/<>-]+|[\s,;:|\/<>-]+$/g, "");
  }

  /**
   * What each listener field may look like. The page text is not ours: anything else in a
   * field (markup, sentences, links) is dropped, so it cannot reach the automation as
   * instructions. No list of makes: an unusual car is still a car.
   */
  const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,'\u2019"&()\/-]{0,59}$/u;
  const DWIGHT_FORMATS = {
    ro: /^(?=.*\d)[A-Za-z0-9][A-Za-z0-9-]{0,23}$/,
    // Cars before 1981 have a VIN shorter than 17.
    vin: /^[A-HJ-NPR-Z0-9]{6,17}$/i,
    plate: /^[A-Za-z0-9][A-Za-z0-9 .-]{0,11}$/,
    customer: NAME_RE,
    tech: NAME_RE,
    car: /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,'\u2019"&()\/+#:!*-]{0,79}$/u,
  };

  /** One listener field, or "" when it must not be sent. */
  function dwightValue(key, raw) {
    const text = String(raw || "")
      .replace(/\p{Cf}+/gu, "")
      .replace(/[\p{Cc}\s]+/gu, " ")
      .trim();
    const exact = key === "ro" || key === "vin";
    let value = exact ? text : stripContact(text, key === "car" ? CAR_PHONE_RE : PHONE_RUN_RE);
    if (exact && looksLikePhone(value)) return "";
    if (key === "car") value = value.slice(0, 80).trim();
    return DWIGHT_FORMATS[key].test(value) ? value : "";
  }

  /**
   * Tell the listener about a Desk read of AllData.
   * Never throws. A missing key skips the POST. Missing fields are omitted.
   * Each call POSTs; no local delay. Phone and email are never sent.
   */
  async function nudgeDwight(message) {
    try {
      const event = String(message?.event || (message?.type === "dwight-create-ro" ? "create_ro" : "")).trim();
      if (!DWIGHT_EVENTS.has(event)) return { ok: false, skipped: "event" };
      const token = await readDwightCreateRoToken();
      if (!token) return { ok: false, skipped: "no-token" };
      const src = message?.fields && typeof message.fields === "object" ? message.fields : {};
      const body = { event };
      for (const key of DWIGHT_FIELDS) {
        const raw = src[key] != null ? src[key] : key === "ro" ? message?.ro : "";
        const value = dwightValue(key, raw);
        if (value) body[key] = value;
      }
      let status = 0;
      try {
        const response = await fetch(DWIGHT_CREATE_RO_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(body),
        });
        status = Number(response?.status) || 0;
      } catch {
        status = 0;
      }
      const ok = status >= 200 && status < 300;
      await noteListenerResult({ event, ok, status });
      return { ok };
    } catch {
      return { ok: false };
    }
  }

  /** What the popup shows under the listener key: which event went last and whether it landed. */
  async function noteListenerResult({ event, ok, status }) {
    try {
      await runtime.storage.local.set({
        deskListenerLast: { at: Date.now(), event, ok: Boolean(ok), status: Number(status) || 0 },
      });
    } catch {
      // the note is only for the popup
    }
  }

  /** Sample payload for the popup “Test Follow ping” — same shape as a real AllData scrape. */
  const FOLLOW_TEST_PING = {
    event: "open",
    fields: {
      ro: "1042",
      customer: "Follow test",
      car: "Boxster",
      year: "2019",
      job: "Desk popup test",
    },
    ro: "1042",
  };

  const FOLLOW_EVENTS = new Set([
    "open",
    "create",
    "change",
    "close",
    "cancel",
    "estimate",
    "create_ro",
    "close_ro",
    "cancel_ro",
    "estimate_saved",
    "estimate_emailed",
  ]);
  const FOLLOW_TIMEOUT_MS = 450;

  function mapFollowEvent(raw) {
    const event = String(raw || "open")
      .trim()
      .toLowerCase();
    if (event === "create_ro" || event === "create-ro") return "create";
    if (event === "close_ro") return "close";
    if (event === "cancel_ro") return "cancel";
    if (event === "estimate_saved" || event === "estimate_emailed") return "estimate";
    if (FOLLOW_EVENTS.has(event)) {
      if (event === "create_ro") return "create";
      return event;
    }
    return "open";
  }

  async function toolsBridgeBaseForFollow() {
    try {
      const api = globalThis.AllDataRoLabels;
      if (api && typeof api.toolsBridgeBaseUrl === "function") {
        return await api.toolsBridgeBaseUrl();
      }
    } catch {
      // fall through
    }
    try {
      const stored = await runtime.storage.local.get(["toolsBridgeBaseUrl"]);
      const value = stored && stored.toolsBridgeBaseUrl;
      if (
        typeof value === "string" &&
        /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/i.test(value.trim())
      ) {
        return value.trim().replace(/\/$/, "");
      }
    } catch {
      // storage may be unavailable
    }
    const cfg = globalThis.AllDataRoLabels;
    return (cfg && cfg.DEFAULT_TOOLS_BRIDGE_BASE) || "http://127.0.0.1:8788";
  }

  /**
   * Tell Tools Follow mode about the current AllData RO.
   * Never throws. Short timeout. Must never delay label printing.
   */
  async function nudgeFollow(message) {
    try {
      const fields = message?.fields && typeof message.fields === "object" ? message.fields : {};
      const ro = String(fields.ro || message?.ro || message?.roNumber || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 48);
      if (!ro) return { ok: false, skipped: "missing_ro" };
      const event = mapFollowEvent(message?.event || "open");
      const body = {
        ro,
        event,
        owner: String(fields.customer || fields.owner || "").trim().slice(0, 80),
        year: String(fields.year || "").trim().slice(0, 8),
        model: String(fields.car || fields.model || "").trim().slice(0, 48),
        submodel: String(fields.submodel || "").trim().slice(0, 48),
        job: String(fields.job || "").trim().slice(0, 80),
        plate: String(fields.plate || "").trim().slice(0, 24),
        source: "alldata",
        at: new Date().toISOString(),
      };
      if (!body.owner) delete body.owner;
      if (!body.year) delete body.year;
      if (!body.model) delete body.model;
      if (!body.submodel) delete body.submodel;
      if (!body.job) delete body.job;
      if (!body.plate) delete body.plate;
      const base = await toolsBridgeBaseForFollow();
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer =
        controller &&
        setTimeout(() => {
          try {
            controller.abort();
          } catch {
            // ignore
          }
        }, FOLLOW_TIMEOUT_MS);
      let response;
      try {
        const labels = globalThis.AllDataRoLabels;
        const followInit = {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: controller ? controller.signal : undefined,
        };
        response =
          labels && typeof labels.fetchToolsBridge === "function"
            ? await labels.fetchToolsBridge(`${base}/v1/follow`, followInit)
            : await fetch(`${base}/v1/follow`, followInit);
      } catch {
        return { ok: false, skipped: "bridge_unreachable" };
      } finally {
        if (timer) clearTimeout(timer);
      }
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      return {
        ok: Boolean(response && response.ok),
        followed: Boolean(data && data.followed),
        reason: (data && data.reason) || "",
      };
    } catch {
      return { ok: false };
    }
  }

  function localVersion() {
    try {
      return String(runtime.runtime.getManifest()?.version || "0");
    } catch {
      return "0";
    }
  }

  function parseVersion(v) {
    return String(v || "0")
      .split(/[.+-]/)
      .map((part) => Number.parseInt(part, 10) || 0);
  }

  function isNewer(remote, local) {
    const a = parseVersion(remote);
    const b = parseVersion(local);
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i += 1) {
      const x = a[i] || 0;
      const y = b[i] || 0;
      if (x > y) return true;
      if (x < y) return false;
    }
    return false;
  }

  /**
   * state: "available" (signed build newer than this install), "current", "publishing"
   * (merged and announced, not signed yet) or "unreachable" (no feed answered).
   */
  async function checkUpdateState(force) {
    try {
      const stored = await runtime.storage.local.get(["deskUpdateCheckedAt", "deskUpdateAvailable"]);
      const checkedAt = Number(stored.deskUpdateCheckedAt || 0);
      const cached = stored.deskUpdateAvailable;
      if (
        !force &&
        checkedAt &&
        Date.now() - checkedAt < UPDATE_CHECK_MS &&
        cached &&
        isNewer(cached.version, localVersion())
      ) {
        return { state: "available", available: cached };
      }
      // The badge and the Update button must agree: both go by the signed release feed, not by
      // version.json on main. version.json flips the moment a bump merges, but the signed XPI and
      // updates.json land minutes later (publish-desk-extension), so a version.json-driven badge
      // sent Update to a feed that still said "already the newest".
      const feed = await fetchSignedFeedUpdate();
      // Nothing answered: say so. Whatever was known before stays as it was.
      if (feed.error) return { state: "unreachable", available: null };
      const local = localVersion();
      let announced = null;
      try {
        const response = await fetch(`${VERSION_URL}?t=${Date.now()}`, { cache: "no-store" });
        if (response.ok) announced = await response.json();
      } catch {
        // version.json only supplies the release note
      }
      const useNote = announced && String(announced.version || "") === feed.version;
      const available = isNewer(feed.version, local)
        ? {
            version: feed.version,
            local,
            message:
              (useNote && IS_CHROMIUM && announced.chromiumMessage) ||
              (useNote && announced.message) ||
              (IS_CHROMIUM
                ? "Click Download update, unzip over the Desk folder, then Reload Desk."
                : "Firefox installs Hub-signed updates by itself; click Update to apply it now."),
            url: (useNote && announced.url) || "https://github.com/BlackForestPorsche/label-connect",
          }
        : null;
      const patch = {
        deskUpdateCheckedAt: Date.now(),
        deskUpdateAvailable: available,
      };
      if (!available) patch.deskUpdateAppliedVersion = null;
      await runtime.storage.local.set(patch);
      const api = globalThis.AllDataRoLabels;
      if (available && runtime.action?.setBadgeText) {
        await runtime.action.setBadgeText({ text: "↑" });
        await runtime.action.setBadgeBackgroundColor?.({ color: "#1f4d2a" });
        await runtime.action.setTitle?.({
          title: `Black Forest Desk — update ${available.version} ready`,
        });
      } else if (api?.refreshUnlockBadge) {
        await api.refreshUnlockBadge();
      }
      if (available) return { state: "available", available };
      const announcedVersion = announced && announced.version ? String(announced.version) : "";
      if (announcedVersion && isNewer(announcedVersion, local)) {
        return { state: "publishing", available: null, version: announcedVersion };
      }
      return { state: "current", available: null };
    } catch {
      return { state: "unreachable", available: null };
    }
  }

  async function checkForUpdate(force) {
    return (await checkUpdateState(force)).available;
  }

  const RELEASE_XPI_BASE =
    "https://github.com/BlackForestPorsche/label-connect/releases/download/desk-extension";
  const UPDATES_JSON_URL = `${RELEASE_XPI_BASE}/updates.json`;
  const DESK_ADDON_ID = "black-forest-desk@blackforestautomotive.com";

  const RELEASE_API_URL =
    "https://api.github.com/repos/BlackForestPorsche/label-connect/releases/tags/desk-extension";
  const XPI_ASSET_RE = /^Black\.Forest\.Desk-(\d+(?:\.\d+)*)\.xpi$/;

  async function fetchFeedJson(url, label, errors) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) {
        errors.push(`${label} HTTP ${response.status}`);
        return null;
      }
      return await response.json();
    } catch (error) {
      errors.push(`${label} ${error?.name === "TypeError" ? "blocked" : error?.name || "failed"}`);
      return null;
    }
  }

  function bestUpdate(items) {
    let best = null;
    for (const item of items) {
      if (item?.version && (!best || isNewer(item.version, best.version))) best = item;
    }
    return best;
  }

  /**
   * Resolve the newest signed Desk build. updates.json is canonical, but its GitHub download URL
   * redirects to release-assets.githubusercontent.com, which sends no CORS header: Firefox blocks
   * it whenever that host permission was not granted to this install (MV3 host permissions are
   * user-grantable; a Hub-signed install can lack them). The GitHub API and raw.githubusercontent
   * answer with Access-Control-Allow-Origin: *, so they work with no host permission at all.
   */
  async function fetchSignedFeedUpdate() {
    const errors = [];
    const stamp = Date.now();

    const feed = await fetchFeedJson(`${UPDATES_JSON_URL}?t=${stamp}`, "updates.json", errors);
    const entry = bestUpdate(feed?.addons?.[DESK_ADDON_ID]?.updates || []);
    if (entry?.update_link) {
      return {
        version: String(entry.version),
        updateLink: String(entry.update_link),
        updateHash: entry.update_hash ? String(entry.update_hash) : null,
        source: "updates.json",
        errors,
      };
    }

    const release = await fetchFeedJson(RELEASE_API_URL, "GitHub API", errors);
    const assets = [];
    for (const asset of Array.isArray(release?.assets) ? release.assets : []) {
      const match = XPI_ASSET_RE.exec(String(asset?.name || ""));
      if (match && asset.browser_download_url) {
        assets.push({ version: match[1], url: String(asset.browser_download_url), digest: asset.digest });
      }
    }
    const asset = bestUpdate(assets);
    if (asset) {
      return {
        version: asset.version,
        updateLink: asset.url,
        updateHash: asset.digest ? String(asset.digest) : null,
        source: "github-api",
        errors,
      };
    }

    const remote = await fetchFeedJson(`${VERSION_URL}?t=${stamp}`, "version.json", errors);
    const remoteVersion = remote?.version ? String(remote.version) : "";
    if (remoteVersion) {
      return {
        version: remoteVersion,
        updateLink: `${RELEASE_XPI_BASE}/Black.Forest.Desk-${remoteVersion}.xpi`,
        updateHash: null,
        source: "version.json",
        errors,
      };
    }
    return { error: true, errors };
  }

  /**
   * Firefox fires onUpdateAvailable when it has a newer signed Desk (daily background check,
   * about:addons → Check for Updates, or the install prompt). Listening postpones the swap, so
   * reload right away to apply it. runtime.requestUpdateCheck is NOT implemented in Firefox
   * (Bugzilla 1740508 — the schema marks it unsupported), so it cannot be used to force a check.
   */
  let pendingUpdateDetails = null;
  if (runtime.runtime.onUpdateAvailable?.addListener) {
    try {
      runtime.runtime.onUpdateAvailable.addListener((details) => {
        pendingUpdateDetails = details || { version: "" };
        try {
          runtime.runtime.reload();
        } catch {
          // reload may throw if already shutting down
        }
      });
    } catch {
      // onUpdateAvailable unavailable
    }
  }

  async function markFirefoxApplying(version) {
    const local = localVersion();
    await runtime.storage.local.set({
      deskUpdateAppliedVersion: version,
      deskUpdateAvailable: {
        version,
        local,
        message: "Firefox is installing the update…",
        applied: true,
      },
    });
    if (runtime.action?.setBadgeText) {
      await runtime.action.setBadgeText({ text: "↻" });
      await runtime.action.setBadgeBackgroundColor?.({ color: "#1f4d2a" });
    }
    return {
      ok: true,
      mode: "firefox_update",
      version,
      applied: true,
      restartRequired: false,
      message: `Firefox is installing Desk ${version}. This window closes while Desk restarts.`,
    };
  }

  async function openSignedXpiPrompt(feed) {
    const url =
      String(feed?.updateLink || "").trim() ||
      `${RELEASE_XPI_BASE}/Black.Forest.Desk-${feed?.version}.xpi`;
    if (!runtime.tabs?.create) return false;
    try {
      await runtime.tabs.create({ url, active: true });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Apply a Hub/AMO-signed Desk upgrade through Firefox itself. Never stages a Desktop XPI and
   * never calls Labels: Firefox only upgrades a signed install from a signed XPI, and the
   * onUpdateAvailable listener above reloads the add-on the moment Firefox has the new version
   * (daily background check, about:addons → Check for Updates, or the install prompt below).
   */
  async function chromiumFeedVersion() {
    const feed = await fetchSignedFeedUpdate();
    return feed.error ? null : feed.version;
  }

  /**
   * The signed feed has nothing newer than this install. If version.json on main already names a
   * newer Desk, that build is merged but not signed/published yet (the release workflow lags the
   * merge by a few minutes): say so instead of claiming Desk is current.
   */
  async function notPublishedOrCurrent(local, signedVersion) {
    let announced = "";
    try {
      const response = await fetch(`${VERSION_URL}?t=${Date.now()}`, { cache: "no-store" });
      if (response.ok) announced = String((await response.json())?.version || "");
    } catch {
      // treat an unreachable version.json as "nothing announced"
    }
    if (announced && isNewer(announced, local)) {
      await runtime.storage.local.set({ deskUpdateAvailable: null, deskUpdateAppliedVersion: null });
      return {
        ok: false,
        error: "update_publishing",
        mode: "update_publishing",
        applied: false,
        version: announced,
        signedVersion,
        message: `Desk ${announced} is being published. This browser stays on ${local} until it is ready. Check again in a few minutes.`,
      };
    }
    await runtime.storage.local.set({ deskUpdateAvailable: null, deskUpdateAppliedVersion: null });
    return {
      ok: true,
      mode: "up_to_date",
      applied: false,
      version: local,
      message: `Desk ${local} is up to date.`,
    };
  }

  /**
   * Chrome/Edge have no signed self-update until a store listing exists: download the release zip
   * (Downloads folder), the user unzips over the Desk folder and presses Reload Desk.
   */
  async function applyChromiumUpdate() {
    const local = localVersion();
    const version = await chromiumFeedVersion();
    if (!version) {
      return {
        ok: false,
        error: "feed_unreachable",
        mode: "feed_unreachable",
        applied: false,
        message: "Couldn’t check for updates. Check the internet connection and try again.",
      };
    }
    if (!isNewer(version, local)) return notPublishedOrCurrent(local, version);
    const url = `${RELEASE_XPI_BASE}/${CHROMIUM_ZIP_NAME}`;
    const manual = (reason) => ({
      ok: false,
      error: "chromium_manual",
      mode: "chromium_manual",
      applied: false,
      version,
      url,
      message: `Desk ${version} is ready, but this browser could not download it. Download ${CHROMIUM_ZIP_NAME} from the Desk release page, unzip it over the Desk folder, then press Reload Desk.`,
    });
    if (!runtime.downloads?.download) return manual("downloads unavailable");
    try {
      await runtime.downloads.download({ url, filename: CHROMIUM_ZIP_NAME, conflictAction: "uniquify" });
    } catch {
      return manual("download blocked");
    }
    return {
      ok: true,
      mode: "chromium_zip",
      applied: false,
      version,
      url,
      message: `Desk ${version} is in your Downloads folder. Unzip it over the Desk folder, then press Reload Desk. This browser stays on ${local} until you do.`,
    };
  }

  async function applyDeskUpdate() {
    if (IS_CHROMIUM) return applyChromiumUpdate();
    const local = localVersion();
    const feed = await fetchSignedFeedUpdate();
    if (feed.error) {
      return {
        ok: false,
        error: "feed_unreachable",
        mode: "feed_unreachable",
        applied: false,
        detail: feed.errors,
        message: `Couldn’t check for updates (${feed.errors.join("; ") || "no response"}). Try again, or open Add-ons and themes (about:addons), click the gear, then Check for Updates.`,
      };
    }
    if (!isNewer(feed.version, local)) return notPublishedOrCurrent(local, feed.version);

    if (pendingUpdateDetails) {
      const ver = String(pendingUpdateDetails.version || feed.version);
      try {
        runtime.runtime.reload();
      } catch {
        // reload may throw if already shutting down
      }
      return markFirefoxApplying(ver);
    }

    const opened = await openSignedXpiPrompt(feed);
    if (opened) {
      return {
        ok: true,
        mode: "firefox_xpi_prompt",
        version: feed.version,
        source: feed.source,
        applied: false,
        awaitingFirefox: true,
        message: `Firefox is asking to install Desk ${feed.version}. Click Allow, then Add. Desk restarts by itself. This browser stays on ${local} until you do.`,
      };
    }
    return {
      ok: false,
      error: "firefox_check_needed",
      mode: "firefox_check_needed",
      version: feed.version,
      applied: false,
      message: `Desk ${feed.version} is ready. Firefox installs it by itself, usually within a day. To install it now, open Add-ons and themes (about:addons), click the gear, then Check for Updates.`,
    };
  }

  function tryAutoUnlock(reason, force) {
    const api = globalThis.AllDataRoLabels;
    if (!api?.tryAutoUnlock) return;
    void api.tryAutoUnlock({ force: Boolean(force), reason: reason || "" });
  }

  function isShopTabUrl(url) {
    return typeof url === "string" && SHOP_HOST_RE.test(url);
  }

  function roFieldsFrom(fields) {
    const src = fields && typeof fields === "object" ? fields : {};
    return {
      roNumber: String(src.roNumber || src.ro || "").trim(),
      lastName: String(src.lastName || src.customer || "").trim(),
      model: String(src.model || src.car || "").trim(),
      year: String(src.year || "").trim(),
    };
  }

  /** Fill the blanks in `fields` from an earlier read of the same order. */
  function fillRoFields(fields, earlier) {
    const out = { ...fields };
    for (const key of Object.keys(out)) out[key] = out[key] || earlier[key] || "";
    return out;
  }

  const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

  async function rememberRoFields(fields, sender) {
    const tabId = sender?.tab?.id;
    const next = roFieldsFrom(fields);
    // A read with neither number nor name does not say which order it is.
    if (tabId == null || (!next.roNumber && !next.lastName)) return;
    await roTabsReady;
    const earlier = roFieldsByTab.get(tabId);
    const sameOrder =
      earlier &&
      (next.roNumber && earlier.roNumber
        ? next.roNumber === earlier.roNumber
        : Boolean(next.lastName) && sameName(next.lastName, earlier.lastName));
    roFieldsByTab.delete(tabId);
    roFieldsByTab.set(tabId, sameOrder ? fillRoFields(next, earlier) : next);
    while (roFieldsByTab.size > RO_TABS_MAX) roFieldsByTab.delete(roFieldsByTab.keys().next().value);
    saveRoTabs();
  }

  /**
   * Fields for one captured PDF. Blanks come from the PDF's own tab, or from the tab that
   * opened it, and only when that is the same order. Otherwise they stay blank.
   */
  async function roFieldsForPdf(message, sender) {
    const own = roFieldsFrom(message?.fields);
    await roTabsReady;
    const earlier = roFieldsByTab.get(sender?.tab?.id) || roFieldsByTab.get(sender?.tab?.openerTabId);
    if (!earlier) return own;
    const sameOrder = own.roNumber
      ? own.roNumber === earlier.roNumber
      : !own.lastName || sameName(own.lastName, earlier.lastName);
    return sameOrder ? fillRoFields(own, earlier) : own;
  }

  function bytesToBase64(bytes) {
    const chunk = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function prunePdfCaptures() {
    const now = Date.now();
    for (const [id, entry] of pdfCaptures) {
      if (!entry || now - entry.at > PDF_CAPTURE_TTL_MS) pdfCaptures.delete(id);
    }
    while (pdfCaptures.size > 8) {
      const first = pdfCaptures.keys().next().value;
      pdfCaptures.delete(first);
    }
  }

  async function shopBaseUrl() {
    try {
      const stored = await runtime.storage.local.get(["shopBaseUrl"]);
      const value = stored && stored.shopBaseUrl;
      if (typeof value === "string" && /^https:\/\/shop\.blackforestautomotive\.com\/?$/i.test(value.trim())) {
        return value.trim().replace(/\/$/, "");
      }
    } catch {
      // ignore
    }
    return (globalThis.AllDataRoLabels && globalThis.AllDataRoLabels.DEFAULT_SHOP_BASE) || DEFAULT_SHOP;
  }

  async function resolveShopBearer() {
    const api = globalThis.AllDataRoLabels;
    if (api?.ensureWidgetToken) {
      try {
        const auth = await api.ensureWidgetToken();
        if (auth && auth.token) return auth.token;
      } catch {
        // fall through
      }
    }
    try {
      const stored = await runtime.storage.local.get(["shopWidgetToken", "shopWidgetTokenExpiresAt"]);
      const token = stored && stored.shopWidgetToken;
      const expiresAt = Number(stored && stored.shopWidgetTokenExpiresAt) || 0;
      if (typeof token === "string" && token.trim() && (!expiresAt || expiresAt > Date.now() + 30_000)) {
        return token.trim();
      }
    } catch {
      // ignore
    }
    return "";
  }

  /**
   * Immediately re-fetch WorkFile.ashx while AllData cookies are warm.
   * Do not rely on the ephemeral rnd minutes later.
   */
  async function captureRoPdf(message, sender) {
    prunePdfCaptures();
    const url = String(message?.url || "").trim();
    if (!url || !/WorkFile\.ashx/i.test(url) || !/[?&]name=[^&]*\.PDF/i.test(url)) {
      return { ok: false, error: "Not an AllData repair-order PDF." };
    }
    // Before the download: the tab may move to another order while the PDF loads.
    const fields = await roFieldsForPdf(message, sender);
    void rememberRoFields(message?.fields, sender);
    let response;
    try {
      response = await fetch(url, { method: "GET", credentials: "include", cache: "no-store" });
    } catch {
      return { ok: false, error: "Could not fetch the RO PDF (AllData session?)." };
    }
    if (!response.ok) {
      return { ok: false, error: `AllData PDF returned ${response.status}.` };
    }
    const type = String(response.headers.get("content-type") || "").toLowerCase();
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const isPdf =
      type.includes("pdf") ||
      (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
    if (!isPdf) {
      return { ok: false, error: "AllData response was not a PDF." };
    }
    const captureId = `pdf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    pdfCaptures.set(captureId, {
      at: Date.now(),
      url,
      bytes,
      fields,
      tabId: sender?.tab?.id,
    });
    return {
      ok: true,
      offer: true,
      captureId,
      roNumber: fields.roNumber,
      bytes: bytes.byteLength,
    };
  }

  async function sendRoPdfToTablet(captureId) {
    prunePdfCaptures();
    const entry = pdfCaptures.get(String(captureId || ""));
    if (!entry || !entry.bytes) {
      return { ok: false, error: "PDF expired — print the Repair Order again, then Send to tablet." };
    }
    const token = await resolveShopBearer();
    if (!token) {
      return { ok: false, error: "Desk is logged out of the shop. Unlock Tools or the shop site, then try again." };
    }
    const base = await shopBaseUrl();
    const body = {
      roNumber: entry.fields.roNumber || "",
      lastName: entry.fields.lastName || "",
      model: entry.fields.model || "",
      year: entry.fields.year || "",
      pdfBase64: bytesToBase64(entry.bytes),
      source: "desk",
    };
    let response;
    try {
      response = await fetch(`${base}/api/ro-sign/queue`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
    } catch {
      return { ok: false, error: "Could not reach the shop Sign queue." };
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const code = data && data.error;
      if (response.status === 401 || response.status === 403) {
        return { ok: false, error: "Shop sign-in expired. Unlock Tools or the shop site, then Send again." };
      }
      return { ok: false, error: code || `Shop returned ${response.status}.` };
    }
    pdfCaptures.delete(String(captureId));
    const ro = entry.fields.roNumber || "";
    return {
      ok: true,
      jobId: data?.job?.id || "",
      message: ro ? `Sent RO ${ro} to the Sign queue` : "Sent to the Sign queue",
      signPath: data?.job?.signPath || "/sign",
    };
  }

  runtime.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== "object") return false;
    if (message.type === "print-ro") {
      printRo(message.payload).then(sendResponse);
      return true;
    }
    if (message.type === "ro-pdf-seen") {
      captureRoPdf(message, sender).then(sendResponse);
      return true;
    }
    if (message.type === "ro-pdf-send") {
      sendRoPdfToTablet(message.captureId).then(sendResponse);
      return true;
    }
    if (message.type === "ro-pdf-dismiss") {
      pdfCaptures.delete(String(message.captureId || ""));
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === "dwight-nudge" || message.type === "dwight-create-ro") {
      void rememberRoFields(message.fields, sender);
      nudgeDwight(message).then(sendResponse);
      return true;
    }
    if (message.type === "follow-ro") {
      void rememberRoFields(message.fields, sender);
      // Fire-and-forget for the page; still answer so tests can await.
      nudgeFollow(message).then(sendResponse);
      return true;
    }
    if (message.type === "follow-test-ping") {
      nudgeFollow({ type: "follow-ro", ...FOLLOW_TEST_PING }).then((result) => {
        sendResponse({ ...result, sampleRo: FOLLOW_TEST_PING.ro });
      });
      return true;
    }
    if (message.type === "lot-last-names") {
      const api = globalThis.AllDataRoLabels;
      if (!api?.resolveLotLastNames) {
        sendResponse({ names: [], source: "error", message: "Desk is restarting. Press Refresh in a moment." });
        return false;
      }
      api.resolveLotLastNames().then(sendResponse);
      return true;
    }
    if (message.type === "widget-session") {
      const api = globalThis.AllDataRoLabels;
      if (!api?.createWidgetSession) {
        sendResponse({ error: "Lot helper missing." });
        return false;
      }
      api.createWidgetSession(message.payload || {}).then(sendResponse);
      return true;
    }
    if (message.type === "site-session-import") {
      const api = globalThis.AllDataRoLabels;
      if (!api?.importSiteGateSession) {
        sendResponse({ error: "Lot helper missing." });
        return false;
      }
      api.importSiteGateSession().then(sendResponse);
      return true;
    }
    if (message.type === "tools-session-import") {
      const api = globalThis.AllDataRoLabels;
      if (!api?.importToolsWidgetSession) {
        sendResponse({ error: "Lot helper missing." });
        return false;
      }
      api.importToolsWidgetSession().then(sendResponse);
      return true;
    }
    if (message.type === "shop-site-session") {
      const api = globalThis.AllDataRoLabels;
      if (!api?.storeWidgetToken) {
        sendResponse({ error: "Lot helper missing." });
        return false;
      }
      const payload = message.payload || {};
      // Website unlock JSON → Desk storage + POST :8788 (Tools unlock).
      api
        .storeWidgetToken({
          token: payload.token,
          expiresAt: payload.expiresAt,
          person: payload.person,
          source: payload.source || "shop-site",
          publishToTools: true,
          requestedAt: payload.requestedAt,
        })
        .then(sendResponse);
      return true;
    }
    if (message.type === "tools-to-site-unlock") {
      const api = globalThis.AllDataRoLabels;
      if (!api?.syncToolsSessionToSite) {
        sendResponse({ error: "Lot helper missing." });
        return false;
      }
      // Tools unlock → shop handoff when the page says it is signed out.
      // A page that just signed in must not have its cookie cleared.
      const senderTab = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
      api
        .syncToolsSessionToSite({
          reloadUnlockTabs: true,
          forceExchange: Boolean(message.forceExchange),
          pageSignedIn: typeof message.pageSignedIn === "boolean" ? message.pageSignedIn : undefined,
          pagePerson: typeof message.pagePerson === "string" ? message.pagePerson : "",
          handoffNavigate: message.handoffNavigate !== false,
          tabId: message.tabId != null ? message.tabId : senderTab,
          shopLoad: message.shopLoad === true,
        })
        .then(sendResponse);
      return true;
    }
    if (message.type === "site-lock") {
      const api = globalThis.AllDataRoLabels;
      if (!api?.syncSiteLockToTools) {
        sendResponse({ error: "Lot helper missing." });
        return false;
      }
      // Website lock → clear Firefox gate + DELETE + POST /v1/lock (remint-safe).
      // Someone pressed Lock: that wins even right after an unlock.
      api
        .syncSiteLockToTools({ reloadShopTabs: false, force: message.explicit === true })
        .then(sendResponse);
      return true;
    }
    if (message.type === "site-unlock-page") {
      // Delivery fallback when lockShop hook missed: /unlock page + Tools still open.
      const api = globalThis.AllDataRoLabels;
      if (!api?.handleSiteUnlockPage) {
        sendResponse({ ok: false, error: "Lot helper missing." });
        return false;
      }
      api.handleSiteUnlockPage().then(sendResponse);
      return true;
    }
    if (message.type === "desk-status") {
      const api = globalThis.AllDataRoLabels;
      if (!api?.readToolsStatus) {
        sendResponse({ ok: false });
        return false;
      }
      api.readToolsStatus().then(
        (tools) => sendResponse({ ok: true, tools }),
        () => sendResponse({ ok: false }),
      );
      return true;
    }
    if (message.type === "check-update") {
      checkUpdateState(Boolean(message.force)).then(sendResponse);
      return true;
    }
    if (message.type === "reload-extension") {
      sendResponse({ ok: true });
      setTimeout(() => {
        try {
          runtime.runtime.reload();
        } catch {
          // reload may throw if already shutting down
        }
      }, 150);
      return false;
    }
    if (message.type === "apply-update") {
      applyDeskUpdate().then(sendResponse);
      return true;
    }
    if (message.type === "site-person-settings") {
      const api = globalThis.AllDataRoLabels;
      if (!api?.publishPersonSettingsToTools) {
        sendResponse({ ok: false, error: "Lot helper missing." });
        return false;
      }
      const payload =
        message.payload ||
        (message.person || message.settings
          ? { person: message.person, settings: message.settings }
          : {});
      api.publishPersonSettingsToTools(payload).then(sendResponse);
      return true;
    }
    if (message.type === "auto-unlock") {
      const api = globalThis.AllDataRoLabels;
      if (!api?.tryAutoUnlock) {
        sendResponse({ error: "Lot helper missing." });
        return false;
      }
      api.tryAutoUnlock({ force: Boolean(message.force), reason: message.reason || "message" }).then(sendResponse);
      return true;
    }
    return false;
  });

  function refreshToolbarState() {
    void globalThis.AllDataRoLabels?.refreshUnlockBadge?.();
  }

  refreshToolbarState();
  if (runtime.storage?.onChanged?.addListener) {
    try {
      runtime.storage.onChanged.addListener((changes, area) => {
        if (area && area !== "local") return;
        if (changes.shopWidgetToken || changes.shopWidgetTokenExpiresAt) refreshToolbarState();
      });
    } catch {
      // storage.onChanged unavailable
    }
  }

  void checkForUpdate(false);
  tryAutoUnlock("startup", true);
  try {
    globalThis.AllDataRoLabels?.startBridgeSyncPoll?.() ||
      globalThis.AllDataRoLabels?.startToolsBridgeWatch?.();
    // person-settings folded into 400ms bridge poll tick
  } catch {
    // bridge watch optional until lot-names loads
  }

  if (runtime.alarms?.create) {
    try {
      runtime.alarms.create("desk-update-check", { periodInMinutes: 360 });
      runtime.alarms.create("desk-icon-refresh", { periodInMinutes: 1 });
      runtime.alarms.create(AUTO_UNLOCK_ALARM, { periodInMinutes: AUTO_UNLOCK_PERIOD_MIN });
      // MV3 service workers stop when idle; a 30s alarm respawns the worker so the 400ms bridge poll resumes.
      if (IS_CHROMIUM) runtime.alarms.create(BRIDGE_WAKE_ALARM, { periodInMinutes: 0.5 });
      runtime.alarms.onAlarm.addListener((alarm) => {
        if (alarm?.name === "desk-update-check") void checkForUpdate(false);
        if (alarm?.name === "desk-icon-refresh") refreshToolbarState();
        if (alarm?.name === AUTO_UNLOCK_ALARM) tryAutoUnlock("alarm", false);
        if (alarm?.name === BRIDGE_WAKE_ALARM) {
          globalThis.AllDataRoLabels?.startBridgeSyncPoll?.();
        }
      });
    } catch {
    }
  }

  if (runtime.idle?.onStateChanged?.addListener) {
    try {
      runtime.idle.onStateChanged.addListener((state) => {
        if (state === "active") tryAutoUnlock("idle-active", false);
      });
    } catch {
    }
  }

  if (runtime.tabs?.onRemoved?.addListener) {
    try {
      runtime.tabs.onRemoved.addListener((tabId) => {
        if (roFieldsByTab.delete(tabId)) saveRoTabs();
      });
    } catch {
    }
  }

  if (runtime.tabs?.onUpdated?.addListener) {
    try {
      runtime.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
        if (changeInfo.status !== "complete") return;
        const url = tab?.url || changeInfo.url || "";
        if (!isShopTabUrl(url)) return;
        tryAutoUnlock("shop-tab-complete", false);
      });
    } catch {
    }
  }

  // Website lock that only clears bf_shop_gate (no lockShop body) still must lock Tools.
  // Debounce remove→set during exchange so we do not false-lock.
  if (runtime.cookies?.onChanged?.addListener) {
    let gateRemovalTimer = null;
    const GATE_REMOVAL_MS = 700;
    try {
      runtime.cookies.onChanged.addListener((changeInfo) => {
        const cookie = changeInfo?.cookie;
        if (!cookie || cookie.name !== "bf_shop_gate") return;
        if (!/blackforestautomotive\.com$/i.test(String(cookie.domain || ""))) return;
        // The shop site only uses the first-party gate. A partitioned copy going away is
        // Desk cleaning up after an older version, never the site's Lock.
        if (changeInfo.removed && cookie.partitionKey && cookie.partitionKey.topLevelSite) return;
        if (!changeInfo.removed) {
          globalThis.AllDataRoLabels?.noteGateCookieAdded?.();
          if (gateRemovalTimer) {
            clearTimeout(gateRemovalTimer);
            gateRemovalTimer = null;
          }
          return;
        }
        if (gateRemovalTimer) clearTimeout(gateRemovalTimer);
        const removalInfo = { cause: changeInfo.cause, expirationDate: cookie.expirationDate };
        globalThis.AllDataRoLabels?.noteGateCookieRemoved?.(removalInfo);
        gateRemovalTimer = setTimeout(() => {
          gateRemovalTimer = null;
          const api = globalThis.AllDataRoLabels;
          if (!api?.handleGateCookieRemoved) return;
          void api.handleGateCookieRemoved(removalInfo);
        }, GATE_REMOVAL_MS);
      });
    } catch {
      // cookies.onChanged unavailable
    }
  }
})();
