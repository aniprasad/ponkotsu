/**
 * "Your lines": pick a character and a situation, see what it already says,
 * and add or delete lines of your own. Every change goes to the overlay page
 * (`src/main.ts`), which saves it, gives the characters their new lines and
 * sends the state back, which is drawn here.
 */
import type { SettingsChange, SettingsSkin, SettingsState } from "../ipc";
import {
  CUSTOM_LINE_MAX_LENGTH,
  CUSTOM_LINES_PER_CATEGORY,
  newLineProblem,
  tokensFor,
} from "../skins/customLines";
import { LINE_CATEGORIES, TARGET_CATEGORIES, type LineCategory, type LineToken } from "../skins/types";
import { CATEGORY_GROUPS, CATEGORY_LABELS, TOKEN_HELP } from "./labels";

/** The character picked first. */
const PREFERRED_SKIN = "ice-pack";

export interface LinesSection {
  /** Draws a new state; `skins` is the latest list of characters. */
  render(state: SettingsState, skins: readonly SettingsSkin[]): void;
}

export function setUpLines(send: (change: SettingsChange) => void): LinesSection {
  const skinSelect = byId<HTMLSelectElement>("lines-skin");
  const categorySelect = byId<HTMLSelectElement>("lines-category");
  const preview = byId<HTMLImageElement>("lines-preview");
  const unavailable = byId("lines-unavailable");
  const failure = byId("lines-error");
  const yours = byId<HTMLUListElement>("yours");
  const yoursEmpty = byId("yours-empty");
  const newLine = byId<HTMLInputElement>("new-line");
  const addButton = byId<HTMLButtonElement>("add-line");
  const tokens = byId("tokens");
  const count = byId("new-line-count");
  const problem = byId("new-line-problem");
  const help = byId("new-line-help");
  const builtin = byId<HTMLUListElement>("builtin");
  const builtinTitle = byId("builtin-title");
  const builtinEmpty = byId("builtin-empty");

  let state: SettingsState | null = null;
  let skins: readonly SettingsSkin[] = [];
  let skinsShown = "";
  /** After a delete, which line's Delete button gets the focus once the list is redrawn. */
  let focusAfterDelete: number | null = null;

  newLine.maxLength = CUSTOM_LINE_MAX_LENGTH;
  fillCategories();
  updateCount();

  skinSelect.addEventListener("change", () => {
    hideProblem();
    draw();
  });
  categorySelect.addEventListener("change", () => {
    hideProblem();
    draw();
  });
  newLine.addEventListener("input", () => {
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
  preview.addEventListener("error", () => {
    preview.hidden = true;
  });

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
    categorySelect.value = "muse";
  }

  function fillSkins(): void {
    const key = skins.map((skin) => `${skin.id}\u0000${skin.name}`).join("\u0001");
    if (key === skinsShown) return;
    skinsShown = key;
    const previous = skinSelect.value;
    skinSelect.replaceChildren(
      ...skins.map((skin) => new Option(skin.source === "user" ? `${skin.name} (yours)` : skin.name, skin.id)),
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
    updateCount();
    commit(skin.id, category, [...mine, text]);
    newLine.focus();
  }

  function remove(index: number): void {
    const { skin, category } = picked();
    if (!skin) return;
    const mine = userLines(skin.id, category);
    focusAfterDelete = index;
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
        : `Your lines can't be changed right now: ${locked}. Fix or delete that file, then choose ` +
          `Change everyone to > Reload skins in the tray menu.`;
    const error = state?.error ?? null;
    failure.hidden = error === null;
    failure.textContent = error ?? "";

    preview.hidden = !skin?.image;
    if (skin?.image && preview.getAttribute("src") !== skin.image) preview.src = skin.image;

    // Your lines, each with a Delete button.
    const mine = skin ? userLines(skin.id, category) : [];
    replaceKeepingFocus(
      yours,
      mine.map((line, index) => {
        const item = document.createElement("li");
        const text = document.createElement("span");
        text.className = "text";
        text.textContent = line;
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Delete";
        button.setAttribute("aria-label", `Delete "${line}"`);
        button.disabled = locked !== null;
        button.addEventListener("click", () => remove(index));
        item.append(text, button);
        return item;
      }),
      focusAfterDelete,
    );
    focusAfterDelete = null;
    yoursEmpty.hidden = mine.length > 0;

    // What it already says.
    const own = skin?.lines[category] ?? [];
    builtinTitle.textContent = own.length > 0 ? `Built in (${own.length})` : "Built in";
    builtin.replaceChildren(
      ...own.map((line) => {
        const item = document.createElement("li");
        item.textContent = line;
        return item;
      }),
    );
    builtinEmpty.hidden = own.length > 0;

    // Adding: placeholders that can work for this character and situation.
    const editable = skin !== undefined && locked === null;
    newLine.disabled = !editable;
    addButton.disabled = !editable;
    const usable = tokensFor(category).filter(
      (token) => !((token === "prop" && skin?.character.prop === null) || (token === "kind" && skin?.character.kind === null)),
    );
    replaceKeepingFocus(
      tokens,
      usable.map((token) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = `{${token}}`;
        button.title = TOKEN_HELP[token];
        button.setAttribute("aria-label", `Insert {${token}}: ${TOKEN_HELP[token]}`);
        button.disabled = !editable;
        button.addEventListener("click", () => insertToken(token));
        return button;
      }),
    );
    help.textContent = skin
      ? `Placeholders are filled in when it speaks: {name} becomes "${skin.name}".` +
        (TARGET_CATEGORIES.includes(category) ? " {other} is the character it's with." : "")
      : "";
  }

  /**
   * Replaces a list's contents. If one of its buttons had the focus (or
   * `focusIndex` asks for one), the button at that position gets it back, or
   * the text box when there are none left.
   */
  function replaceKeepingFocus(container: HTMLElement, children: HTMLElement[], focusIndex: number | null = null): void {
    const buttons = (): HTMLButtonElement[] => [...container.querySelectorAll("button")];
    const had = buttons().findIndex((button) => button === document.activeElement);
    container.replaceChildren(...children);
    const index = focusIndex ?? (had >= 0 ? had : null);
    if (index === null) return;
    const next = buttons().filter((button) => !button.disabled);
    (next[Math.min(index, next.length - 1)] ?? newLine).focus();
  }

  function updateCount(): void {
    const length = newLine.value.length;
    count.textContent = `${length}/${CUSTOM_LINE_MAX_LENGTH}`;
    count.classList.toggle("full", length >= CUSTOM_LINE_MAX_LENGTH);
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
    render(next, nextSkins) {
      state = next;
      skins = nextSkins;
      fillSkins();
      draw();
    },
  };
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} is missing from settings.html`);
  return element as T;
}
