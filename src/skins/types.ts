/**
 * Skin types. A skin is a folder with a `skin.json` (described by
 * `SkinManifest`) plus images. The user-facing format is documented in
 * `docs/skins.md`; keep the two in sync.
 */
import type { Point, Size } from "../geometry";

/**
 * Every state a skin can provide. Only `idle` is required: a missing state
 * falls back to `idle` (see `resolveState`) and the engine adds motion and
 * effects on top, so every behaviour works with a single image.
 */
export const STATE_NAMES = [
  "idle",
  "blink",
  "walk",
  "talk",
  "confused",
  "headache",
  "held",
  "sleep",
] as const;

export type StateName = (typeof STATE_NAMES)[number];

/** Which way the character looks in its images. Side-facing skins are mirrored to walk the other way. */
export type Facing = "front" | "left" | "right";

/** An `[x, y]` pair in image pixels. */
export type Vec2 = [number, number];

/** One image, or several frames played in a loop. Paths are relative to the skin folder. */
export type Frames = string | string[];

/**
 * Every situation a character has lines for. A skin's `lines` add to the
 * engine's default lines of the same category, for that character only. This
 * is the canonical list. A new category also needs default lines in
 * `src/engine/phrases.ts` and a label in `src/settings-ui/labels.ts` (the
 * compiler insists on both), and a row in docs/skins.md.
 */
export const LINE_CATEGORIES = [
  "confused", // a confused moment (thought bubble)
  "poke", // poked while feeling fine
  "annoyed", // poked while the headache meter is getting high
  "headache", // while a headache lasts
  "headachePoke", // poked during a headache
  "recovered", // just got over a headache
  "wakeStartled", // woken up by a poke
  "wakeUp", // woke up on its own
  "pickup", // picked up
  "thrown", // thrown hard
  "oof", // hard landing
  "tiptoe", // walking past a sleeping friend
  "partnerLeft", // the chat partner left mid-sentence
  "greet", // said to a newcomer that just dropped in
  "greetReply", // the newcomer's reply
  "comfort", // said to a friend with a headache
  "comforted", // that friend's reply
  "bump", // after walking into someone
  "bonked", // after being hit by a thrown friend
  "cheer", // watching a friend get thrown
  "yawn", // after catching someone's yawn
  "lead", // starting a follow-the-leader walk
  "follow", // joining one
  "lost", // the leader forgot where it was going
  "lateNight", // late-night grumbles
  "muse", // an idle thought to itself (thought bubble)
  "bye", // said when it's removed
  "welcomeBack", // the user is back after being away
  "breakNudge", // a gentle break reminder after long continuous use
  "windowLand", // landed on a window after a drop or throw
  "windowMuse", // an idle thought while up on a window (thought bubble)
  "windowRide", // its window starts moving (once per ride)
  "windowFall", // its spot on a window vanished (closed, minimized, covered, no room)
  "windowHop", // hopping down from a window by itself
  "windowClimb", // deciding to hop up onto a window by itself
] as const;

export type LineCategory = (typeof LINE_CATEGORIES)[number];

/**
 * Categories whose lines involve another character, the only ones where
 * `{other}`, `{otherKind}` and `{otherProp}` have a value (who it is depends on
 * the category; see docs/skins.md). Elsewhere, lines using them are never said.
 */
export const TARGET_CATEGORIES: readonly LineCategory[] = [
  "greet",
  "greetReply",
  "comfort",
  "comforted",
  "bump",
  "bonked",
  "cheer",
  "yawn",
  "lead",
  "follow",
  "tiptoe",
  "partnerLeft",
  "bye",
];

/**
 * Placeholders a line can use, written `{name}`. `name`, `kind` and `prop` are
 * the speaker's; `other`, `otherKind` and `otherProp` are the partner's or
 * target's (in 3-person chats `other` is the next speaker). A line whose
 * placeholders have no value for the characters involved is not said.
 */
export const LINE_TOKENS = ["name", "kind", "prop", "other", "otherKind", "otherProp"] as const;

export type LineToken = (typeof LINE_TOKENS)[number];

/** What a character is. */
export interface Character {
  /** Lowercase free text such as "duck" or "capybara", or null if unknown. */
  kind: string | null;
  /** Its headache prop, such as "ice pack", or null if it has none. */
  prop: string | null;
}

/**
 * How a character behaves. Most traits multiply the engine's usual
 * behaviour: 1 is usual, from 0.25 to 3. `clumsiness` goes from 0 (never, the
 * default) to 3, and `nightOwl` is on or off.
 */
export interface Personality {
  /** Walking speed. */
  pace: number;
  /** How often and how long it naps. */
  sleepiness: number;
  /** How much pokes and CPU load fill the headache meter. */
  sensitivity: number;
  /** How often it talks and starts chats. */
  chattiness: number;
  /** Bounce and squash on landing and hops. */
  bounciness: number;
  /** How much it likes being up high: how often it climbs onto windows by itself, and how long it stays up there. */
  heights: number;
  /** How often, and from how far, it goes to keep a friend with a headache company. */
  comforting: number;
  /** How often it starts follow-the-leader. */
  leading: number;
  /** How often it trips while walking or stumbles when it lands (harmless): 0 never (the default) to 3. */
  clumsiness: number;
  /** Lively and chattier late at night, dozier by day (the opposite of the others). */
  nightOwl: boolean;
}

/** Traits that multiply the usual behaviour (from 0.25 to 3, usually 1). */
export const MULTIPLIER_TRAITS = [
  "pace",
  "sleepiness",
  "sensitivity",
  "chattiness",
  "bounciness",
  "heights",
  "comforting",
  "leading",
] as const satisfies readonly (keyof Personality)[];

/** Every trait a skin can set. */
export const PERSONALITY_TRAITS = [
  ...MULTIPLIER_TRAITS,
  "clumsiness",
  "nightOwl",
] as const satisfies readonly (keyof Personality)[];

export const DEFAULT_PERSONALITY: Readonly<Personality> = {
  pace: 1,
  sleepiness: 1,
  sensitivity: 1,
  chattiness: 1,
  bounciness: 1,
  heights: 1,
  comforting: 1,
  leading: 1,
  clumsiness: 0,
  nightOwl: false,
};

/** A conversation a character can start. */
export interface ChatScript {
  /** Who it can be started with: the partner's `character.kind` or skin id (lowercase), or "any". */
  with: string;
  /** How many take part. 3-person chats always use "any". */
  people: 2 | 3;
  /** What the group agreed to do, only if they finish the conversation. */
  after?: "nap" | "parade";
  /**
   * Speakers take turns in order: the character that starts it says line 1,
   * then speaker 2, then speaker 3 if there is one, and round again.
   * Always at least `people` lines.
   */
  lines: string[];
}

/** The contents of `skin.json`. */
export interface SkinManifest {
  /** Display name in Settings and the character menu. Defaults to the folder name. */
  name?: string;
  author?: string;
  /** Optional grouping in the character library. Does not change the skin's source. */
  library?: "built-in";
  /** On-screen height of the image canvas in CSS px. Default 96. */
  height?: number;
  /** The point between the feet, in image px; placed on the floor. Default: bottom centre. */
  anchor?: Vec2;
  /** Default "front". */
  facing?: Facing;
  /** Whether the engine draws a floor shadow under the duck. Default true. */
  shadow?: boolean;
  /** Draw crisply, for pixel art. Default false. */
  pixelArt?: boolean;
  /** Where a picked-up character hangs from, in image px. Default: the engine's estimate. */
  grab?: Vec2;
  states: { idle: Frames } & Partial<Record<StateName, Frames>>;
  /** Frames per second for multi-frame states. Default 6. */
  fps?: Partial<Record<StateName, number>>;
  /** Engine-drawn pupils that can follow the cursor. */
  eyes?: EyesManifest;
  /** What the character is and its headache prop. */
  character?: Character;
  /** Behaviour multipliers; missing traits are 1. */
  personality?: Partial<Personality>;
  /** Extra lines for this character, added to the default lines of each category. */
  lines?: Partial<Record<LineCategory, string[]>>;
  /** Conversations this character can start. */
  chats?: ChatScript[];
}

export interface EyesManifest {
  /** CSS colour of the pupils. Default "#222". */
  color?: string;
  /** Pupil radius in image px. Default 6. */
  radius?: number;
  /** How far (image px) pupils may move toward the cursor. Default 4. */
  range?: number;
  /**
   * Pupil centres (image px) per state. A state listed here must leave the
   * pupils out of its images; states not listed draw their own eyes.
   */
  positions: Partial<Record<StateName, Vec2[]>>;
}

export type SkinSource = "bundled" | "user";

/** A skin whose `skin.json` is valid; its images are loaded by `loadSkin`. */
export interface SkinEntry {
  id: string;
  name: string;
  author: string | null;
  source: SkinSource;
  /** Absolute folder path. */
  folder: string;
  manifest: SkinManifest;
  warnings: string[];
}

/** A skin that can't be used, with the reasons. */
export interface BrokenSkin {
  id: string;
  name: string;
  source: SkinSource;
  folder: string;
  errors: string[];
}

export interface SkinCatalog {
  /** Usable skins, one per id (a valid user skin replaces the bundled one), sorted by name. */
  skins: SkinEntry[];
  /** Skins that failed validation. */
  broken: BrokenSkin[];
}

/** Pupil appearance (image px). */
export interface EyeStyle {
  color: string;
  radius: number;
  range: number;
}

/** One state of a loaded skin. */
export interface SkinState {
  /** Image URLs, ready to use as `<img src>`; one or more frames. */
  frames: string[];
  /** Playback speed for multi-frame states. */
  fps: number;
  /** Where the engine draws pupils (image px), or null when the images include the eyes. */
  eyes: Point[] | null;
}

/** A fully loaded, validated skin, ready to draw. */
export interface Skin {
  id: string;
  name: string;
  author: string | null;
  source: SkinSource;
  folder: string;
  /** Size of every image, in image px (taken from the first idle frame). */
  canvas: Size;
  /** On-screen height of the canvas, in CSS px. */
  height: number;
  /** CSS px per image px (`height / canvas.height`). */
  scale: number;
  /** The point between the feet, in image px. */
  anchor: Point;
  facing: Facing;
  shadow: boolean;
  /**
   * Pixel art: draw it crisply (no rotation or squash and stretch, positions
   * snapped to whole screen pixels, `image-rendering: pixelated`).
   */
  pixelArt: boolean;
  /** Where a picked-up character hangs from (image px, inside the canvas), or null to estimate it. */
  grab: Point | null;
  /** Pupil style, or null if the skin draws its own eyes everywhere. */
  eyes: EyeStyle | null;
  /** Usable states. `idle` is always present; anything else may be missing. */
  states: { idle: SkinState } & Partial<Record<StateName, SkinState>>;
  /** What the character is (kind and prop are null when the skin doesn't say). */
  character: Character;
  /** Behaviour multipliers, all present (1 when the skin doesn't say). */
  personality: Personality;
  /** This character's own lines, added to the default lines; most categories are usually missing. */
  lines: Partial<Record<LineCategory, string[]>>;
  /**
   * The user's own lines for this skin (Settings → Dialogue), by category.
   * They're also in `lines`; listed here so the engine can pick them more
   * often. Empty when the user has none.
   */
  userLines: Partial<Record<LineCategory, string[]>>;
  /** Conversations this character can start (may be empty). */
  chats: ChatScript[];
  /** Non-fatal problems found while loading (dropped states, odd sizes...). */
  warnings: string[];
}

/** A state after fallbacks: what to draw when the engine asks for `requested`. */
export interface ResolvedState extends SkinState {
  /** The state the engine asked for. */
  requested: StateName;
  /** The state actually drawn (`requested`, or `idle` when the skin lacks it). */
  state: StateName;
}
