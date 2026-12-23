import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const lotNamesSrc = fs.readFileSync(path.join(root, "extension/shared/lot-names.js"), "utf8");
const SECRET = "0123456789abcdef".repeat(4);
const SESSION_URL = "http://127.0.0.1:8788/v1/widget-session";
const hash = (text) => crypto.createHash("sha256").update(text).digest("hex");
const hmac = (secret, ...lines) => crypto.createHmac("sha256", secret).update(lines.join("\n")).digest("hex");

/** Tools on port 8788, or another program there. */
function fakeTools({ secret = SECRET, old = false, address = "127.0.0.1:8788" } = {}) {
  const tools = { secret, old, instance: "1".repeat(32), calls: [], reply: { ok: true }, signReplies: true };
  tools.fetch = async (href, init = {}) => {
    const url = new URL(href);
    const headers = new Headers(init.headers);
    const call = { method: init.method || "GET", path: url.pathname, body: init.body || "", headers };
    tools.calls.push(call);
    if (url.pathname === "/v1/hello") {
      if (tools.old) return new Response("{}", { status: 404 });
      const nonce = url.searchParams.get("nonce");
      const proof = hmac(tools.secret, "bf-bridge-1", "hello", address, nonce, tools.instance);
      return Response.json({ ok: true, v: 1, instance: tools.instance, proof });
    }
    const text = JSON.stringify(tools.reply);
    if (tools.old) return new Response(text);
    const [version, instance, time, nonce, mac] = String(headers.get("x-blackforest-bridge-auth")).split(" ");
    const lines = ["bf-bridge-1", "request", address, instance, time, nonce, call.method, url.pathname + url.search, hash(call.body)];
    if (version !== "v1" || instance !== tools.instance || mac !== hmac(tools.secret, ...lines)) {
      return new Response("{}", { status: 401 });
    }
    const proof = tools.signReplies ? hmac(tools.secret, "bf-bridge-1", "reply", address, instance, nonce, "200", hash(text)) : "x";
    return new Response(text, { headers: { "x-blackforest-bridge-proof": proof } });
  };
  tools.paths = () => tools.calls.splice(0).map((call) => call.path);
  return tools;
}

function loadDesk(tools, { secret = SECRET, stored } = {}) {
  const store = stored ? { deskBridgeSecret: stored } : {};
  const desk = { nativeAsks: 0, clock: Date.now() };
  const browser = {
    runtime: {
      sendNativeMessage: async () => {
        desk.nativeAsks += 1;
        return secret ? { ok: true, secret } : { ok: false };
      },
    },
    storage: {
      local: {
        get: async (keys) => Object.fromEntries([keys].flat().filter((key) => key in store).map((key) => [key, store[key]])),
        set: async (patch) => Object.assign(store, patch),
      },
    },
  };
  class Clock extends Date {
    static now() {
      return desk.clock;
    }
  }
  const sandbox = { browser, console, URL, TextEncoder, crypto: crypto.webcrypto, setTimeout, clearTimeout, Date: Clock };
  sandbox.fetch = tools.fetch;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(lotNamesSrc, sandbox);
  desk.api = sandbox.AllDataRoLabels;
  return desk;
}

const publish = { method: "POST", body: '{"token":"tok"}' };

test("Desk checks Tools first and never sends the secret", async () => {
  const tools = fakeTools();
  const { api } = loadDesk(tools);
  const response = await api.fetchToolsBridge(SESSION_URL);
  assert.equal((await response.json()).ok, true);
  await api.fetchToolsBridge("http://localhost:8788/health");
  await api.fetchToolsBridge(SESSION_URL, publish);
  for (const call of tools.calls) {
    assert.equal(JSON.stringify([...call.headers]).includes(SECRET), false);
  }
  assert.deepEqual(tools.paths(), [
    "/v1/hello",
    "/v1/widget-session",
    "/health",
    "/v1/hello",
    "/v1/widget-session",
  ]);

  tools.instance = "2".repeat(32);
  await api.fetchToolsBridge(SESSION_URL);
  assert.deepEqual(tools.paths(), ["/v1/widget-session", "/v1/hello", "/v1/widget-session"], "Tools was restarted");
});

test("another program on the port gets nothing", async () => {
  const tools = fakeTools({ secret: "f".repeat(64) });
  const { api } = loadDesk(tools);
  await assert.rejects(api.fetchToolsBridge(SESSION_URL, publish), /Another program/);
  assert.deepEqual(tools.paths(), ["/v1/hello"]);
  assert.equal((await api.probeToolsBridgeHealth()).reachable, false);

  // It passes the greeting on to the real Tools on another port.
  const relay = fakeTools({ address: "127.0.0.1:9999" });
  await assert.rejects(loadDesk(relay).api.fetchToolsBridge(SESSION_URL, publish), /Another program/);

  const cutIn = fakeTools();
  const desk = loadDesk(cutIn);
  await desk.api.fetchToolsBridge(SESSION_URL);
  cutIn.signReplies = false;
  await assert.rejects(desk.api.fetchToolsBridge(SESSION_URL), /did not come from/);
});

test("a new secret is picked up, and Tools is not asked for it all the time", async () => {
  const tools = fakeTools();
  const desk = loadDesk(tools, { stored: "a".repeat(64) });
  assert.equal((await desk.api.fetchToolsBridge(SESSION_URL)).status, 200);
  assert.equal(desk.nativeAsks, 1);

  const stranger = loadDesk(fakeTools({ secret: "f".repeat(64) }), { stored: "a".repeat(64) });
  for (let i = 0; i < 5; i += 1) await stranger.api.probeToolsBridgeHealth();
  assert.equal(stranger.nativeAsks, 1);
  stranger.clock += 10_000;
  await stranger.api.probeToolsBridgeHealth();
  assert.equal(stranger.nativeAsks, 2);
});

test("an older Tools still works until proof is required", async () => {
  const tools = fakeTools({ old: true });
  const desk = loadDesk(tools);
  await desk.api.fetchToolsBridge("http://127.0.0.1:8788/health");
  await desk.api.fetchToolsBridge(SESSION_URL, publish);
  const [, health, session] = tools.calls;
  assert.equal(health.headers.get("x-blackforest-bridge-secret"), null);
  assert.equal(session.headers.get("x-blackforest-bridge-secret"), SECRET);
  assert.deepEqual(tools.paths(), ["/v1/hello", "/health", "/v1/widget-session"]);
  tools.old = false;
  desk.clock += 30_000;
  await desk.api.fetchToolsBridge(SESSION_URL);
  assert.deepEqual(tools.paths(), ["/v1/hello", "/v1/widget-session"], "Tools was updated");

  const strict = loadDesk(fakeTools({ old: true }));
  strict.api.REQUIRE_LOCAL_PROOF = true;
  await assert.rejects(strict.api.fetchToolsBridge(SESSION_URL, publish), /did not prove itself/);
  const noSecret = loadDesk(tools, { secret: "" });
  noSecret.api.REQUIRE_LOCAL_PROOF = true;
  await assert.rejects(noSecret.api.fetchToolsBridge(SESSION_URL, publish), /did not prove itself/);
  assert.deepEqual(tools.paths(), []);
});

test("a customer's label only goes to a Labels that proves itself", async () => {
  const labels = (secret, status = 200, address = "127.0.0.1:8080") => ({
    fetch: async (href) => {
      const url = new URL(href);
      assert.equal(url.host, "127.0.0.1:8080");
      assert.equal(url.pathname, "/api/prove");
      const proof = hmac(secret, "bf-labels-1", "hello", address, url.searchParams.get("nonce"));
      return Response.json(status === 200 ? { ok: true, proof } : {}, { status });
    },
  });
  const target = (server, required = false, opts) => {
    const { api } = loadDesk(server, opts);
    api.REQUIRE_LOCAL_PROOF = required;
    return api.labelsTarget("http://localhost:8080");
  };
  assert.deepEqual({ ...(await target(labels(SECRET), true)) }, { base: "http://127.0.0.1:8080" });
  assert.match((await target(labels("f".repeat(64)))).error, /Another program/);
  assert.match((await target(labels(SECRET, 200, "127.0.0.1:8081"))).error, /Another program/);
  assert.equal((await target(labels(SECRET, 404))).base, "http://127.0.0.1:8080");
  assert.match((await target(labels(SECRET, 404), true)).error, /too old/);
  assert.match((await target(labels(SECRET), true, { secret: "" })).error, /could not check/);
});
