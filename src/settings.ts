/**
 * Small persisted preferences, kept in the webview's localStorage.
 *
 * v3: `{ version: 3, ducks: ["ice-pack", "capybara", ...], options: { sizeScale: 1, ... } }`:
 * one skin id per character, the options (`EngineOptions`), theme and personal bests.
 * v2 (`{ version: 2, ducks }`) gets the default options.
 * v1 stored `{ skinId, ducks: count }` and is migrated to `count` copies of
 * `skinId`. Fields this code doesn't know are kept as they are, in `options`
 * too. Only `main.ts` reads and writes them.
 */
import { DEFAULT_ENGINE_OPTIONS, type EngineOptions, type GameId, type GameState } from "./engine/types";

/** The default character, also used in place of skins that no longer exist. */
export const DEFAULT_SKIN_ID = "ice-pack";

export type Theme = "system" | "light" | "dark";

export interface Settings {
  version: 3;
  /** The skin id of each character that is out, in order. */
  ducks: string[];
  /** The settings window's options. Options from newer versions are kept too. */
  options: SavedOptions;
  theme: Theme;
  /** Best cups in one throw, crown streak and goals in one shootout. Never save an active game. */
  bests: Record<GameId, number>;
  [field: string]: unknown;
}

/** `EngineOptions`, plus any options this version doesn't know. */
export type SavedOptions = EngineOptions & { [option: string]: unknown };

interface Limits {
  min: number;
  max: number;
}

const KEY = "ponkotsu.settings";

/** Reads the settings, migrating older versions. The list fits `limits`. */
export function loadSettings(limits: Limits): Settings {
  let raw: unknown = null;
  try {
    raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    // Unreadable: start over.
  }
  const { skinId, ducks, options, version: _version, ...rest } = isObject(raw) ? raw : {};
  let ids: string[];
  if (Array.isArray(ducks)) {
    ids = ducks.map((id) => (typeof id === "string" && id ? id : DEFAULT_SKIN_ID));
  } else {
    // v1, or nothing saved yet.
    const count = typeof ducks === "number" && Number.isFinite(ducks) ? Math.round(ducks) : 1;
    const id = typeof skinId === "string" && skinId ? skinId : DEFAULT_SKIN_ID;
    ids = Array.from({ length: Math.min(Math.max(count, 0), limits.max) }, () => id);
  }
  const saved = isObject(rest.bests) ? rest.bests : {};
  const best = (value: unknown, max: number) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : 0;
  return {
    ...rest,
    version: 3,
    ducks: fit(ids, limits),
    options: readOptions(options),
    theme: rest.theme === "light" || rest.theme === "dark" ? rest.theme : "system",
    bests: {
      ...saved,
      toss: best(saved.toss, 6),
      crownTag: best(saved.crownTag, Number.MAX_SAFE_INTEGER),
      penalty: best(saved.penalty, 5),
    },
  };
}

/** Called on scoring events, not on frames. */
export function recordBest(settings: Settings, game: GameState): void {
  const result = game.id === "toss" ? game.lastThrow : game.id === "crownTag" ? game.streak : game.score;
  if (result > settings.bests[game.id]) {
    settings.bests[game.id] = result;
    saveSettings(settings);
  }
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch (err) {
    console.warn("[settings] could not save", err);
  }
}

/**
 * Saved options over the defaults. Values of the wrong type are dropped; the
 * engine clamps the numbers to their range. Unknown options are kept.
 */
export function readOptions(saved: unknown): SavedOptions {
  const options: Record<string, unknown> = { ...DEFAULT_ENGINE_OPTIONS };
  if (isObject(saved)) {
    for (const [key, value] of Object.entries(saved)) {
      if (key === "__proto__") continue;
      const fallback: unknown = isEngineOption(key) ? DEFAULT_ENGINE_OPTIONS[key] : undefined;
      const usable =
        fallback === undefined ||
        (typeof value === typeof fallback && (typeof value !== "number" || Number.isFinite(value)));
      if (usable) options[key] = value;
    }
  }
  return options as SavedOptions;
}

/** Just the options the engine knows. */
export function engineOptions(options: SavedOptions): EngineOptions {
  const {
    sizeScale,
    chattiness,
    sleepiness,
    cpuHeadaches,
    activityAwareness,
    breakReminders,
    breakEvery,
    lowPower,
    climbWindows,
  } = options;
  return {
    sizeScale,
    chattiness,
    sleepiness,
    cpuHeadaches,
    activityAwareness,
    breakReminders,
    breakEvery,
    lowPower,
    climbWindows,
  };
}

/**
 * The characters to start with: skins that no longer exist become the
 * default one, and the list fits `limits`.
 */
export function startingDucks(settings: Settings, exists: (skinId: string) => boolean, limits: Limits): string[] {
  return fit(
    settings.ducks.map((id) => (exists(id) ? id : DEFAULT_SKIN_ID)),
    limits,
  );
}

function fit(ids: string[], limits: Limits): string[] {
  const fitted = ids.slice(0, limits.max);
  while (fitted.length < limits.min) fitted.push(DEFAULT_SKIN_ID);
  return fitted;
}

function isEngineOption(key: string): key is keyof EngineOptions {
  return Object.prototype.hasOwnProperty.call(DEFAULT_ENGINE_OPTIONS, key);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
