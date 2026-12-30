import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ORIGIN = "https://shop.blackforestautomotive.com";
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** Runs the real content-shop.js on a fake shop page. */
function loadShop({ path = "/lot", server = () => ({ ok: true }) } = {}) {
  const clock = { now: 1_000_000 };
  const messages = [];
  const location = { origin: ORIGIN, pathname: path, assign() {}, replace() {} };
  const history = {
    pushState(_state, _title, url) {
      location.pathname = url;
    },
    replaceState() {},
  };
  class XHR {
    open() {}
    send() {}
    addEventListener() {}
  }
  const window = {
    fetch: async (url, init = {}) => {
      const body = JSON.stringify(await server(String(url), init));
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => JSON.parse(body),
        text: async () => body,
        clone() {
          return this;
        },
      };
    },
    addEventListener() {},
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
  };
  const store = { getItem: () => null, setItem() {}, removeItem() {} };
  const sandbox = {
    window,
    location,
    history,
    XMLHttpRequest: XHR,
    sessionStorage: { ...store },
    localStorage: { ...store },
    document: { readyState: "complete", querySelector: () => null, addEventListener() {} },
    URL,
    Date: Object.assign(function () {}, { now: () => clock.now }),
    chrome: {
      runtime: {
        sendMessage: async (message) => {
          messages.push(message);
          return {};
        },
        onMessage: { addListener() {} },
      },
    },
  };
  sandbox.globalThis = sandbox;
  runInContext(readFileSync(join(root, "extension/shared/content-shop.js"), "utf8"), createContext(sandbox));
  return {
    clock,
    messages,
    post: (url) => window.fetch(`${ORIGIN}${url}`, { method: "POST", body: "{}" }),
    goto: (url) => sandbox.history.pushState(null, "", url),
    locks: () => messages.filter((m) => m.type === "site-lock").map((m) => m.explicit),
  };
}

test("a Lock request is reported as clicked, a move to /unlock as inferred", async () => {
  const clicked = loadShop();
  await clicked.post("/_serverFn/lockShop");
  await settle();
  assert.deepEqual(clicked.locks(), [true], "one report per Lock");

  const inferred = loadShop();
  await inferred.post("/_serverFn/abc123");
  inferred.goto("/unlock");
  await settle();
  assert.deepEqual(inferred.locks(), [false]);
});

test("a page session carries the time it was asked for", async () => {
  let shop;
  const server = (url) => {
    if (!url.endsWith("/from-gate")) return { ok: true };
    shop.clock.now += 3_000; // a slow answer
    return { token: "t", expiresAt: "2027-01-01T00:00:00.000Z", person: "logan" };
  };
  shop = loadShop({ server: (url) => (shop ? server(url) : new Promise((r) => setImmediate(() => r(server(url))))) });
  await settle();
  const session = shop.messages.find((m) => m.type === "shop-site-session");
  assert.equal(session.payload.token, "t");
  assert.equal(session.payload.requestedAt, 1_000_000);
});

test("a clicked Lock is not swallowed by an inferred report just before it", async () => {
  const shop = loadShop();
  await shop.post("/_serverFn/abc123");
  shop.goto("/unlock");
  shop.clock.now += 100;
  await shop.post("/_serverFn/lockShop");
  shop.clock.now += 100;
  await shop.post("/_serverFn/lockShop");
  await settle();
  assert.deepEqual(shop.locks(), [false, true]);
});
