import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PDF = "https://manageonline.alldata.com/Alldata/WorkFile.ashx?name=PTEMP.PDF&rnd=";

/** Runs the real background.js; `session` outlives a restart of the background page. */
function loadBackground(session = {}) {
  const listeners = [];
  const removed = [];
  const queued = [];
  let pdfGate = null;
  const noop = { addListener() {} };
  const area = (store) => ({
    get: async (keys) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])),
    set: async (patch) => void Object.assign(store, JSON.parse(JSON.stringify(patch))),
    remove: async (keys) => keys.forEach((k) => delete store[k]),
  });
  const browser = {
    runtime: {
      getManifest: () => ({ version: "0.1.64" }),
      getBrowserInfo: async () => ({}),
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
    storage: { local: area({}), session: area(session), onChanged: noop },
    tabs: { onUpdated: noop, onRemoved: { addListener: (fn) => removed.push(fn) } },
  };
  const sandbox = {
    browser,
    console,
    setTimeout,
    clearTimeout,
    btoa,
    AllDataRoLabels: { ensureWidgetToken: async () => ({ token: "t" }) },
    fetch: async (url, init) => {
      if (String(url).includes("WorkFile.ashx")) {
        if (pdfGate) await pdfGate;
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/pdf" },
          arrayBuffer: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer,
        };
      }
      if (String(url).endsWith("/api/ro-sign/queue")) {
        queued.push(JSON.parse(init.body));
        return { ok: true, status: 200, json: async () => ({ job: { id: "1" } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
  sandbox.globalThis = sandbox;
  runInContext(readFileSync(join(root, "extension/shared/background.js"), "utf8"), createContext(sandbox));
  const send = (message, tab) =>
    new Promise((resolve) => {
      for (const fn of listeners) if (fn(message, tab ? { tab } : {}, resolve) === true) return;
    });
  return {
    see: (tab, fields) => send({ type: "follow-ro", event: "open", fields }, tab),
    print: (tab, fields = {}, rnd = "a") => send({ type: "ro-pdf-seen", url: PDF + rnd, fields }, tab),
    /** The label fields that reach the Sign queue for a capture. */
    async queue(capture) {
      await send({ type: "ro-pdf-send", captureId: capture.captureId });
      const { roNumber, lastName, model, year } = queued.at(-1);
      return { roNumber, lastName, model, year };
    },
    holdPdf(gate) {
      pdfGate = gate;
    },
    closeTab: (id) => removed.forEach((fn) => fn(id)),
  };
}

const SMITH = { ro: "J1001", customer: "Smith", car: "Boxster", year: "2018" };
const JONES = { ro: "J1002", customer: "Jones", car: "Cayenne", year: "2020" };
const asQueued = (f) => ({ roNumber: f.ro, lastName: f.customer, model: f.car, year: f.year });
const BLANK = { roNumber: "", lastName: "", model: "", year: "" };

test("a PDF takes its labels from its own tab, not from the last order seen anywhere", async () => {
  const bg = loadBackground();
  await bg.see({ id: 1 }, SMITH);
  await bg.see({ id: 2 }, JONES);
  assert.deepEqual(await bg.queue(await bg.print({ id: 1 })), asQueued(SMITH));
});

test("moving to the next order while the PDF downloads does not relabel it", async () => {
  const bg = loadBackground();
  await bg.see({ id: 1 }, SMITH);
  let release;
  bg.holdPdf(new Promise((resolve) => (release = resolve)));
  const pending = bg.print({ id: 1 });
  await bg.see({ id: 1 }, JONES);
  release();
  assert.deepEqual(await bg.queue(await pending), asQueued(SMITH));
});

test("a PDF viewer tab uses the tab that opened it, also after the background page slept", async () => {
  const session = {};
  await loadBackground(session).see({ id: 1 }, SMITH);
  const bg = loadBackground(session);
  assert.deepEqual(await bg.queue(await bg.print({ id: 9, openerTabId: 1 })), asQueued(SMITH));
});

test("fields from two orders are never combined; blanks stay blank", async () => {
  const bg = loadBackground();
  await bg.see({ id: 1 }, SMITH);
  assert.deepEqual(await bg.queue(await bg.print({ id: 1 }, { roNumber: "J1002" })), { ...BLANK, roNumber: "J1002" });
  await bg.see({ id: 1 }, SMITH);
  assert.deepEqual(await bg.queue(await bg.print({ id: 1 }, { lastName: "Jones" })), { ...BLANK, lastName: "Jones" });
  await bg.see({ id: 1 }, SMITH);
  assert.deepEqual(await bg.queue(await bg.print({ id: 1 }, { roNumber: "J1001" })), asQueued(SMITH));

  await bg.see({ id: 3 }, SMITH);
  await bg.see({ id: 3 }, { ro: "J1002", customer: "Jones" });
  assert.deepEqual(await bg.queue(await bg.print({ id: 3 })), { ...BLANK, roNumber: "J1002", lastName: "Jones" });
});

test("a tab with nothing known, or a closed tab, gives blank labels", async () => {
  const bg = loadBackground();
  await bg.see({ id: 1 }, SMITH);
  assert.deepEqual(await bg.queue(await bg.print({ id: 7 })), BLANK);
  bg.closeTab(1);
  assert.deepEqual(await bg.queue(await bg.print({ id: 1 })), BLANK);
});
