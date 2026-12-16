/**
 * The user's own lines (Settings → Your lines). The backend keeps them in
 * `custom-lines.json` as `{ "<skin id>": { "<category>": ["..."] } }`
 * (`CustomLines` in `ipc.ts`); `loadSkin` adds a skin's lines to its own
 * `lines`, so every character wearing that skin says them. Only `main.ts`
 * changes them; the settings window asks it to.
 */
import type { CustomLines } from "../ipc";
import { LIMITS } from "./manifest";
import {
  LINE_CATEGORIES,
  LINE_TOKENS,
  TARGET_CATEGORIES,
  type Character,
  type LineCategory,
  type LineToken,
} from "./types";

/** The longest line the settings window takes (speech bubbles fit about this much). */
export const CUSTOM_LINE_MAX_LENGTH = LIMITS.maxLineLength;

/** How many lines of their own a user can add to one character's category. */
export const CUSTOM_LINES_PER_CATEGORY = 20;

/** The lines of one skin, by category. */
export type LinesByCategory = Partial<Record<LineCategory, string[]>>;

/** The placeholders a line of `category` can use: `{other}` and co. only where another character is involved. */
export function tokensFor(category: LineCategory): LineToken[] {
  return TARGET_CATEGORIES.includes(category) ? [...LINE_TOKENS] : ["name", "kind", "prop"];
}

/**
 * Why a line can't be used in `category`, or null: an unknown placeholder,
 * or one that never has a value there. Used for lines read from the file.
 */
export function lineError(line: string, category: LineCategory): string | null {
  const allowed = tokensFor(category);
  for (const [, name] of line.matchAll(/\{([^{}]*)\}/g)) {
    if (allowed.includes(name as LineToken)) continue;
    if ((LINE_TOKENS as readonly string[]).includes(name)) {
      return `{${name}} only works in lines said to another character`;
    }
    return `unknown placeholder {${name}} (use ${allowed.map((token) => `{${token}}`).join(", ")})`;
  }
  return null;
}

/**
 * Why `text` can't be added as a new line, as a sentence for the settings
 * window, or null if it can. `existing` is what the character already says
 * in that category (its own lines and the user's).
 */
export function newLineProblem(
  text: string,
  category: LineCategory,
  character: Character,
  existing: readonly string[],
): string | null {
  const line = text.trim();
  if (!line) return "Type a line first.";
  if (line.length > CUSTOM_LINE_MAX_LENGTH) return `Too long: at most ${CUSTOM_LINE_MAX_LENGTH} characters.`;
  const error = lineError(line, category);
  if (error) return `${error[0].toUpperCase()}${error.slice(1)}.`;
  if (character.prop === null && line.includes("{prop}")) {
    return "This character has no prop, so {prop} would never be filled in.";
  }
  if (character.kind === null && line.includes("{kind}")) {
    return "Nobody said what this character is, so {kind} would never be filled in.";
  }
  if (existing.includes(line)) return "It already says that.";
  return null;
}

/**
 * The usable lines for `skinId`: known categories only, trimmed, without
 * lines whose placeholders can't work there. What was left out comes back as
 * warnings (it stays in the file).
 */
export function customLinesFor(custom: CustomLines, skinId: string): { lines: LinesByCategory; warnings: string[] } {
  const lines: LinesByCategory = {};
  const warnings: string[] = [];
  const own = Object.prototype.hasOwnProperty.call(custom, skinId) ? custom[skinId] : undefined;
  if (!own) return { lines, warnings };
  for (const [category, list] of Object.entries(own)) {
    if (!isLineCategory(category)) {
      warnings.push(`unknown line category "${category}" ignored`);
      continue;
    }
    const kept: string[] = [];
    for (const item of Array.isArray(list) ? list : []) {
      const line = typeof item === "string" ? item.trim() : "";
      if (!line || kept.includes(line)) continue;
      const error = lineError(line, category);
      if (error) {
        warnings.push(`"${category}": ${JSON.stringify(line)} skipped: ${error}`);
        continue;
      }
      if (line.length > CUSTOM_LINE_MAX_LENGTH) {
        warnings.push(`"${category}": ${JSON.stringify(line)} is ${line.length} characters; bubbles fit about ${CUSTOM_LINE_MAX_LENGTH}`);
      }
      kept.push(line);
    }
    if (kept.length > 0) lines[category] = kept;
  }
  return { lines, warnings };
}

/** `base` plus `extra`, category by category, without repeating a line. Neither is changed. */
export function mergeLines(base: LinesByCategory, extra: LinesByCategory): LinesByCategory {
  const merged: LinesByCategory = { ...base };
  for (const category of LINE_CATEGORIES) {
    const add = extra[category];
    if (!add?.length) continue;
    const have = merged[category] ?? [];
    merged[category] = [...have, ...add.filter((line) => !have.includes(line))];
  }
  return merged;
}

/**
 * A copy of `custom` with the lines of one skin and category replaced
 * (trimmed, without blanks and repeats). Empty lists and skins are left out.
 */
export function withCustomLines(custom: CustomLines, skinId: string, category: string, lines: readonly string[]): CustomLines {
  const clean = [...new Set(lines.filter((line) => typeof line === "string").map((line) => line.trim()))].filter(Boolean);
  const next: CustomLines = { ...custom };
  const categories = { ...(Object.prototype.hasOwnProperty.call(custom, skinId) ? custom[skinId] : {}) };
  if (clean.length > 0) categories[category] = clean;
  else delete categories[category];
  if (Object.keys(categories).length > 0) next[skinId] = categories;
  else delete next[skinId];
  return next;
}

function isLineCategory(value: string): value is LineCategory {
  return (LINE_CATEGORIES as readonly string[]).includes(value);
}
