# A6 Mac desktop

A6 is a local-first product: a React canvas plus a local Node runtime that owns the vault. The Mac app is a **thin host** around that same runtime. It is not a second codebase.

Public releases published to `A6California/A6-releases` by `release.yml` (`apple-signing` environment) are Developer ID signed and notarized. Local `npm run desktop:pack` builds (`--publish never`) and CI `desktop-mac` dev/PR builds stay unsigned; for those unsigned test builds, Gatekeeper may block first launch, so follow [the tester install guide](MAC_TESTER_INSTALL.md).

## Why Electron

[OpenCode](https://github.com/anomalyco/opencode) is the quality bar we are copying for packaging, not for product shape. They started with Tauri wrapping `opencode serve`, then moved the desktop app to Electron so that:

1. The UI renders in **Chromium**, not macOS WebKit. A6 is a visual canvas. Playwright, Vite, and the native engine already assume Chromium. WebKit drift would show up as silent canvas bugs.
2. The **server runs in the same TypeScript / Node world** as the CLI. OpenCode found that spawning a bundled CLI binary was slow and flaky. We take that lesson now: a packaged `.app` embeds `startServer` and serves the Vite production build. No Vite in the `.app`. No second HTTP stack.

The durable architecture is the same one OpenCode landed on: **Electron is only the host. The product is the local server protocol.** CLI `a6 serve` and the Mac window are two clients of [`src/runtime/serve.js`](../src/runtime/serve.js).

```
Electron main (menu, window, quit)
  └─ packaged: startServer(vault, { staticRoot: dist/ })
  └─ checkout: spawn `node bin/a6.js serve` (keeps better-sqlite3 on the Node ABI)
        │
        ▼
  127.0.0.1:7340  /health  /home  /api/*
        │
        ▼
  ~/Documents/A6 vault     ~/Library/Application Support/a6/<id>/
```

Do not rewrite canvas or Em for Electron. Do not put the vault inside the `.app`.

**Quit order.** On quit the window saves the open board first, and the runtime stops only after the window says the folder has it, or after 3 seconds ([`src/desktop/quit.js`](../src/desktop/quit.js)). The runtime must not be stopped before the windows are asked: the window's own last save, sent as it closes, would reach a runtime that is gone.

## Page capture

**Capture pages** is off by default; enable it in **Settings → Beta features**.

Page capture launches `A6_CHROMIUM` when set, then Playwright's bundled Chromium, with system Google Chrome as a last resort only if Playwright's Chromium is installed and still fails to launch. The browser process uses a temporary home directory, so it stays out of `~/Library/Application Support/Google` and other app containers.

A downloaded `.app` does not include Playwright's Chromium. When no browser is available, the packaged app prompts for Google Chrome installed on this Mac (or Playwright Chromium via `npx playwright install chromium` when running from source).

## Version lockstep

One version in root [`package.json`](../package.json). The desktop host, CLI, and UI ship together.

| Channel | How you get it | How you update |
| --- | --- | --- |
| Checkout / CLI | `git pull` + `npm install` + `npx a6 serve` | Pull `main`, run `npm install`, restart `a6 serve` |
| Mac app (public release) | Developer ID signed and notarized DMG from `A6California/A6-releases` (published by `release.yml` / `apple-signing`) | A6 → Check for Updates… (A6's own updater, below) |
| Mac app (local / CI dev build) | Unsigned `npm run desktop:pack` or CI `desktop-mac` artifact; see [MAC_TESTER_INSTALL.md](MAC_TESTER_INSTALL.md) | Same menu, or rebuild/reinstall |

Never maintain a desktop-only fork of Em, the canvas engine, or vault format. If a change is “the product,” it lands in `src/` / `server/` and both clients pick it up.

Checkout `npm run desktop` **spawns** `a6 serve` on purpose, so the checkout's runtime runs on the Node you develop with. The packaged app runs it on Electron's own Node (Electron 45: Node 24, Chrome 156) and rebuilds native addons into the `.app` only (`npmRebuild` in electron-builder). `better-sqlite3` 13 has no ready-made file for Electron 43 or newer, so the pack compiles it; versions before 13 do not compile against Electron 45 at all. Electron 45 needs macOS 13 or newer, and no longer downloads its binary on `npm install`: the first `npm run desktop` fetches it.

## First pass (this branch)

What you get:

- `A6.app` (Apple Silicon zip + dmg — Developer ID signed and notarized on public releases; unsigned on local/CI dev builds)
- Default vault `~/Documents/A6` — same folder as `a6 init`
- Same Settings keys, same app-data, same boards
- Native menu: About, Open Vault in Finder, standard Edit / View
- Transparent overlay controls for navigation, Finder, Settings and Em, with an invisible 44px top-row drag area and full-height canvas. A contextual menu that overlaps that row (format bar, shape bar, page tabs) punches a no-drag hole the size of the menu, so the click reaches the menu and the rest of the row still moves the window. Settings opens above the retained board (also Command-comma).
- Single-instance lock. If `a6 serve` is already on 7340, the window attaches instead of starting a second server
- Loopback only (`127.0.0.1`). External http(s) links open in the system browser

- Notifications for background research: when a report you asked for is ready and the A6 window is not in front, a Mac notification says so ("Research ready — “Solar Sails” is ready on Home."). Clicking it brings A6 forward on that board, where the window places the report. A schedule you set (for example the morning briefing) counts as asked-for work too: "Scheduled update ready — “Morning Briefing” is ready on Sep 28." Schedules run only while A6 is open; there is no login item or menu-bar agent. Progress, failures and anything Em did on its own never notify.

What you do not get yet (and should not fake):

- Silent background auto-update (updates run only when you choose Check for Updates…)
- Mac App Store (sandbox fights a vault in Documents)
- Windows / Linux installers
- A custom `a6://` renderer protocol (OpenCode’s later hardening). First pass loads `http://127.0.0.1:7340/home`

## Gatekeeper (unsigned)

A browser or GitHub download of an unsigned dev/CI build sets `com.apple.quarantine`. On current macOS an unsigned quarantined app shows **“A6 is damaged and can’t be opened”**, not the old unidentified-developer sheet. Privacy & Security settings do not remove the flag.

```bash
xattr -cr /Applications/A6.app
open /Applications/A6.app
```

CI ad-hoc signs unsigned dev `.app` builds (`codesign --sign -`) so the bundle is structurally signed after you clear quarantine. Public releases are Developer ID signed and notarized, so double-click works with no Terminal.

Do not put the vault inside the `.app`. Prefer `/Applications`.

## Commands

```bash
npm run desktop          # window over a checkout (needs Node, same as today)
npm run desktop:pack     # Vite build + unsigned arm64 zip/dmg (run on a Mac)
```

On an M3/M4 checkout, `desktop` is the fast UI loop and `desktop:pack` writes `release/mac-arm64/A6.app` without a GitHub download. Quit leftover `a6 serve` on 7340 before opening the packed app.

## Native window proof

Playwright and the Cursor browser load `/home` as a website. They never draw macOS traffic lights or the `hiddenInset` title bar. Those are OS chrome outside the webview. Electron `capturePage()` has the same hole.

Checkout `npm run desktop` uses the same `BrowserWindow` as the packed `.app` (empty title, `hiddenInset`, lights at `{ x: 16, y: 14 }`, `A6Desktop/` UA so the web chrome leaves a stoplight gutter). That is the fast native proof. A pack is only required when you need the frozen `dist/` host (no Vite, no checkout env keys).

```bash
# same title bar as A6.app — pick a free port so leftover :7340 is not the UI
# quit leftover `npm run desktop` first (single-instance lock)
A6_PORT=7345 scripts/screenshot-native-window.sh docs/proof/native-home.png
```

Or set `A6_SCREENSHOT=/tmp/a6-native.png` when you launch `npm run desktop` or the packed binary. That uses `screencapture` of the window rect (stoplights included). If Screen Recording is denied, it falls back to `capturePage()` — webview only, not proof.

Packed binary, without attaching to a leftover serve:

```bash
# quit leftover a6 serve on 7340, or pass a free port into the binary
A6_PORT=7346 A6_SCREENSHOT="$PWD/docs/proof/native-packaged.png" ./release/mac-arm64/A6.app/Contents/MacOS/A6
```

Cursor’s agent shell on this Mac cannot capture the display (`could not create image from display`) until **Screen Recording** is on for Cursor. Do not composite fake stoplights onto a browser shot.

`desktop:pack` sets `CSC_IDENTITY_AUTO_DISCOVERY=false` in CI so electron-builder does not look for a cert.

Host details that broke once:

- The app finds the vault from the real home directory, not the process working directory (`src/desktop/runtime.js`).
- Settings reads a key from the form field on Save, because a password manager can fill the box without React seeing it. A save that changes only the model leaves the stored key in place (`src/pages/settingsKeys.js`).
- Native full screen drops the 94px traffic-light inset to the normal 12px inset. A reload that starts in full screen asks the host which inset to use.

## Signing, notarization, and future hardening

Public releases are Developer ID signed and notarized in GitHub Actions (`release.yml` `apple-signing` environment, [`desktop/entitlements.mac.plist`](../desktop/entitlements.mac.plist), [`scripts/build-signed-mac.sh`](../scripts/build-signed-mac.sh)) with `hardenedRuntime: true` and the vault/keys kept **out** of the app sandbox. Local `npm run desktop:pack` and CI `desktop-mac` dev/PR builds use [`desktop/electron-builder.yml`](../desktop/electron-builder.yml) directly and stay unsigned.

Future hardening options:

1. Back **Check for Updates** with `electron-updater` + `latest-mac.yml` if/when silent background updates or beta channels are needed (do not start a Sparkle/Tauri rewrite).
2. Optional loopback password on each launch and an `a6://` renderer scheme (a sandboxed preload already exposes only the fixed Open Vault action and Settings menu notification).

## Check for Updates

A6 menu → **Check for Updates…** (`desktop/main.js`, logic in `src/desktop/updates.js`).

- **Packaged A6.app.** Reads `GET /repos/<a6.updateRepo>/releases/latest`. Release `vX.Y.Z` newer than the app's version → asks once → downloads the `*-arm64-mac.zip`, checks it against `SHA256SUMS.txt`, unpacks with `ditto`, writes a tiny swap script, quits. The script waits for A6 to exit, moves the old app aside, moves the new one in (puts the old one back if that fails), clears quarantine and reopens. A file Node downloads gets no quarantine flag, so the swapped app opens without Terminal. Refuses when A6 runs from a DMG, a translocated path, or a folder it cannot write.
- **Checkout (`npm run desktop`).** `git fetch origin main`, refuse on another branch, local commits, or tracked edits; else `git merge --ff-only origin/main`, `npm install`, relaunch. If the window attached to a separate `a6 serve`, the dialog says to restart that too.
- **Releases (the founder ships each one).** `desktop-mac` nightly on main (or Run workflow on main for a build right after a merge) stamps `0.1.<run_number>` into the packed app and uploads the zip, DMG and checksums as a run artifact (kept 14 days on main, and only the newest 3 main copies stay). It publishes nothing. The **release** workflow ships one build: only `a6.releaseOwner` (package.json) may run it; it checks the run is a successful main build newer than the current release, rebuilds at that commit with Developer ID signing and notarization (`apple-signing`), and publishes those files as release `v0.1.<run_number>` (Latest) to the public `A6California/A6-releases` repo (`a6.updateRepo`). Source stays in private A6-local; the releases repo holds built apps only. Publishing needs the `A6_RELEASE_TOKEN` secret in the `public-release` environment (fine-grained, Contents read/write on A6-releases only). GitHub's Required reviewers is not offered for private repos on this plan, so the owner check is the gate. Actions → release → Run workflow defaults to a dry run and stops before it publishes. Turn dry run off to publish (maintainers can also trigger a ship with `npm run admin:builds` in the private `A6-local` repo). HTTP 401 on that job means GitHub rejected the secret. The value is not a valid token. Replace it, then re-run the failed job (same build). Do not re-run before the new value is saved.
- **Replace `A6_RELEASE_TOKEN`.** Profile photo → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token. Resource owner: **A6California**. Repository access: **Only select repositories** → **A6-releases**. Repository permissions: **Contents** → **Read and write**. Copy the value GitHub shows (`github_pat_…`). Then A6-local → Settings → Environments → **public-release** → Environment secrets → **A6_RELEASE_TOKEN** → Update. Paste the token as the value. Leave the name as `A6_RELEASE_TOKEN`. Do not paste the name as the value. Save. This is the environment secret, not a repository secret of the same name.
- **A6 → Builds (removed in-app menu).** The in-app `A6 → Builds` menu (`AdminSection.jsx`, `admin-key.js`) was removed ahead of public launch and replaced for maintainers by `npm run admin:builds` in the private development repository (`A6-local`), using the build helpers in `src/desktop/builds.js`.
- **Why not electron-updater now.** Dev/CI `desktop-mac` builds stay ad-hoc signed, and Squirrel.Mac rejects apps without a Developer ID signature; A6's own updater handles both signed releases and unsigned test builds.
- **Why a separate public repo.** Release downloads from private A6-local need a GitHub token; A6-releases lets anyone update with no account (founder's pick, 2026-10-09). `A6_UPDATE_REPO` / `A6_UPDATE_TOKEN` env override the source for testing.

## High-quality public launch

The hosted A6 “Clerk + taster quota” plan is a different product. The Mac app is how local-first A6 should meet people.

Launch bar, in order of user-visible trust:

1. **The board feels like A6.** Canvas + Em on a real vault, not a demo theme. This first pass is that wrap.
2. **Download → Open → Home.** No Node, no `npm install`, no terminal. That is the whole point versus a checkout setup.
3. **Gatekeeper is quiet.** Notarized DMG. Without this, HN / friends will bounce.
4. **Replace `git pull` with Check for Updates.** Updates stay inside the Mac app without Terminal steps.
5. **Honest first-run.** Canvas works with no key. Em connects via Sign in with ChatGPT or a key in Settings. Same copy as the README.
6. **One version, one vault path, one support story.** If the app and `a6 serve` diverge, we failed the OpenCode lesson.

Do not App Store the first public build. Do not add telemetry. Do not require an A6 account.

## Notifications

The Electron main process follows the runtime event stream (`GET /api/muse/events`) with `watchRuntimeEvents`, the same stream the window uses. That works whether the app embedded the server, spawned `a6 serve`, or attached to one already running. `desktopJobNotification` (`src/desktop/job-notify.js`) decides: only `job_ready`, only when the window is not focused, and only for a known board route. A click calls `openRoute`: restore and focus the window and send `a6:open-route`; the preload passes it to the window, which checks the route again and navigates. If the window was closed, a new one opens on that board.

Verify on the Mac (not possible in CI):

1. `npm run desktop` (or a packed `A6.app`), open Em on Home, ask for "a deep research report on <small topic>".
2. Switch to another app while it runs. When it is ready, a notification appears (macOS may first ask to allow notifications for A6/Electron).
3. Click it: A6 comes forward on Home and the report lands. With A6 in front, no notification; the panel line and sidebar badge show instead.

## Microphone (notes dictation)

- **Usage string.** `mac.extendInfo.NSMicrophoneUsageDescription` in `desktop/electron-builder.yml`. macOS shows it in the one-time "A6 would like to access the microphone" dialog. `npm run desktop` runs inside Electron.app, which has its own string.
- **Permission handler** (`src/desktop/permissions.js`). Electron grants every permission when no handler is set. Now permissions go only to the runtime's own loopback page, and only the ones A6 uses: the mic, the clipboard, notifications and full screen. Everything else is refused (opening other apps by link, USB, serial, location, screen capture). The mic is granted for audio only, never the camera. On macOS the handler asks `systemPreferences.askForMediaAccess('microphone')` first, then answers Chromium, so a no in System Settings → Privacy & Security → Microphone shows as a plain error in the notes pane.
- **Packing.** `sherpa-onnx-darwin-arm64` ships `sherpa-onnx.node` and its dylibs, linked with `@loader_path`. `asarUnpack` keeps `**/sherpa-onnx-*/**` together outside the asar. `after-pack.cjs` ad-hoc signs them with the app.
- **Signed runtime entitlement.** Signed releases include `com.apple.security.device.audio-input` in [`desktop/entitlements.mac.plist`](../desktop/entitlements.mac.plist) so macOS delivers mic audio under `hardenedRuntime`.
- **Shortcut.** Hold Right ⌥ in a note to talk; let go to write. Only while a note has focus, so Option on the canvas still means comment.
- **Check on the Mac (cloud cannot).** The macOS dialog text, a real two-minute dictation with Wi-Fi off, the packed app loading the addon, and how Right ⌥ feels next to ⌥ chords on a Norwegian keyboard.

## Files

| Path | Role |
| --- | --- |
| [`desktop/main.js`](../desktop/main.js) | Electron host only |
| [`src/desktop/runtime.js`](../src/desktop/runtime.js) | Attach / embed / spawn |
| [`src/runtime/static-files.js`](../src/runtime/static-files.js) | Packaged UI (no Vite) |
| [`desktop/electron-builder.yml`](../desktop/electron-builder.yml) | Unsigned arm64 zip/dmg. Must include `shared/` and `routes/` — Em's agent graph imports both. |
| [`desktop/after-pack.cjs`](../desktop/after-pack.cjs) | Ad-hoc `codesign` so Gatekeeper has a signature after `xattr` |
| [`src/desktop/native-screenshot.js`](../src/desktop/native-screenshot.js) | `A6_SCREENSHOT` OS-window capture |
| [`src/desktop/job-notify.js`](../src/desktop/job-notify.js) | When a background result is worth a Mac notification; follows the runtime event stream |
| [`src/desktop/permissions.js`](../src/desktop/permissions.js) | Permissions only for the loopback runtime page, and only the ones A6 uses; mic yes, camera no |
| [`src/desktop/navigation.js`](../src/desktop/navigation.js) | Keeps every A6 window on the runtime's own origin; other links open in the system browser |
| `scripts/screenshot-native-window.sh` | Launch desktop and write that PNG (private `A6-local` repo) |
| `.github/workflows/desktop-mac.yml` | CI artifact (private `A6-local` repo) |

### App icon

The approved Paper mark is `desktop/icon.svg` (outlined lettering, no font dependency). `desktop/icon.png` is the transparent 1024px raster master. `npm run desktop:icons` builds `desktop/icon.icns` with standard and Retina sizes using macOS `sips` and `iconutil`; `desktop:pack` runs this automatically. The app and DMG both use this ICNS. Updating the installed icon requires installing a newly packaged app; UI hot reload does not update Finder or Dock artwork.

## Local Developer ID signing

For Amanda’s signing identity and Keychain-backed notarization, follow `docs/MAC_SIGNING.md` in the private `A6-local` repository. The opt-in [`scripts/build-signed-mac.sh`](../scripts/build-signed-mac.sh) command (`npm run desktop:pack:signed`) keeps signed output separate; the default local `desktop:pack` build remains unsigned.
