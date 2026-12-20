# AGENTS.md

A quick orientation for coding agents and new contributors. It's a map, not the manual: the details live in the docs listed at the end, so read the relevant one before changing an area.

## What this is

Ponkotsu is a desktop pet for Windows 10 and 11. Up to five cartoon characters, each with a permanent headache, live along the top of the taskbar. Choose from 21 bundled skins or add your own. They wander, nap, make friends, sit on windows and react to pokes. **Settings → Games** offers three games on the same desktop overlay: Taskbar Toss, Crown Tag and Penalty Shootout. The tray can pause or end a game without reopening Settings.

It's a [Tauri 2](https://tauri.app) app. The Rust side owns the native parts (the transparent overlay window, tray, settings window, CPU and idle-time sampling, skin discovery), and a vanilla TypeScript frontend built with Vite (no framework) draws and animates the characters. The macOS and Linux code is kept but pending: there are no builds for them yet ([docs/ROADMAP.md](docs/ROADMAP.md#macos-and-linux-pending)).

## Layout

| Path | What's there |
|---|---|
| `src/engine/` | Behaviour, group life, physics, games and drawing. `types.ts` is its API, `tuning.ts` holds the tunables, `phrases.ts` the default lines and chats. |
| `src/overlay/` | The `Overlay` interface (window, screens, desktop windows, cursor, idle time) and the click-through controller. |
| `src/skins/` | Skin types, `skin.json` validation, loading, state fallbacks and the user's own lines. |
| `src/settings-ui/`, `settings.html` | The settings window, a second Vite page: Characters, Games, Dialogue and Preferences. |
| `src/main.ts`, `src/ipc.ts`, `src/settings.ts` | Wiring; typed wrappers for the app's Rust commands and events; the saved settings. |
| `src-tauri/src/` | Rust: overlay window and screens, window tracking (Windows), tray, settings window, CPU and idle sampling, skin folders, the user's lines file, autostart. |
| `src-tauri/tauri.conf.json` | Identifier, version, window flags, CSP, bundled resources. |
| `skins/<id>/` | The 21 bundled skins: 17 with generated SVG poses and four with supplied PNGs under `poses/`. |
| `design/<id>/` | Each character's `build.mjs` writes `skin.json` with the lines from `voice.json`. The PNG builds share `design/png-poses.mjs`. |
| `design/voice.mjs` | Shared voice code for the builds, and the voice check. |
| `design/icon/` | App and tray icon sources, written by the Ice Pack build. |
| `design/lineup/` | Builds the README's lineup image, `docs/images/skins-lineup.png`. |
| `design/demo/` | Records the README's demo GIF, `docs/images/demo.gif` ([how](design/demo/README.md)). |
| `design/installer/` | Generates the installer's images into `src-tauri/installer/`. |
| `tools/` | `sim/` (the headless engine simulator), `cdp.mjs` (drives the running app), `check-lockfile.mjs`. |
| `docs/` | Architecture, skins, testing and roadmap docs, and the README's images. |
| `.github/workflows/` | `ci.yml` (checks on every push to `main` and every pull request) and `release.yml` (the installers, into a draft release; run by hand). |

## Commands

Prerequisites are the [Tauri v2 ones for Windows](https://v2.tauri.app/start/prerequisites/): C++ build tools, WebView2, Rust and Node.js LTS.

```sh
npm install           # frontend dependencies and the Tauri CLI
npm run tauri dev     # the app with hot reload (quit any installed copy first: only one runs at a time)
npm run tauri build   # installers in src-tauri/target/release/bundle/ (for trying things out only)
```

**Checks**, the same ones CI runs on Windows:

```sh
node tools/check-lockfile.mjs                        # package-lock.json resolves only from registry.npmjs.org
npm run build                                        # type-check (tsc) and bundle both pages (Vite)
node design/voice.mjs                                # every bundled character's lines and skin.json
cd src-tauri
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
```

`cargo check --release --locked` also checks the code the way release builds compile it, without the debug-only test windows and switches.

**Engine simulator.** `tools/sim/` runs the real engine in Node with a fake DOM, clock and screen, and a seed makes a run exactly reproducible (ten simulated minutes take a second or two):

```sh
node tools/sim/run.mjs trace2 --seed 3 --minutes 10
# {"seed":"3","minutes":10,"actions":40,"linesSaid":141,"final":"6e71edbd52331fdf","errors":[]}
node tools/sim/run.mjs play --seed 3  # friendships, chat outcomes, invitations and all three games
```

That `final` hash is the current baseline. `trace` is natural life only (30 simulated minutes by default); `trace2` adds a scripted poke, throw, resize, parade and so on every 15 s (20 minutes by default). For a change that shouldn't alter behaviour, run a few seeds of both before and after it: every `final` must match and `errors` must stay empty. More in [docs/testing.md](docs/testing.md#engine-simulator).

**Generated assets:**

```sh
node design/<id>/build.mjs            # skin.json; SVG builds also draw poses and write preview.html
node design/<id>/build.mjs --render   # SVG builds: also preview.png (headless Edge, or Chrome via BROWSER=<path>)
node design/voice.mjs                 # every voice, and that each skin.json matches its voice.json
node design/lineup/build.mjs          # docs/images/skins-lineup.png (add a new character's id to SKINS first)
node design/demo/build.mjs            # docs/images/demo.gif (a minute or two; Node 22, Edge or Chrome, on Windows)
node design/installer/build.mjs       # the installer's images in src-tauri/installer/
```

The Ice Pack build also writes the icon SVGs in `design/icon/` (and with `--render`, their PNGs). To refresh the app's icons from them, run `npm run tauri icon design/icon/icon-1024.png` and copy `design/icon/tray-64.png` to `src-tauri/icons/tray.png`.

## Conventions

- **No sounds.** The app is silent: characters talk only in speech bubbles. Any sound would have to be opt-in.
- **Lines follow the [voice rules](docs/skins.md#voice-rules)** (`node design/voice.mjs` checks the bundled characters' length and noises):
  - at most 40 characters, also with the longest names filled into the placeholders;
  - no animal or sound-effect noises (quack, squeak, beep, "zzz"...), though interjections ("hm", "oh!") and actions ("\*yawn\*") are fine;
  - never a hint that the app watches the user: it only knows how long since the last keyboard or mouse input, so nothing about typing, clicks, their face, what they're doing or what's in their windows;
  - the default lines in `src/engine/phrases.ts` suit every character (no props, no noises).
- **Bundled manifests are generated.** Change `design/<id>/build.mjs` (art and placement) or `design/<id>/voice.json` (lines) and rebuild rather than editing `skin.json`. The Bulbasaur, Charmander, Squirtle and Psyduck PNGs in `skins/<id>/poses/` are source assets, not generated previews. Keep them private; see [Making a release](README.md#making-a-release). Don't commit `design/*/preview.png`.
- **Personal skins** live in the [user skins folder](docs/skins.md#where-skins-live), not the repository's `skins/`, which ships in the installers. `"library": "built-in"` changes only how Settings groups a local pack.
- **Considerate on the desktop:**
  - the overlay is click-through everywhere except over a character;
  - poking or dragging a character never takes the keyboard focus (the window can't be activated, and the right-click menu hands the focus back);
  - Windows must never treat the overlay as a full-screen app, so it's marked `NonRudeHWND` before it's first shown, and notifications and the taskbar behave normally;
  - characters never sit on maximized or full-screen windows, and never climb by themselves onto the window in use.
- **Light on CPU.** The cost is the number of frames drawn, so the loop only draws while something moves. Avoid CSS animations and per-frame work, and keep window tracking and polling off, or slow, while nothing needs them. Five characters at rest use about 0.35% of a 12-thread PC, and about 1.5% in everyday life.
- **Private.** The app learns only the idle time (seconds since the last input, never which keys) and, on Windows, where the desktop's windows are (position, size and a few flags), only while it needs them. It never reads window titles or contents, logs nothing about windows, and sends nothing anywhere. Keep it that way.
- **Engine behaviour changes are deliberate:**
  - behaviour lives in `src/engine/`, which reaches the app only through the `Overlay` interface and the skins it's given; that's what lets the simulator and the demo run it;
  - one game runs at a time (`setGame`). Taskbar Toss uses `pullBack.ts` to launch a pet; `penalty.ts` stages the line-up and kicks a separate ball. Report score changes through `onGameChange`, not on every frame;
  - refactors, performance work and features behind an option that's off by default keep the simulator hashes; use a negative control before trusting a match (a deliberate tiny change, such as a friction value in `tuning.ts`, must change the hash);
  - the traces hash every line said by Ice Pack, Capybara, Rubber Duck, Pixel and Mallard, plus Fluff in `trace2`, so editing their lines can change the hashes;
  - when behaviour changes on purpose, update the baseline above and the example output in `docs/testing.md`.
- **One way to Rust, one writer.** The app's own Rust commands and events go through the typed wrappers in `src/ipc.ts`. `src/main.ts` is the only writer of the settings and the user's lines (the settings window sends it changes as events; autostart is the one exception).
- **Saved data.** The line-up, preferences, theme and personal bests live in the webview's localStorage under `ponkotsu.settings`, versioned and migrated in `src/settings.ts` (fields it doesn't know are kept). Friendships, active games and pause state aren't saved. Renaming that key, or the `identifier` in `src-tauri/tauri.conf.json` (it names the app's data folders), resets users' saved settings and loses track of their own skins and lines. Renaming `productName` renames the autostart registry value and leaves the old one behind.
- **Dev hot reload.** Vite must watch `src/skins/` even though it ignores the top-level `skins/` artwork. A reload of `settings.html` alone must leave the overlay and its listeners running.
- **Dependencies.** `package-lock.json` resolves only from registry.npmjs.org (`node tools/check-lockfile.mjs`). If a machine's npm points elsewhere, install with `npm install --registry=https://registry.npmjs.org/`. CI installs with `npm ci` and runs cargo with `--locked`, so lockfile changes go in with the change that needs them.
- **Testing the running app** goes through WebView2 remote debugging ([details](docs/testing.md#testing-in-the-running-app)):
  - set `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`, start the app, and drive it with `node tools/cdp.mjs` (`targets`, `eval`, `logs`, `shot`), the dev-only debug hooks in `window.ponkotsu.engine.debug` and the built-in test windows;
  - never simulate mouse or keyboard input, from the OS or over CDP;
  - restore whatever a test changes (`ponkotsu.settings`, autostart, `custom-lines.json`) and quit the app afterwards: dev and installed copies share their settings and data;
  - Windows PowerShell 5.1 strips quotes from arguments to `node`, so use PowerShell 7 or another shell for `eval` expressions with quotes.
- **Releases.** Running the Release workflow by hand (`release.yml`: Actions → Release → Run workflow) rebuilds the draft release for the current version from the selected branch; a published version is never rebuilt. Only installers built by that workflow are shared: a local `npm run tauri build` embeds the build machine's file paths (the user name, for example). For a new version, bump it in all the places it lives (`src-tauri/tauri.conf.json`, `package.json` and `src-tauri/Cargo.toml`, with their lockfiles; the steps are in the README), push and run the workflow, then try the draft's installers and publish it ([README](README.md#making-a-release)).
- **Platforms.** Windows is the only platform that's built and tested, and CI compiles only the Windows code. Keep the macOS and Linux branches (`#[cfg(...)]`) intact; [docs/ROADMAP.md](docs/ROADMAP.md#macos-and-linux-pending) lists what turning them back on needs.

## Docs map

| Doc | Covers |
|---|---|
| [README.md](README.md) | Features, install, using the app, the settings table, custom skins, building from source, making a release. |
| [docs/architecture.md](docs/architecture.md) | How it fits together: where things live, the overlay, engine, skins and settings interfaces, Rust commands and events, click-through, platform notes, developing. |
| [docs/skins.md](docs/skins.md) | The skin format, voice and personality, line categories, the bundled-character pipeline, and the art and voice rules. |
| [docs/testing.md](docs/testing.md) | The checks, the engine simulator, testing in the running app, and the checklist before a release. |
| [docs/ROADMAP.md](docs/ROADMAP.md) | What's next, macOS and Linux, known issues and ideas. |
| [design/demo/README.md](design/demo/README.md) | How the demo GIF is recorded, and how to change it. |
| [design/installer/README.md](design/installer/README.md) | How to rebuild and preview the Windows installer pictures. |

Keep the docs in step with the code: a change to behaviour, settings, commands or files updates the doc that describes it in the same commit, and for anything users notice, the README's feature list or settings table too.
