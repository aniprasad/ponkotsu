# Ponkotsu architecture

Ponkotsu is a [Tauri 2](https://tauri.app) app. The Rust side owns the native
bits: the overlay window, the tray, the settings window, CPU and idle-time
sampling, skin discovery and the file with the user's own lines. A vanilla
TypeScript frontend (Vite, no framework) draws and animates the ducks, and a
second page is the settings window.

```mermaid
flowchart LR
  subgraph Rust["src-tauri/src (Rust)"]
    OV["overlay.rs<br/>window fit + cursor watcher"]
    SC["screens.rs<br/>display layout"]
    WW["windows_watch.rs<br/>window tracking (Windows)"]
    TR["tray.rs<br/>tray icon + menu"]
    CPU["cpu.rs<br/>CPU sampler"]
    IDLE["idle.rs<br/>OS idle time"]
    SK["skins.rs<br/>skin folders"]
    CL["custom_lines.rs<br/>your lines file"]
    SW["settings_window.rs<br/>opens the window"]
  end
  subgraph Web["src (TypeScript)"]
    IPC["ipc.ts"]
    OVL["overlay/<br/>Overlay API, click-through"]
    SKN["skins/<br/>validate, load, fallbacks, your lines"]
    ENG["engine/<br/>ducks"]
    MAIN["main.ts<br/>wiring, tray state, saves settings"]
  end
  subgraph Settings["settings.html + src/settings-ui (TypeScript)"]
    SUI["settings window"]
  end
  OV --- SC
  OV -- "overlay-cursor, overlay-screens events" --> IPC
  WW -- "overlay-windows event" --> IPC
  TR -- "tray-action event" --> IPC
  IDLE -- "user-idle event" --> IPC
  IPC -- "commands" --> OV & WW & TR & CPU & IDLE & SK & CL & SW
  IPC --- OVL & SKN
  MAIN --> OVL & SKN & ENG
  ENG --> OVL & SKN
  SUI -- "settings:get / settings:set" --> MAIN
  MAIN -- "settings:state / settings:game" --> SUI
```

## Where things live

| Path | What |
|---|---|
| `src-tauri/src/lib.rs` | App setup: plugins (single-instance, autostart, opener), commands, startup order. |
| `src-tauri/src/overlay.rs` | Fits the window to the displays (and refits every 2 s or on a DPI change), sends their layout (`overlay-screens`), shows the window click-through, samples the global cursor, and hands the keyboard focus back after a right-click menu (Windows). |
| `src-tauri/src/screens.rs` | The display layout (pure, unit-tested): which area the overlay covers (Windows: the bounding box of every display's work area; elsewhere, or with one display, the primary display's work area) and every display in overlay CSS px, with the `remap` between layouts. |
| `src-tauri/src/windows_watch.rs` | Window tracking for sitting on windows (Windows only): a scan of the desktop's top-level windows (positions, sizes and flags only), the tracking modes, and the `overlay-windows` event. |
| `src-tauri/src/qa_window.rs` | Test windows (debug builds on Windows only): small non-activating windows for characters to sit on, opened and moved by tests over CDP (see [testing.md](testing.md#testing-in-the-running-app)). |
| `src-tauri/src/win32.rs` | Raw Win32 declarations shared by the two above. |
| `src-tauri/src/tray.rs` | Tray icon and menu (Add ▸, Remove ▸, Change everyone to ▸, the three games, Pause, Settings…, Open skins folder, Quit). Clicks become `tray-action` events; `set_tray_state` updates the menu. |
| `src-tauri/src/cpu.rs` | Samples overall CPU usage once a second (`sysinfo`). |
| `src-tauri/src/idle.rs` | Samples the OS idle time (seconds since the last keyboard or mouse input; never which keys) every 2 s and sends it to the overlay as `user-idle`. Windows and macOS. |
| `src-tauri/src/skins.rs` | Finds skin folders and reads their `skin.json`; opens the user skins folder. |
| `src-tauri/src/custom_lines.rs` | Reads and writes `custom-lines.json` (the user's own lines), with size limits. |
| `src-tauri/src/settings_window.rs` | Opens the settings window, or focuses it if it's already open. |
| `src-tauri/src/autostart.rs` | "Start Ponkotsu when I sign in", on top of `tauri-plugin-autostart`; turning it off leaves nothing behind (Windows: also the Task Manager mark). |
| `src-tauri/tauri.conf.json` | Overlay window flags, CSP, asset-protocol scope, bundled `skins/`. |
| `src-tauri/capabilities/default.json` | The overlay's permissions: `core:default`, set-ignore-cursor-events, and `core:menu:default` for the right-click menu. |
| `src-tauri/capabilities/settings.json` | The settings window's permissions: just `core:default` (events, app version). Its app commands, such as `set_autostart`, are always allowed. |
| `src/ipc.ts` | **The app's own Rust commands and events all go through here.** Typed wrappers for every command and event, including the events between the settings window and the overlay. (A few files also use Tauri's own JS APIs directly: the window in `overlay/index.ts`, the menu in `duckMenu.ts`, file URLs in `skins/loader.ts` and the app version in `settings-ui/main.ts`.) |
| `src/overlay/` | The `Overlay` API (`types.ts`: the window, its screens and the desktop's windows) and the debounced click-through controller. |
| `src/skins/` | Skin types, `skin.json` validation (including each character's voice and personality), image loading, state fallbacks, and the user's own lines (`customLines.ts`: checks, and adding them to a skin's lines). |
| `src/engine/` | The characters: behaviour, group life, physics, games and drawing. `types.ts` is its public interface; see [Engine](#engine-srcengine). |
| `src/main.ts` | Wiring: creates the overlay, loads skins (one shared `Skin` per id, with the user's lines), starts the engine with the saved characters and options, passes on the idle time, handles tray actions and the right-click menu, reports tray state. The only writer of the settings and of the user's lines (for the settings window). |
| `src/duckMenu.ts` | The right-click menu on a character (Tauri's JS menu API): Invite a friend, Change to ▸, Remove and Settings…. |
| `src/settings.ts` | The saved line-up, engine options, theme and personal bests (localStorage). |
| `settings.html`, `src/settings-ui/` | The settings window: a second Vite page with Characters, Games, Dialogue and Preferences tabs. |
| `skins/` | Bundled skins, shipped as app resources. Format: [skins.md](skins.md). |
| `design/` | Each `design/<id>/build.mjs` builds the manifest with `voice.json` and either draws SVGs or uses supplied PNGs (`png-poses.mjs`). `image-size.mjs` reads canvas sizes for the builds and simulator. `design/lineup/` makes the README's lineup image; `design/installer/` makes the Windows installer pictures ([how](../design/installer/README.md)); `design/demo/` records the README's demo GIF ([how](../design/demo/README.md)). Not shipped. See [skins.md](skins.md#adding-a-bundled-character). |
| `tools/` | Developer tools: the engine simulator (`tools/sim/`), the lockfile check, and a CDP client for the running app (`tools/cdp.mjs`). See [testing.md](testing.md). |

## Coordinates

Everything in the frontend uses **overlay CSS pixels**: `(0, 0)` is the
overlay window's top-left corner.

- **The overlay's area:**
  - On Windows with several displays, the overlay covers the bounding box of
    every display's work area, so there's one coordinate space for every screen.
  - With one display (and on macOS and Linux), it covers the primary display's
    work area. Then `(0, 0)` is the work area's top-left
    and the floor is `y = overlay.size().height`.
- **`overlay.screens()`** says where each display is (`bounds`) and its work
  area (`workArea`). **Each screen's floor** (the top edge of its taskbar or
  the Dock) is its `workArea` bottom.
- **Walls:** anything outside every screen's work area is a wall. That covers
  parts of the box no screen shows and another screen's taskbar inside the box.
- **Never negative inside the box:** virtual-desktop coordinates, which can be
  negative for a display left of or above the primary, never reach the
  frontend.
- **When the displays change,** the origin or scale can move. `remap` then maps
  old positions to new ones.

Skin images use their own **image pixels**: `skin.scale` converts them to CSS
px, and the skin's `anchor` (between the feet) is the point that stands on the
floor.

## Interfaces

### Overlay (`src/overlay/types.ts`)

`createOverlay()` returns:

| Member | Purpose |
|---|---|
| `size()`, `onResize(fn)` | Overlay size in CSS px. With one display, the floor is the bottom edge. |
| `screens()`, `onScreens(fn)` | The displays as a `ScreenLayout`, with each display's `bounds`, `workArea` (its floor is the bottom) and own `scale`, the overlay's `scale` and `size`, a `seq`, and the `remap` from the previous layout. Sent within ~2 s of a change. With one display: one screen whose work area is the whole overlay. |
| `windowsSupported()`, `windows()`, `onWindows(fn)`, `snapshotWindows()` | The desktop's windows, front to back, as a `WindowSnapshot` stamped with the `layoutSeq` it belongs to (Windows only; `null` elsewhere). Each window has its `id`, `rect` (visible frame), `eligible`, `maximized`, `fullscreen`, `focused`, `moving`, `topmost`, `transient` (menus and tooltips: ignore it) and `captionZone`. |
| `setWindowTracking(mode, ids?)` | What window updates are needed: `"off"` (nothing runs), `"watch"` (someone sits on these windows: updates on change, ~60 a second while windows move) or `"fast"` (someone is airborne: ~60 a second). |
| `cursor()`, `onCursor(fn)` | Global cursor position in overlay CSS px (it can be outside the overlay, e.g. over the taskbar), or `null` if unknown. |
| `setCursorFocus(rects \| null)` | Where smooth (~30 Hz) cursor updates are needed, e.g. a margin around each duck. Elsewhere they drop to ~4 Hz to save CPU. `null` (default) = everywhere. Must cover every duck. |
| `setHitTest(fn)` | `(x, y) => boolean`: is this point over a duck? Decides where the window accepts the mouse. |
| `isInteractive()` | Whether the window currently takes mouse input. |
| `cpuUsage()` | Overall CPU usage 0-100 (at most ~1 s old). |
| `userIdle()`, `onUserIdle(fn)` | The OS idle time in seconds (since the last keyboard or mouse input anywhere; never which keys), sent every ~2 s, or `null` where the OS can't tell (Linux: then it's never sent). `main.ts` passes every sample to `engine.setUserIdle`. |
| `onTrayAction(fn)`, `setTrayState(state)` | Tray in and out. |
| `show()` | Shows the window after the first render (called by `main.ts`). |

### Engine (`src/engine/`)

`startEngine({ overlay, root, ducks, limits, options?, onGameChange? })` drops in the
characters in `ducks` (one loaded skin each, in order) and returns the
`Engine` in `types.ts`:

| Member | Purpose |
|---|---|
| `addDuck(skin, invitedBy?)` | Drops in a new character, near the inviter if given its id. Returns the new id, or `null` at `limits.max`. |
| `removeDuck(id?)` | Removes that character (or the newest): it says bye and hops off. `false` at `limits.min`. |
| `setDuckSkin(id, skin)`, `setAllSkins(skin)` | Swap skins in place (with a little hop). |
| `replaceSkin(skin)` | After a reload: everyone wearing `skin.id` gets the new object. |
| `ducks()`, `duckCount()`, `duckAt(x, y)` | `{ id, skinId, name }` per character, oldest first; who's under a point (for the right-click menu). |
| `onChange(fn)` | Called once per batch of changes after characters are added, removed or change skin. |
| `setPaused`, `isPaused`, `hitTest`, `destroy` | Pause (frozen, click-through), the overlay's hit test, cleanup. |
| `setGame(id)`, `game()` | Start `"toss"`, `"crownTag"` or `"penalty"`, or stop with `null`. `game()` returns a fresh `GameState` snapshot or `null`. `onGameChange` reports switches, scores and attempts, never frames. Starting a finished shootout again replays it. |
| `setToss(enabled)`, `isTossEnabled()`, `setCrownTag(enabled)`, `isCrownTagEnabled()` | Shortcuts for Taskbar Toss and Crown Tag. Turning one off leaves any other game alone. |
| `setOptions(partial)`, `options()` | The user's `EngineOptions` (size, chattiness, sleepiness, CPU headaches, away naps, break reminders and how often (`breakEvery`), low power, climbing onto windows; `DEFAULT_ENGINE_OPTIONS`), applied live. Numbers are clamped (`breakEvery` snaps to the nearest of 30, 45, 60 or 90 minutes); junk is ignored. |
| `setUserIdle(seconds \| null)` | The OS idle time (seconds since the last keyboard or mouse input, never which keys), every ~2 s; `null` when unknown. |

`DUCK_LIMITS` is `{ min: 1, max: 5 }`; ids are never reused. The engine owns
everything inside `root`, handles pokes and drags itself (primary button only:
right-click belongs to the character menu; a press always ends, on a
window-level `pointerup`, `pointercancel` or `blur`, or a move without the
primary button, so a held character drops), and imports its own CSS.
**Behaviour work should only need to touch `src/engine/`.**

| File | What |
|---|---|
| `index.ts` | `startEngine`: the API, pointer input (poke vs. drag), cursor focus areas, CPU polling, the dev `debug` handle. |
| `duck.ts` | One character: its state machine, physics, headache meter, voice and look. Each wears its own skin. |
| `social.ts` | Group life: friendships, chat outcomes, greetings, comfort, yawns and napping together, the startle chain, walking past, bumps, bonks, cheering, 3-way meetings, parades, musings, late-night grumbles. |
| `presence.ts` | Whether the user is around, from the idle time: away naps, waking up and saying hello, break nudges. |
| `options.ts` | Merging and checking `EngineOptions`. |
| `chat.ts` | Conversations between 2 or 3 characters. |
| `parade.ts` | Follow-the-leader. |
| `pullBack.ts` | Taskbar Toss's pull-back gesture, screen selection, shot and dotted guide. |
| `toss.ts` | Taskbar Toss: the stack of cups and score. |
| `penalty.ts` | Penalty Shootout: the temporary team formation, direct aim, kick, keeper and five attempts. |
| `crownTag.ts` | Crown Tag: choosing who wears the crown, timing each turn and keeping score. |
| `voice.ts` | Picks lines (the defaults plus the skin's own) and chats, and fills in placeholders. |
| `world.ts` | Shared state: characters, chats, the parade, clocks, CPU, cooldowns, a task scheduler, per-skin caches, free spots, characters walking past each other and the bubble layout, plus the screens' layout and the window tops. |
| `surfaces.ts` | Where characters can be: the screens' work areas (anything else is a dead zone), each screen's floor, ways between screens, and the visible parts of windows' top edges (`windowParts`, a pure function: real and fake windows go through it alike). |
| `view.ts` | DOM drawing: sprite, pupils, effects, shadow and bubbles. Only writes styles that changed. |
| `loop.ts` | The frame scheduler and the engine clock (which stops while paused). |
| `metrics.ts` | Geometry per skin: the head (estimated) and the grab point (the skin's `grab`, or estimated), plus the drawing's width and each pose's top, measured from the images' pixels. |
| `tuning.ts` | **Every tunable**: timings, speeds, thresholds, physics, social chances and cooldowns, frame rates. |
| `phrases.ts` | **Every default line and chat.** They must suit any character (no props, no noises); characters add their own in `skin.json`. |

Each character runs one activity at a time:

```mermaid
stateDiagram-v2
  [*] --> enter
  enter --> fall: drops in from above
  fall --> idle: lands, then gets greeted
  idle --> walk: weighted random choice
  walk --> idle: arrived or at an edge
  walk --> chat: meets someone free
  walk --> walk: walks on past someone
  walk --> react: bumps into someone, or a clumsy one trips
  walk --> idle: turns back, or stops behind a slower walker
  chat --> walk: wander off
  chat --> sleep: agreed to nap
  chat --> parade: agreed to march
  idle --> confused: every 1-2 minutes
  confused --> idle
  idle --> parade: leads or joins follow-the-leader
  parade --> confused: the leader forgets
  parade --> idle: the line falls apart
  idle --> visit: comforts a friend, or naps next to one
  visit --> sleep
  visit --> idle
  idle --> react: poked, startled, yawning, cheering
  react --> sleep: yawned before a nap
  react --> idle
  idle --> sleep: every few minutes, sooner at night
  sleep --> idle: wakes up
  sleep --> react: poked (startled)
  idle --> headache: meter at 70+
  headache --> dazed: meter below 25
  dazed --> idle
  held --> fall: let go
  walk --> fall: hops off the end (down to a lower screen, or from a window)
  idle --> fall: its spot on a window vanished
```

Any character can be picked up (`held`, then `fall` when let go), and removed
ones play a `leave` exit (a goodbye, then a hop and fade). Blinking, eye
movement, bubbles and the headache meter run alongside the activity.

- **Headache meter (0-100):** each poke adds 22 and sustained CPU usage above
  75% adds up to 5 per second, both times the character's sensitivity. It
  decays after 2.5 calm seconds, slower during the headache but 1.7x faster
  while a friend keeps it company. The headache starts at 70 and ends below 25.
  Pokes get grumpier reactions from 40. A headache's grumbles (at most one per
  character every 10-16 s) share the budget for unprompted lines, and
  headaches that start on their own (a CPU spike) begin one after another, so
  a group headache is a moment: one or two of them say something, the rest
  just clutch their heads, and only a couple say they're better afterwards.
  Each headache gets better after its own extra pause and at its own pace
  (`headache.recoverLag`, `recoverJitter`), so a group recovers one by one,
  and afterwards its confused moments and naps wait a while (`settle()`), so
  there's no "aftershock" of everyone going "?" or nodding off at once.
- **Personality** (from `skin.json`). Multipliers (0.25-3, 1 by default):
  - `pace` scales walking speed;
  - `sleepiness` divides the time between naps and lengthens them (and makes
    yawns more catching);
  - `sensitivity` scales the meter gains;
  - `chattiness` scales how often it talks, starts chats and joins in, and
    shortens its cooldowns;
  - `bounciness` scales hops (by its square root), squash and bounces;
  - `heights` scales its own window climbs (with `climbWindows`) and how long
    it stays up on a window (see "Screens and windows");
  - `comforting` scales how often and from how far it goes to keep a friend
    with a headache company, and it goes before nearer friends;
  - `leading` scales how often it starts follow-the-leader, and shortens the
    pause after a parade it led.

  Two traits aren't multipliers:
  - `clumsiness` goes from 0 (never, the default) to 3. Now and then a stroll
    has a trip along the way (`clumsy.strollChance` × clumsiness), and a
    landing a stumble (`clumsy.landChance` × clumsiness): when dropped, hopping
    down or climbing, but not when dropping in. A slip is harmless (no meter
    gain): a lurch forward that springs back, the headache pose for about a
    second, and maybe an `oof` line. There's at most one per character every
    3 minutes (`clumsy.gap`).
  - `nightOwl` (`false` by default) turns the late-night effect around:
    sleepiness ×1.5 by day and ×1 late at night (others are ×1 by day and
    ×1.9 at night), and up to 1.5× chattier late at night (`night.owl*`).

  Characters that keep the defaults never roll the dice for any of this, so
  these traits change nothing (not even the random draws) for skins that
  don't set them. The user's `chattiness` and
  `sleepiness` options multiply everyone's.
- **Options** (`EngineOptions`, applied live by `setOptions`): `sizeScale`
  (0.7-1.5) resizes everyone in place (feet on the floor; spacing, bubbles,
  effects and hit boxes follow; anyone staying put who now overlaps someone
  moves to the nearest free spot, and chats still walking up plan their
  places again). Pixel-art skins snap to a whole number of screen
  pixels per art pixel (at least one), so they stay crisp: the 32 px pixel
  skin is 2x, 3x, 4x or 5x. `cpuHeadaches` off stops CPU load from filling the
  meter (and the CPU polling); pokes still hurt. `lowPower` runs slow motion
  (walking) at ~10 fps instead of 15 and ends a walk without the sway
  springing back. `climbWindows` (off by default) lets them climb onto
  windows by themselves (see "Screens and windows").
- **Activity awareness** (`presence.ts`) uses only the OS idle time from
  `setUserIdle`, looked at on the engine's next tick (a report never asks for
  a frame). Tunables are in `activity`.
  - *Away* (no input for 5 minutes; with `activityAwareness`): everyone's next
    nap comes within 30 s-8 min, one by one, and naps then last until the
    user is back. Over the next 10 minutes sleepiness rises (up to 3x),
    nap-near reaches twice as far, musings fade out, walks get rarer, chats
    stop halfway, confused moments wait, and sleepers sleep through CPU load.
    In practice everyone is asleep a few minutes after the user left, and the
    loop only draws the "Zzz" (~4 frames a second instead of ~13). After 15
    minutes (`activity.deepAfter`) the "Zzz" drifts at a quarter of its pace
    and only moves once a second, on whole seconds of the engine clock, so
    the whole group costs ~1 frame a second (and ~1 tick: sleepers don't
    re-check blinks, the away re-checks land on those whole seconds, and the
    CPU isn't polled).
  - *Back* (input again): sleepers wake one by one (0.5-4 s) without the usual
    waking-up line; the others perk up (a little hop, or a look at the
    cursor); one or two of them say a `welcomeBack` line, whoever is ready
    first. Only one such moment per 10 minutes; after a shorter break they
    just wake up. Nobody naps again right away, and no chat or parade starts
    for 45 s (`activity.calmAfterBack`), so the hellos are the moment.
  - *Busy* (with `breakReminders`, independent of `activityAwareness`):
    `breakEvery` minutes (30, 45, 60 or 90; 90 by default) of use without
    being away gets one `breakNudge` line from a free character (within the
    line budget), then at most one per `breakEvery` minutes. Being away (5
    minutes without input) starts the stretch over. A new interval applies to
    the stretch under way: if that's already long enough, the nudge comes at
    the next check.
  - A `null` idle time (unsupported platform) turns all of this off.
- **Group life** (`social.ts`) runs on events, never every frame:
  - a newcomer can be greeted by the nearest free character, and answers.
    An inviter gets first choice if free on the same surface;
  - `Social` remembers pairs by individual id, not skin. A finished chat
    (not a greeting) or a nap visit adds one step of closeness, a comfort
    visit two, up to three. Close friends are more likely to seek each other
    on a walk and count as nearer for naps and comfort. They can share a
    running joke and remember who helped whom at their next one-to-one
    chat. Aborted chats don't count. Removing someone drops its friendships;
    none are saved;
  - a friend walks over to keep someone with a headache company (only if it
    can get there well before the friend would be better anyway). A keen
    comforter (`comforting`) counts as nearer by that factor, is willing to
    walk that much further, and comes that much more often;
  - yawns before naps are catching, and the sleepy may lie down next to a sleeper;
  - poking one makes its neighbours jump, and theirs a moment later;
  - walking up to someone it isn't chatting with, it usually walks on past
    (drawn behind them, a little faster, the two glancing at each other),
    sometimes walks right into them (a bump) and now and then turns back;
    sleepers are tiptoed past or turned back from, never bumped, and a walker
    that catches up with a slower one going the same way stops behind it;
    a thrown character that hits someone bonks it;
  - everyone watches a character being carried, thrown or dropping in, and a
    good throw gets a cheer or two;
  - a meeting near a third free character can become a 3-way chat: the two
    start talking once they're together (the starter must get there within
    `chat.maxApproach`, 5 s) and the third walks in and joins by its own first
    line (`chat.joinWithin`, 9 s); chatting characters look at whoever is talking.
    Scripts can specify `after: "nap"` or `after: "parade"`. Only a completed
    chat can lead to the action, with everyone free on the same surface.
    A parade still needs room and respects the shared cooldown;
  - follow-the-leader: the leader marches away from its followers (only those
    already behind it join), and the line falls apart when it forgets where it
    was going. Characters with a high `leading` start one more often;
  - late at night (local clock, 11 pm to 5 am) everyone is sleepier and
    grumbles, except night owls, which are livelier and chattier then and
    dozier by day.
- **Voice:** `voice.ts` picks a line of the right category from the defaults
  plus the skin's own (weighted 2x) and fills in the placeholders. The user's
  own lines (Settings, "Dialogue": `Skin.userLines`, also part of
  `Skin.lines`) get a fixed share: when a character has some for that
  category, one of them is said 30% of the time (`voice.userShare`), however
  many other lines the category has, never the same line twice in a row. A line with
  a placeholder that has no value is skipped, and a chat is only picked when
  every line fills. Unprompted lines share a budget (at least 9 s apart, at
  most 2 shown at once); reactions to the user are always said. The user's
  chattiness setting acts on the group as setting^1.35 (`social.talkCurve`):
  the 9 s gap is divided by it, and a meeting becomes a chat with that
  chance (otherwise the pair passes, bumps or turns back, and waits a while),
  so Quiet is about half as talkative as Normal and Chatty about a quarter
  more. In company,
  each character muses and has confused moments less often
  (`social.museCrowd`, `confused.crowd`), so a crowd isn't much noisier than a
  pair. See [skins.md](skins.md#line-categories) for the categories.
- **Missing skin states** get procedural stand-ins, so an idle-only skin can
  do everything: `walk` sways and bobs the idle image, `blink` squashes the
  pupils, `confused` tilts it, `headache` jiggles it, `sleep` shuts the
  pupils and slumps, `talk` bobs and `held` swings the idle image.
- **Engine-drawn effects** look the same for every skin: pupils, floor
  shadow, sweat, throb lines, "Zzz", "?" and "!" marks, and speech and thought
  bubbles (one per character). Bubbles and marks sit just above the drawing of
  the pose shown, are drawn above every character, stay on their character's
  screen, and never overlap: newer
  ones move sideways (tail still on the head) or up. Effects follow the head
  when a side-facing skin is mirrored.
- **Spacing** between two characters uses the average of their drawn widths
  (measured from the idle images; 70% of the canvas if the pixels can't be
  read): chatting characters stand 1.18 times that apart, and one that can't
  chat meets the other when the drawings touch. Nobody stands or lies on top
  of anyone: walks end on a free spot (`World.freeSpot`), chat and visit spots
  must be free (`World.spotFree`), and an idle character that ends up on
  someone (after a landing, say) steps aside. One stopped on top of someone
  staying put (a headache, a daze, a reaction or a chat stopped it mid-pass)
  shuffles on to the nearest free spot right away, the way it was going
  first, without stopping what it's doing (`Duck.updateShuffle`); one that
  turns back or stops behind a slower walker while on top of someone walks
  off them instead of standing there; parade
  slots, bunching-up spots and the march's end skip over anyone outside the
  parade. A spot someone is on its way to
  (a visitor's or a chat's spot, or where it steps aside to:
  `Duck.destination()`) counts as taken when anyone else picks where to go.
  A visitor whose spot beside its friend gets taken goes round to the other
  side once (`social.visitFlips`). With both sides taken (then, or from the
  start), a nap visit lies down at the free spot nearest its friend if that's
  within 1.5 gaps (`social.napNearGaps`; on its own side if one is about as
  near, so it doesn't walk across its friend); else the visit is called off
  and it doesn't nap for 20-60 s (`social.napNearRetry`), so it doesn't lie
  down short of the group. So it never goes back and forth. Walking past each other is
  the only overlap, and it's brief; the one on the move (a passer-by, or
  someone on its way to a chat, a friend or its place in line) is drawn
  behind. The stacking is worked out from all the passes at once
  (`World.restack`), so with three in a row every walker stays behind
  whoever it walks past, and a character being carried is drawn above all
  the others.
- **Pixel art** (skins with `pixelArt`) is drawn crisply: no rotation and no
  squash and stretch, the canvas placed on whole screen pixels, and
  `image-rendering: pixelated`. Motion shows as whole-pixel shifts instead:
  the walk's bob, hops, a 1 px hop per beak flap for skins without a talk
  image, and a small sideways shift while dangling
  (`pixelArt.swingShift`). Stand-ins that rotate or squash (the confused
  tilt, the headache jiggle, a sleeping slump) don't show, and the springs
  behind them settle at once, so they don't ask for frames. Effects and
  bubbles look the same as for any skin.
- **Picking up:** a carried character hangs from its grab point (the skin's
  `grab`, mirrored with the drawing, or else a point near the top of the head
  above the feet) and swings like a pendulum; let go, it keeps the pointer's
  momentum. Picking up and letting go start from where the character is
  drawn, so nothing jumps.
- **Games** start from the tray or **Settings → Games**. `setGame` cancels
  any current press and removes the old game's board before switching.
- **Taskbar Toss** (`toss.ts`, `pullBack.ts`): a drag pulls the character
  back instead of dangling it. Pulling sideways adds lift because
  the taskbar leaves little room to pull down. The guide uses the same `fly`
  step as falling, only on pointer moves. A shot uses the chosen screen's
  floor and walls, not window tops. Cancelling, pausing or changing screens
  during a pull drops the character without firing. Each physics step checks for cup hits,
  bottom row first so a lost support topples the cups above it. Only
  tumbling cups need extra frames. The sign, cups and dots don't take clicks.
- **Crown Tag** (`crownTag.ts`): `Duck.poke` still
  gives the usual reaction. Poking the crowned character within 3 s earns
  a point and passes the crown to someone else. A wrong poke or timeout
  resets the streak. With one player, the crown hides for 0.9–1.7 s
  between turns; poking early breaks the streak. Only grounded characters
  count, not those passing behind someone. If the target leaves or can't
  be poked, the game picks again without penalty. The crown and score
  follow the drawn pose and reserve space in the bubble layout, not the
  hit test. The engine clock wakes for whole seconds on the countdown and
  the end of a solo wait, never for extra animation frames.
- **Penalty Shootout** (`penalty.ts`): the goal and spot stay fixed on the
  first pet's screen for five kicks. The `penalty` activity pauses wandering
  while `posePlayer` places the real views and their hit boxes on the pitch.
  Dragging from a spectator swaps it with the kicker. The pitch, ball and
  keeper (a borrowed pose) add no hit areas or characters.
  - The pointer maps directly into pitch coordinates. The guide and the
    football use the same arc. A short drag, cancelled press or release
    beyond the aiming area doesn't cost a shot.
  - The keeper leans, shuffles towards a held aim at a limited speed, then
    commits on release. The kicker runs up and the keeper dives during the
    last part of the flight. Only arrival at the goal counts: outside the
    posts or above the bar is a miss, within reach of the keeper is a save,
    otherwise it's a goal. Net movement, rebounds and spectator reactions
    run on the engine clock and can't score again.
  - A layout change or removal of the kicker cancels an unresolved kick.
    At full time or on exit the pets resume normal life on their own screens.
    The final score stays until replay or exit.
- **Screens and windows** (`surfaces.ts`): characters live on *surfaces*:
  each screen's floor (the bottom of its work area, from the overlay's
  `screens()`) and, on Windows, the visible parts of windows' top edges. Each
  character is on one surface. Walking, spacing and group life (chats,
  greetings, parades, visits, yawns, startles, walking past) only involve
  characters on the same surface; eyes, cheers and the line budget are
  shared. Anything outside the screens' work areas is a dead zone: a wall for
  walking, falling and bubbles. With one screen and no windows there's just
  the one floor (the overlay's own), so none of this comes into play.
  - *Between screens:* a stroll that would go past the end of a floor
    sometimes goes on (`screens.acrossChance`, `hopChance`): across to a floor
    at the same height (within 4 px), or a little hop down to a lower one (at
    most 700 px; it meant to, so no "oof"). A higher floor, or no screen
    beyond, and it turns around as at any edge. Newcomers drop in on the
    primary screen, or on the inviter's screen for **Invite a friend**. A
    character dragged or thrown normally onto another screen lands and stays there.
  - *Screens change* (`onScreens`; the newest `seq` wins): everyone moves with
    the overlay (`remap`) and with their screen; anyone whose screen is gone
    drops in again on the primary (without a greeting).
  - *Falling* lands on the first surface below the feet (newcomers: their
    floor only), on a window top only if there's a free spot for it there.
    While carried, its feet can't go below the floor of the screen under
    the pointer.
  - *Window tops* (`windowParts`): the top edge of an eligible window that
    isn't maximized or fullscreen, without its caption buttons
    (`captionZone`), without whatever a window in front covers (the edge, or
    the room above it for the tallest character), only where a screen shows
    it, and at least one character wide. Small popups (`transient`) are
    ignored. Up there a character sits, naps, muses, looks around and strolls
    a little, never walking off. Its body never hangs over an end, and its hit
    area stays above the edge.
  - *Riding:* when its window moves or resizes, it moves along (keeping its
    offset from the window's left edge, clamped into the visible part), one
    frame per update. If its spot goes (closed, minimized, maximized, covered,
    no room above), it falls. After 1-5 minutes (`windows.stay`, longer for
    sleepy, shorter for bouncy characters, times `heights`) it walks to an end
    that isn't next to the caption buttons and hops down.
  - *Tracking* (`setWindowTracking`): `fast` while someone is carried, falling
    or about to hop off (with a fresh `snapshotWindows()`; window tops catch
    no one until it arrives), `watch` with the windows someone sits on, else
    `off`. Window and screen events never ask for a frame unless someone moved.
  - *Climbing* (`climbWindows`, off by default; `climb` tunables): every
    30-60 s, now and then (about once per 10+ minutes across everyone, and
    never while someone is up on a window), a free character standing on a
    floor (bouncier ones more often; each one's own climbs times its
    `heights`, through the chance (`Social.climbLean`) and the pick, so the
    others' stay as they were) says so (`windowClimb`), crouches, and
    hops up onto the nearest window top on its screen that's within reach
    (at most 700 px up and 900 px sideways) with room for it: never the
    window the user is using (`focused`), nor a `moving`, `transient`,
    maximized or fullscreen one. The hop is the throw physics, aimed to clear
    the edge and come down on its spot; up there everything above applies
    (no `windowLand` line: it climbed). A fresh `snapshotWindows()` is asked
    for only right before a climb, so tracking stays `off` at rest. With the
    option off nothing of this runs.
- **Pause** stops the clock; paused characters are frozen and click-through.
- **Performance:** each frame of the transparent full-screen overlay costs
  ~10-15 ms of CPU across the WebView2 processes, almost all of it the
  browser's own frame pipeline (compositing and presenting the window), so it
  hardly depends on what changed; the engine's own work is ~0.5 ms of it. So
  the loop only draws while something moves: every frame for fast motion
  (dangling, falling, hops, big bounces), ~15 fps for walking, eye tracking,
  headaches and the end of a stride, a frame per beak flap while talking, 5
  fps for "Zzz", and otherwise it sleeps until the next event, such as a
  blink. Such a wake-up runs in a timer without asking for a frame (the
  browser only draws if it changed something), and the characters' idle
  timers (blinks, glances, idle decisions, "Zzz" steps) fall on a shared
  0.25 s grid (`loop.idleGrid`) so they share frames. Effects are animated by
  the loop; the only CSS animation is a short bubble pop (CSS animations make
  the compositor draw at full rate), and hidden bubbles leave the compositor.
  Social behaviour is event-driven and timed by a scheduler on the engine
  clock. Five characters at rest wake the loop ~2.3 times a second: ~0.35% of
  a 12-thread Windows PC (0.07% paused). With five characters someone is
  walking most of the time, so walking frames are ~90% of all frames and
  everyday life costs ~1.5%. A smaller overlay window doesn't help (a 300 px
  strip saved only ~6% of walking CPU: the per-frame cost is fixed pipeline
  overhead in the WebView2 GPU and renderer processes, not area), and frames
  that change nothing are rare (~0.5%), so the only lever is the number of
  frames. Low power mode cuts them by a third (simulated, 5 characters:
  walking 15.2 -> 10.1 frames/s, everyday life 13.6 -> 9.0), and while the
  user is away everyone sleeps (~4 frames/s for the "Zzz", ~1 after 15
  minutes). Screens and windows add no frames of their own: only a character
  riding a window that's being dragged gets one frame per window update.
- **Dev tools:** in dev builds, `window.ponkotsu.engine.debug` has `ducks()`
  (a snapshot), `trigger(i, what)` (`"confused"`, `"sleep"`, `"nap"`,
  `"yawn"`, `"headache"`, `"poke"`, `"parade"`, `"muse"`, `"arrive"`,
  `"drop"`, `"walk"`, `"stand"`, `"calm"`, `"wake"`, `"hop"` (down from its
  window, or off the end of its floor to another screen), `"climb"` (up onto
  a window within reach now, whatever the option), `"slip"` (a clumsy
  stumble, whatever its clumsiness), `"seek:<id>"`),
  `meet(a, b, c?)` (a chat), `throwAt(i, j)` (a bonk), `launch(i, x, y, vx?,
  vy?)` (drop or throw it from a point), `setCpu(percent | null)`,
  `setNight(0..1 | null)`, `setWidth(px | null)` (a pretend resize),
  `setScreens(list | layout | null)` and `setWindows(list | snapshot | null)`
  (fake screens and windows in the overlay's shapes, used instead of the real
  ones while set: plug screens in and out, move, cover or close windows; a
  list, even `[]`, keeps the fakes on and `null` goes back to the real ones;
  windows are copied, so moving one in place and calling again works),
  `surfaces()` (every floor and window top, and who's on it),
  `setTimeScale(n)`, `setIdle(seconds | null)` (pretend idle time, fixed
  until changed: e.g. 1000 = away, then 0 = back), `presence()` (away, how
  sleepy, the stretch of use, the welcome and nudge timers) and `tuning` (the
  live tunables).

### Skins (`src/skins/`)

- `scanSkins()` returns a `SkinCatalog`: usable `skins` (one per id; a valid
  user skin replaces the bundled one) and `broken` ones with error messages.
- `loadSkin(entry, userLines?)` returns a `Skin`: image URLs, canvas size,
  scale, anchor, eye style and the usable states (`idle` is always there),
  plus `pixelArt` (draw crisply) and `grab` (where it hangs when picked up,
  or `null` for the engine's estimate). `userLines` (the user's own lines for
  this skin, from Settings → Dialogue) are added to its `lines`, and also
  kept in `Skin.userLines` so the engine can pick them more often.
- `resolveState(skin, "walk")` gives the frames, fps and eye positions to
  draw, falling back to `idle` when the skin lacks the state.
  `frameAt(state, elapsedMs)` picks the frame of a looping state.
- Each `Skin` also carries the character's voice and personality, always
  filled in: `character` (`kind` and `prop`, `null` when unknown),
  `personality` (eight multipliers, `1` by default, plus `clumsiness`, `0` by
  default, and `nightOwl`, `false` by default; `DEFAULT_PERSONALITY`),
  `lines` (its own lines per
  category, added to the engine's defaults) and `chats` (conversations it can
  start, normalised to `{ with, people, lines, after? }`). `LINE_CATEGORIES` in
  `types.ts` is the canonical list of line categories, and `LINE_TOKENS` the
  placeholders. Problems in these fields are warnings: the skin stays usable.
  The format is in [skins.md](skins.md#voice-and-personality).
- `customLines.ts` handles the user's own lines: `customLinesFor` keeps the
  usable ones for a skin (known categories, placeholders that can work
  there), `mergeLines` adds them to the skin's own (without repeats), and
  `newLineProblem` is the settings window's check for a new line (at most 40
  characters, `{other}` and co. only in the categories that involve another
  character, `{prop}` and `{kind}` only for characters that have them, no
  repeats).

### Tray and right-click menu (`tray.rs`, `src/duckMenu.ts`, `main.ts`)

The tray menu is built in Rust from the state the frontend reports with
`set_tray_state`, after every change:

- **Add ▸**: each usable skin, then "Surprise me" (a random skin, preferably
  one that isn't out yet). Disabled at the maximum.
- **Remove ▸**: each character that is out; same-named ones are numbered
  ("Ice Pack 1", "Ice Pack 2"). Disabled at the minimum.
- **Change everyone to ▸**: each skin (checked when every character wears it;
  invalid ones greyed out), then "Reload skins".
- **Taskbar Toss**, **Crown Tag**, **Penalty Shootout**: a game
  can start with at least one character out and the engine running. It can
  still be ended while paused.
- **Pause / Resume**, **Settings…**, **Open skins folder**, **Quit Ponkotsu**.
  The tooltip says how many characters are out.

Clicks come back to the frontend as `tray-action` events, except
"Settings…", "Open skins folder" and "Quit", which Rust handles. `main.ts`
runs the actions one at a time; menu ids that aren't the tray's are ignored
by the Rust handler.

Right-clicking a character opens a native popup menu, built with Tauri's JS
menu API (`src/duckMenu.ts`): **Invite a friend** (a surprise guest on that
screen, disabled at the maximum), **Change to ▸** (each usable skin, the
current one checked), **Remove** (disabled at the minimum) and **Settings…**.
`engine.duckAt(x, y)` finds the character under the cursor. The overlay never
shows the browser's context menu.

### Settings (`src/settings.ts`)

The overlay keeps `ponkotsu.settings` in localStorage. For example, with
`options` shortened to one setting:

```json
{
  "version": 3,
  "ducks": ["ice-pack", "capybara"],
  "options": { "sizeScale": 1 },
  "theme": "system",
  "bests": { "toss": 6, "crownTag": 12, "penalty": 4 }
}
```

`main.ts` saves the line-up (one skin id per character, in order), the
options as the engine applied them (numbers clamped) and the theme when
they change. On startup, skins that no longer exist become the
default skin (`ice-pack`), and the list is cut or padded to the engine's
limits. v2 settings (`{ version: 2, ducks }`) get the default options; v1
settings (`{ skinId, ducks: count }`) are migrated to `count` copies of
`skinId`. Fields the code doesn't know are kept, inside `options` too, and
options of the wrong type fall back to their default. Missing themes
follow the system. `recordBest` saves only improvements: the most cups in
one throw (`lastThrow`), longest Crown Tag streak (`streak`) and most goals
in five shots (`score`). Missing records start at zero. The current game,
score, pause state and friendships never carry over to a new launch.

### Settings window (`settings.html`, `src/settings-ui/`)

A normal, decorated window (label `settings`, title "Ponkotsu settings",
834×840, fitted to the work area and resizable down to 360×400) opened from the tray's **Settings…** or a
character's right-click menu (`open_settings`). If it's open already, it's
focused; one that can't be brought back (gone, or its page closed by a
`window.close()` in it, which on Windows destroys only the webview) is
replaced by a fresh one. It's created when opened and destroyed when closed, so it costs
nothing the rest of the time, and closing it never quits the app. The header
shows the current game and pause status on every tab. Rust paints the
system background at startup; the saved `theme` (`system` by default,
`light` or `dark`) also changes the skyline (`skyline.svg`).

**One writer.** The window never saves anything itself. The overlay page
(`main.ts`) is the only writer of the settings and of the user's lines; the
two pages talk with Tauri events (types and wrappers in `ipc.ts`,
`settingsBus`):

```mermaid
sequenceDiagram
  participant W as Settings window
  participant M as Overlay page (main.ts)
  participant R as Rust
  W->>M: settings:get
  M->>W: settings:state (with skins)
  W->>M: settings:set (add-duck, change-duck, set-all-skins or remove-duck)
  M->>M: update line-up, save and update tray
  M->>W: settings:state
  W->>M: settings:set { type: "options", options }
  M->>M: engine.setOptions, save to localStorage
  M->>W: settings:state
  W->>M: settings:set { type: "lines", skinId, category, lines }
  M->>R: write_custom_lines
  M->>M: reload that skin, engine.replaceSkin
  M->>W: settings:state
```

- The window asks for `settings:state` once a second until it gets a reply
  with `skins`. After five seconds it shows recovery steps but keeps asking.
  The overlay sends the catalogue on startup, on `settings:get`, after
  a successful reload and when a skin image fails to load. `skinProblems`
  lists the reasons for any skipped skins.
- `settings:state` carries the current line-up and any `characterError`,
  the pause flag, theme, game, best scores, any skin reload result,
  the options in effect, whether the OS reports the
  idle time (`activitySupported`) and whether the desktop's windows can be
  seen (`windowsSupported`: Windows only), the user's lines, why
  `custom-lines.json` can't be used (if so) and the last error. Each
  `SettingsSkin` includes the id, name, source, `builtIn` grouping, kind
  and prop, personality, lines, `pixelArt` and the preview poses and eyes
  from `previewArt`. Only the walk needs more than the first frame.
- **Characters** (`characters.ts`) manages the line-up by individual id,
  even for identical skins. **Change everyone** uses the same picker to
  apply one skin to the entire line-up in place (`engine.setAllSkins`).
  The searchable library groups bundled skins
  and local skins marked `library: "built-in"` without changing their source
  or override rules. `portrait.ts` draws the poses with their own pupils.
  Only the hovered or focused portrait previews walking. Pausing, hiding the
  window or tab, or requesting reduced motion stops that preview.
- **Games** (`games.ts`) starts, stops or replays games on the overlay.
  The smaller `settings:game` event keeps scores up to date without sending
  the catalogue or custom dialogue again on every hit.
- **Dialogue** (`lines.ts`) uses the engine's `fill` for the live speech
  preview. It tries a partner from the line-up first, then the library.
- Changes run in the same queue as the menu actions. The window keeps a
  control's new value until its own change comes back (at most 1.5 s), so an
  older state can't undo it, and the size slider sends at most 10 changes a
  second while it's dragged.
- **Reset preferences** (after a confirmation) restores `DEFAULT_ENGINE_OPTIONS`
  and the system theme, and turns autostart off. The user's line-up, lines
  and personal bests are kept.
- **Start Ponkotsu when I sign in** is the one exception to the single
  writer: the window reads and sets it with the `autostart_enabled` and
  `set_autostart` commands (`autostart.rs`, on top of
  `tauri-plugin-autostart`), and the OS keeps it (see
  [Platform notes](#platform-notes)). Turning it off leaves no trace.
- **Gentle break reminders** come with a **Remind me every 30 / 45 / 60 /
  90 min** choice: the engine's `breakEvery` option, in minutes, 90 by default
  (so Reset gives 90), saved in `options` like the others. It's hidden while
  the reminders are off.
- When the OS can't report the idle time, **Preferences** disables "Notice
  when I'm away" and "Gentle break reminders", hides the interval and
  explains why.
- **Climb onto windows** (Preferences; the engine's `climbWindows`
  option, off by default, saved in `options` like the others): now and then a
  character hops up onto a window by itself, never the one the user is using.
  Where windows can't be seen (macOS, Linux) the switch is disabled with an
  explanation.

**Your lines** live in `<appDataDir>/custom-lines.json` as
`{ "<skin id>": { "<category>": ["..."] } }`. `main.ts` reads it at startup
and on **Reload skins**, and `loadSkin` adds a skin's lines to its own (and
lists them in `Skin.userLines`, which the engine picks more often), so every
character wearing that skin says them. Saving a change rewrites the whole file
(atomically) and reloads that skin if it's in use, which applies at once. The
window checks each new line (`newLineProblem`) and allows 20 of the user's
lines per character and category. Rust only checks the shape and size limits
(256 KB, 200 characters a line, 100 lines a category...). A file that can't be
read (hand-edited into invalid JSON, say) is never overwritten: the user's
lines are left out and the window explains how to fix it. Categories the app
doesn't know are kept in the file.

### Rust commands and events (`src/ipc.ts`)

| Command | Returns |
|---|---|
| `overlay_ready` | Shows the window and makes it click-through (on Windows it's made click-through and opted out of full-screen detection before it's shown). |
| `overlay_cursor` | `[x, y] \| null`: the cursor in overlay CSS px. |
| `overlay_screens` | The displays as a `ScreenLayout` (the backend's own `seq`), as last sent with `overlay-screens`. |
| `set_cursor_focus { areas }` | Sets the full-rate cursor areas (`Rect[] \| null`). |
| `windows_supported` | `boolean`: whether windows can be tracked (Windows only). |
| `windows_snapshot` | A fresh `WindowSnapshot` (with the backend's screens `layoutSeq`), or `null` where unsupported. |
| `set_window_tracking { mode, ids }` | `"off"`, `"watch"` (with the windows someone sits on) or `"fast"`. |
| `qa_test_window { command }` | For tests only (debug builds on Windows; an error elsewhere): `{ op: "open", x, y, width, height }` (returns the id), `move`, `resize`, `animate`, `minimize`, `restore`, `maximize`, `unmaximize`, `raise`, `lower`, `close` or `closeAll`. |
| `cpu_usage` | `number` (0-100). |
| `user_idle` | `number \| null`: the OS idle time in seconds right now, `null` where the OS can't tell. |
| `list_skins` | Every skin folder (bundled first, then user): `{ id, source, path, manifest, error }`. |
| `open_skins_folder` | Creates and opens `<appDataDir>/skins`; returns its path. |
| `read_custom_lines` | The user's lines (`{}` when there's no file yet); an error message if the file can't be used. |
| `write_custom_lines { lines }` | Replaces `custom-lines.json`; an error message over the size limits. |
| `open_settings` | Opens the settings window, or focuses it. |
| `autostart_enabled` | `boolean`: whether Ponkotsu starts when the user signs in (as the OS reports it). |
| `set_autostart { enabled }` | Turns it on or off; returns the new state. On Windows, on writes the quoted path; off removes every trace (also the `StartupApproved` mark). |
| `save_focus`, `restore_focus` | Around a popup menu: remember the focused window, then give it the focus back if the overlay took it (Windows; no-ops elsewhere). |
| `set_tray_state { state }` | `{ ducks: [{ id, skinId, name }], paused, game, canAdd, canRemove, skins: [{ id, name, error? }] }`. `game` is a game id or `null`. |

The settings window also calls `plugin:app|version`.

| Event | Payload |
|---|---|
| `overlay-cursor` | `[x, y] \| null`, sent only when the cursor moves. |
| `overlay-screens` | A `ScreenLayout`, to the overlay whenever the displays change (added, removed, moved, resized, rescaled, a taskbar moved), measured against where the window really is. |
| `overlay-windows` | A `WindowSnapshot`, to the overlay only while window tracking is on and only when something changed (Windows only). |
| `user-idle` | `{ seconds: number \| null }`: the OS idle time, to the overlay about every 2 s (Windows and macOS; never sent elsewhere). |
| `tray-action` | `{ type: "add-duck", skinId }` (`null` for "Surprise me"), `{ type: "remove-duck", duckId }`, `{ type: "set-all-skins", skinId }`, `{ type: "toggle-game", game }` (game id), `{ type: "set-paused", paused }` or `{ type: "reload-skins" }`. "Settings…", "Open skins folder" and "Quit" are handled in Rust. |
| `settings:get` | Settings window → overlay page, no payload: please send `settings:state` with the skins. |
| `settings:set` | Settings window → overlay page: `add-duck`, `remove-duck`, `set-all-skins`, `reload-skins` or `set-paused` as above, `{ type: "change-duck", duckId, skinId }`, `{ type: "set-game", game }` (game id or `null`), `{ type: "theme", theme }`, `{ type: "options", options }`, `{ type: "reset" }` or `{ type: "lines", skinId, category, lines }`. |
| `settings:state` | Overlay page → settings window: `{ ducks, characterError, paused, theme, game, bests, reloadMessage?, options, activitySupported, windowsSupported, customLines, customLinesError, error, skins?, skinProblems? }`. |
| `settings:game` | Overlay page → settings window: `{ game, bests }`, where `game` is the current `GameState` snapshot or `null`. |

## How click-through works

The window covers every screen's work area, so it must let clicks through except
on ducks. Operating systems can only make a whole window click-through, and a
click-through window gets no mouse events, so:

1. Rust samples the global cursor (~30 Hz) and emits `overlay-cursor` when it
   moves: at full rate inside the engine's cursor-focus areas, ~4 Hz
   elsewhere, and at once when it leaves them.
2. `src/overlay/` runs the engine's hit test on every cursor update and every
   100 ms (ducks move under a still cursor too).
3. `ClickThroughController` calls `setIgnoreCursorEvents` only when the
   answer changes. It never toggles more than every 100 ms, never with two
   calls in flight, and waits 150 ms before going back to click-through
   (rapid toggling crashes some platforms).
4. While a mouse button pressed inside the overlay is held, the window stays
   interactive, so drags never get cut off.

## Platform notes

- **Privacy:**
  - The idle time is the only thing Ponkotsu learns about the user's
    activity: how long since the last keyboard or mouse input, from the OS. It
    never reads which keys are pressed and never hooks the keyboard.
  - On Windows it also learns where the desktop's windows are, so the
    characters can sit on them: positions, sizes and a few flags (maximized,
    full-screen, focused, moving, topmost), and only while someone needs them.
    Never titles, contents or process names. Window class names are read only
    to recognise the shell's desktop, taskbars, menus and tooltips; process
    ids only to recognise Ponkotsu's own windows.
  - Nothing leaves the computer, and nothing about windows is logged.
- **Windows: the overlay over several displays.**
  - The overlay is one window over the bounding box of every display's work
    area (`screens.rs`; a box over 16384 px falls back to the primary
    display).
  - Before it's ever shown it's made click-through and gets the shell
    property `NonRudeHWND`. Windows treats a topmost window that covers its
    whole display as a full-screen app, even when it isn't in the foreground:
    notifications go quiet and that display's taskbar drops behind other
    windows. That would happen with stacked displays, a bigger secondary
    display without a taskbar, or one display with an auto-hidden taskbar.
    `NonRudeHWND` opts the overlay out.
  - A window has one DPI: that of the display it overlaps most. On displays
    with another scale, positions, clicks and the eyes stay exact, but
    characters look `overlay scale / display scale` times their usual size
    there.
  - When the overlay's DPI changes, tao resizes it to keep its logical size,
    so the refit loop puts it back (at most 3 forced refits per 2 s; the 2 s
    poll also corrects a window that isn't where it should be).
- **Windows: window tracking** (`windows_watch.rs`).
  - **`off`** (the default): nothing runs, not even a thread.
  - **`watch`**: out-of-context WinEvent hooks for rare events only
    (foreground, move/size start and end, minimize, show/hide/destroy of
    listed windows, cloak) plus a 4 Hz poll, ~60 Hz while any window moves.
    No system-wide `LOCATIONCHANGE`, which fires on every mouse move.
  - **`fast`**: ~60 Hz.
  - **A scan** walks the z-order once (~0.05 ms for ~550 windows).
    - It skips invisible, minimized, cloaked (other virtual desktops),
      click-through and shell-desktop windows, and the overlay itself.
    - It reads each window's visible frame (`DWMWA_EXTENDED_FRAME_BOUNDS`).
  - **Which windows count:**
    - **Eligible** windows are normal app windows: not tool windows, unowned
      (or on the taskbar), with a caption or a sizing frame, at least
      100×50 CSS px. Ponkotsu's settings window is listed but never eligible.
    - **Transient:** menus, tooltips and small caption-less popups.
  - **Caption zone:** a fixed 154 epx × the window's display scale, mirrored
    for right-to-left windows. `DWMWA_CAPTION_BUTTON_BOUNDS` is avoided: it's
    a cross-process call (~58 µs) that could hang on a hung app.
- **Windows: focus, cursor, idle time and autostart.**
  - `focusable: false` makes the window `WS_EX_NOACTIVATE`, so clicking a
    duck never steals focus from the user's app.
  - The cursor is read with `GetCursorPos` straight from the watcher thread.
  - A popup menu has to activate its window, so the right-click menu is
    wrapped in `save_focus` / `restore_focus`, which give the focus back to
    the user's app afterwards.
  - The idle time comes from `GetLastInputInfo` and the tick count
    (wrap-safe).
  - Autostart is a `Ponkotsu` value under
    `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` holding the quoted
    path of the executable. The plugin writes it unquoted with a trailing
    space, which breaks for paths with spaces such as `C:\Program Files\...`,
    so `set_autostart` rewrites it.
  - The plugin tries `HKLM` first, which only works when the app runs as
    administrator.
  - Enabling it also marks it enabled under
    `...\Explorer\StartupApproved\Run`, which Task Manager's Startup apps
    uses; turning it off there turns the switch off too. Turning it off in
    Ponkotsu removes both.
- **macOS and Linux** (pending: the code below is kept, but there are no
  builds or releases yet; see [ROADMAP.md](ROADMAP.md#macos-and-linux-pending)):
  the overlay covers the primary display's work area only, and windows aren't
  tracked (`windowsSupported()` is false).
- **macOS:** transparency needs `macOSPrivateApi` (so the app can't go on the
  Mac App Store). No Dock icon: `LSUIElement` in `src-tauri/Info.plist`, plus
  the Accessory activation policy. `acceptFirstMouse` lets the first click
  reach a duck. The window shows on all Spaces. The idle time comes from
  `CGEventSourceSecondsSinceLastEventType` (CoreGraphics). Autostart is a
  Launch Agent in `~/Library/LaunchAgents`.
- **Linux:** needs X11 and a compositor for transparency. On Wayland the app
  sets `GDK_BACKEND=x11,wayland` (unless already set) to use XWayland, because
  native Wayland can't position windows, keep them on top or report the
  global cursor. Under XWayland the cursor is only known over X11 windows, so
  grabbing ducks is best-effort there. The tray needs
  `libayatana-appindicator3`. GTK shrinks non-resizable windows, so the
  window's min and max size are pinned to the work area. There's no idle time
  (it would need extra system libraries), so activity awareness and break
  reminders are unavailable. Autostart is a `.desktop` file in
  `~/.config/autostart`.

## Developing

- `npm run tauri dev` runs the app with hot reload. Webview console messages
  are forwarded to the terminal. Vite serves both pages: the overlay at `/`
  and the settings window at `/settings.html`. Vite announces HTML reloads
  to both pages. A settings-only reload must leave the overlay's engine and
  tray and settings listeners running. The watcher skips the top-level
  `skins/` artwork, not `src/skins/`: a stale loader export can stop the
  overlay before it connects the tray or answers Settings.
- In dev builds, `window.ponkotsu` (overlay, settings, engine, catalog, the
  loaded `skins` and the user's `customLines`) is available in the overlay's
  dev tools console: **Shift+right-click** a character, then Inspect (a plain
  right-click opens the character's menu). The settings window is a normal
  page: right-click it, then Inspect.
- For tests on Windows, `window.ponkotsu.qa.testWindow` opens small test windows
  to sit on (`open(x, y, w?, h?)` returns an id; `move`, `resize`,
  `animate(id, x, y, ms?)`, `minimize`, `restore`, `maximize`, `unmaximize`,
  `raise`, `lower`, `close`, `closeAll`; overlay CSS px).
  - They're untitled, never take the focus and aren't on the taskbar.
  - "Maximized" is the style bit Windows reports (`IsZoomed`), so nothing gets
    activated.
  - They all close 60 s after the last call. Debug builds only.
- To drive the webviews from scripts on Windows, start the app with
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222` and use
  the Chrome DevTools Protocol (each window is its own target; see
  [testing.md](testing.md#testing-in-the-running-app)).
- Turning on "Start Ponkotsu when I sign in" in a dev build registers the dev
  executable (`target\debug\ponkotsu.exe`). Turn it off again afterwards.
- For measurements, debug builds read `PONKOTSU_OVERLAY_STRIP=<px>` at
  startup: the overlay then covers only the bottom `<px>` CSS px of the work
  area (same floor line; anything higher is clipped). Only with one display;
  release builds ignore it.
- For testing, debug builds read `PONKOTSU_OVERLAY_FULL_MONITOR=1` at startup.
  - The overlay then covers the primary display's whole bounds, taskbar
    included, as one screen whose floor is the display's bottom edge, whatever
    other displays exist. That's the layout an auto-hidden taskbar gives.
  - It checks that Windows doesn't treat the overlay as a full-screen app
    (`NonRudeHWND`): notifications stay on and the taskbar stays on top.
  - It's logged once at startup, and release builds ignore it.
- Checks (the same as CI), the engine simulator and testing in the running
  app: see [testing.md](testing.md).
- The macOS and Linux builds are pending. Linux needs the usual Tauri build
  dependencies, including `libwebkit2gtk-4.1-dev` and
  `libayatana-appindicator3-dev` (tray); see [ROADMAP.md](ROADMAP.md#macos-and-linux-pending).
