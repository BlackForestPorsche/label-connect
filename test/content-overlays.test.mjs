import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseHTML } from "linkedom";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Runs one real content script on a linkedom page and keeps hold of its closed shadow roots. */
function loadPage({ file, html = "", url, answer, api = {} }) {
  const { document, window } = parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`);
  const shadows = [];
  const createElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    const el = createElement(tag);
    const attach = el.attachShadow?.bind(el);
    if (attach) {
      el.attachShadow = (init) => {
        const shadow = attach(init);
        shadows.push({ host: el, mode: init.mode, root: shadow });
        return shadow;
      };
    }
    return el;
  };
  const messages = [];
  const storageListeners = [];
  const clock = { now: 1_000_000 };
  const timers = [];
  const sandbox = {
    document,
    location: new URL(url),
    URL,
    CSS: { escape: String },
    HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    Event: window.Event,
    Date: Object.assign(function () {}, { now: () => clock.now }),
    performance: { getEntriesByType: () => [] },
    MutationObserver: class {
      observe() {}
    },
    setInterval: () => 0,
    setTimeout: (fn, ms = 0) => timers.push({ at: clock.now + ms, fn }),
    clearTimeout: (id) => {
      if (id && timers[id - 1]) timers[id - 1].fn = () => {};
    },
    chrome: {
      runtime: {
        sendMessage: async (message) => {
          messages.push(message);
          return answer(message);
        },
      },
      storage: {
        local: { remove: async () => {} },
        onChanged: { addListener: (fn) => storageListeners.push(fn) },
      },
    },
    AllDataRoLabels: api,
  };
  sandbox.globalThis = sandbox;
  runInContext(readFileSync(join(root, "extension/shared", file), "utf8"), createContext(sandbox), { filename: file });

  /** A person's click or pick, or (trusted: false) one a page script made. */
  const fire = async (el, type, { trusted = true } = {}) => {
    const event = new window.Event(type, { bubbles: true });
    Object.defineProperty(event, "isTrusted", { value: trusted });
    el.dispatchEvent(event);
    await flush();
  };
  const advance = async (ms) => {
    clock.now += ms;
    for (const timer of timers) {
      if (timer.at > clock.now) continue;
      const { fn } = timer;
      timer.at = Infinity;
      fn();
    }
    await flush();
  };
  const storageChange = async (changes) => {
    for (const fn of storageListeners) fn(changes, "local");
    await flush();
  };
  return { document, shadows, messages, fire, advance, storageChange };
}

const PDF_URL = "https://manageonline.alldata.com/Alldata/WorkFile.ashx?name=PTEMP.PDF&rnd=abc";

async function pdfOffer() {
  const page = loadPage({
    file: "content-ro-pdf.js",
    url: PDF_URL,
    answer: (message) =>
      message.type === "ro-pdf-seen" ? { ok: true, offer: true, captureId: "pdf-1", roNumber: "J1001" } : { ok: true },
  });
  await flush();
  const [offer] = page.shadows;
  const [send, dismiss] = offer.root.querySelectorAll("button");
  return { ...page, offer, send, dismiss, types: () => page.messages.map((m) => m.type) };
}

test("the Send to tablet offer sits in a closed shadow root the page cannot reach", async () => {
  const { document, offer } = await pdfOffer();
  assert.equal(offer.mode, "closed");
  const host = document.getElementById("bf-desk-send-to-tablet");
  assert.ok(host);
  assert.equal(host.shadowRoot, null);
  assert.equal(document.querySelectorAll("button").length, 0);
});

test("Send to tablet and Not now ignore scripted clicks and work for a person", async () => {
  const first = await pdfOffer();
  await first.fire(first.send, "click", { trusted: false });
  await first.fire(first.dismiss, "click", { trusted: false });
  assert.deepEqual(first.types(), ["ro-pdf-seen"]);
  await first.fire(first.send, "click");
  assert.deepEqual(first.types(), ["ro-pdf-seen", "ro-pdf-send"]);
  assert.equal(first.messages[1].captureId, "pdf-1");

  const second = await pdfOffer();
  await second.fire(second.dismiss, "click");
  assert.deepEqual(second.types(), ["ro-pdf-seen", "ro-pdf-dismiss"]);
  assert.equal(second.document.getElementById("bf-desk-send-to-tablet"), null);
});

const NAMES = ["Baker", "Chen", "Whatcott"];

async function ssfPicker(answer = () => ({ names: NAMES, source: "lot" })) {
  const page = loadPage({
    file: "content-ssf.js",
    url: "https://www.ssfautoparts.com/checkout",
    html: `<div class="form-group"><label for="po">Order reference</label><input id="po" name="orderReference"></div>`,
    answer,
  });
  await flush();
  const { root: shadow, mode } = page.shadows[0];
  const select = shadow.querySelector("select");
  return {
    ...page,
    mode,
    select,
    refresh: shadow.querySelector("button"),
    po: page.document.getElementById("po"),
    names: () => [...select.querySelectorAll("option")].map((o) => o.value).filter(Boolean),
    hint: () => shadow.querySelector("div").lastElementChild.textContent,
    loads: () => page.messages.filter((m) => m.type === "lot-last-names").length,
  };
}

test("the SSF page cannot read the On the Lot names; the picker still shows them", async () => {
  const { document, mode, names, hint } = await ssfPicker();
  assert.deepEqual(names(), NAMES);
  assert.equal(hint(), "3 last names from On the Lot");
  assert.equal(mode, "closed");
  assert.equal(document.getElementById("bf-ssf-lot-names").shadowRoot, null);
  assert.equal(document.querySelectorAll("option, select").length, 0);
  for (const name of NAMES) assert.equal(document.documentElement.outerHTML.includes(name), false, name);
});

test("only a person's pick fills the order reference, and only with that name", async () => {
  const { select, refresh, po, fire, loads } = await ssfPicker();
  // linkedom has no settable select.value.
  Object.defineProperty(select, "value", { value: "Chen", configurable: true });
  await fire(select, "change", { trusted: false });
  assert.equal(po.value || "", "");
  await fire(select, "change");
  assert.equal(po.value, "Chen");

  await fire(refresh, "click", { trusted: false });
  assert.equal(loads(), 1);
  await fire(refresh, "click");
  assert.equal(loads(), 2);
});

test("a lock empties an open SSF picker at once, and the next sign-in fills it again", async () => {
  const { select, names, hint, loads, storageChange, advance } = await ssfPicker();
  assert.deepEqual(names(), NAMES);
  await storageChange({ shopWidgetToken: { oldValue: "t", newValue: "" } });
  assert.deepEqual(names(), []);
  assert.equal(select.disabled, true);
  assert.match(hint(), /^Desk is logged out\./);
  assert.equal(loads(), 1);

  await storageChange({ shopWidgetToken: { oldValue: "", newValue: "t2" } });
  assert.deepEqual(names(), NAMES);

  // Locked and unlocked again within seconds: the names still come back by themselves.
  await storageChange({ shopWidgetToken: { oldValue: "t2", newValue: "" } });
  await storageChange({ shopWidgetToken: { oldValue: "", newValue: "t3" } });
  assert.deepEqual(names(), []);
  await advance(5_000);
  assert.deepEqual(names(), NAMES);
});

test("names that arrive after a lock are not shown; the reason for a rejected sign-in is", async () => {
  let reply;
  const slow = () => new Promise((resolve) => (reply = resolve));
  const { names, hint, storageChange } = await ssfPicker(slow);
  const locked = { shopWidgetToken: { oldValue: "t", newValue: "" } };
  await storageChange(locked);
  reply({ names: NAMES, source: "lot" });
  await flush();
  assert.deepEqual(names(), []);
  assert.match(hint(), /^Desk is logged out\./);

  const rejected = await ssfPicker(slow);
  await rejected.storageChange(locked);
  reply({ needsAuth: true, names: [], message: "Set a new PIN on the shop site first, then sign in here." });
  await flush();
  assert.match(rejected.hint(), /^Set a new PIN/);
});
