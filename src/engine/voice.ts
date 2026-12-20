/**
 * What characters say: picks lines from the defaults (`phrases.ts`) plus
 * each skin's own (weighted 1 and 2), and the user's own for a fixed share
 * of the picks (`voice.userShare`), fills in the placeholders, and picks
 * conversations that fit who is talking.
 */
import type { ChatScript, Skin } from "../skins";
import { CHATS, LINES, type Category } from "./phrases";
import { TUNING as T } from "./tuning";
import { pick, pickWeightedItem } from "./util";

/** A character's own lines are picked this much more often than default ones. */
const OWN_WEIGHT = 2;
/** Conversations a character brings itself, and ones meant for this partner, are favoured. */
const OWN_CHAT_WEIGHT = 2;
const MATCHED_CHAT_WEIGHT = 3;
/** Recently used conversations are rarely picked again. */
const RECENT_CHAT_WEIGHT = 0.05;

const PLACEHOLDER = /\{([A-Za-z]+)\}/g;
type Speaker = Pick<Skin, "name" | "character">;

/**
 * Fills in the placeholders for `speaker` talking to (or about) `other`.
 * Returns null if one has no value for them (or isn't a known placeholder),
 * so a raw `{token}` is never shown.
 */
export function fill(text: string, speaker: Speaker, other: Speaker | null): string | null {
  let ok = true;
  const filled = text.replace(PLACEHOLDER, (_, token: string) => {
    const value = placeholder(token, speaker, other);
    if (value === null) ok = false;
    return value ?? "";
  });
  return ok ? filled : null;
}

function placeholder(token: string, speaker: Speaker, other: Speaker | null): string | null {
  switch (token) {
    case "name":
      return speaker.name;
    case "kind":
      return speaker.character.kind;
    case "prop":
      return speaker.character.prop;
    case "other":
      return other?.name ?? null;
    case "otherKind":
      return other?.character.kind ?? null;
    case "otherProp":
      return other?.character.prop ?? null;
    default:
      return null;
  }
}

/**
 * A line of `category` for `speaker` (to `other`, if someone), filled in, or
 * null if none fits. Avoids repeating `last` when there's a choice.
 *
 * The user's own lines (Settings, "Your lines": `userLines`, also part of
 * `lines`) get a fixed share of the picks (`voice.userShare`), however many
 * other lines the category has; the rest come from the skin's own lines
 * (weighted 2) and the defaults (1).
 */
export function pickLine(speaker: Skin, category: Category, other: Skin | null, last: string | null): string | null {
  const own = (speaker.lines as Partial<Record<string, string[]>>)[category] ?? [];
  const mine = new Set((speaker.userLines as Partial<Record<string, string[]>> | undefined)?.[category] ?? []);
  const filled = (texts: Iterable<string>) => {
    const out: string[] = [];
    for (const text of texts) {
      const line = fill(text, speaker, other);
      if (line !== null && line.trim()) out.push(line);
    }
    return out;
  };
  const users = filled(mine).filter((line) => line !== last);
  if (users.length > 0 && Math.random() < T.voice.userShare) return pick(users);
  const options: { text: string; weight: number }[] = [
    ...filled(LINES[category]).map((text) => ({ text, weight: 1 })),
    ...filled(own.filter((text) => !mine.has(text))).map((text) => ({ text, weight: OWN_WEIGHT })),
  ];
  if (options.length > 1) {
    const fresh = options.filter((option) => option.text !== last);
    if (fresh.length) return pickWeightedItem(fresh)?.text ?? null;
  }
  return pickWeightedItem(options)?.text ?? (users.length > 0 ? pick(users) : null);
}

export interface PickedChat {
  /** Identifies the conversation, to avoid repeating it soon. */
  key: string;
  /** Its lines, filled in for their speakers. */
  lines: string[];
  after?: ChatScript["after"];
}

/**
 * A conversation for `members` (2 or 3; the first starts it): one of the
 * starter's own or a default one, with the right number of people, meant
 * for this partner (`with` is its kind or skin id) or anyone, and whose every
 * line can be filled in. Null if none fits.
 */
export function pickChat(members: readonly Skin[], recent: readonly string[], canParade: boolean): PickedChat | null {
  const [starter, partner] = members;
  const people = members.length;
  if (!starter || !partner) return null;
  const scripts: { script: ChatScript; own: boolean }[] = [
    ...starter.chats.map((script) => ({ script, own: true })),
    ...CHATS.map((script) => ({ script, own: false })),
  ];
  const options: (PickedChat & { weight: number })[] = [];
  for (const { script, own } of scripts) {
    if (script.people !== people || script.lines.length < people) continue;
    if (script.after === "parade" && !canParade) continue;
    const target = script.with.trim().toLowerCase();
    const matched = target !== "any";
    // Banter for a particular partner only works between two.
    if (matched && (people !== 2 || !isFor(target, partner))) continue;
    const lines = script.lines.map((text, i) => fill(text, members[i % people], members[(i + 1) % people]));
    if (lines.some((line) => line === null || !line.trim())) continue;
    const key = `${own ? starter.id : ""}:${script.lines.join("|")}`;
    const weight =
      (own ? OWN_CHAT_WEIGHT : 1) * (matched ? MATCHED_CHAT_WEIGHT : 1) * (recent.includes(key) ? RECENT_CHAT_WEIGHT : 1);
    options.push({ key, lines: lines as string[], after: script.after, weight });
  }
  const picked = pickWeightedItem(options);
  return picked ? { key: picked.key, lines: picked.lines, after: picked.after } : null;
}

/** Whether `target` (a chat's `with`) names this skin's kind or id. */
function isFor(target: string, skin: Skin): boolean {
  return target === skin.id.toLowerCase() || (skin.character.kind !== null && target === skin.character.kind.toLowerCase());
}
