# Testing Ponkotsu

Three layers: the [checks](#checks) (what CI runs), the
[engine simulator](#engine-simulator) (the real engine, headless and
reproducible), and [testing in the running app](#testing-in-the-running-app)
(driving it over the WebView2 debugging protocol). [Before a
release](#before-a-release) lists what's still worth checking by hand.

## Checks

CI runs these on Windows for every push to `main` and every pull request. Run
them yourself after `npm ci` (or `npm install`):

```sh
node tools/check-lockfile.mjs                        # every package resolves from registry.npmjs.org
npm run build                                        # type-check (tsc) and bundle both pages (Vite)
node design/voice.mjs                                # every bundled character's lines and skin.json
cd src-tauri
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked                                  # Rust unit tests (screen layouts, window rules, ...)
```

- **The lockfile check** fails if `package-lock.json` resolves anything from
  a registry other than the public one, which happens when npm is set up to
  use a mirror or a private registry. Install with
  `npm install --registry=https://registry.npmjs.org/` to fix it.
- **The voice check** parses every bundled `skin.json` with the app's own
  parser, checks each referenced pose exists, compares the voice with
  `design/<id>/voice.json` and applies the [voice rules](skins.md#voice-rules)
  for full and supplemental voices.
- `cargo check --release --locked` also checks the code as release builds
  compile it: debug-only code (the test windows, the overlay's test switches)
  is left out there, and its release stand-ins take over.
- A fresh clone compiles every Rust dependency the first time (several
  minutes); after that, `src-tauri/target` makes the checks quick.

## Engine simulator

`tools/sim/` runs the real engine (`src/engine/`) in Node, without the app, a
window or a browser: a minimal fake DOM, a fake clock that the scenario
advances and, by default, one fake 2560×1392 screen with no window tracking.
Both traces load Ice Pack, Capybara, Rubber Duck, Pixel and Mallard through
the real skin parser. `trace2` adds Fluff during the run. With a seed,
`Math.random` and the wall clock are fixed too, so a run is exactly
reproducible. Ten simulated minutes take a second or two.

```sh
node tools/sim/run.mjs trace2 --seed 3 --minutes 10
```

```json
{"seed":"3","minutes":10,"actions":40,"linesSaid":141,"final":"6e71edbd52331fdf","errors":[]}
```

- **`trace`**: natural life of five characters, 30 simulated minutes by
  default; the state is hashed every second (`minutes10` has the hash every
  10 minutes, to see roughly when two runs part ways).
- **`trace2`**: the same plus something scripted every 15 s that natural
  life rarely does: pokes, throws, gentle drops, bonks, resizes, size
  changes, adding and removing characters, parades, chats, pause, and the
  user stepping away and coming back. 20 minutes by default, hashed every
  0.5 s.
- **`node tools/sim/run.mjs play --seed 3`**: focused assertions instead of a
  trace. Uses Night Owl and Corgi Pup too. Checks an interrupted chat, a shared
  nap, a parade, remembering a helper among identical skins, an invitation
  on a second screen, Taskbar Toss (aim, hitting
  the stack past a window, scoring, restacking and cancellation), Crown Tag
  (solo turns, dragging, hits, misses, pause, timeout and removal),
  Penalty Shootout (direct aim, feints, deflections, wide and high misses,
  screen changes, full time and replay with the four PNG skins), switching
  games and score notifications.
  It also checks that personal bests survive a lower-scoring replay and a
  simulated restart, starting from a v2 save with two identical characters.

The hash covers every character's activity, exact position (and in `trace2`
its speed), headache meter and bubble, the open chats, the parade, the number
of DOM writes and every line said. **For a change that shouldn't alter behaviour** (a refactor,
a performance tweak, a feature behind an option that's off by default), run a
few seeds before and after it: every `final` hash must match. When a change is
meant to alter behaviour, the hashes change, and the simulator is still handy
for checking the new behaviour quickly.

- Editing the participating skins' lines can change the hash too.
- **Use a negative control** before trusting a "nothing changed": make a tiny
  change on purpose (say a friction value in `src/engine/tuning.ts`), and
  check that the hash does change. It proves the run really used the code
  you meant.
- `SIM_OPTIONS='{"lowPower":true}'` runs a scenario with other engine
  options, and `SIM_TRAITS='{"capybara":{"clumsiness":3}}'` with other
  personality traits (both are environment variables).
- **New scenarios** go in `tools/sim/<name>.ts`: import `./env` first, then
  `start()` from `./setup`, drive the engine through its debug hooks (the
  `debug` object, see [architecture.md](architecture.md#engine-srcengine)),
  advance time with `run(seconds)`, and print one line of JSON. Call
  `debug.setNight(0)` unless the scenario is about the late-night behaviour.
- `play` uses `debug.setScreens` and `debug.setWindows` to fake displays and
  a window under a shot. The simulator doesn't exercise native display or
  window tracking, real drawing or its CPU cost, or anything on the Rust side.

## Testing in the running app

To test the real app from scripts, start it with WebView2's remote debugging
port and drive its pages over the Chrome DevTools Protocol (CDP):

1. Quit any other copy first: only one runs at a time, and an installed copy
   shares the app identifier with dev builds.
2. Start it with the port (PowerShell). A release build works the same way:
   run `src-tauri\target\release\ponkotsu.exe` with the variable set.

   ```powershell
   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222'
   npm run tauri dev
   ```

3. `http://127.0.0.1:9222/json` lists the pages. The overlay is the one at
   `http://localhost:1420/` (a release build serves it from
   `http://tauri.localhost/`); the settings window, when it's open, is
   `settings.html`.
4. Drive the overlay page with `tools/cdp.mjs` (it only needs Node's built-in
   `fetch` and `WebSocket`):

   ```sh
   node tools/cdp.mjs targets                                      # the app's pages
   node tools/cdp.mjs eval "window.ponkotsu.engine.debug.ducks()"   # evaluate, print the result as JSON
   node tools/cdp.mjs logs 2000                                    # console messages and errors since the page loaded
   node tools/cdp.mjs shot overlay.png                             # the characters and bubbles (the rest is transparent)
   ```

   `--settings` talks to the settings window instead. Windows PowerShell 5.1
   strips the quotes inside arguments to programs like `node`, so use
   PowerShell 7 or another shell for expressions with quotes.
5. In dev builds, `window.ponkotsu` has everything a test needs: the engine's
   debug hooks (`window.ponkotsu.engine.debug`: `ducks()`, `trigger(i, what)`,
   `meet`, `throwAt`, `launch`, `setTimeScale`, `setIdle`, `setNight`,
   `setScreens`, `setWindows`, `surfaces()`, `presence()`, the live `tuning`;
   see [architecture.md](architecture.md#engine-srcengine)), the loaded skins
   and catalog, and `qa.testWindow`, which opens small test windows to sit on.
   For example, `window.ponkotsu.engine.debug.trigger(0, "climb")` makes the
   first character climb onto a window within reach right away (it's
   asynchronous: check `debug.ducks()` a moment later). Release builds have
   no `window.ponkotsu`, but the page itself can still be inspected (the
   characters are the images under `#stage`), and
   `window.__TAURI_INTERNALS__.invoke("list_skins")` lists the skin folders
   the app found.

Things that make app tests reliable and keep them out of the way:

- **Dev hot reload:** with both pages open, save `settings.html` alone.
  Settings should reconnect without the pets dropping in again. Check that
  **Pause** in the tray still updates Settings and **Resume** in Settings
  updates the tray.
  A change to `src/skins/loader.ts` should reload the overlay without
  restarting Vite. Edits to images under the top-level `skins/` should not.
- **Drive the engine, not the mouse.** Use the debug hooks rather than OS input
  or CDP mouse events, and `qa.testWindow` windows rather than your own: the
  test then never takes the keyboard focus or moves anything of yours.
- **Make it deterministic:** `debug.setNight(0)` (daytime behaviour) and
  `debug.setIdle(1)` (never "away"). `debug.setTimeScale(n)` fast-forwards
  (break reminders, say), and a tiny scale such as `0.001` all but freezes
  everyone for a screenshot (`Page.captureScreenshot` shows only the
  characters and bubbles; the rest of the overlay is transparent).
- **Leave no trace.** Save `localStorage.getItem("ponkotsu.settings")` first
  and put it back afterwards; check that "Start Ponkotsu when I sign in" and
  the `Run` registry value are as before, and that no test `custom-lines.json`
  is left behind.
- **Afterwards,** quit the app, check that ports 1420, 1421 and 9222 are free,
  and start it again without the debugging port. The webview keeps its data
  (localStorage, so the saved settings) in
  `%LOCALAPPDATA%\dev.ponkotsu.desktop\EBWebView`, shared by dev and release
  builds: that's why a test saves and restores `ponkotsu.settings`.
- **Measuring CPU** needs a quiet machine: no builds, simulations or other
  heavy apps at the same time. `PONKOTSU_OVERLAY_STRIP` and
  `PONKOTSU_OVERLAY_FULL_MONITOR` (see
  [architecture.md](architecture.md#developing)) help with experiments.
- **Headless browser renders** (the skin previews and the lineup) each need
  their own `--user-data-dir`; the build scripts already make a throwaway one.

## Before a release

Some things only a person on a real machine can check. With the installer from
the draft release, on Windows 10 and Windows 11:

- the SmartScreen prompt and installing, starting from the Start menu, and
  uninstalling (nothing left running, no `Run` registry value left);
- the tray menu: **Settings…**, **Pause / Resume**, a separator and
  **Quit Ponkotsu**. Start a game in **Settings → Games** and check a single
  **End Game** appears above the separator. Switch games, pause and end the
  game from the tray: **End Game** should disappear and **Resume** should stay;
- **Invite a friend** from a character on a second screen; check the guest
  arrives on that screen. Add, change and remove one of two identical
  characters in **Settings → Characters**. Try **Surprise me**, then
  **Change everyone** with a full line-up: cancelling should keep the old
  looks and choosing a portrait should change all five without adding or
  removing anyone;
- **Taskbar Toss**: pull back, aim, release, clear a stack, then end the
  game. The cups and guide should let clicks through. Normal dragging,
  throwing and sitting on windows should be back;
- **Crown Tag**: poke the crowned character and watch the crown switch.
  Check that the clock stops during pause, a wrong poke breaks the streak,
  and a lone character gets the crown back after a short wait. The score
  and crown should let clicks through and leave room for speech;
- **Penalty Shootout**: drag from a pet, hold on a corner, switch sides and
  release. Check the ball reaches the ring, a save at either post sends it
  back out and high and wide shots miss. Try one pet and five. On a narrow
  screen the score should stay readable above high shots. The goal stays put
  even when a spectator takes the next kick. Pause mid-flight, cancel an
  aim without using a shot, and check normal dragging returns at full time;
- poking, dragging, throwing, dropping a character onto another screen and
  onto a window, then dragging that window around;
- in Settings, try the four tabs at the minimum width and in both themes.
  On a clean profile, check **Built-in** lists all 21 characters, including
  the four PNG skins. Use **Skins folder** and **Reload skins** to check a
  local copy replaces a bundled skin without adding a duplicate. Check
  a new custom skin appears under **Yours** and a broken one is listed
  below the line-up with the reason it was skipped. Preview a line with a
  placeholder in **Dialogue** and add and delete it;
- check **End Game** stays available at full time and after **Play again**,
  and disappears when you choose **Stop**. Try every switch in **Preferences**, then
  **Reset preferences**. A restart should preserve the line-up, personal
  bests and saved dialogue but not restart a game;
- "Start Ponkotsu when I sign in": on, then sign out and in; off again, also
  from Task Manager's Startup apps;
- notifications and the taskbar still behave normally with the characters
  out, also with a full-screen app or video on another screen;
- CPU stays small: about 0.35% of a 12-thread PC with five characters
  standing around, and about 1.5% in everyday life, with someone walking most
  of the time.
