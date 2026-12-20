/**
 * Parsing and validation of `skin.json`. Produces clear, user-facing messages
 * because skin authors only see them in the dev tools console (and invalid
 * skins as disabled entries in the tray).
 */
import type { Size } from "../geometry";
import {
  DEFAULT_PERSONALITY,
  LINE_CATEGORIES,
  LINE_TOKENS,
  PERSONALITY_TRAITS,
  STATE_NAMES,
  TARGET_CATEGORIES,
  type Character,
  type ChatScript,
  type EyesManifest,
  type Facing,
  type Frames,
  type LineCategory,
  type LineToken,
  type Personality,
  type SkinManifest,
  type StateName,
  type Vec2,
} from "./types";

export const DEFAULTS = {
  height: 96,
  fps: 6,
  facing: "front" as Facing,
  shadow: true,
  pixelArt: false,
  eyeColor: "#222",
  eyeRadius: 6,
  eyeRange: 4,
};

export const LIMITS = {
  minHeight: 16,
  maxHeight: 512,
  maxFps: 60,
  maxFrames: 64,
  maxEyes: 4,
  maxEyeSize: 64,
  minTrait: 0.25,
  maxTrait: 3,
  /** Longer lines still work, but crowd the small bubbles. */
  maxLineLength: 40,
};

/** File types a skin may use (all support transparency). */
export const IMAGE_EXTENSIONS = ["svg", "png", "webp", "gif"];

export interface ManifestResult {
  /** The validated manifest, or null when there are errors. */
  manifest: SkinManifest | null;
  errors: string[];
  warnings: string[];
}

const TOP_LEVEL_FIELDS = [
  "$schema",
  "name",
  "author",
  "library",
  "height",
  "anchor",
  "facing",
  "shadow",
  "pixelArt",
  "grab",
  "states",
  "fps",
  "eyes",
  "character",
  "personality",
  "lines",
  "chats",
];
const EYE_FIELDS = ["color", "radius", "range", "positions"];
const CHARACTER_FIELDS = ["kind", "prop"];
const CHAT_FIELDS = ["with", "people", "lines", "after"];
const FACINGS: Facing[] = ["front", "left", "right"];

export function parseManifest(text: string): ManifestResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (err) {
    return { manifest: null, errors: [`skin.json is not valid JSON: ${message(err)}`], warnings };
  }
  if (!isObject(raw)) {
    return { manifest: null, errors: ["skin.json must contain a JSON object"], warnings };
  }
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_FIELDS.includes(key)) warnings.push(`unknown field "${key}" ignored`);
  }

  const manifest: Partial<SkinManifest> = {};

  if (raw.name !== undefined) {
    if (typeof raw.name === "string" && raw.name.trim()) manifest.name = raw.name.trim();
    else errors.push(`"name" must be a non-empty string`);
  }
  if (raw.author !== undefined) {
    if (typeof raw.author === "string") manifest.author = raw.author.trim();
    else errors.push(`"author" must be a string`);
  }
  if (raw.library === "built-in") manifest.library = raw.library;
  else if (raw.library !== undefined) warnings.push(`"library" ignored: expected "built-in"`);
  if (raw.height !== undefined) {
    if (isNumber(raw.height) && raw.height >= LIMITS.minHeight && raw.height <= LIMITS.maxHeight) {
      manifest.height = raw.height;
    } else {
      errors.push(`"height" must be a number from ${LIMITS.minHeight} to ${LIMITS.maxHeight} (CSS px)`);
    }
  }
  if (raw.anchor !== undefined) {
    const anchor = toVec2(raw.anchor);
    if (anchor && anchor[0] >= 0 && anchor[1] >= 0) manifest.anchor = anchor;
    else errors.push(`"anchor" must be [x, y] with non-negative numbers (image px)`);
  }
  if (raw.facing !== undefined) {
    if (FACINGS.includes(raw.facing as Facing)) manifest.facing = raw.facing as Facing;
    else errors.push(`"facing" must be one of ${FACINGS.map((f) => `"${f}"`).join(", ")}`);
  }
  if (raw.shadow !== undefined) {
    if (typeof raw.shadow === "boolean") manifest.shadow = raw.shadow;
    else errors.push(`"shadow" must be true or false`);
  }
  // Like the voice fields, these never make a skin unusable.
  if (raw.pixelArt !== undefined) {
    if (typeof raw.pixelArt === "boolean") manifest.pixelArt = raw.pixelArt;
    else warnings.push(`"pixelArt" ignored: it must be true or false`);
  }
  if (raw.grab !== undefined) {
    const grab = toVec2(raw.grab);
    if (grab) manifest.grab = grab;
    else warnings.push(`"grab" ignored: it must be [x, y] in image pixels`);
  }

  if (!isObject(raw.states)) {
    errors.push(`"states" must be an object with at least an "idle" image`);
  } else {
    const states: Partial<Record<StateName, Frames>> = {};
    for (const [key, value] of Object.entries(raw.states)) {
      if (!isStateName(key)) {
        warnings.push(`unknown state "${key}" ignored (known states: ${STATE_NAMES.join(", ")})`);
        continue;
      }
      const frames = parseFrames(value, `states.${key}`, errors);
      if (frames) states[key] = frames;
    }
    if (raw.states.idle === undefined) errors.push(`"states.idle" is required`);
    if (states.idle) manifest.states = states as SkinManifest["states"];
  }

  if (raw.fps !== undefined) {
    if (!isObject(raw.fps)) {
      errors.push(`"fps" must be an object such as { "walk": 6 }`);
    } else {
      const fps: Partial<Record<StateName, number>> = {};
      for (const [key, value] of Object.entries(raw.fps)) {
        if (!isStateName(key)) {
          warnings.push(`"fps.${key}" ignored: unknown state`);
        } else if (isNumber(value) && value > 0 && value <= LIMITS.maxFps) {
          fps[key] = value;
        } else {
          errors.push(`"fps.${key}" must be a number above 0 and at most ${LIMITS.maxFps}`);
        }
      }
      manifest.fps = fps;
    }
  }

  if (raw.eyes !== undefined) {
    const eyes = parseEyes(raw.eyes, errors, warnings);
    if (eyes) manifest.eyes = eyes;
  }

  // The voice and personality fields never make a skin unusable: problems are
  // warnings, and the engine's defaults fill the gaps.
  const character = parseCharacter(raw.character, warnings);
  if (character) manifest.character = character;
  const personality = parsePersonality(raw.personality, warnings);
  if (personality) manifest.personality = personality;
  const self = character ?? { kind: null, prop: null };
  const lines = parseLines(raw.lines, self, warnings);
  if (lines) manifest.lines = lines;
  const chats = parseChats(raw.chats, self, warnings);
  if (chats) manifest.chats = chats;

  if (errors.length > 0 || !manifest.states) {
    return { manifest: null, errors, warnings };
  }
  const states = manifest.states;
  for (const key of Object.keys(manifest.eyes?.positions ?? {})) {
    if (!(key in states)) {
      warnings.push(`"eyes.positions.${key}" is unused: there is no "${key}" state, so it shows idle (with idle's eyes)`);
    }
  }
  for (const key of Object.keys(manifest.fps ?? {})) {
    if (!(key in states)) warnings.push(`"fps.${key}" is unused: there is no "${key}" state`);
  }
  return { manifest: manifest as SkinManifest, errors, warnings };
}

/** Why `grab` can't be used with this canvas, or null when it is inside it. */
export function grabProblem([x, y]: Vec2, canvas: Size): string | null {
  if (x >= 0 && y >= 0 && x <= canvas.width && y <= canvas.height) return null;
  return `"grab" [${x}, ${y}] ignored: it is outside the ${canvas.width}x${canvas.height} canvas`;
}

/** Why an image path in skin.json is unacceptable, or null if it is fine. */
export function imagePathProblem(path: string): string | null {
  if (!path.trim()) return "is empty";
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/") || path.startsWith("\\")) {
    return "must be a path relative to the skin folder";
  }
  if (path.split(/[\\/]/).includes("..")) return "must stay inside the skin folder";
  const extension = path.includes(".") ? path.split(".").pop()!.toLowerCase() : "";
  if (!IMAGE_EXTENSIONS.includes(extension)) {
    return `must be one of: ${IMAGE_EXTENSIONS.map((ext) => `.${ext}`).join(", ")}`;
  }
  return null;
}

function parseFrames(value: unknown, where: string, errors: string[]): Frames | null {
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : null;
  if (!list || list.length === 0 || list.length > LIMITS.maxFrames) {
    errors.push(`"${where}" must be an image path or a list of 1 to ${LIMITS.maxFrames} image paths`);
    return null;
  }
  let ok = true;
  for (const item of list) {
    const problem = typeof item === "string" ? imagePathProblem(item) : "is not a string";
    if (problem) {
      errors.push(`"${where}": ${JSON.stringify(item)} ${problem}`);
      ok = false;
    }
  }
  if (!ok) return null;
  return typeof value === "string" ? value : (list as string[]).slice();
}

function parseEyes(value: unknown, errors: string[], warnings: string[]): EyesManifest | null {
  if (!isObject(value)) {
    errors.push(`"eyes" must be an object`);
    return null;
  }
  for (const key of Object.keys(value)) {
    if (!EYE_FIELDS.includes(key)) warnings.push(`unknown field "eyes.${key}" ignored`);
  }
  const eyes: EyesManifest = { positions: {} };
  if (value.color !== undefined) {
    if (typeof value.color === "string" && isCssColor(value.color)) eyes.color = value.color;
    else errors.push(`"eyes.color" must be a CSS colour such as "#33240F"`);
  }
  if (value.radius !== undefined) {
    if (isNumber(value.radius) && value.radius > 0 && value.radius <= LIMITS.maxEyeSize) eyes.radius = value.radius;
    else errors.push(`"eyes.radius" must be a number above 0 and at most ${LIMITS.maxEyeSize} (image px)`);
  }
  if (value.range !== undefined) {
    if (isNumber(value.range) && value.range >= 0 && value.range <= LIMITS.maxEyeSize) eyes.range = value.range;
    else errors.push(`"eyes.range" must be a number from 0 to ${LIMITS.maxEyeSize} (image px)`);
  }
  if (!isObject(value.positions)) {
    errors.push(`"eyes.positions" must be an object such as { "idle": [[87, 102], [133, 102]] }`);
    return null;
  }
  for (const [key, list] of Object.entries(value.positions)) {
    if (!isStateName(key)) {
      warnings.push(`"eyes.positions.${key}" ignored: unknown state`);
      continue;
    }
    const points = Array.isArray(list) ? list.map(toVec2) : [];
    if (points.length === 0 || points.length > LIMITS.maxEyes || points.some((p) => p === null)) {
      errors.push(`"eyes.positions.${key}" must be a list of 1 to ${LIMITS.maxEyes} [x, y] points (image px)`);
      continue;
    }
    eyes.positions[key] = points as Vec2[];
  }
  return eyes;
}

function isStateName(value: string): value is StateName {
  return (STATE_NAMES as readonly string[]).includes(value);
}

function parseCharacter(value: unknown, warnings: string[]): Character | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) {
    warnings.push(`"character" ignored: it must be an object such as { "kind": "duck", "prop": "ice pack" }`);
    return undefined;
  }
  for (const key of Object.keys(value)) {
    if (!CHARACTER_FIELDS.includes(key)) warnings.push(`unknown field "character.${key}" ignored`);
  }
  return {
    kind: optionalText(value.kind, "character.kind", warnings)?.toLowerCase() ?? null,
    prop: optionalText(value.prop, "character.prop", warnings),
  };
}

function optionalText(value: unknown, where: string, warnings: string[]): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    warnings.push(`"${where}" ignored: it must be text or null`);
    return null;
  }
  return value.trim().replace(/\s+/g, " ") || null;
}

function parsePersonality(value: unknown, warnings: string[]): Partial<Personality> | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) {
    warnings.push(`"personality" ignored: it must be an object such as { "pace": 0.8, "chattiness": 1.5 }`);
    return undefined;
  }
  const personality: Partial<Personality> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!isTrait(key)) {
      warnings.push(`unknown trait "personality.${key}" ignored (known: ${PERSONALITY_TRAITS.join(", ")})`);
    } else if (key === "nightOwl") {
      if (typeof raw === "boolean") personality.nightOwl = raw;
      else warnings.push(`"personality.nightOwl" must be true or false; using false`);
    } else {
      // Multipliers go from 0.25; clumsiness can be 0 (never).
      const min = key === "clumsiness" ? 0 : LIMITS.minTrait;
      const fallback = DEFAULT_PERSONALITY[key];
      if (!isNumber(raw)) {
        warnings.push(`"personality.${key}" must be a number; using ${fallback}`);
      } else {
        const clamped = Math.min(Math.max(raw, min), LIMITS.maxTrait);
        if (clamped !== raw) {
          warnings.push(`"personality.${key}" is ${raw}; using ${clamped} (allowed: ${min} to ${LIMITS.maxTrait})`);
        }
        personality[key] = clamped;
      }
    }
  }
  return personality;
}

function parseLines(
  value: unknown,
  self: Character,
  warnings: string[],
): Partial<Record<LineCategory, string[]>> | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) {
    warnings.push(`"lines" ignored: it must be an object such as { "greet": ["oh. hello."] }`);
    return undefined;
  }
  const lines: Partial<Record<LineCategory, string[]>> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!isLineCategory(key)) {
      warnings.push(`unknown line category "lines.${key}" ignored (known: ${LINE_CATEGORIES.join(", ")})`);
      continue;
    }
    const list = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : null;
    if (!list) {
      warnings.push(`"lines.${key}" ignored: it must be a list of lines`);
      continue;
    }
    const kept: string[] = [];
    for (const item of list) {
      if (typeof item !== "string") {
        warnings.push(`"lines.${key}": ${JSON.stringify(item)} ignored: not text`);
        continue;
      }
      const text = item.trim();
      if (!text) continue;
      const unknown = unknownTokens(text);
      if (unknown.length > 0) {
        warnings.push(`"lines.${key}": ${JSON.stringify(text)} skipped: ${describeUnknown(unknown)}`);
        continue;
      }
      noteLine(text, `lines.${key}`, self, warnings);
      const target = text.match(/\{(other|otherKind|otherProp)\}/);
      if (target && !TARGET_CATEGORIES.includes(key)) {
        warnings.push(
          `"lines.${key}": ${JSON.stringify(text)} uses ${target[0]}, but "${key}" lines don't involve another ` +
            `character, so it is never said (see "Line categories" in docs/skins.md)`,
        );
      }
      kept.push(text);
    }
    if (kept.length > 0) lines[key] = kept;
  }
  return lines;
}

function parseChats(value: unknown, self: Character, warnings: string[]): ChatScript[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    warnings.push(`"chats" ignored: it must be a list of conversations`);
    return undefined;
  }
  const chats: ChatScript[] = [];
  value.forEach((entry, i) => {
    const chat = parseChat(entry, `chats[${i}]`, self, warnings);
    if (chat) chats.push(chat);
  });
  return chats;
}

/** One conversation, or null (with a warning) if it can't be used as written. */
function parseChat(entry: unknown, where: string, self: Character, warnings: string[]): ChatScript | null {
  let partner = "any";
  let people: 2 | 3 = 2;
  let after: ChatScript["after"];
  let rawLines: unknown;
  if (Array.isArray(entry)) {
    rawLines = entry;
  } else if (isObject(entry)) {
    for (const key of Object.keys(entry)) {
      if (!CHAT_FIELDS.includes(key)) warnings.push(`unknown field "${where}.${key}" ignored`);
    }
    if (entry.with !== undefined) {
      if (typeof entry.with !== "string" || !entry.with.trim()) {
        warnings.push(`"${where}" skipped: "with" must be a character kind, a skin id or "any"`);
        return null;
      }
      partner = entry.with.trim().replace(/\s+/g, " ").toLowerCase();
    }
    if (entry.people !== undefined) {
      if (entry.people !== 2 && entry.people !== 3) {
        warnings.push(`"${where}" skipped: "people" must be 2 or 3`);
        return null;
      }
      people = entry.people;
    }
    if (entry.after === "nap" || entry.after === "parade") after = entry.after;
    else if (entry.after !== undefined) warnings.push(`"${where}.after" ignored: expected "nap" or "parade"`);
    rawLines = entry.lines;
  } else {
    warnings.push(`"${where}" skipped: it must be a list of lines, or an object with "lines"`);
    return null;
  }

  if (!Array.isArray(rawLines) || rawLines.length < people) {
    warnings.push(`"${where}" skipped: a ${people}-person chat needs a list of at least ${people} lines`);
    return null;
  }
  if (people === 3 && partner !== "any") {
    warnings.push(`"${where}": 3-person chats are always with "any"; "with": "${partner}" ignored`);
    partner = "any";
  }
  // Every line is someone's turn, so a bad line can't just be dropped.
  const lines: string[] = [];
  for (const [i, item] of rawLines.entries()) {
    if (typeof item !== "string" || !item.trim()) {
      warnings.push(`"${where}" skipped: line ${i + 1} is empty or not text (use "..." for a silent turn)`);
      return null;
    }
    const text = item.trim();
    const unknown = unknownTokens(text);
    if (unknown.length > 0) {
      warnings.push(`"${where}" skipped: line ${i + 1} ${JSON.stringify(text)}: ${describeUnknown(unknown)}`);
      return null;
    }
    // Only the starter's turns are said by this character.
    noteLine(text, `${where}, line ${i + 1}`, i % people === 0 ? self : null, warnings);
    lines.push(text);
  }
  return { with: partner, people, lines, after };
}

/** Warns about a usable line that is too long, or that uses a placeholder this character has no value for. */
function noteLine(text: string, where: string, self: Character | null, warnings: string[]): void {
  if (text.length > LIMITS.maxLineLength) {
    warnings.push(
      `"${where}": ${JSON.stringify(text)} is ${text.length} characters; bubbles fit about ${LIMITS.maxLineLength}`,
    );
  }
  if (!self) return;
  for (const [token, value, field] of [
    ["{kind}", self.kind, "character.kind"],
    ["{prop}", self.prop, "character.prop"],
  ] as const) {
    if (value === null && text.includes(token)) {
      warnings.push(`"${where}": ${JSON.stringify(text)} uses ${token}, but "${field}" isn't set, so it is never said`);
    }
  }
}

function unknownTokens(text: string): string[] {
  return [...text.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1]).filter((name) => !isToken(name));
}

function describeUnknown(names: string[]): string {
  const known = LINE_TOKENS.map((token) => `{${token}}`).join(", ");
  return `unknown placeholder ${names.map((name) => `{${name}}`).join(", ")} (known: ${known})`;
}

function isLineCategory(value: string): value is LineCategory {
  return (LINE_CATEGORIES as readonly string[]).includes(value);
}

function isToken(value: string): value is LineToken {
  return (LINE_TOKENS as readonly string[]).includes(value);
}

function isTrait(value: string): value is keyof Personality {
  return (PERSONALITY_TRAITS as readonly string[]).includes(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function toVec2(value: unknown): Vec2 | null {
  return Array.isArray(value) && value.length === 2 && value.every(isNumber) ? [value[0], value[1]] : null;
}

function isCssColor(value: string): boolean {
  return typeof CSS === "undefined" || typeof CSS.supports !== "function" || CSS.supports("color", value);
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
