import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { signedToolsResponse } from "./helpers/proof.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const lotNamesSrc = fs.readFileSync(path.join(root, "extension/shared/lot-names.js"), "utf8");
const TEST_SECRET = "test-bridge-secret-value-not-for-production";
const INSTANCE = "1".repeat(32);
const ADDRESS = "127.0.0.1:8788";

function loadLotNames({ secret = TEST_SECRET } = {}) {
  const fetches = [];
  const store = {};
  const browser = {
    runtime: {
      sendNativeMessage: async (host, message) => {
        assert.equal(host, "com.blackforestautomotive.desk_bridge");
        assert.equal(message.type, "getBridgeSecret");
        return { ok: true, secret };
      },
    },
    storage: {
      local: {
        get: async (keys) => {
          const list = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(list.filter((key) => key in store).map((key) => [key, store[key]]));
        },
        set: async (patch) => Object.assign(store, patch),
      },
    },
  };
  const sandbox = {
    browser,
    chrome: browser,
    console,
    crypto: crypto.webcrypto,
    TextEncoder,
    fetch: async (url, init = {}) => {
      const parsed = new URL(url);
      fetches.push({ url: String(url), headers: { ...(init.headers || {}) } });
      if (parsed.pathname === "/v1/hello") {
        const nonce = parsed.searchParams.get("nonce");
        const proof = crypto
          .createHmac("sha256", secret)
          .update(["bf-bridge-1", "hello", ADDRESS, nonce, INSTANCE].join("\n"))
          .digest("hex");
        const body = { ok: true, v: 1, instance: INSTANCE, proof };
        return { ok: true, status: 200, json: async () => body };
      }
      const auth = String(init.headers?.["X-Blackforest-Bridge-Auth"] || "");
      const nonce = auth.split(" ")[3] || "";
      return signedToolsResponse(secret, {
        address: ADDRESS,
        instance: INSTANCE,
        nonce,
        status: 200,
        body: { ok: true, token: "tok", expiresAt: "2099-01-01T00:00:00.000Z" },
      });
    },
    URL,
    Date,
    JSON,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(lotNamesSrc, sandbox);
  return { api: sandbox.AllDataRoLabels, fetches, store };
}

test("Desk bridge calls prove the secret and never send it", async () => {
  const { api, fetches } = loadLotNames();
  await api.importToolsWidgetSession();
  const sessionGets = fetches.filter((entry) => entry.url.endsWith("/v1/widget-session"));
  assert.equal(sessionGets.length, 1);
  assert.equal(sessionGets[0].headers["X-Blackforest-Bridge-Secret"], undefined);
  assert.match(sessionGets[0].headers["X-Blackforest-Bridge-Auth"], /^v1 /);
  assert.equal(JSON.stringify(fetches).includes(TEST_SECRET), false);
});

test("Desk lock and publish prove the secret and never send it", async () => {
  const { api, fetches } = loadLotNames();
  await api.publishSessionToToolsBridge({
    token: "tok",
    expiresAt: "2099-01-01T00:00:00.000Z",
    person: "logan",
  });
  await api.lockToolsViaBridge();
  const bridgeCalls = fetches.filter((entry) => /\/v1\/(widget-session|lock)$/.test(new URL(entry.url).pathname));
  assert.equal(bridgeCalls.length >= 2, true);
  for (const call of bridgeCalls) {
    assert.equal(call.headers["X-Blackforest-Bridge-Secret"], undefined);
    assert.match(String(call.headers["X-Blackforest-Bridge-Auth"] || ""), /^v1 /);
  }
  assert.equal(JSON.stringify(fetches).includes(TEST_SECRET), false);
});
