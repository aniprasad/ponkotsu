// Shared setup for the scenarios: some of the bundled skins, a fake overlay, the engine,
// a hook recording every line said, and helpers. Import it first (after env).
import { advance, now } from "./env";
import { readFileSync } from "node:fs";
import { DEFAULT_PERSONALITY, STATE_NAMES, parseManifest, type Skin } from "../../src/skins";
import { grabProblem } from "../../src/skins/manifest";
import { DUCK_LIMITS, startEngine, type GameState } from "../../src/engine";

// run.mjs starts the bundled scenario with the repository root as its working directory.
const ROOT = `${process.cwd().replace(/\\/g, "/")}/skins`;
/**
 * Builds a Skin like the real loader, from the bundled skin.json. `overrides` are merged into the parsed JSON
 * first (a staged skin.json copy, e.g. `{ pixelArt: true, grab: [x, y] }`); `as` gives the staged copy its own id.
 */
export function makeSkin(id: string, overrides?: Record<string, unknown>, as?: string): Skin {
  const dir = `${ROOT}/${id}`;
  const json = { ...JSON.parse(readFileSync(`${dir}/skin.json`, "utf8")), ...overrides };
  const { manifest, warnings, errors } = parseManifest(JSON.stringify(json));
  if (!manifest) throw new Error(`${id}: ${errors.join("; ")}`);
  const idle = typeof manifest.states.idle === "string" ? manifest.states.idle : manifest.states.idle[0];
  const svg = readFileSync(`${dir}/${idle}`, "utf8");
  const width = Number(/width="([\d.]+)"/.exec(svg)![1]);
  const height = Number(/height="([\d.]+)"/.exec(svg)![1]);
  let grab: Skin["grab"] = null;
  if (manifest.grab) {
    const problem = grabProblem(manifest.grab, { width, height });
    if (problem) warnings.push(problem);
    else grab = { x: manifest.grab[0], y: manifest.grab[1] };
  }
  const states: Record<string, unknown> = {};
  for (const name of STATE_NAMES) {
    const frames = manifest.states[name];
    if (!frames) continue;
    const list = typeof frames === "string" ? [frames] : frames;
    const eyes = manifest.eyes?.positions[name];
    states[name] = { frames: list.map((f) => `${id}/${f}`), fps: manifest.fps?.[name] ?? 6, eyes: eyes ? eyes.map(([x, y]) => ({ x, y })) : null };
  }
  const h = manifest.height ?? 96;
  return {
    id: as ?? id,
    name: manifest.name ?? id,
    author: null,
    source: "bundled",
    folder: dir,
    canvas: { width, height },
    height: h,
    scale: h / height,
    anchor: { x: manifest.anchor?.[0] ?? width / 2, y: manifest.anchor?.[1] ?? height },
    facing: manifest.facing ?? "front",
    shadow: manifest.shadow ?? true,
    pixelArt: manifest.pixelArt ?? false,
    grab,
    eyes: manifest.eyes ? { color: manifest.eyes.color ?? "#222", radius: manifest.eyes.radius ?? 6, range: manifest.eyes.range ?? 4 } : null,
    states: states as Skin["states"],
    character: { kind: manifest.character?.kind ?? null, prop: manifest.character?.prop ?? null },
    personality: { ...DEFAULT_PERSONALITY, ...manifest.personality },
    lines: manifest.lines ?? {},
    userLines: {},
    chats: manifest.chats ?? [],
    warnings,
  } as Skin;
}

export const skins = Object.fromEntries(
  ["ice-pack", "capybara", "rubber-duck", "pixel", "mallard", "fluff"].map((id) => [id, makeSkin(id)]),
) as Record<string, Skin>;

/**
 * A bundled skin with some personality traits changed, through the real parser (as if its skin.json said so).
 * `SIM_TRAITS='{"capybara":{"clumsiness":3}}'` does this to the shared skins for any scenario.
 */
export function withTraits(id: string, traits: Record<string, unknown>, as?: string): Skin {
  const raw = JSON.parse(readFileSync(`${ROOT}/${id}/skin.json`, "utf8"));
  return makeSkin(id, { personality: { ...(raw.personality ?? {}), ...traits } }, as);
}
if (process.env.SIM_TRAITS) {
  for (const [id, traits] of Object.entries(JSON.parse(process.env.SIM_TRAITS) as Record<string, Record<string, unknown>>)) {
    skins[id] = withTraits(id, traits);
  }
}

export const pointer = (x: number, y: number, buttons = 1) => ({
  button: 0, buttons, isPrimary: true, pointerId: 1, clientX: x, clientY: y, preventDefault() {},
});

export const errorsSeen: string[] = [];
console.error = (...args: unknown[]) => {
  errorsSeen.push(args.map((a) => (a instanceof Error ? a.stack?.split("\n").slice(0, 3).join(" | ") : String(a))).join(" "));
};
console.warn = () => {};

export const overlay = {
  size: () => ({ width: 2560, height: 1392 }),
  onResize: () => () => {},
  cursor: () => null,
  onCursor: () => () => {},
  setCursorFocus: () => {},
  setHitTest: () => {},
  isInteractive: () => false,
  cpuUsage: async () => 20,
  userIdle: async () => null,
  onUserIdle: () => () => {},
  onTrayAction: () => () => {},
  setTrayState: async () => {},
  show: async () => {},
  dispose: () => {},
  // Screens and windows: one screen (the overlay itself) and no window tracking.
  screens: () => ({
    seq: 0,
    scale: 1,
    size: { width: 2560, height: 1392 },
    screens: [{ id: "DISPLAY1", primary: true, scale: 1, bounds: { x: 0, y: 0, width: 2560, height: 1392 }, workArea: { x: 0, y: 0, width: 2560, height: 1392 } }],
    remap: { k: 1, dx: 0, dy: 0 },
  }),
  onScreens: () => () => {},
  windowsSupported: () => false,
  windows: () => null,
  onWindows: () => () => {},
  snapshotWindows: async () => null,
  setWindowTracking: () => {},
};

export function start(ids: (string | Skin)[], options?: Record<string, unknown>) {
  // SIM_OPTIONS='{"sizeScale":1.2}' runs any scenario with those engine options (unless it passes its own).
  options ??= process.env.SIM_OPTIONS ? JSON.parse(process.env.SIM_OPTIONS) : undefined;
  const root = (globalThis as any).document.createElement("div");
  const gameChanges: (GameState | null)[] = [];
  const engine = startEngine({
    overlay: overlay as never,
    root,
    ducks: ids.map((id) => (typeof id === "string" ? skins[id] : id)),
    limits: DUCK_LIMITS,
    onGameChange: (game: GameState | null) => gameChanges.push(game),
    ...(options ? { options } : {}),
  } as never);
  const debug = (engine as any).debug;
  const W = debug.world;
  const said: { t: number; skin: string; text: string; activity: string; ambient: boolean }[] = [];
  const proto = Object.getPrototypeOf(W.ducks[0]);
  const origSay = proto.say;
  proto.say = function (text: string, t: number, duration?: number, kind?: string, ambient = false) {
    said.push({ t: now() / 1000, skin: this.skin.id, text, activity: this.activity, ambient });
    return origSay.call(this, text, t, duration, kind, ambient);
  };
  const run = (seconds: number, onFrame?: () => void) => advance(seconds * 1000, onFrame);
  /** Everyone calm, standing still (for 10 minutes), at these x positions. */
  const park = (xs: number[]) => {
    W.ducks.forEach((d: any, i: number) => {
      debug.trigger(i, "calm");
      debug.trigger(i, "stand");
      d.x = xs[i];
      d.y = W.floor();
    });
    run(0.5);
  };
  const lines = (from: number) => said.slice(from).map((s) => `${s.t.toFixed(1)} ${s.skin}(${s.activity}${s.ambient ? ",amb" : ""}): ${s.text}`);
  return { engine, debug, W, said, gameChanges, run, park, lines };
}
