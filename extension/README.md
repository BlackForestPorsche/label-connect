# Black Forest Desk (browser extension)

One MV3 package for desk browsers (**Firefox**, **Chrome**, **Edge**) on **Windows** and **Linux**:

1. **AllData Manage Online** — on **Create R/O** success only, print customer **last name** + vehicle **model** via local Labels `POST /api/print-ro`.
2. **SSF Autoparts checkout** — Order reference (`PO # / RO #`) dropdown of **On the Lot** last names (never the book).

**Never** prints on Update R/O, Schedule New R/O, or Assign R/O.

Lives in this repo under `extension/` so desk installs stay one git pull with Labels.

## Download

Stable GitHub Release assets (tag `desk-extension`):

| Browser | File | URL |
| --- | --- | --- |
| **Firefox (AMO Hub)** | `Black.Forest.Desk-<ver>-amo-hosted.xpi` | https://github.com/BlackForestPorsche/label-connect/releases/download/desk-extension/ (versioned `*-amo-hosted.xpi`) |
| **Firefox (self-dist)** | `Black.Forest.Desk.xpi` / `Black.Forest.Desk-<ver>.xpi` | https://github.com/BlackForestPorsche/label-connect/releases/download/desk-extension/Black.Forest.Desk.xpi |
| **Firefox updates.json** | `updates.json` | https://github.com/BlackForestPorsche/label-connect/releases/download/desk-extension/updates.json |
| **Chrome / Edge** | `Black.Forest.Desk-chromium.zip` | https://github.com/BlackForestPorsche/label-connect/releases/download/desk-extension/Black.Forest.Desk-chromium.zip |
| **Chrome / Edge (Windows helper)** | `install-desk-chromium.ps1` | https://github.com/BlackForestPorsche/label-connect/releases/download/desk-extension/install-desk-chromium.ps1 |

Release page / latest: https://github.com/BlackForestPorsche/label-connect/releases/latest

Pack locally: `bash scripts/pack-desk-extension.sh` → `extension/dist/` (main XPI with `update_url`, `*-amo-hosted.xpi` without it, chromium zip, `updates.json`).

---

## Auto-update (durable vs local script)

| Path | How | Durable? |
| --- | --- | --- |
| **A. AMO-hosted (preferred)** | Upload `*-amo-hosted.xpi` (no `update_url`) to Developer Hub → **On this site** on the **same** approved add-on; install Hub-signed once | **Yes** — Firefox updates from AMO on later Hub versions |
| **B. Self-dist + `update_url`** | Mozilla-signed main XPI once; CI publishes `updates.json` + versioned XPI on tag `desk-extension` | **Yes** — after signed Install from File (needs Hub “On your own” or CI AMO JWT) |
| **C. Local script** | `bash scripts/update-desk-extension.sh` (also from `update-labels.sh`) | **No** — packs + optional unsigned sideload; **skips** when a Mozilla-signed Hub/AMO Desk is already installed |

Details / secrets: [docs/desk-extension-signing.md](../docs/desk-extension-signing.md).

**Firefox durable install (only lasting path on Release):** real default profile → download **Mozilla-signed** XPI from Developer Hub → `about:addons` → gear → **Install Add-on From File…** → remove Temporary Add-ons. Do **not** create a new Firefox profile. Do **not** use `about:debugging` Temporary Add-on for day-to-day Desk (clears every restart).

**Chrome / Edge:** unzip → Load unpacked (or keep Load unpacked on `extension/chromium/` after git pull / Reload).

In-extension checker (badge `↑` + popup “Check for extension update”) still fetches `extension/version.json` from GitHub `main` as a nudge — it does not replace A or B.

## Requirements

1. Labels running locally (`http://127.0.0.1:8080` by default, or set `labelsBaseUrl` in extension storage).
2. For SSF lot names: shop widget person + PIN (extension popup) → Bearer to `GET /api/widget/views/lot` (never `book-today`).
3. Browser: Firefox, Chrome, or Edge.
4. Desk OS: Manjaro/Linux (CUPS `LabelWriter550`) or Windows (PrintTo to LabelWriter/DYMO / `LABELS_PRINTER`).

## Install — Firefox durable (preferred after Hub approval)

Use the **same** real profile Firefox already opens (on Manjaro: `16x13cht.default-release`). Never create/switch profiles.

1. Pack or download `Black.Forest.Desk-<ver>-amo-hosted.xpi` (no `update_url`) from the `desk-extension` release / Context media.
2. [Developer Hub](https://addons.mozilla.org/developers/) → **Black Forest Desk** → **Upload New Version** → **On this site** (same approved add-on).
3. When Hub finishes signing, download that **Mozilla-signed** XPI (not the unsigned git/GitHub pack).
4. In Firefox on the real profile: `about:addons` → gear → **Install Add-on From File…** → pick the Hub-signed XPI.
5. `about:debugging` → **Remove** any Temporary Desk add-on.
6. If an old unsigned sideload is fighting you: quit Firefox, remove  
   `~/.mozilla/firefox/<profile>/extensions/black-forest-desk@blackforestautomotive.com.xpi`  
   only when that file has **no** `META-INF/mozilla.rsa`, and clear Desk `force_installed` entries under `~/.mozilla/firefox/policies/policies.json`, then redo step 4.

**Next updates:** upload a higher `*-amo-hosted.xpi` to the same Hub add-on — Firefox pulls from AMO. Do **not** re-run `update-desk-extension.sh` to “install” over Hub.

Gecko id: `black-forest-desk@blackforestautomotive.com`.

## Install — Manjaro Firefox (local sideload fallback)

Use only when Hub signing is unavailable (Dev Edition / Nightly / unbranded) — **not** durable on stock Firefox Release:

```bash
cd ~/label-connect
git pull
npm install
bash scripts/install-desk-extension-firefox.sh
# restart Firefox once so the profile picks up the XPI
```

`update-labels.sh` / `update-desk-extension.sh` still pack the tree and refresh Chromium files, but **will not overwrite** a Mozilla-signed Hub/AMO Desk already in the default profile. Emergency override (not recommended): `--force-sideload`.

**Note:** Release Firefox often removes unsigned sideloads on restart. Prefer Hub **On this site** + Install from File.

## Install — Chrome / Edge (Chromium MV3)

Same Desk package as Firefox: Create R/O → Labels, SSF On-the-Lot dropdown, Tools `:8788` ↔ shop gate sync.

### Windows coworkers (preferred)

One-shot helper unpacks the zip under `%LOCALAPPDATA%\BlackForest\Desk-chromium` and opens the extensions page:

```powershell
powershell -ExecutionPolicy Bypass -Command "irm https://github.com/BlackForestPorsche/label-connect/releases/download/desk-extension/install-desk-chromium.ps1 | iex"
```

Then **Load unpacked** once (Developer mode) on that folder. Chrome/Edge cannot silent-install from a zip until Chrome Web Store / Edge Add-ons is live.

### From the release zip

Download `Black.Forest.Desk-chromium.zip`, unzip into a permanent folder (manifest at its root), Load unpacked on that folder. Updates: popup **Download update** → unzip over the same folder → **Reload Desk**.

### From git (dev)

Package folder: `extension/chromium/` (`manifest.json` + `popup.html` at folder root).

1. `npm run sync-extension`
2. `chrome://extensions` / `edge://extensions` → Developer mode → **Load unpacked** → `label-connect/extension/chromium`
3. Leave that path forever; after `git pull` / `update-desk-extension.sh`, click **Reload** when the version badge shows `↑`

The MV3 service worker is woken every 30s (`desk-bridge-wake` alarm) so the Tools bridge poll resumes after Chromium suspends it.

Tests: `npm test` (unit + manifest parity) and `npm run test:chromium` (drives real Chrome/Edge with the unpacked extension; skips when no browser is installed). Regenerate the static fallback icons with `node scripts/gen-chromium-icons.mjs`.

## Install — Firefox temporary (debug only — clears on restart)

**Do not use for day-to-day Desk.** Temporary Add-ons from `about:debugging` are always unloaded when Firefox quits.

For a one-shot debug load only:

1. `npm run sync-extension`
2. `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → `extension/firefox/manifest.json` or a packed XPI
3. Remove it before installing the durable Hub-signed build

## Windows desk checklist

1. Install / update Labels (`git pull` + `npm install` + `npm start`, port 8080).
2. Confirm a Windows printer named like **LabelWriter** / **DYMO** (or set `LABELS_PRINTER`).
3. Firefox: Hub-signed Install from File on the normal profile (see durable install above). Chromium: Load unpacked.
4. Optional: `bash scripts/update-desk-extension.sh` after pulls (packs tree; skips Firefox sideload when Hub-signed Desk is present).

## AllData — what gets scraped

| Field | Source |
| --- | --- |
| Last name | “Last Name” / “Customer” field; last name only (strips `J.` / `LAST, F` / glued `LWhatcott` → `Whatcott` — never first initial on the label). Never VIN, license plate, or account #. |
| Model | “Model” field; else Year/Make/Model line; else known Porsche model token on screen. Never VIN / `VIN:`, license plate, or account #. |
| RO number | Optional; AllData repair-order id for server idempotency only — **not printed** on the label |

**Printed label (Create only):**

```
Whatcott - Boxster
Out Mileage _____________
```

Line 2 is a handwriting blank (not mileage from AllData). Every **Create R/O** success prints, even when that customer already has an open RO or you Create again for the same tester person. Dedupe is per Create click / new RO id — never by customer. Pre-existing Update / old RO# is not treated as success and is not sent to Labels (that was causing “already printed this RO”). Update / Schedule New / Assign never print.

After that label print is kicked off, Desk also pings the Create RO listener. The same ping goes out for Close R/O, Cancel R/O, and when an estimate is saved or emailed. Desk only reads the AllData page. It does not click or type there. The JSON body is the event (`create_ro`, `close_ro`, `cancel_ro`, `estimate_saved`, `estimate_emailed`) plus `ro`, `customer`, `car`, `plate`, `vin`, and `tech` when the page shows them. Phone and email are not sent. If the RO number is missing, the ping still goes out. A failed ping does not change label printing. Each click can ping again; Desk does not drop a click with its own delay.

The Create RO label also prints a QR code for the existing shop lot board (`/lot`). There is no per-car route, so the RO number is in the `ro` query when the page has one. The last-name and Out Mileage lines stay; type shrinks if the QR needs the room.

Paste the sender key once in the popup field **Create RO listener key**. It is stored in this browser (`dwightCreateRoToken`) and survives extension updates. The key is not in the repo.

If Create UI succeeds but last name or model still cannot be scraped after the wait window, the extension toasts **Label skipped — could not read last name or model.** and does not call Labels (`/api/print-ro`). It keeps polling after UI confirm (does not abort on the first empty scrape). Plate / account / VIN filters stay fail-closed.

## SSF — On the Lot dropdown

1. Open the extension popup → shop **person** (lowercase, e.g. `logan`) + **desk PIN** (same as shop unlock / Plasma widget).
2. Go to `https://www.ssfautoparts.com/checkout`.
3. Next to Order reference, pick a last name — it fills `PO # / RO #`.
4. Empty lot → quiet empty state. Book appointments are never queried.

### If you see “Unauthorized”

The shop widget API returns the code `unauthorized` for a bad/missing PIN session. Desk **0.1.4+** maps that to “enter desk PIN” copy. Fix:

1. Click the **Black Forest Desk** toolbar icon (badge may show `PIN`).
2. Person = lowercase shop unlock name; **Desk PIN** = same PIN as the site / plasmoid.
3. **Unlock with desk PIN**, then on SSF checkout click **Refresh**.
4. Create RO print does **not** use the desk PIN — only local Labels at `http://127.0.0.1:8080`.

## Smoke test (no AllData)

With Labels running:

```bash
curl -s -X POST 'http://127.0.0.1:8080/api/print-ro?dryRun=1' \
  -H 'content-type: application/json' \
  -d '{"event":"create-ro","lastName":"Owner","model":"Macan","roNumber":"TEST001"}'
```

Update-shaped payloads must fail:

```bash
curl -s -X POST 'http://127.0.0.1:8080/api/print-ro?dryRun=1' \
  -H 'content-type: application/json' \
  -d '{"event":"update-ro","lastName":"Owner","model":"Macan"}'
```
