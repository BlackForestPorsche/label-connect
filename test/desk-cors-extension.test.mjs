import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { corsAllowed, isDeskExtensionOrigin, writeOriginAllowed } from "../shared/cors.mjs";
import { cachedDeskOriginCheck, DESK_CHROME_WEBSTORE_ID, deskExtensionOrigins } from "../shared/desk-origins.mjs";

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

test("the installed Desk list is cached, with one early re-read per second for an unknown extension", () => {
  let reads = 0;
  let clock = 0;
  let installed = new Set([DESK]);
  const check = cachedDeskOriginCheck({
    read: () => {
      reads += 1;
      return installed;
    },
    now: () => clock,
  });
  for (const origin of ["", "https://evil.example", "http://127.0.0.1:8080"]) assert.equal(check(origin), false);
  assert.equal(reads, 0, "only extension origins read the profiles");

  for (let i = 0; i < 50; i += 1) assert.equal(check(DESK), true);
  for (let i = 0; i < 50; i += 1) assert.equal(check(OTHER_CHROME), false);
  assert.equal(reads, 1);

  installed = new Set([DESK, FIREFOX]);
  assert.equal(check(FIREFOX), false);
  clock = 1_000;
  assert.equal(check(FIREFOX), true, "a Desk installed a moment ago works");
  for (let i = 0; i < 50; i += 1) check(OTHER_FIREFOX);
  assert.equal(reads, 2);

  clock = 11_000;
  installed = new Set();
  assert.equal(check(DESK), false, "a removed Desk drops out when the list is re-read");
  assert.equal(reads, 3);
});

test("Desk is trusted by the Web Store id or a standard folder, not by its name", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bf-desk-id-"));
  const env = { LOCALAPPDATA: home, APPDATA: home, XDG_CONFIG_HOME: home };
  const win = process.platform === "win32";
  const profile = path.join(home, ...(win ? ["Google", "Chrome", "User Data"] : ["google-chrome"]), "Default");
  const id = OTHER_CHROME.slice("chrome-extension://".length);
  const known = (folder, name) => {
    fs.mkdirSync(profile, { recursive: true });
    const settings = { [id]: { path: folder, manifest: { name } } };
    fs.writeFileSync(path.join(profile, "Preferences"), JSON.stringify({ extensions: { settings } }));
    return deskExtensionOrigins(env, process.platform, home).has(OTHER_CHROME);
  };
  try {
    assert.equal(known(path.join(home, "Downloads", "Desk"), "Black Forest Desk"), false);
    assert.equal(known(path.join(home, "Downloads", "Desk"), "Other Extension"), false);
    assert.equal(known(path.join(home, "label-connect", "extension", "chromium"), "Other Extension"), true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
