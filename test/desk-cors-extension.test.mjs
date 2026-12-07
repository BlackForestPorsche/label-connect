import assert from "node:assert/strict";
import test from "node:test";
import { corsAllowed, isDeskExtensionOrigin } from "../shared/cors.mjs";

const q = (s = "") => new URLSearchParams(s);

test("Desk extension Origins are recognized", () => {
  assert.equal(isDeskExtensionOrigin("chrome-extension://dghgdpkokecjeffbkghjahhhipdhlnkk"), true);
  assert.equal(isDeskExtensionOrigin("moz-extension://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"), true);
  assert.equal(isDeskExtensionOrigin("https://shop.blackforestautomotive.com"), false);
  assert.equal(isDeskExtensionOrigin(""), false);
});

test("Chrome / Edge Desk may POST live Create R/O print-ro", () => {
  const chrome = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  assert.equal(corsAllowed(chrome, "POST", "/api/print-ro", q()), true);
  assert.equal(corsAllowed(chrome, "OPTIONS", "/api/print-ro", q()), true);
  assert.equal(corsAllowed(chrome, "GET", "/api/printer", q()), true);
  assert.equal(corsAllowed(chrome, "POST", "/api/print", q()), false);
  assert.equal(corsAllowed(chrome, "PUT", "/api/labels", q()), false);
});

test("Firefox Desk may POST live Create R/O print-ro", () => {
  const firefox = "moz-extension://11111111-2222-3333-4444-555555555555";
  assert.equal(corsAllowed(firefox, "POST", "/api/print-ro", q()), true);
  assert.equal(corsAllowed(firefox, "OPTIONS", "/api/print-ro", q()), true);
});

test("shop Origin still dry-run only for print-ro", () => {
  const shop = "https://shop.blackforestautomotive.com";
  assert.equal(corsAllowed(shop, "POST", "/api/print-ro", q()), false);
  assert.equal(corsAllowed(shop, "POST", "/api/print-ro", q("dryRun=1")), true);
});

test("random https Origin stays denied", () => {
  assert.equal(corsAllowed("https://evil.example", "POST", "/api/print-ro", q()), false);
  assert.equal(corsAllowed("https://manageonline.alldata.com", "POST", "/api/print-ro", q()), false);
});
