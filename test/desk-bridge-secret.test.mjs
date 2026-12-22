import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const lotNamesSrc = fs.readFileSync(path.join(root, "extension/shared/lot-names.js"), "utf8");
const TEST_SECRET = "test-bridge-secret-value-not-for-production";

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
    fetch: async (url, init = {}) => {
      fetches.push({ url: String(url), headers: { ...(init.headers || {}) } });
      return { ok: true, status: 200, json: async () => ({ ok: true, token: "tok", expiresAt: "2099-01-01T00:00:00.000Z" }) };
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

test("Desk bridge calls send the native-messaging secret", async () => {
  const { api, fetches } = loadLotNames();
  await api.importToolsWidgetSession();
  const sessionGets = fetches.filter((entry) => entry.url.endsWith("/v1/widget-session"));
  assert.equal(sessionGets.length, 1);
  assert.equal(sessionGets[0].headers["X-Blackforest-Bridge-Secret"], TEST_SECRET);
});

test("Desk lock and publish send the native-messaging secret", async () => {
  const { api, fetches } = loadLotNames();
  await api.publishSessionToToolsBridge({
    token: "tok",
    expiresAt: "2099-01-01T00:00:00.000Z",
    person: "logan",
  });
  await api.lockToolsViaBridge();
  const bridgeCalls = fetches.filter((entry) => /\/v1\/(widget-session|lock)$/.test(entry.url));
  assert.equal(bridgeCalls.length >= 3, true);
  for (const call of bridgeCalls) {
    assert.equal(call.headers["X-Blackforest-Bridge-Secret"], TEST_SECRET);
  }
});
