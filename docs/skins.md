# Making a Ponkotsu skin

A skin is a folder with a `skin.json` file and some images. The only image you
need is the **idle** pose. Ponkotsu adds the motion and effects itself
(walking bob, headache sweat, "?" and "Zzz" bubbles, floor shadow...), so a
one-image skin can still do everything. Add more poses whenever you like.

## Where skins live

| | Folder |
|---|---|
| Bundled with the app | `skins/` in this repository (read-only once installed) |
| Your own skins | `<app data>/skins/<skin-id>/` |

The app data folder is `%APPDATA%\dev.ponkotsu.desktop\`, so your skins go in
`%APPDATA%\dev.ponkotsu.desktop\skins\<skin-id>\`.

Choose **Settings → Characters → Skins folder**. This creates the folder if
needed.

- The folder name is the skin's **id**.
- A skin of yours with the same id as a bundled skin replaces it. To tweak the
  default duck, copy `ice-pack` into your skins folder and edit the copy (see
  [Customise what a character says](#customise-what-a-character-says)).
- After adding or editing files, choose **Reload skins** under **Characters**.
  Pick the portrait in the library, choose **Change everyone** first to
  swap the whole line-up, or right-click a character and pick **Change to**.
- **Yours** shows custom skins by default. A local pack can use
  `"library": "built-in"` to appear alongside the bundled cast in **Built-in**.
  This is just a filter: the files stay local, the same checks apply and
  nothing is added to an installer.

## Files

```
my-duck/
├── skin.json
├── idle.svg          required
├── blink.svg         optional
├── walk-1.svg        optional; a state can have several frames
├── walk-2.svg
└── ...
```

- Image types: **SVG, PNG, WebP or GIF**, with a transparent background.
- **Every image in a skin has the same canvas size.** The size comes from
  the first `idle` image. SVGs must have `width` and `height` attributes (for
  example `width="220" height="240" viewBox="0 0 220 240"`).
- Paths in `skin.json` are relative to the skin folder and can't leave it
  (no `..`, no absolute paths, no URLs). Subfolders are fine.

## skin.json

```json
{
  "name": "Ice Pack",
  "author": "Ponkotsu",
  "height": 96,
  "anchor": [110, 228],
  "facing": "front",
  "shadow": true,
  "states": {
    "idle": "idle.svg",
    "blink": "blink.svg",
    "walk": ["walk-1.svg", "walk-2.svg"],
    "talk": "talk.svg",
    "confused": "confused.svg",
    "headache": ["headache-1.svg", "headache-2.svg"],
    "held": "held.svg",
    "sleep": "sleep.svg"
  },
  "fps": { "walk": 6, "headache": 4 },
  "eyes": {
    "color": "#33240F",
    "radius": 6,
    "range": 5,
    "positions": {
      "idle": [[87, 102], [133, 102]],
      "walk": [[87, 102], [133, 102]],
      "talk": [[87, 102], [133, 102]],
      "confused": [[77.3, 106.9], [122.6, 98.9]]
    }
  }
}
```

| Field | Required | Default | Meaning |
|---|---|---|---|
| `name` | no | folder name | Shown in Settings and the right-click menu, and as `{name}` in lines. |
| `author` | no | | Credit. |
| `library` | no | based on folder | `"built-in"` groups an installed pack with the bundled cast in Settings. No effect on loading or overrides. |
| `height` | no | `96` | On-screen height of the image canvas in screen points (CSS px), 16 to 512. The width follows from the canvas's aspect ratio. |
| `anchor` | no | bottom centre | `[x, y]` in image pixels: the point between the duck's feet. It is placed on the floor (the top edge of the taskbar). |
| `grab` | no | estimated | `[x, y]` in image pixels: where a picked-up character hangs from the cursor. It must be inside the canvas, or it is ignored. By default Ponkotsu picks a point near the top of the head, straight above the anchor. |
| `facing` | no | `"front"` | `"front"`, `"left"` or `"right"`: which way the images look. Side-facing skins are mirrored when walking the other way. |
| `shadow` | no | `true` | Whether Ponkotsu draws a soft shadow on the floor under the duck. |
| `pixelArt` | no | `false` | Draw the skin crisply, for pixel art: no rotation or squash and stretch, positions snapped to whole screen pixels, and no smoothing when the images are scaled. Motion is shown with whole-pixel shifts instead. Bubbles and other effects look the same. |
| `states` | yes | | Images for each state (below). Each value is one path or a list of 1 to 64 frames. |
| `fps` | no | `6` per state | Frames per second for states with several frames, e.g. `{ "walk": 6 }`. Up to 60. |
| `eyes` | no | | Pupils drawn by Ponkotsu, so they can follow the cursor (below). |
| `character` | no | unknown | What the character is and its headache prop ([below](#character)). |
| `personality` | no | all `1` (`clumsiness` `0`, `nightOwl` `false`) | How it behaves: pace, naps, chattiness, liking heights... ([below](#personality)). |
| `lines` | no | | Things only this character says ([below](#lines)). |
| `chats` | no | | Conversations it starts with others ([below](#chats)). |

### Size and anchor

```
   canvas (image pixels, e.g. 220 x 240)
  ┌──────────────────────┐ ─┐
  │        ice pack      │  │
  │       ( o    o )     │  │  "height": the whole canvas is drawn
  │        (  beak )     │  │  this tall on screen (96 by default)
  │       (   body  )    │  │
  │        feet  feet    │  │
  │           ×          │ ─┘  × = "anchor": sits on the top of the taskbar
  └──────────────────────┘
══════════════════════════════  taskbar
```

Leave a little empty margin around the character. Ponkotsu treats the canvas
rectangle as the grab area.

### States

| State | Used when | If missing |
|---|---|---|
| `idle` | Standing around. **Required.** | |
| `blink` | Blinking. | idle |
| `walk` | Waddling along the taskbar. For alternating steps, give it two or more frames (see below). | idle (Ponkotsu bobs it) |
| `talk` | Chatting with another duck (beak open). | idle |
| `confused` | Head tilt, "?" moments. | idle |
| `headache` | After too many pokes or a CPU spike. | idle |
| `held` | Dangling from the cursor, or in the air: falling, dropping in, a hop when poked or startled. Never shown standing on the floor, so it doesn't need to touch the anchor line. | idle |
| `sleep` | Napping. | idle |

A missing state falls back to `idle`, and so does a state whose images fail to
load (a warning is logged). Unknown state names are ignored with a warning.

**Walk frames.** Each frame in `walk` is one step, shown for 1/`fps` seconds,
and Ponkotsu bobs the duck once per step. Front-facing skins are also rocked:
the duck leans toward the right of the image on the 1st, 3rd, 5th... frame
and toward the left on the 2nd, 4th... So give a front-facing skin an even
number of frames that alternate feet, starting with the foot on the left of
the image lifted (the weight is on the other foot). Side-facing skins aren't
rocked, so draw any sway into their frames.

### Rules

1. **No effects in the images.** No "?", "...", "Zzz", sweat drops, speech
   bubbles, motion lines or ground shadow. Ponkotsu draws these for every
   skin, so they look the same everywhere and can animate.
2. **Keep the head still within a state.** Across the frames of one state, the
   head and eyes stay in the same place. Move the body, wings and feet.
3. **Feet on the anchor.** In every pose that stands on the floor, the feet
   touch the anchor line.

### Eyes

If you add `eyes`, Ponkotsu draws round pupils that drift toward the cursor
when it comes close.

| Field | Default | Meaning |
|---|---|---|
| `positions` | (required) | Per state, a list of 1 to 4 pupil centres `[x, y]` in image pixels. |
| `color` | `"#222"` | Any CSS colour. |
| `radius` | `6` | Pupil radius in image pixels. |
| `range` | `4` | How far (image pixels) the pupils may move toward the cursor. |

For every state listed in `positions`, **leave the pupils out of that state's
images**: Ponkotsu draws them. States not listed draw their own eyes. This is
useful for poses with special eyes, like squeezed-shut `> <` in `headache`, or
closed eyes in `blink` and `sleep`. When a state falls back to idle, idle's
eye positions are used.

## Voice and personality

These fields are optional, and they never make a skin invalid: anything
Ponkotsu can't use is skipped with a warning (see
[Checking your skin](#checking-your-skin)).

```json
{
  "character": { "kind": "capybara", "prop": "yuzu" },
  "personality": { "pace": 0.7, "sleepiness": 1.4, "sensitivity": 0.5, "chattiness": 0.8, "bounciness": 0.8 },
  "lines": {
    "headache": ["the {prop} helps. a little."],
    "greet": ["oh. hello, {other}."]
  },
  "chats": [
    ["you're not a duck.", "...I'm aware."],
    { "with": "duck", "lines": ["do you float?", "only on purpose."] },
    { "people": 3, "after": "nap", "lines": ["nap?", "here?", "good idea."] }
  ]
}
```

### Character

| Field | Default | Meaning |
|---|---|---|
| `kind` | unknown | What it is, in a word or two: `"duck"`, `"rubber duck"`, `"capybara"`. Other characters' chats can pick their partners by kind (`"with": "duck"`). It is lowercased. |
| `prop` | none | Its headache prop, such as `"ice pack"` or `"yuzu"`, for lines like "my {prop} is melting". `null` or missing means it has none. |

A character without a `kind` can still start chats. Others can address it
by skin id or use `"with": "any"`.

### Personality

Most traits multiply Ponkotsu's usual behaviour: `1` is usual, `0.5` half as
much, `2` twice as much. They go from `0.25` to `3` (others are clamped to that
range), and a missing or invalid one is `1`. Two are different:
`clumsiness` goes from `0` (never, the default) to `3`, and `nightOwl` is
`true` or `false` (the default).

| Trait | What it changes |
|---|---|
| `pace` | Walking speed. |
| `sleepiness` | How often and how long it naps. |
| `sensitivity` | How much pokes and CPU load fill its headache meter. |
| `chattiness` | How often it talks and starts chats. |
| `bounciness` | Bounce and squash when it lands and hops. |
| `heights` | How much it likes being up high: how often it climbs onto windows by itself (with **Climb onto windows** on) and how long it stays up there. |
| `comforting` | How often, and from how far, it goes to keep a friend with a headache company (it goes first). |
| `leading` | How often it starts follow-the-leader. |
| `clumsiness` | Now and then it trips while walking or stumbles when it lands. Harmless. `0` to `3`, `0` by default (never). |
| `nightOwl` | `true`: lively and chattier late at night, dozier by day (the opposite of the others). `false` by default. |

### Lines

`lines` maps a situation (a *line category*, such as `headache` or `greet`)
to a list of lines. They are **added** to Ponkotsu's default lines for that
situation, for this character only. The default lines suit any character (no
ice packs, no quacks), so this is where a character's own flavour goes. The
categories are listed in [Line categories](#line-categories); unknown ones are
ignored with a warning.

- Keep lines short: speech bubbles fit about 40 characters. Longer lines
  still work, with a warning.
- A line that is only `?` or `!` marks, such as `"?!"`, is drawn as a big
  floating mark instead of a bubble.
- Lines are trimmed and empty ones are ignored. Lines can use
  [placeholders](#placeholders).
- Players can add lines of their own without touching `skin.json`, in
  **Settings → Dialogue** ([below](#customise-what-a-character-says)).
  They're added to these.

### Chats

`chats` lists conversations this character can **start** when it meets
others. Each one is either a list of lines (two people, with anyone) or an
object:

| Field | Default | Meaning |
|---|---|---|
| `lines` | (required) | The script. The starter says line 1, the partner line 2, the third character line 3 (in 3-person chats), then round again. |
| `with` | `"any"` | Who it can be started with: a `character.kind` (`"duck"`), a skin id (`"rubber-duck"`) or `"any"`. Case doesn't matter. |
| `people` | `2` | `2` or `3`. 3-person chats are always `"with": "any"`. |
| `after` | wander off | `"nap"` to fall asleep side by side, or `"parade"` for the starter to lead the others away. Only after the last line, if there's room and everyone is free. |

A chat needs at least one line per person; use `"..."` for a silent turn. A
chat with an empty line or an unknown placeholder is skipped with a warning,
because dropping just that line would mix up whose turn it is.
An unknown `after` is ignored with a warning, keeping the conversation.
Poking or picking up a speaker interrupts the chat and cancels the plan.
Ponkotsu skips parade invitations during a parade, during the break between
parades and while the characters are dozing off because you're away.

### Placeholders

Lines and chats can use these placeholders:

| Placeholder | Becomes |
|---|---|
| `{name}` | The speaker's name (its skin's `name`). |
| `{kind}` | The speaker's `character.kind`. |
| `{prop}` | The speaker's `character.prop`. |
| `{other}` | The name of the character it's talking to or about. In 3-person chats, the next speaker. |
| `{otherKind}` | That character's kind. |
| `{otherProp}` | That character's prop. |

A line is only said when all its placeholders have a value, so a raw `{prop}`
never shows up: "my {prop} is melting" is simply never said by a character
without a prop. Unknown placeholders (typos such as `{nmae}`) are skipped with
a warning.

`{other}`, `{otherKind}` and `{otherProp}` only have a value in chats and in
the line categories that involve another character: `greet`, `greetReply`,
`comfort`, `comforted`, `bump`, `bonked`, `cheer`, `yawn`, `lead`, `follow`,
`tiptoe`, `partnerLeft` and `bye` ([Line categories](#line-categories) says who
it is in each). In other categories, lines that use them are never said, and
Ponkotsu warns about them.

### Line categories

Every category has default lines, and a skin's `lines` add to them. The last
column says who `{other}` is; in categories without one, lines that use
`{other}`, `{otherKind}` or `{otherProp}` are never said.

| Category | Said when | `{other}` is |
|---|---|---|
| `confused` | It has a confused moment (a thought bubble). | |
| `poke` | It's poked while feeling fine. | |
| `annoyed` | It's poked while its headache meter is getting high. | |
| `headache` | Now and then during a headache. | |
| `headachePoke` | It's poked during a headache. | |
| `recovered` | It just got over a headache. | |
| `wakeStartled` | It's woken up by a poke. | |
| `wakeUp` | It wakes up on its own. | |
| `pickup` | It's picked up. | |
| `thrown` | It's thrown hard. | |
| `oof` | It lands hard, or (clumsy characters) trips while walking or stumbles when it lands. | |
| `tiptoe` | It tiptoes past a sleeping friend, or backs away. | the sleeper |
| `partnerLeft` | Someone left in the middle of a chat. | who left |
| `greet` | A newcomer just dropped in. | the newcomer |
| `greetReply` | It's the newcomer, answering. | the greeter |
| `comfort` | It walked over to a friend with a headache. | the friend |
| `comforted` | It has a headache and a friend came over. | the friend |
| `bump` | It walked into someone. | who it bumped |
| `bonked` | A thrown friend hit it. | the thrown friend |
| `cheer` | It watches a friend get thrown. | the thrown friend |
| `yawn` | It catches someone's yawn. (Its own yawn before a nap just shows "\*yawn\*".) | whose yawn it caught |
| `lead` | It starts a game of follow-the-leader. | the first follower |
| `follow` | It joins one. | the leader |
| `lost` | It's the leader and forgot where it was going. | |
| `lateNight` | Now and then late at night (11 pm to 5 am on your clock); night owls more often. | |
| `muse` | It thinks out loud while standing around. | |
| `bye` | You choose **Send home** in **Settings → Characters** or **Remove** in the character's right-click menu. | the nearest friend on the same surface |
| `welcomeBack` | You're back at your PC after being away (5 minutes without keyboard or mouse input): one or two characters say hello, at most once every 10 minutes. Needs "Notice when I'm away". | |
| `breakNudge` | After a long stretch of use without a break (90 minutes by default; 30, 45 or 60 if chosen in Settings), one character suggests one, at most once per that interval. Needs "Gentle break reminders". | |
| `windowLand` | It lands on top of a window you dropped or threw it onto. | |
| `windowMuse` | Now and then while sitting on a window: a thought about the view (a thought bubble). | |
| `windowRide` | The window it sits on starts moving (you're dragging it). | |
| `windowFall` | Its spot on a window vanished: the window closed, was minimized, maximized or covered, or there's no room above it any more. | |
| `windowHop` | It hops down from a window by itself, after a few minutes up there. | |
| `windowClimb` | It decides to climb onto a window by itself ("Climb onto windows" is on). | |

- **How often:** `chattiness` scales how often a character says things.
  Unprompted lines (musings, waking up, headache grumbles, late-night grumbles,
  bumps, yawns and the like) also share a budget across all characters, so only a couple show at once.
  In company each character muses less, so a crowd isn't much noisier than a pair.
  Reactions to you (pokes, being picked up or thrown) are always said.
- **Own lines first:** a character's own lines are picked twice as often as
  each default line, so even a few of them are noticeable.
- **Chats** are only started when every line can be filled in for those
  speakers: a chat that mentions `{otherProp}` is only used with partners that
  have a prop.

## Customise what a character says

The easy way is the settings window:

1. **Tray menu → Settings…** (or right-click a character → **Settings…**).
2. Under **Dialogue**, pick a character and a situation, such as
   "Thinking to itself" or "When poked". Select an existing line to see
   how it looks, or type a new one. The bubble previews placeholders with
   a character from the line-up or library.
3. Choose **Add** (or press Enter). It's saved and used at
   once, by every character wearing that skin. **Delete** removes it again.

- Your lines join the character's own lines and Ponkotsu's defaults. When
  there's a line of yours that fits and wasn't just said, Ponkotsu picks
  from your lines about 3 times in 10.
- The situations are grouped: **On its own**, **With you**, **With friends**
  and **On windows**. The window situations (climbing onto a window, landing
  on one, up on one, riding a moving one, falling off and hopping down) only
  happen while characters are on your windows.
- A line can be at most 40 characters, and each character can have up to 20
  of your lines per situation.
- [Placeholders](#placeholders) work too: click one under the text box to
  insert it. The settings window only offers the ones that can work: `{other}`
  and co. only in situations that involve another character (such as
  "Greeting a newcomer"), and `{prop}` or `{kind}` only for characters that
  have them.
- They're kept in `custom-lines.json` in the app data folder (next to the
  `skins` folder; see [Where skins live](#where-skins-live)), as
  `{ "<skin id>": { "<category>": ["a line", ...] } }` with the
  [category names](#line-categories). You can edit it by hand too: then
  choose **Settings → Characters → Reload skins**. If the file can't
  be read, Ponkotsu leaves it alone (your lines are left out until it's
  fixed) and the settings window says what's wrong.
- **Reset preferences** keeps your lines.

### With your own copy of a skin

For more than extra lines (its chats or personality, or changing the lines it
comes with), make your own copy of the character:

1. Choose **Settings → Characters → Skins folder**.
2. Copy the bundled skin's folder into it, keeping the folder name (for
   example `capybara`). The bundled skins are in the `skins` folder of this
   repository, and in the `skins` folder next to `ponkotsu.exe` where Ponkotsu
   is installed.
3. Edit `skin.json` in your copy: add or change its `lines` and `chats` (and
   its `personality`, if you like).
4. Choose **Settings → Characters → Reload skins**. Your copy has the same
   id as the bundled skin, so it replaces it: every character wearing that skin
   now uses your lines.

The lines in your copy are added to Ponkotsu's default lines; the defaults
themselves can't be removed. Lines from **Settings → Dialogue** are added
too (they belong to the skin id). To undo your changes, delete your copy and
reload the skins. To keep the original as well, give your copy a different
folder name: it becomes a new skin in the menus.

## Checking your skin

- In **Settings → Characters**, expand the skipped skins below the line-up
  to see what went wrong. Fix the files and choose **Reload skins**.
  A broken idle image makes a skin unusable; other broken poses fall back to idle.
- Problems in `library`, `pixelArt`, `grab`, `character`, `personality`, `lines` or
  `chats` never make a skin invalid: the part Ponkotsu can't use is skipped.
- Lines in `custom-lines.json` that can't work (an unknown category or
  placeholder, or `{other}` where nobody else is involved) are skipped with a
  warning, but stay in the file.
- Running from source (`npm run tauri dev`), every validation message is
  printed in the terminal with the exact field at fault.

## Sharing skins

To back up a skin, zip its folder with `skin.json` and the images inside.
To restore it, unpack the folder into [your skins folder](#where-skins-live)
and choose **Settings → Characters → Reload skins**. Lines added in
**Dialogue** live separately in `custom-lines.json`. Only share a pack if
you have permission to redistribute its contents.

## Adding a bundled character

Every bundled character has a build script and a voice. The script either
draws SVG poses or uses supplied PNG frames. Both formats load through the
same `skin.json` parser.

### The pipeline

| Step | Command | Writes |
|---|---|---|
| Build a skin | `node design/<id>/build.mjs` | `skins/<id>/skin.json` including its voice. SVG builds also write `skins/<id>/*.svg` and `design/<id>/preview.html`. |
| Preview image (SVG builds) | `node design/<id>/build.mjs --render` | also `design/<id>/preview.png` (headless Edge, or Chrome via `BROWSER=<path>`); it's for checking the art locally and isn't committed (`.gitignore`) |
| Check every voice | `node design/voice.mjs` | nothing: prints a summary per character and fails on any problem |
| README lineup | `node design/lineup/build.mjs` | `docs/images/skins-lineup.png` (only the characters listed in `SKINS` in that script) |
| Installer pictures | `node design/installer/build.mjs` | `src-tauri/installer/*.bmp`: the pictures in the Windows installers, with Ice Pack, Capybara, Night Owl and Tree Frog ([how](../design/installer/README.md)) |

- **PNG builds** use `design/png-poses.mjs`. Each `skins/<id>/poses/` folder
  contains 19 source frames for eight states. The build checks that they
  share a canvas and writes the manifest, leaving the images untouched.
  Adjust the anchor, grab point, eye positions and walk speed in
  `design/<id>/build.mjs`. No local copy or `library` flag is needed.
- **SVG builds** draw every pose with small SVG helpers
  (outlined shapes, limbs along Bézier curves, tilts around the neck), write
  the SVGs and `skin.json`, and build `preview.html`: every pose at full size
  and at real size, with the effects the engine adds mocked up around them.
  Each script's header describes the character and the checks it runs. Start a
  new character from the closest existing script (`design/tree-frog/build.mjs`
  is a good template).
- **`design/<id>/voice.json`** holds what the character says: `character`,
  `personality`, `lines` and `chats` (copied into `skin.json` by the build),
  plus an `about` note on how it talks and an optional `supplemental` flag
  (neither copied). Don't edit those four fields in `skins/<id>/skin.json` directly:
  the build regenerates them, and `node design/voice.mjs` fails when the two
  files disagree.
- **`design/voice.mjs`** parses every bundled `skin.json` with the app's own
  parser and checks the voices against the rules below, including how many
  lines each category has (the target ranges are `WANTED` in the script).
- Add the new id and a short personality description to `PROFILES` in
  `src/settings-ui/characters.ts`. Its order sets the order of the bundled
  portraits in **Characters**. Update the bundled character count in the
  README. Only add an id to the lineup script's `SKINS` list if the character
  is also featured in the README's picture, alt text and descriptions.
- Each render uses its own throwaway browser profile, so several builds can
  render at once. The Ice Pack build also writes the app and tray icons
  (`design/icon/`); its header says how to refresh `src-tauri/icons/`.

### Art rules

For new SVG characters, follow these conventions:

- **Canvas and scale:** a 240×240 canvas with the feet on y = 228 (`anchor`
  `[120, 228]`) and `height` 96, which is 0.4 CSS px per image px: the same
  scale as the original ducks (220×240). In standing poses the lowest outline
  touches y = 228 exactly.
- **Poses:** `idle`, `blink`, `walk` (two frames, the first with the feet on
  the image's left lifted), `talk`, `confused` (a head tilt), `headache`
  (three frames played 1-2-3-2 at 6 fps), `held` and `sleep`. The head stays
  still within a state (see [Rules](#rules)).
- **No effects in the images:** the engine draws "?", "Zzz", sweat, throb
  lines, bubbles and the shadow.
- **Eyes:** let the engine draw the pupils (`eyes.positions`) in idle, walk,
  talk, confused and held, and keep each pupil's whole travel area (its
  radius plus `range`) clear of everything else. The newer characters'
  builds each stop with an error if anything is drawn there (copy that check
  into a new build). For sleepy, lidded eyes, use a thin,
  flat lid that droops at the outer corner over a pale socket, and lower
  `range` rather than thickening the lid: thick lids read as a frown.
- **Shapes that read at 96 px:** raised arms, wings and flippers keep the
  shape of the resting ones (wings as leaf shapes with a few feather
  scallops), never uniform tubes with round ends, which read as noodles. A
  small outlined shape inside the body reads as a hole: grow details out from
  an edge instead.
- **Held:** a picked-up character hangs from its grab point (by default a
  point near the top of the head, straight above the anchor; see `grab`), so
  the held pose has to look right hanging from there.
- **Light and dark:** check the preview on both a light and a dark taskbar.

### Voice rules

- **Short:** at most 40 characters, also with the longest names filled into
  the placeholders (`design/voice.mjs` measures that).
- **No noises:** the app has no sounds, and lines don't make or describe
  animal or sound-effect noises (quack, squeak, honk, meow, beep, boing,
  "zzz"...). Interjections ("hm", "eep!", "oh!") and actions ("\*yawn\*",
  "\*jiggle\*") are fine.
- **Never watching the user:** Ponkotsu only knows how long since the last
  keyboard or mouse input, so no line may suggest it sees more: nothing about
  typing, keys, clicks, the user's face, what they're doing or what's in their
  windows ("you look tired", "I saw that", "nice email"). Window lines are
  about the window as a ledge or a roof, never its contents. `welcomeBack`
  lines don't say how long someone was away, and `breakNudge` lines are
  gentle suggestions, never nagging.
- **Its own prop only:** a line mentions another character's prop only in a
  chat "with" that character. The checker goes by the first word of each
  `prop`, so give a prop a distinctive one-word name ("leaf", not "cool wet
  leaf"); lines can still describe it in full.
- **Its own jokes:** no lines or jokes that another character or the
  defaults in `src/engine/phrases.ts` already use, and no quotes, memes or
  catchphrases.
- **Chats:** 3-person chats are always `"with": "any"`, and a partner's
  lines have to suit every character of that kind.
- **How many:** full voices have about 200 lines per character, each
  category within its range in `WANTED`. The four PNG skins use
  `"supplemental": true` in `voice.json`: a few original lines alongside
  the engine's shared lines and chats. Only the category minimums differ.
