import assert from "node:assert/strict";
import test from "node:test";
import { corsAllowed, isDeskExtensionOrigin, writeOriginAllowed } from "../shared/cors.mjs";
import { DESK_CHROME_WEBSTORE_ID } from "../shared/desk-origins.mjs";

const q = (s = "") => new URLSearchParams(s);
const DESK = `chrome-extension://${DESK_CHROME_WEBSTORE_ID}`;
const FIREFOX = "moz-extension://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const OTHER_CHROME = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const OTHER_FIREFOX = "moz-extension://11111111-2222-3333-4444-555555555555";
const DESK_ORIGINS = new Set([DESK, FIREFOX]);

test("only installed Desk Origins are recognized", () => {
  assert.equal(isDeskExtensionOrigin(DESK, DESK_ORIGINS), true);
  assert.equal(isDeskExtensionOrigin(FIREFOX, DESK_ORIGINS), true);
  assert.equal(isDeskExtensionOrigin(OTHER_CHROME, DESK_ORIGINS), false);
  assert.equal(isDeskExtensionOrigin(OTHER_FIREFOX, DESK_ORIGINS), false);
  assert.equal(isDeskExtensionOrigin("https://shop.blackforestautomotive.com", DESK_ORIGINS), false);
  assert.equal(isDeskExtensionOrigin("", DESK_ORIGINS), false);
});

test("Chrome / Edge Desk may POST live Create R/O print-ro", () => {
  assert.equal(corsAllowed(DESK, "POST", "/api/print-ro", q(), DESK_ORIGINS), true);
  assert.equal(corsAllowed(DESK, "OPTIONS", "/api/print-ro", q(), DESK_ORIGINS), true);
  assert.equal(corsAllowed(DESK, "GET", "/api/printer", q(), DESK_ORIGINS), true);
  assert.equal(corsAllowed(DESK, "POST", "/api/print", q(), DESK_ORIGINS), false);
  assert.equal(corsAllowed(DESK, "PUT", "/api/labels", q(), DESK_ORIGINS), false);
  assert.equal(corsAllowed(OTHER_CHROME, "POST", "/api/print-ro", q(), DESK_ORIGINS), false);
});

test("Firefox Desk may POST live Create R/O print-ro", () => {
  assert.equal(corsAllowed(FIREFOX, "POST", "/api/print-ro", q(), DESK_ORIGINS), true);
  assert.equal(corsAllowed(FIREFOX, "OPTIONS", "/api/print-ro", q(), DESK_ORIGINS), true);
  assert.equal(corsAllowed(OTHER_FIREFOX, "POST", "/api/print-ro", q(), DESK_ORIGINS), false);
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

test("print and other writes refuse a missing Origin", () => {
  assert.equal(writeOriginAllowed("", "POST", "/api/print", q()), false);
  assert.equal(writeOriginAllowed("", "PUT", "/api/labels", q()), false);
  assert.equal(writeOriginAllowed("", "POST", "/api/print-ro", q()), false);
  assert.equal(writeOriginAllowed("", "POST", "/api/update-desk-extension", q()), false);
  assert.equal(writeOriginAllowed(DESK, "POST", "/api/print-ro", q(), DESK_ORIGINS), true);
  assert.equal(writeOriginAllowed(OTHER_CHROME, "POST", "/api/print-ro", q(), DESK_ORIGINS), false);
  assert.equal(writeOriginAllowed("http://127.0.0.1:8080", "POST", "/api/print", q()), true);
  assert.equal(writeOriginAllowed("http://127.0.0.1:8080", "PUT", "/api/labels", q()), true);
  assert.equal(writeOriginAllowed("https://shop.blackforestautomotive.com", "POST", "/api/print-ro", q("dryRun=1")), true);
  assert.equal(writeOriginAllowed("https://shop.blackforestautomotive.com", "POST", "/api/print", q()), false);
});
