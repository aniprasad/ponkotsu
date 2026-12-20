/**
 * The engine's public interface. `main.ts` depends only on this file; everything else in
 * `src/engine/` is the engine's own business and can be replaced freely.
 */
import type { Overlay } from "../overlay";
import type { Skin } from "../skins";

export interface DuckLimits {
  min: number;
  max: number;
}

/** At least one character, at most five. */
export const DUCK_LIMITS: Readonly<DuckLimits> = { min: 1, max: 5 };

/** Identifies a character for as long as it's out. Ids are never reused. */
export type DuckId = number;

/** A character on screen, as listed in the tray and the right-click menu. */
export interface DuckInfo {
  id: DuckId;
  /** Id of the skin it wears. */
  skinId: string;
  /** That skin's display name. */
  name: string;
}

/** One game at a time. Scores count cups, successful tags or goals, respectively. */
export type GameState =
  | { id: "toss"; score: number; throws: number; lastThrow: number }
  | { id: "crownTag"; score: number; streak: number }
  | { id: "penalty"; score: number; shots: number; finished: boolean };

export type GameId = GameState["id"];

/** The user's preferences (the settings window). They apply live. */
export interface EngineOptions {
  /**
   * Character size, 0.7-1.5 (1 = each skin's own size). Pixel-art skins snap
   * to the nearest whole multiple of their art (at least 1x), so they stay crisp.
   */
  sizeScale: number;
  /** 0.5-1.5: multiplies each personality's chattiness (lines and chats). */
  chattiness: number;
  /** 0.5-1.5: multiplies each personality's sleepiness (how often they nap). */
  sleepiness: number;
  /** A busy CPU gives them headaches. Pokes always can. */
  cpuHeadaches: boolean;
  /**
   * They nap when the user steps away and wake up and perk up (one or two say
   * hello) when they're back. Uses `Engine.setUserIdle`.
   */
  activityAwareness: boolean;
  /**
   * After a long stretch of continuous use, one of them gently suggests a break
   * (rarely). Uses `Engine.setUserIdle`; independent of `activityAwareness`.
   */
  breakReminders: boolean;
  /**
   * Break reminders: minutes of continuous use before the first nudge, and
   * between nudges. 30, 45, 60 or 90; other numbers snap to the nearest (a
   * tie to the longer one). Stepping away for 5 minutes or more starts the
   * stretch over.
   */
  breakEvery: number;
  /** Fewer frames (walking at ~10 fps): slightly less smooth, less CPU. */
  lowPower: boolean;
  /**
   * Now and then (rarely) one hops up onto a window by itself: never the one
   * the user is using, nor one that's moving. Only where windows are supported.
   */
  climbWindows: boolean;
}

/** The defaults: normal size, chattiness and naps, with CPU headaches, activity awareness and break reminders on. */
export const DEFAULT_ENGINE_OPTIONS: Readonly<EngineOptions> = Object.freeze({
  sizeScale: 1,
  chattiness: 1,
  sleepiness: 1,
  cpuHeadaches: true,
  activityAwareness: true,
  breakReminders: true,
  breakEvery: 90,
  lowPower: false,
  climbWindows: false,
});

export interface EngineContext {
  /** Window size, cursor stream, CPU usage... (see `src/overlay/types.ts`). */
  overlay: Overlay;
  /** Element covering the whole overlay. The engine owns its contents. */
  root: HTMLElement;
  /** The characters to start with, one skin each, in order. Extras beyond `limits.max` are ignored. */
  ducks: Skin[];
  limits: Readonly<DuckLimits>;
  /** Starting options; missing ones are `DEFAULT_ENGINE_OPTIONS`. Same rules as `Engine.setOptions`. */
  options?: Partial<EngineOptions>;
  /** A fresh snapshot on starting, stopping, switching or changing the score or attempts. */
  onGameChange?: (game: GameState | null) => void;
}

/**
 * A running engine. Methods are plain functions (no `this`), so they can be
 * passed around directly, e.g. `overlay.setHitTest(engine.hitTest)`.
 */
export interface Engine {
  /** Drops in a new character, near its inviter if given. Returns its id, or null at `limits.max`. */
  addDuck(skin: Skin, invitedBy?: DuckId): DuckId | null;
  /**
   * Removes that character, or the newest one when `id` is omitted. Returns
   * false (and does nothing) at `limits.min` or for an unknown id.
   */
  removeDuck(id?: DuckId): boolean;
  /** Swaps one character's skin in place (it keeps its spot and what it's doing). */
  setDuckSkin(id: DuckId, skin: Skin): void;
  /** Swaps every character to `skin` ("Change everyone to"). */
  setAllSkins(skin: Skin): void;
  /** After a reload: every character wearing a skin with `skin.id` gets this new object. */
  replaceSkin(skin: Skin): void;
  /** The characters on screen, oldest first. */
  ducks(): DuckInfo[];
  duckCount(): number;
  /** The character at this overlay point (CSS px), topmost first, or null. For the right-click menu. */
  duckAt(x: number, y: number): DuckId | null;
  /**
   * Called after characters are added or removed or change skin, with the new
   * list. Returns a function that unsubscribes.
   */
  onChange(listener: (ducks: DuckInfo[]) => void): () => void;
  /** Freezes or resumes every character. */
  setPaused(paused: boolean): void;
  isPaused(): boolean;
  /** Switches games, replays a finished shootout, or ends the current game with null. */
  setGame(id: GameId | null): void;
  /** A fresh snapshot; a finished shootout keeps its result until replayed or ended. */
  game(): GameState | null;
  /** Temporary pull-back throws at a stack of paper cups. */
  setToss(enabled: boolean): void;
  isTossEnabled(): boolean;
  /** Poke the crowned character in time. */
  setCrownTag(enabled: boolean): void;
  isCrownTagEnabled(): boolean;
  /**
   * Changes some options; the rest keep their value. Applies live. Numbers
   * are clamped to their range; unknown keys, wrong types and NaN are ignored.
   */
  setOptions(options: Partial<EngineOptions>): void;
  /** The options in effect (a copy; numbers already clamped). */
  options(): EngineOptions;
  /**
   * Seconds since the user's last keyboard or mouse input anywhere (the OS
   * idle time; never which keys), or null when the platform can't tell. Pass
   * every sample (every few seconds), whatever the options:
   * `activityAwareness` (away naps, welcome back) and `breakReminders`
   * (break nudges) each decide what they use it for. While it's null,
   * neither applies.
   */
  setUserIdle(seconds: number | null): void;
  /**
   * Whether the overlay point (CSS px) is over a character, or one is being
   * dragged. The overlay polls this ~30 times a second to decide where the
   * window accepts the mouse, so keep it cheap.
   */
  hitTest(x: number, y: number): boolean;
  /** Removes everything the engine added to `root` and stops it. */
  destroy(): void;
}
