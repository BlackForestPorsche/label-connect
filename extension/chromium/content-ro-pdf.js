/* global chrome, browser, AllDataRoLabels */
/**
 * AllData Print Repair Order → detect WorkFile.ashx PTEMP.PDF and offer Send to tablet.
 * Capture happens in the background immediately; Labels Create R/O path is untouched.
 */
(function () {
  const runtime = typeof browser !== "undefined" ? browser : chrome;
  const api = globalThis.AllDataRoLabels || {};
  const SEEN = new Set();
  const OFFERED = new Set();
  let offerEl = null;

  function isWorkFilePdf(url) {
    try {
      const u = new URL(url, location.href);
      if (!/\/WorkFile\.ashx$/i.test(u.pathname) && !/WorkFile\.ashx$/i.test(u.pathname)) return false;
      const name = String(u.searchParams.get("name") || "").toUpperCase();
      return name.endsWith(".PDF");
    } catch {
      return false;
    }
  }

  function toast(message, kind) {
    if (typeof api.showToast === "function") api.showToast(message, kind);
  }

  function scrapeFields() {
    if (typeof api.scrapeWorkScreen === "function") {
      try {
        return api.scrapeWorkScreen() || {};
      } catch {
        return {};
      }
    }
    return {};
  }

  function notePdf(url) {
    if (!url || !isWorkFilePdf(url) || SEEN.has(url)) return;
    SEEN.add(url);
    if (SEEN.size > 40) {
      const first = SEEN.values().next().value;
      SEEN.delete(first);
    }
    const fields = scrapeFields();
    try {
      const pending = runtime.runtime.sendMessage({
        type: "ro-pdf-seen",
        url,
        fields: {
          roNumber: String(fields.roNumber || fields.ro || "").trim(),
          lastName: String(fields.lastName || fields.customer || "").trim(),
          model: String(fields.model || fields.car || "").trim(),
          year: String(fields.year || "").trim(),
        },
      });
      if (pending && typeof pending.then === "function") {
        void pending.then((res) => {
          if (res && res.offer) showSendOffer(res);
        }).catch(() => {});
      }
    } catch {
      // never block AllData
    }
  }

  function removeOffer() {
    if (offerEl && offerEl.parentNode) offerEl.parentNode.removeChild(offerEl);
    offerEl = null;
  }

  function showSendOffer(info) {
    const captureId = String(info.captureId || "");
    if (!captureId || OFFERED.has(captureId)) return;
    OFFERED.add(captureId);
    removeOffer();

    // Closed shadow root: AllData page scripts cannot find or press these buttons.
    const host = document.createElement("div");
    host.id = "bf-desk-send-to-tablet";
    const el = document.createElement("div");
    el.setAttribute("role", "dialog");
    Object.assign(el.style, {
      position: "fixed",
      zIndex: "2147483647",
      right: "16px",
      bottom: "16px",
      maxWidth: "340px",
      padding: "14px 16px",
      borderRadius: "10px",
      font: "600 13px/1.35 system-ui, sans-serif",
      color: "#f4f1ea",
      background: "#1f3d2a",
      boxShadow: "0 10px 28px rgba(0,0,0,.4)",
      display: "flex",
      flexDirection: "column",
      gap: "10px",
    });

    const ro = String(info.roNumber || "").trim();
    const title = document.createElement("div");
    title.textContent = ro ? `Repair order ${ro} ready` : "Repair order PDF ready";
    el.appendChild(title);

    const hint = document.createElement("div");
    hint.style.fontWeight = "500";
    hint.style.opacity = "0.9";
    hint.textContent = "Send to tablet for customer signature — no Save/upload.";
    el.appendChild(hint);

    const row = document.createElement("div");
    Object.assign(row.style, { display: "flex", gap: "8px", flexWrap: "wrap" });

    const send = document.createElement("button");
    send.type = "button";
    send.textContent = "Send to tablet";
    Object.assign(send.style, {
      cursor: "pointer",
      border: "0",
      borderRadius: "8px",
      padding: "8px 12px",
      font: "700 13px/1 system-ui, sans-serif",
      background: "#f4f1ea",
      color: "#1f3d2a",
    });

    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "Not now";
    Object.assign(dismiss.style, {
      cursor: "pointer",
      border: "1px solid rgba(244,241,234,.35)",
      borderRadius: "8px",
      padding: "8px 12px",
      font: "600 13px/1 system-ui, sans-serif",
      background: "transparent",
      color: "#f4f1ea",
    });

    send.addEventListener("click", (event) => {
      if (event.isTrusted !== true) return;
      send.disabled = true;
      send.textContent = "Sending…";
      runtime.runtime
        .sendMessage({ type: "ro-pdf-send", captureId })
        .then((res) => {
          removeOffer();
          if (res && res.ok) {
            toast(res.message || "Sent to tablet Sign queue", "ok");
          } else {
            toast((res && res.error) || "Could not send to tablet", "error");
          }
        })
        .catch(() => {
          send.disabled = false;
          send.textContent = "Send to tablet";
          toast("Could not send to tablet", "error");
        });
    });
    dismiss.addEventListener("click", (event) => {
      if (event.isTrusted !== true) return;
      removeOffer();
      try {
        void runtime.runtime.sendMessage({ type: "ro-pdf-dismiss", captureId });
      } catch {
        // ignore
      }
    });

    row.appendChild(send);
    row.appendChild(dismiss);
    el.appendChild(row);
    host.attachShadow({ mode: "closed" }).appendChild(el);
    document.documentElement.appendChild(host);
    offerEl = host;
  }

  function scanResources() {
    try {
      const entries = performance.getEntriesByType("resource") || [];
      for (const entry of entries) {
        if (entry && entry.name) notePdf(entry.name);
      }
    } catch {
      // ignore
    }
    if (isWorkFilePdf(location.href)) notePdf(location.href);
  }

  try {
    const obs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry && entry.name) notePdf(entry.name);
      }
    });
    obs.observe({ type: "resource", buffered: true });
  } catch {
    // older browsers
  }

  scanResources();
  setInterval(scanResources, 1500);

  // Chrome PDF viewer: tab URL is often the ashx itself.
  try {
    let lastHref = location.href;
    setInterval(() => {
      if (location.href !== lastHref) {
        lastHref = location.href;
        scanResources();
      }
    }, 800);
  } catch {
    // ignore
  }
})();
