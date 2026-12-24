# Labels (LabelWriter 550)


## Merge into Black Forest Tools (in progress)

From **shop-desktop 1.5.11+**, Black Forest Tools **owns** the Labels HTTP server on `:8080` (vendors this tree under `labels/`, spawns `node server.mjs` when nothing is already listening — including adopting a leftover `labels.service`). Desk Create RO keeps calling `http://127.0.0.1:8080/api/print-ro`.

- Prefer Tools autostart over the separate Labels desktop launcher day-to-day.
- Tools **adopts** an already-healthy `:8080` instead of double-binding.
- This repo remains source of truth for print code + Desk extension; Tools re-syncs with `npm run sync-labels`.

Desktop label bench for the DYMO LabelWriter 550. Prints to the CUPS queue **LabelWriter550** on Linux, or the Windows LabelWriter/DYMO printer via PrintTo.

**0.1.66** - Desk security cutover. Desk syncs only with Tools that answers the handshake proof, and Create R/O sends customer data only after Labels proves itself. The old secret header is no longer sent. A Tools lock signs Desk out, including a PIN or website sign-in. Labels accepts writes from the launched Labels page or a Desk that proves the machine secret, and trusts the Web Store id, the Firefox Desk id, and the standard folders. An extension that only uses the name Black Forest Desk is not trusted. Older Desk, Tools, or Labels installs stop syncing or printing until they update. Current Desk and Labels still print Create R/O.

**0.1.65** - Security fixes: faked clicks in AllData are ignored, the SSF page cannot read the On the Lot names, a lock clears them, contact details stay out of listener posts, a repair-order PDF keeps its own customer, and a late sign-in cannot undo a lock. The Labels server answers loopback names only and cannot be framed. Desk can check that Tools and Labels are the real programs, and still talks to desks that have not updated.

**0.1.64** - Desk reads the machine-local Tools bridge secret through native messaging and sends `X-Blackforest-Bridge-Secret` on `:8788` session, lock, follow, and person-settings calls. Create RO print stays on Labels `:8080`.

**0.1.62** - Firefox shop home bounce: page-jar from-gate before home handoff so signed-in Tools home is not treated as a PIN pad; leaveUnlock no longer reloads Parts every empty-gate heal; BRIDGE_SYNC will not navigate Cap'n's focused home to handoff.

**0.1.61** - Tools→site handoff: Cap'n's focused home PIN wins even when a background `/unlock` tab reported signed-out (0.1.60 still preferred that report). Locked home `/` takes the same first-party handoff as `/unlock` so Firefox's page jar gets the cookie without typing PIN.

**0.1.60** - Tools→site login sync: handoff targets the home PIN again. 0.1.59 preferred a background `/unlock` tab over bare `/`, so Firefox could set the cookie in a restored unlock tab while Cap'n still saw the home PIN. Unlock leave still restores `next`; leave-unlock debounce only arms after actually leaving `/unlock`.

**0.1.59** - Shop unlock heal keeps your page: leaving `/unlock` and Tools→site handoff restore `next` (Parts, Lot, …) instead of always dumping Firefox tabs on Tools home; debounce leave-unlock thrash.

**0.1.32** - Windows parity: real LabelWriter/DYMO print on Windows. PDF is rendered with the built-in Windows PDF renderer and printed through the spooler at the matching DYMO paper (no PDF reader needed); falls back to SumatraPDF, then the shell PrintTo verb. `/api/printer` reports the Windows queue (name, port, offline/printing). Tools-friendly env: `LABELS_DATA_DIR`, `LABELS_HOST` (loopback by default on Windows), `LABELS_PRINTER`, `LABELS_WIN_PRINT=auto|native|sumatra|printto`, `LABELS_WIN_ROTATE=cw|ccw|none`, `LABELS_WIN_DPI`, `LABELS_SUMATRA`. Shop origin may read `GET /api/printer` and dry-run `print-ro` (CORS + Private Network Access preflight); real prints are not CORS-open. Gate/lock stays on Tools `:8788`, never here.

**0.1.22** - Unlock sync: popup Sync Tools→website force-exchanges; site-lock quiet clears when Tools unlocks (no re-DELETE); website unlock→Tools POST reliability.

**0.1.21** - AMO Hub sign bump of #57 bidirectional lock (Create RO 0.1.20 already signed).

**0.1.20** - Bidirectional website↔Tools lock/unlock (site lock clears Tools jar via `:8788` DELETE; unlock publishes Bearer; `tools-to-site-unlock` / `syncSiteLockToTools`) + Create RO label restore: reject plate/account; `{LastName} - {Model}` + Out Mileage blank; safe top inset.

**0.1.19** - Create RO label restore: reject **license plate** / **account #** (and VIN) in Desk scrape + Labels normalize; print only `{LastName} - {Model}` then `Out Mileage _____________`; extra top safe inset so the LabelWriter 550 does not clip line 1.

**0.1.15** - Black Forest Desk: Create R/O success confirm fixed (armed Create control, shadow DOM, disabled/busy, success banner, arm-time field fallback). Version skips **0.1.14** (Update button draft). Label layout unchanged.

**0.1.13** - Black Forest Desk Hub re-upload version (AMO rejected reusing 0.1.12 after delete). Same Create RO label layout + auto unlock; self-dist pack keeps `gecko.update_url` → GitHub `updates.json`.

**0.1.12** - Create RO label layout: `{LastName} - {Model}` then `Out Mileage _____________`. Strips glued first initial (`LWhatcott` → `Whatcott`); never prints VIN / `VIN:`. Still prints on every Create (dedupe unchanged).

**0.1.11** - Black Forest Desk: **background auto unlock** from shop `from-gate` (startup, alarm, idle→active, shop tab complete) with Tools `:8788` fallback. No need to open the popup and press Sync for the happy path; Sync buttons + Person/PIN remain.

**0.1.10** - Create RO labels: **last name only** + model; print on **every** Create (same customer / open RO OK). Dedupe per Create click or new RO id — not person. Open/baseline RO# is not sent to Labels (fixes “already printed this RO” on a new Create).

**0.1.6** - Black Forest Desk: map shop `unauthorized` to clear **desk PIN** unlock copy; lowercase person like the Plasma widget; host permissions include `127.0.0.1:8080`; SSF empty state points at the popup PIN. Keeps Firefox `strict_min_version` **140.0** + `data_collection_permissions` from 0.1.5.

**0.1.5** - Firefox `strict_min_version` raised to **140.0** (AMO requirement when `data_collection_permissions` is present).

**0.1.3** - AllData Create RO auto-print: `POST /api/print-ro` renders **customer last name + vehicle model** on 30252 (safe ImageableArea margins) and prints. Rejects Update / Schedule / Assign. Idempotent by `roNumber`. **Black Forest Desk** browser extension (Chrome/Edge/Firefox) in [`extension/`](extension/README.md): Create RO → Labels plus SSF checkout On-the-Lot last-name dropdown (same install).

**0.1.1** - Editor shows the CUPS/PPD safe print zone (dashed box) and keeps blocks inside it so edge content is not clipped on the LabelWriter 550 (30252 Address uses the driver ImageableArea, about 1-1.5 mm on the short sides and a larger inset on the feed end).

This public repo is the **release remote** for the shop PC install at `~/label-connect`. App source also lives under `label-connect/` on the private `blackforest-tools` branch `cursor/labelwriter-550-6410` ([PR #3](https://github.com/BlackForestPorsche/blackforest-tools/pull/3)).

## AllData Create RO → print

Hard rules:

- **Only Create R/O** prints. Never Update R/O, Schedule New R/O, or Assign R/O.
- Label lines: `{LastName} - {Model}` then `Out Mileage _____________` (handwriting blank). No first initial, no VIN / `VIN:`, no license plate, no account #, no RO# on the label.
- Print on every Create R/O success, including when an open RO already exists for that customer.
- Local Labels URL: `http://127.0.0.1:8080` (or `PORT` / extension `labelsBaseUrl`).

Dry-run (no printer job):

```bash
curl -s -X POST 'http://127.0.0.1:8080/api/print-ro?dryRun=1' \
  -H 'content-type: application/json' \
  -d '{"event":"create-ro","lastName":"Owner","model":"Macan","roNumber":"J001094"}'
```

Real print (Create-only payload):

```bash
curl -s -X POST 'http://127.0.0.1:8080/api/print-ro' \
  -H 'content-type: application/json' \
  -d '{"event":"create-ro","lastName":"Owner","model":"Macan","roNumber":"J001094"}'
```

Update-shaped `event` values return **400**.

Browser extension install (Manjaro + Windows, Firefox/Chrome/Edge): see [extension/README.md](extension/README.md).

## Manjaro install

```bash
git clone https://github.com/BlackForestPorsche/label-connect.git ~/label-connect
cd ~/label-connect
npm install
bash scripts/install-desktop-entry.sh
```

Open **Labels** from the app menu, or run `scripts/start-labels.sh`.

## Update

```bash
cd ~/label-connect
bash scripts/update-labels.sh
```

Then reopen Labels so the server picks up the new files. Reload the browser extension if `extension/` changed.

## Windows note

On a Setup desk, Tools starts Labels for you (`npm start` is only for standalone runs, port 8080, loopback only). Printing renders the PDF with the built-in Windows PDF renderer and sends it to a printer named `LabelWriter550` or any installed queue matching `LabelWriter|DYMO` (SumatraPDF, then shell PrintTo, are fallbacks). Override the queue with `LABELS_PRINTER`; see 0.1.32 above for the other knobs.
