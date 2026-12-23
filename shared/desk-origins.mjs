/**
 * Black Forest Desk origins this machine actually runs.
 * Chrome Web Store id, this Firefox profile's Desk UUID, and the unpacked
 * Desk folder id. Other extension origins stay untrusted.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DESK_GECKO_ID = "black-forest-desk@blackforestautomotive.com";
export const DESK_CHROME_WEBSTORE_ID = "dghgdpkokecjeffbkghjahhhipdhlnkk";
const DESK_EXTENSION_NAME = "Black Forest Desk";

export function chromeExtensionIdForPath(extensionPath, platform = process.platform) {
  const raw = String(extensionPath || "");
  if (!raw) {
    return "";
  }
  let normalized = raw;
  if (platform === "win32" && /^[a-z]:/.test(normalized)) {
    normalized = normalized[0].toUpperCase() + normalized.slice(1);
  }
  const bytes =
    platform === "win32" ? Buffer.from(normalized, "utf16le") : Buffer.from(normalized, "utf8");
  const hash = crypto.createHash("sha256").update(bytes).digest();
  let id = "";
  for (let i = 0; i < 16; i += 1) {
    id += String.fromCharCode(97 + (hash[i] >> 4));
    id += String.fromCharCode(97 + (hash[i] & 15));
  }
  return id;
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function firefoxProfileDirs(env, platform, homedir) {
  const roots = [];
  if (platform === "win32") {
    const appData = env.APPDATA || path.join(homedir, "AppData", "Roaming");
    roots.push(path.join(appData, "Mozilla", "Firefox", "Profiles"));
  } else {
    roots.push(path.join(homedir, ".mozilla", "firefox"));
    roots.push(path.join(homedir, "snap", "firefox", "common", ".mozilla", "firefox"));
    roots.push(path.join(homedir, ".var", "app", "org.mozilla.firefox", ".mozilla", "firefox"));
  }
  const dirs = [];
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        dirs.push(path.join(root, entry.name));
      }
    }
  }
  return dirs;
}

function firefoxDeskUuid(profileDir) {
  let prefs = "";
  try {
    prefs = fs.readFileSync(path.join(profileDir, "prefs.js"), "utf8");
  } catch {
    return "";
  }
  const match = prefs.match(/user_pref\("extensions\.webextensions\.uuids",\s*"(.*)"\);/);
  if (!match) {
    return "";
  }
  let parsed;
  try {
    parsed = JSON.parse(match[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
  } catch {
    return "";
  }
  const uuid = String(parsed && parsed[DESK_GECKO_ID] ? parsed[DESK_GECKO_ID] : "").toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid)) {
    return "";
  }
  const extensions = readJsonFile(path.join(profileDir, "extensions.json"));
  if (extensions && Array.isArray(extensions.addons)) {
    const addon = extensions.addons.find((item) => item && item.id === DESK_GECKO_ID);
    if (!addon || addon.active === false) {
      return "";
    }
  }
  return uuid;
}

function chromiumUserDataDirs(env, platform, homedir) {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || path.join(homedir, "AppData", "Local");
    return [
      path.join(local, "Google", "Chrome", "User Data"),
      path.join(local, "Microsoft", "Edge", "User Data"),
      path.join(local, "Chromium", "User Data"),
    ];
  }
  const config = env.XDG_CONFIG_HOME || path.join(homedir, ".config");
  return [
    path.join(config, "google-chrome"),
    path.join(config, "chromium"),
    path.join(config, "microsoft-edge"),
  ];
}

function knownDeskExtensionDirs(env, platform, homedir) {
  const dirs = [path.join(homedir, "label-connect", "extension", "chromium")];
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || path.join(homedir, "AppData", "Local");
    dirs.push(path.join(local, "BlackForest", "Desk-chromium"));
  }
  return dirs;
}

function chromiumProfileDirs(userDataDir) {
  let entries = [];
  try {
    entries = fs.readdirSync(userDataDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && (entry.name === "Default" || /^Profile \d+$/.test(entry.name)))
    .map((entry) => path.join(userDataDir, entry.name));
}

function chromiumDeskIdsFromProfile(profileDir, knownDirs) {
  const ids = [];
  const sameCase = (dir) => (process.platform === "win32" ? path.resolve(dir).toLowerCase() : path.resolve(dir));
  const known = new Set(knownDirs.map(sameCase));
  for (const file of ["Preferences", "Secure Preferences"]) {
    const prefs = readJsonFile(path.join(profileDir, file));
    const settings = prefs && prefs.extensions && prefs.extensions.settings;
    if (!settings || typeof settings !== "object") {
      continue;
    }
    for (const [id, info] of Object.entries(settings)) {
      if (!/^[a-p]{32}$/.test(id) || !info || typeof info !== "object") {
        continue;
      }
      if (info.state === 0) {
        continue;
      }
      // Keep the name match until every Chrome/Edge desk is known to load Desk
      // from a standard folder (decision D252). Folder and Web Store id still count.
      const manifestName = info.manifest && info.manifest.name;
      const extensionPath = info.path ? sameCase(String(info.path)) : "";
      if (
        id === DESK_CHROME_WEBSTORE_ID ||
        manifestName === DESK_EXTENSION_NAME ||
        (extensionPath && known.has(extensionPath))
      ) {
        ids.push(id);
      }
    }
  }
  return ids;
}

export function deskExtensionOrigins(
  env = process.env,
  platform = process.platform,
  homedir = os.homedir(),
) {
  const origins = new Set([`chrome-extension://${DESK_CHROME_WEBSTORE_ID}`]);
  for (const profileDir of firefoxProfileDirs(env, platform, homedir)) {
    const uuid = firefoxDeskUuid(profileDir);
    if (uuid) {
      origins.add(`moz-extension://${uuid}`);
    }
  }
  const knownDirs = knownDeskExtensionDirs(env, platform, homedir);
  for (const dir of knownDirs) {
    const id = chromeExtensionIdForPath(dir, platform);
    if (id) {
      origins.add(`chrome-extension://${id}`);
    }
  }
  for (const userDataDir of chromiumUserDataDirs(env, platform, homedir)) {
    for (const profileDir of chromiumProfileDirs(userDataDir)) {
      for (const id of chromiumDeskIdsFromProfile(profileDir, knownDirs)) {
        origins.add(`chrome-extension://${id}`);
      }
    }
  }
  return origins;
}

/**
 * Membership check that re-reads the browser profiles at most every `keepMs`. An extension
 * that is not in the list triggers an early re-read, at most once per `missMs`, so a Desk
 * installed a moment ago works at once. Any other origin never touches the disk.
 */
export function cachedDeskOriginCheck({
  read = deskExtensionOrigins,
  now = () => performance.now(),
  keepMs = 10_000,
  missMs = 1_000,
} = {}) {
  let origins = null;
  let readAt = 0;
  return (value) => {
    if (!/^(?:chrome|moz)-extension:\/\//.test(value)) return false;
    const age = now() - readAt;
    if (!origins || age >= keepMs || (age >= missMs && !origins.has(value))) {
      origins = read();
      readAt = now();
    }
    return origins.has(value);
  };
}

const installedDesk = cachedDeskOriginCheck();

export function isDeskExtensionOrigin(origin, deskOrigins) {
  const value = String(origin || "").trim();
  return deskOrigins ? deskOrigins.has(value) : installedDesk(value);
}
