# Ponkotsu

**Little cartoon characters with a permanent headache who live along the top of your taskbar.**

*Ponkotsu* (ポンコツ) is Japanese slang for a lovable klutz (literally "a clunker").

<p align="center">
  <img src="docs/images/demo.gif" width="960" alt="Four characters on a taskbar and a window: Ice Pack asks Capybara where its ice pack is (it's on its head), Night Owl yawns and naps on top of the window, Tree Frog climbs up beside it and later hops back down, and the cursor pokes Ice Pack three times until it gets a headache, then it recovers">
</p>

[Install](#install) · [Using Ponkotsu](#using-ponkotsu) · [Skins](#skins) · [Build from source](#build-from-source) · [Contributing](#contributing) · [Roadmap](docs/ROADMAP.md)

Ponkotsu is a free desktop pet for **Windows 10 and 11** with [open-source code](#license). This build includes 21 characters. They nap, wander and get confused, and if you poke one too often, its headache gets worse. Have up to five out at once and they'll greet each other, chat and nap side by side.

## Features

- 🦆 **Lives on your taskbar.** Characters drop in from above, then waddle along the top of your taskbar and turn around at the edges. They blink, stop every minute or two to wonder (a "?" or a thought like "...huh?"), and nap every few minutes (Zzz).
- 👯 **Up to five at once.** Pick by portrait and personality in **Settings → Characters**, add from the tray, or right-click someone and choose **Invite a friend**. Ponkotsu remembers your line-up.
- 🎭 **Personalities.** Each character walks, naps, talks and bounces in its own way, and some are harder to give a headache than others. Capybara is slow and unbothered, Pixel is fast and jittery, Ice Pack gets headaches easily, Night Owl livens up after dark, Red Panda is a bit clumsy, and Corgi Pup loves leading parades.
- 💬 **Their own voices.** The original 17 have about 200 lines each, plus banter for particular pairs. The four newcomers add a few lines of their own to the shared dialogue. It's all in speech bubbles: there's no sound.
- 🏘️ **Group life.** When a few are out, they:
  - greet newcomers and chat in twos and threes
  - make friends over chats, naps and comfort visits, seek each other out and pick up little running jokes
  - sometimes do what they just agreed on: curl up for a nap or set off on a parade
  - comfort a friend with a headache (it helps!)
  - catch each other's yawns and nap side by side
  - jump when you poke a neighbour
  - walk past each other, now and then bump right into someone, and tiptoe past sleepers
  - cheer and watch when you throw one, and get bonked if it hits them
  - start follow-the-leader parades that fall apart when the leader forgets where it was going
  - get sleepier, and a bit grumbly, late at night
- 👉 **Pokeable.** Click a character and it hops with a "!" or a "can I help you?". Keep poking and it gets grumpier; poke one that's napping and it wakes up startled.
- 🤕 **Headache meter.** Pokes push it up fast, and a busy CPU (above ~75% for a while) adds to it slowly. Too much and it shakes, sweats and moans "my head...". Every character suffers in its own style, from a jiggling ice pack to dizzy spiral eyes. Leave it alone and it slowly recovers, a little dazed.
- ✋ **Pick it up and throw it.** Drag a character and it dangles and swings from your cursor. Let go, or fling it, and it bounces off the screen edges and lands with a squash.
- 🥤 **Taskbar Toss.** Pull a character back, aim along the dots and let go. See how many paper cups you can knock down in one throw.
- 👑 **Crown Tag.** Poke the character wearing the golden crown before it jumps to someone else. How long a streak can you keep?
- ⚽ **Penalty Shootout.** Five kicks at a fixed goal. Draw the keeper to one side, switch corners and watch your pet kick the ball past it.
- 🖥️ **All your screens.** Every screen gets its own floor along the bottom, on top of its taskbar if it has one. New characters drop in on your main screen unless a friend invites them over. Drag or throw one to another screen and it lives there. Now and then they walk across to the next screen if its floor is at the same height, or hop down if it's lower. A higher one makes them turn back. Unplug a screen and its characters come back to the main one.
- 🪟 **Sits on your windows.** Drop or throw a character onto the top of a window and it sits, naps, muses or strolls along up there. Most app windows work, as long as they aren't maximised or full-screen and have some room above them. Drag the window and the character rides along. It falls off if the window is closed, minimised, maximised or covered, and after a few minutes it hops down by itself. It keeps clear of the minimise, maximise and close buttons. Turn on **Climb onto windows** in [Settings](#settings) and now and then one hops up by itself, never onto the window you're using.
- 👀 **Keeps an eye on you.** Eyes follow your cursor when you get close.
- 💤 **Notices when you're away.** After about 5 minutes without keyboard or mouse input, the characters doze off one by one. When you're back, they wake up one by one, and one or two say hello (at most once every 10 minutes). After a long stretch at the computer without a break, one of them gently suggests taking one, at most once every 90 minutes (or every 30, 45 or 60 minutes, if you choose). Noticing when you're away and break reminders each have their own switch in [Settings](#settings).
- 🔒 **Private.** To notice when you're away, Ponkotsu only asks the OS for the number of seconds since your last keyboard or mouse input. To let characters sit on your windows, it only looks at where they are: their position and size, plus a few facts such as whether one is maximised or the one you're using. It never sees which keys you press or what you type, never hooks the keyboard, never reads window titles or what's in your windows, and nothing leaves your computer.
- 🎨 **21 characters, or your own.** Pick from the [bundled characters](#bundled-skins) or make your own: every behaviour works even with a single idle image, and a skin can bring its own lines and personality.
- 🧊 **Tray and right-click menus.** Add, remove, change and pause characters from the tray, or right-click one to change or remove just that one.
- ⚙️ **Settings window.** See your line-up against a sunset or moonlit skyline, search the character library, start a game, preview [new lines](#your-own-lines) in a speech bubble or change how your pets behave. **Pause** and **Resume** are always at the top.

**What's next:** see the [roadmap](docs/ROADMAP.md).

## Install

Ponkotsu runs on Windows 10 and 11 (64-bit). For a published build, download the installer from **[Releases](../../releases)**: the file ending in `_x64-setup.exe` (or `_x64_en-US.msi` if you prefer MSI). If there's no release yet or you want the latest changes on `main`, [build from source](#build-from-source).

**macOS and Linux:** pending. See the [roadmap](docs/ROADMAP.md#macos-and-linux-pending).

### First launch

Ponkotsu isn't code-signed yet (signing certificates cost money), so Windows will be wary of it the first time you run the installer. You only have to do this once.

Run the installer. If Microsoft Defender SmartScreen says *"Windows protected your PC"*, click **More info**, then **Run anyway**. Your browser may also warn about the download; choose **Keep**.

## Using Ponkotsu

When Ponkotsu starts, your characters drop onto the taskbar (a single Ice Pack duck the first time) and a duck icon appears in the system tray, at the right end of the taskbar (Windows may tuck it away under the **^** arrow). There's no main window.

- **Poke** a character by clicking it. Gently: it already has a headache.
- **Drag** it to pick it up. Let go to drop it, or give it a fling. You can drop it on another screen or on top of a window.
- **Move your cursor** close and it will watch you.
- **Right-click** it for its own menu: **Invite a friend** drops a surprise character onto the taskbar nearby, **Change to** turns it into another character, **Remove** sends it on its way, and **Settings…** opens the [settings window](#settings).

The tray icon's menu has these controls:

| Menu item | What it does |
| --- | --- |
| **Add** | Adds the character you pick, or a random one with **Surprise me**. Up to five can be out at once. |
| **Remove** | Removes the character you pick (same-named ones are numbered: "Ice Pack 1", "Ice Pack 2"). One always stays. |
| **Change everyone to** | Turns everyone into the same character. **Reload skins**, at the bottom, picks up new or changed skins. |
| **Taskbar Toss** / **End Taskbar Toss** | Starts a round of [Taskbar Toss](#taskbar-toss), or clears the cups and brings back normal dragging. |
| **Crown Tag** / **End Crown Tag** | Starts or ends [Crown Tag](#crown-tag). You can play even with just one character. |
| **Penalty Shootout** / **End Penalty Shootout** | Take [five shots at goal](#penalty-shootout) on your taskbar. |
| **Pause** / **Resume** | Freezes everyone and lets clicks pass through them, handy for presentations and screen sharing |
| **Settings…** | Opens the [settings window](#settings) |
| **Open skins folder** | Opens the folder where custom skins live |
| **Quit Ponkotsu** | Bye, everyone 👋 |

Start a game from the tray or **Settings → Games**. Only one runs at a time. **Pause** freezes the game too. You can still stop it while paused, but you'll need to **Resume** to start another. Switching games or quitting ends the round. Ponkotsu remembers your best throw, longest streak and most goals on this computer.

### Taskbar Toss

Drag any character **away from the cups**. Pull further for a stronger throw, or a little down for a higher arc. Release to launch it. The dots show the first arc; another character can still get in the way! A shot stays on that screen and flies past window tops. The cups and dots don't block clicks.

Knock out a bottom cup and the ones it supports tumble too. Clear all six and another stack appears. The sign keeps count of cups and throws. A click without a drag still pokes.

### Crown Tag

Poke the **character**, not the crown, within three seconds. Each hit scores a point and sends the crown to a different character. Poke the wrong one and you've just annoyed it! That or running out of time breaks your streak, but you keep your points.

With just one character, the crown disappears for a moment between turns. Wait for it to come back: poking too soon breaks your streak too. Dragging and throwing still work as usual and don't score. The crown and score let clicks through.

### Penalty Shootout

**Drag from any pet to a spot in the net, then let go.** That pet takes a short run-up and kicks the football along the dots. A gold ring shows where the ball will arrive. Red means wide or over the bar. To cancel, drag away until the ring disappears before you let go.

The keeper leans one way and follows your aim if you hold it. Try aiming at one corner, waiting for the keeper to shuffle across, then switching to the other corner just before you release. A save knocks the ball away. A goal ripples the net and the crowd jumps.

The ball and goal start in the same places for all five kicks. The keeper borrows a pet's look, not a place in your line-up, so you can play solo. Only the pets take clicks. After the fifth kick they go back to normal, and you can replay from **Settings → Games**.

### Settings

Choose **Settings…** in the tray menu or a character's right-click menu. Changes apply straight away. Closing Settings leaves your pets and any game running. The moon or sun in the header switches the window between light and dark.

If Settings keeps waiting for the pets and the tray controls stay greyed out, choose **Quit Ponkotsu** in the tray and start it again. Your saved line-up and settings stay put.

- **Characters:** search by name or personality and hover over a portrait to preview its walk. Pick a portrait or **Surprise me** to add a friend. If all five spots are taken, pick who to swap. Select a checked portrait or a pet on the skyline to change it, add another of the same kind, edit its dialogue or send it home. **Change everyone** lets you pick one look for the whole line-up. **Skins folder** and **Reload skins** are at the bottom.
- **Games:** start, switch or stop games and see your scores and personal bests. After the fifth penalty, choose **Play again** for another round.
- **Dialogue:** pick a character and a situation. Select a line to preview it, or type [one of your own](#your-own-lines).
- **Preferences:** adjust the options below. **Reset preferences…** asks first, follows the system theme again and turns off startup at sign-in. It keeps your line-up, custom lines and personal bests.

| Setting | Default | What it does |
| --- | --- | --- |
| **Character size** | 100% | 70% to 150%. Pixel snaps to whole sizes, so it stays crisp. |
| **Chattiness** | Normal | **Quiet**, **Normal** or **Chatty** |
| **Naps** | Normal | **Fewer**, **Normal** or **More** |
| **Busy computer headaches** | On | Turn off to stop CPU load from giving them headaches. Pokes still can. |
| **Notice when I'm away** | On | They nap while you're away and perk up when you're back. |
| **Gentle break reminders** | On | After a long stretch at the computer, one of them suggests a break, as often as you choose. |
| **Remind me every** | 90 min | **30 min**, **45 min**, **60 min** or **90 min** at the computer before each reminder. Stepping away for 5 minutes or more starts the count over. |
| **Climb onto windows** | Off | Now and then one hops up onto a window. Never the one you're using. |
| **Low power mode** | Off | Slightly less smooth, uses less CPU |
| **Start Ponkotsu when I sign in** | Off | Starts Ponkotsu when you sign in to your computer |

### Good to know

- Poking or dragging a character never takes the keyboard focus, so it won't interrupt your typing.
- **Friends:** two characters can remember who helped with a headache, even if they're both wearing the same skin. Their friendships last while they're out together. Changing skins keeps them; removing a character or restarting Ponkotsu gives it a fresh start.
- **Screens:** everyone drops in on your main screen when Ponkotsu starts. **Invite a friend** uses the inviting character's screen. If your screens use different scaling (a laptop at 150% next to a monitor at 100%, say), characters can look bigger or smaller on some of them.

## Skins

### Bundled skins

<p align="center">
  <img src="docs/images/skins-lineup.png" width="1200" alt="The original 17 characters, idle and then with a headache: Ice Pack, Fluff, Pixel, Mallard, Rubber Duck, Capybara, Tree Frog, Night Owl, Shy Hedgehog, Penguin, Peacock, Baby Elephant, Cat, Corgi Pup, Axolotl, Red Panda and Gel Blob">
</p>

The picture shows the original 17. All 21 are available in **Settings → Characters → Built-in** without installing a separate pack. You can also pick one from the tray's **Add** menu, turn everyone into one with **Change everyone to**, or right-click a character and pick another under **Change to**.

- **Ice Pack** (default): a round duck with a permanent ice pack.
- **Fluff**: a fuzzy duckling whose eyes spin into dizzy spirals.
- **Pixel**: a retro 32×32 pixel duck that stays pixel-crisp (it moves in whole pixels, with no squash or tilt) and gets an ice bag when the headache hits.
- **Mallard**: a green-headed drake with a peeling sticking plaster.
- **Rubber Duck**: a bath toy that rocks along with a washcloth compress, and lets out a silent squeak when you pick it up.
- **Capybara**: an unbothered capybara with a wobbling yuzu.
- **Tree Frog**: a daring little tree frog that loves climbing, with a cool wet leaf for a cap.
- **Night Owl**: a fluffy owl in a polka-dot nightcap, dozy by day and chatty after dark.
- **Shy Hedgehog**: a small, easily startled hedgehog with a tiny bandage on one spine, its "bravery badge".
- **Penguin**: an always-cold penguin in a scarf and earmuffs that hugs its ice cube.
- **Peacock**: a dramatic show-off with a jewelled sleep mask, whose tail fans out when you pick it up.
- **Baby Elephant**: a gentle baby elephant that showers its aching head with its trunk and is first to comfort a friend.
- **Cat**: an aloof cream calico with a folded cold towel on its head, which it insists is a fashion choice.
- **Corgi Pup**: an excitable corgi pup that loves leading parades, with its aqua bandana as the flag to follow.
- **Axolotl**: a calm, smiling axolotl that cuddles a water droplet and kindly reminds everyone to drink some water.
- **Red Panda**: a curious, clumsy red panda cub that hugs a frosty green apple.
- **Gel Blob**: a wobbly mint jelly that's its own cool pack and lends friends a cold squish, and whose snowflake core frosts over with brain freeze when its head aches.
- **Bulbasaur**: a slow, sunny napper who saves a shady spot for a friend.
- **Charmander**: a lively parade leader who brings a little warmth along.
- **Squirtle**: a chatty climber who treats window tops as diving boards.
- **Psyduck**: a slightly clumsy duck who gets headaches easily and often loses its train of thought.

If you already have a copy of one of these skins in your [skins folder](docs/skins.md#where-skins-live), it takes precedence over the bundled version. You won't see a duplicate.

### Your own lines

In **Settings → Dialogue**, pick a character and a situation (such as "When poked"). The bubble shows your line as you type, including an example of how names fill in. Choose **Add** to save it. Everyone wearing that skin can say it, and in that situation about 3 lines in 10 will be yours. Nothing it already says is removed. The **On windows** situations come up while characters are on your windows, and climbing only when **Climb onto windows** is on. Your lines are saved in `custom-lines.json` in Ponkotsu's data folder, next to the `skins` folder. See [Customise what a character says](docs/skins.md#customise-what-a-character-says) for more.

For more than new lines (a new look, chats or a personality), make a [custom skin](#custom-skins) with its own `skin.json`.

### Custom skins

Want a different duck, or not a duck at all? A skin is a folder with a `skin.json` file and some images (SVG, PNG, WebP or GIF). Only the idle pose is required: Ponkotsu adds the walking bob, sweat drops and "?" and "Zzz" bubbles itself, so even a one-image skin can do everything.

1. Choose **Skins folder** in **Settings → Characters**, or **Open skins folder** from the tray menu.
2. Copy your skin's folder into it. Not sure where to start? Copy one of the bundled skins from [`skins/`](skins) and edit it.
3. Choose **Reload skins** in **Characters**. The tray's **Change everyone to → Reload skins** also works.

Your skins appear under **Yours** by default. A [local pack](docs/skins.md#where-skins-live) can appear under **Built-in** without being part of the installer. Search under **All** to find either kind.

Pixel-art skins can stay crisp with `pixelArt`, and `grab` sets where a picked-up character hangs from ([skin.json fields](docs/skins.md#skinjson)).

A skin can also give its character a voice and a personality with `character`, `personality`, `lines` and `chats` in `skin.json`: see [Voice and personality](docs/skins.md#voice-and-personality). To change what a bundled character comes with, make your own copy of it: see [With your own copy of a skin](docs/skins.md#with-your-own-copy-of-a-skin).

The full format is described in **[docs/skins.md](docs/skins.md)**.

## Build from source

1. Install the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/) for Windows: the C++ build tools, WebView2 (already part of Windows 10 and 11), Rust and Node.js (LTS).
2. Clone this repository (`git clone https://github.com/aniprasad/ponkotsu.git`), then from its folder run:

```sh
npm install          # frontend dependencies and the Tauri CLI
npm run tauri dev    # run Ponkotsu in development mode with hot reload
npm run tauri build  # build installers into src-tauri/target/release/bundle/
```

Only one copy of Ponkotsu runs at a time, so quit any installed Ponkotsu (tray menu → **Quit Ponkotsu**) before `npm run tauri dev`.

## Contributing

Bug reports, ideas, fixes and new skins are all welcome! Open an issue or a pull request. Start with **[docs/architecture.md](docs/architecture.md)** to see how Ponkotsu is put together, then:

- **[docs/testing.md](docs/testing.md)**: the checks, the engine simulator, and testing in the running app.
- **[docs/skins.md](docs/skins.md#adding-a-bundled-character)**: the skin format, and how the bundled characters are drawn and written.
- **[docs/ROADMAP.md](docs/ROADMAP.md)**: what's next, known issues and ideas.

For a quick orientation on one page (where things live, the commands and the project's conventions), see **[AGENTS.md](AGENTS.md)**.

CI checks every pull request on Windows. To run the same checks locally:

```sh
node tools/check-lockfile.mjs
npm run build
node design/voice.mjs
cd src-tauri
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
```

### Making a release

This private build includes four supplied Pokémon skins. Check redistribution rights before sharing the repository or any installer containing them.

The [Release workflow](.github/workflows/release.yml) builds the Windows installers (`.exe` and `.msi`) into a **draft** release for the current version. Run it from the **Actions** tab (**Release** → **Run workflow**) whenever the draft should have the latest `main`: each run replaces the draft's installers, in about five minutes. A published version is never rebuilt.

1. For a new version, bump it everywhere it lives: run `npm version 1.2.3 --no-git-tag-version` (updates `package.json` and `package-lock.json`), set the same number in `src-tauri/tauri.conf.json` (the one the app and the installers use) and `src-tauri/Cargo.toml`, then run `cargo check` in `src-tauri` so `Cargo.lock` follows. Commit, push, and run the workflow: it starts the new version's draft.
2. Try the draft's installers, then publish the draft. Publishing creates the version's tag (`v1.2.3`).

Pushing a version tag (`git tag v1.2.3 && git push origin v1.2.3`) also builds that tag into the draft.

Only share installers built by the Release workflow. A local `npm run tauri build` is fine for trying things out, but the app it makes contains your computer's file paths (your user name, for example), as Rust programs keep them for their error messages.

## License

[MIT](LICENSE) © 2026 Ponkotsu contributors. The MIT license does not cover the supplied Pokémon artwork or its animation frames.
