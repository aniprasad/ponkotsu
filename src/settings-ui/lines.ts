/**
 * Dialogue: pick a character and a situation, preview what it says,
 * and add or delete lines of your own. Every change goes to the overlay page
 * (`src/main.ts`), which saves it, gives the characters their new lines and
 * sends the state back, which is drawn here.
 */
import { LINES } from "../engine/phrases";
import { fill } from "../engine/voice";
import type { SettingsChange, SettingsSkin, SettingsState } from "../ipc";
import {
  CUSTOM_LINE_MAX_LENGTH,
  CUSTOM_LINES_PER_CATEGORY,
  newLineProblem,
  tokensFor,
} from "../skins/customLines";
import { LINE_CATEGORIES, type LineCategory, type LineToken } from "../skins/types";
import { byId, icon } from "./dom";
import { CATEGORY_GROUPS, CATEGORY_LABELS, TOKEN_HELP } from "./labels";
import { portrait } from "./portrait";

/** The character picked first. */
const PREFERRED_SKIN = "ice-pack";

export interface LinesSection {
  /** Draws a new state; `skins` is the latest list of characters. */
  render(state: SettingsState, skins: readonly SettingsSkin[]): void;
  selectSkin(id: string): void;
}

export function setUpLines(send: (change: SettingsChange) => void): LinesSection {
  const skinSelect = byId<HTMLSelectElement>("lines-skin");
  const categorySelect = byId<HTMLSelectElement>("lines-category");
  const preview = byId("lines-preview");
  const words = byId("words");
  const unavailable = byId("lines-unavailable");
  const failure = byId("lines-error");
  const yours = byId<HTMLUListElement>("yours");
  const lineCount = byId("line-count");
  const newLine = byId<HTMLInputElement>("new-line");
  const addButton = byId<HTMLButtonElement>("add-line");
  const tokens = byId("tokens");
  const count = byId("new-line-count");
  const problem = byId("new-line-problem");
  const builtin = byId<HTMLUListElement>("builtin");
  const builtinTitle = byId("builtin-title");
  const builtinEmpty = byId("builtin-empty");

  let state: SettingsState | null = null;
  let skins: readonly SettingsSkin[] = [];
  let previewed: SettingsSkin | undefined;
  let sample: string | null = null;
  let skinsShown = "";
  /** After a delete, which line's Delete button gets the focus once the list is redrawn. */
  let focusAfterDelete: number | null = null;

  newLine.maxLength = CUSTOM_LINE_MAX_LENGTH;
  fillCategories();
  updateCount();

  function changed(): void {
    sample = null;
    hideProblem();
    draw();
  }
  skinSelect.addEventListener("change", changed);
  categorySelect.addEventListener("change", changed);
  newLine.addEventListener("input", () => {
    sample = null;
    hideProblem();
    updateCount();
  });
  newLine.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      add();
    }
  });
  addButton.addEventListener("click", add);

  function fillCategories(): void {
    const listed = new Set<LineCategory>();
    const groups = CATEGORY_GROUPS.map((group) => ({ ...group, categories: [...group.categories] }));
    for (const group of groups) for (const category of group.categories) listed.add(category);
    const more = LINE_CATEGORIES.filter((category) => !listed.has(category));
    if (more.length > 0) groups.push({ label: "More", categories: more });
    for (const group of groups) {
      const optgroup = document.createElement("optgroup");
      optgroup.label = group.label;
      for (const category of group.categories) {
        optgroup.append(new Option(CATEGORY_LABELS[category], category));
      }
      categorySelect.append(optgroup);
    }
    categorySelect.value = "poke";
  }

  function fillSkins(): void {
    const key = skins.map((skin) => `${skin.id}\u0000${skin.name}\u0000${skin.builtIn}`).join("\u0001");
    if (key === skinsShown) return;
    skinsShown = key;
    const previous = skinSelect.value;
    skinSelect.replaceChildren(
      ...skins.map((skin) => new Option(skin.builtIn ? skin.name : `${skin.name} (yours)`, skin.id)),
    );
    const ids = skins.map((skin) => skin.id);
    skinSelect.value = [previous, PREFERRED_SKIN, ids[0] ?? ""].find((id) => ids.includes(id)) ?? "";
  }

  function picked(): { skin: SettingsSkin | undefined; category: LineCategory } {
    const skin = skins.find((s) => s.id === skinSelect.value);
    const category = (LINE_CATEGORIES as readonly string[]).includes(categorySelect.value)
      ? (categorySelect.value as LineCategory)
      : "muse";
    return { skin, category };
  }

  function userLines(skinId: string, category: LineCategory): string[] {
    const lines = state?.customLines[skinId]?.[category];
    return Array.isArray(lines) ? lines.filter((line) => typeof line === "string") : [];
  }

  /** Use the engine's substitution rules. Prefer a real neighbour, then a suitable library example. */
  function previewLine(): void {
    const { skin, category } = picked();
    if (!skin) {
      words.textContent = "No character selected";
      return;
    }
    const line = sample ??
      (newLine.value.trim() || userLines(skin.id, category)[0] || skin.lines[category]?.[0] || LINES[category][0]);
    const neighbours = state?.ducks.map((duck) => skins.find((s) => s.id === duck.skinId)) ?? [];
    const partner = [...neighbours, ...skins].find((s) => s && s !== skin && fill(line, skin, s) !== null);
    words.textContent = fill(line, skin, partner ?? skin) ?? "No example for this placeholder";
  }

  function previewButton(line: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sample";
    button.textContent = line;
    button.title = "Preview this line";
    button.addEventListener("click", () => {
      sample = line;
      previewLine();
      words.scrollIntoView({ block: "nearest" });
    });
    return button;
  }

  function add(): void {
    const { skin, category } = picked();
    if (!skin || !state || state.customLinesError !== null) return;
    const mine = userLines(skin.id, category);
    const text = newLine.value.trim();
    const issue =
      mine.length >= CUSTOM_LINES_PER_CATEGORY
        ? `That's plenty: up to ${CUSTOM_LINES_PER_CATEGORY} of your lines here.`
        : newLineProblem(text, category, skin.character, [...(skin.lines[category] ?? []), ...mine]);
    if (issue) {
      showProblem(issue);
      newLine.focus();
      return;
    }
    newLine.value = "";
    sample = text;
    commit(skin.id, category, [...mine, text]);
    newLine.focus();
  }

  function remove(index: number): void {
    const { skin, category } = picked();
    if (!skin) return;
    const mine = userLines(skin.id, category);
    focusAfterDelete = index;
    sample = null;
    commit(
      skin.id,
      category,
      mine.filter((_, i) => i !== index),
    );
  }

  /**
   * Sends the new list, and shows it at once: a second quick change then
   * builds on this one instead of on the state before it.
   */
  function commit(skinId: string, category: LineCategory, lines: string[]): void {
    if (state) {
      const own = { ...(state.customLines[skinId] ?? {}) };
      if (lines.length > 0) own[category] = lines;
      else delete own[category];
      state = { ...state, customLines: { ...state.customLines, [skinId]: own }, error: null };
    }
    send({ type: "lines", skinId, category, lines });
    draw();
  }

  function insertToken(token: LineToken): void {
    const text = `{${token}}`;
    const start = newLine.selectionStart ?? newLine.value.length;
    const end = newLine.selectionEnd ?? start;
    const value = newLine.value.slice(0, start) + text + newLine.value.slice(end);
    if (value.length > CUSTOM_LINE_MAX_LENGTH) {
      showProblem(`No room for ${text}: lines are at most ${CUSTOM_LINE_MAX_LENGTH} characters.`);
      newLine.focus();
      return;
    }
    newLine.value = value;
    sample = null;
    newLine.focus();
    newLine.setSelectionRange(start + text.length, start + text.length);
    hideProblem();
    updateCount();
  }

  function draw(): void {
    const { skin, category } = picked();
    const locked = state?.customLinesError ?? null;

    unavailable.hidden = locked === null;
    unavailable.textContent =
      locked === null
        ? ""
        : `Your lines can't be changed right now: ${locked}. Fix the file, then choose Characters → Reload skins.`;
    const error = state?.error ?? null;
    failure.hidden = error === null;
    failure.textContent = error ?? "";

    if (previewed !== skin) {
      previewed = skin;
      preview.hidden = !skin;
      preview.replaceChildren(...(skin ? [portrait(skin, "talk")] : []));
    }

    // Your lines, each with a Delete button.
    const mine = skin ? userLines(skin.id, category) : [];
    replaceKeepingFocus(
      yours,
      mine.map((line, index) => {
        const item = document.createElement("li");
        item.className = "lineitem";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "ic";
        button.title = "Delete line";
        button.append(icon("trash"));
        button.setAttribute("aria-label", `Delete "${line}"`);
        button.disabled = locked !== null;
        button.addEventListener("click", () => remove(index));
        item.append(previewButton(line), button);
        return item;
      }),
      focusAfterDelete,
    );
    focusAfterDelete = null;
    lineCount.textContent = `${mine.length} of ${CUSTOM_LINES_PER_CATEGORY}`;

    // What it already says.
    const own = skin?.lines[category] ?? [];
    builtinTitle.textContent = `Built-in lines (${own.length})`;
    replaceKeepingFocus(
      builtin,
      own.map((line) => {
        const item = document.createElement("li");
        item.className = "lineitem";
        item.append(previewButton(line), icon("chat"));
        return item;
      }),
    );
    builtinEmpty.hidden = own.length > 0;

    // Adding: placeholders that can work for this character and situation.
    const editable = skin !== undefined && locked === null;
    newLine.disabled = !editable;
    const usable = tokensFor(category).filter(
      (token) => !((token === "prop" && skin?.character.prop === null) || (token === "kind" && skin?.character.kind === null)),
    );
    replaceKeepingFocus(
      tokens,
      usable.map((token) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "code";
        button.textContent = `{${token}}`;
        button.title = TOKEN_HELP[token];
        button.setAttribute("aria-label", `Insert {${token}}: ${TOKEN_HELP[token]}`);
        button.disabled = !editable;
        button.addEventListener("click", () => insertToken(token));
        return button;
      }),
    );
    updateCount();
  }

  /**
   * Replaces a list's contents. If one of its buttons had the focus (or
   * `focusIndex` asks for one), the button at that position gets it back, or
   * the text box when there are none left.
   */
  function replaceKeepingFocus(container: HTMLElement, children: HTMLElement[], focusIndex: number | null = null): void {
    const buttons = (): HTMLButtonElement[] =>
      [...container.querySelectorAll<HTMLButtonElement>(focusIndex === null ? "button" : "button.ic")];
    const had = buttons().findIndex((button) => button === document.activeElement);
    container.replaceChildren(...children);
    const index = focusIndex ?? (had >= 0 ? had : null);
    if (index === null) return;
    const next = buttons().filter((button) => !button.disabled);
    (next[Math.min(index, next.length - 1)] ?? newLine).focus();
  }

  function updateCount(): void {
    const length = newLine.value.length;
    count.textContent = `${length} / ${CUSTOM_LINE_MAX_LENGTH}`;
    count.classList.toggle("full", length >= CUSTOM_LINE_MAX_LENGTH);
    addButton.disabled = newLine.disabled || !newLine.value.trim();
    previewLine();
  }

  function showProblem(text: string): void {
    problem.textContent = text;
    problem.hidden = false;
  }

  function hideProblem(): void {
    problem.hidden = true;
    problem.textContent = "";
  }

  return {
    selectSkin(id) {
      skinSelect.value = id;
      changed();
      skinSelect.focus();
    },
    render(next, nextSkins) {
      if (skins !== nextSkins) sample = null;
      state = next;
      skins = nextSkins;
      fillSkins();
      draw();
    },
  };
}
