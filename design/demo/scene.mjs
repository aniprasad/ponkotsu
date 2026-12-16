/*
 * The scene the demo GIF shows: who is out, where things are, and what happens when. Times
 * are seconds of the loop. The loop is seamless: everyone ends where and as they started, so
 * the GIF never visibly restarts (the build checks it).
 *
 * Every line is the characters' own (their skin.json, or the engine's default lines), and
 * every behaviour the engine's own, triggered at set times. Tweak here, then run
 * `node design/demo/build.mjs`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./recorder.mjs";

export const SCENE = {
  seed: 7,
  cast: ["ice-pack", "capybara", "tree-frog", "night-owl"],
  stage: {
    // The overlay (the screen's work area) in CSS px, the taskbar below it, and the scale:
    // 768 x 384 CSS px at 1.25 is a 960 x 480 GIF.
    width: 768,
    height: 336,
    taskbar: 48,
    scale: 1.25,
    // A calm CPU: no headaches but the ones the cursor causes.
    cpu: 6,
    window: { x: 440, y: 150, width: 320, height: 166 },
    // The caption buttons (nobody sits there).
    captionWidth: 120,
  },
  // The loop (s): long enough for everyone to settle back where they started.
  length: 13.5,
  fps: 30,
};

/** One moment of each beat, for reviewing the GIF (`--keyframes DIR`). */
export const KEYFRAMES = [
  { t: 0, name: "cast" },
  { t: 1.5, name: "chat-and-yawn" },
  { t: 3.45, name: "frog-climbs" },
  { t: 6.2, name: "punchline-and-nap" },
  { t: 7.65, name: "poke" },
  { t: 9.3, name: "headache" },
  { t: 10.5, name: "recovered" },
  { t: 11.3, name: "frog-hops-down" },
];

/** A chat from a skin's own skin.json, found by its first line. */
function chatOf(skinId, firstLine) {
  const manifest = JSON.parse(readFileSync(join(ROOT, "skins", skinId, "skin.json"), "utf8").replace(/^\uFEFF/, ""));
  for (const chat of manifest.chats ?? []) {
    const lines = Array.isArray(chat) ? chat : chat.lines;
    if (lines?.[0] === firstLine) return lines;
  }
  throw new Error(`skins/${skinId}/skin.json has no chat starting "${firstLine}"`);
}

// Floor spots (CSS px); Capybara stands a chat's distance right of Ice Pack. The frog starts
// where its hop down from the window lands (as measured by the build), so it ends the loop
// exactly where it began.
const X = { icePack: 60, frog: 250.1549, owl: 600 };
// Where the cursor waits off the stage: far enough that nobody's eyes follow it.
const PARKED = { x: -420, y: 520 };

/** Before the loop (not recorded): everyone drops in and greets, then takes their place. */
export async function setup(d) {
  // Only what the scene asks for happens: nobody wanders off, muses or dozes off by
  // themselves, and a nap lasts until the scene wakes the sleeper.
  await d.run(`(rec) => {
    const T = rec.debug.tuning;
    T.idle.duration = [600, 600];
    T.idle.shortDuration = [600, 600];
    T.nap.duration = [600, 600];
    rec.debug.setNight(0);
    return true;
  }`);
  await d.untilQuiet(-20);
  const gap = await d.run(`(rec) => rec.world.gap(rec.world.ducks[0], rec.world.ducks[1])`);
  X.capybara = Math.round(X.icePack + gap);
  await d.place("ice-pack", X.icePack);
  await d.place("capybara", X.capybara);
  await d.place("tree-frog", X.frog);
  await d.place("night-owl", X.owl, { onWindow: true });
  await d.until(-9);
  d.moveCursor(PARKED.x, PARKED.y, 0, PARKED);
  for (const id of SCENE.cast) await d.trigger(id, "stand");
}

/** The loop itself. */
export async function play(d) {
  await d.until(0.3);
  await d.chat(["ice-pack", "capybara"], chatOf("ice-pack", "seen my ice pack?"));

  // Up on the window, Night Owl yawns and dozes off. Its "*yawn*" is an unprompted line: the
  // next one can only come 9 s later (`social.ambientGap`), which keeps the frog's hop down
  // quiet and leaves the turn for Ice Pack's recovery.
  await d.until(0.6);
  await d.trigger("night-owl", "nap");

  await d.until(2.6);
  await d.trigger("tree-frog", "climb");
  await d.until(4.5);
  await d.expect("tree-frog", "on the window", (s) => s.surface.startsWith("win:") && s.activity === "idle");
  await d.expect("night-owl", "asleep", (s) => s.activity === "sleep");

  // The cursor comes in from the bottom left and pokes Ice Pack three times: a start, a grumble, a headache.
  await d.until(6.4);
  await d.expect("ice-pack", 'saying "...oh."', (s) => s.line === "...oh.");
  const target = await d.pointOn("ice-pack");
  d.moveCursor(target.x + 6, target.y, 0.9, PARKED);
  for (const at of [7.45, 7.95, 8.45]) {
    await d.until(at);
    await d.click();
  }
  await d.until(8.7);
  await d.expect("ice-pack", "in a headache", (s) => s.activity === "headache");
  d.moveCursor(PARKED.x, PARKED.y, 1.2);

  await d.until(9.0);
  await d.trigger("tree-frog", "hop");

  await d.until(9.9);
  await d.trigger("ice-pack", "calm");
  await d.until(10.3);
  await d.expect("ice-pack", "better, and saying so", (s) => s.activity === "dazed" && s.line !== null);

  await d.until(11.4);
  await d.trigger("night-owl", "wake");

  await d.until(SCENE.length);
}
