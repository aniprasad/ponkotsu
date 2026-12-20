import { DUCK_LIMITS, type DuckInfo } from "../engine/types";
import type { CharacterChange, SettingsChange, SettingsSkin, SettingsState } from "../ipc";
import { byId, icon } from "./dom";
import { portrait, setUpPreviews } from "./portrait";

/** The bundled characters in library order. A user's replacement has its own personality. */
const PROFILES = new Map([
  ["red-panda", "Lovably clumsy"],
  ["axolotl", "Gentle soul"],
  ["corgi-pup", "Parade leader"],
  ["fluff", "Sleepyhead"],
  ["cat", "A little aloof"],
  ["penguin", "Always chilly"],
  ["shy-hedgehog", "Quiet & shy"],
  ["pixel", "Quick thinker"],
  ["gel-blob", "Extra bouncy"],
  ["rubber-duck", "Chatterbox"],
  ["ice-pack", "Easily puzzled"],
  ["tree-frog", "Loves heights"],
  ["baby-elephant", "Big softie"],
  ["peacock", "The show-off"],
  ["night-owl", "Night thinker"],
  ["capybara", "Unbothered"],
  ["mallard", "Very serious"],
  ["bulbasaur", "Sun-loving napper"],
  ["charmander", "Fiery leader"],
  ["squirtle", "Ready to dive"],
  ["psyduck", "Lost in thought"],
]);
const ORDER = [...PROFILES.keys()];
type PickTarget = DuckInfo | "add" | "all";

function rank(skin: SettingsSkin): number {
  if (!skin.builtIn) return ORDER.length + 1;
  const index = skin.source === "bundled" ? ORDER.indexOf(skin.id) : -1;
  return index < 0 ? ORDER.length : index;
}

function profile({ id, source, personality: p }: SettingsSkin): string {
  const bundled = source === "bundled" && PROFILES.get(id);
  if (bundled) return bundled;
  const traits = [
    p.nightOwl && "Night owl",
    p.clumsiness > 0 && "Clumsy",
    p.leading > 1 && "Parade leader",
    p.comforting > 1 && "Caring",
    p.heights > 1 && "Loves heights",
    p.chattiness !== 1 && (p.chattiness > 1 ? "Chatty" : "Quiet"),
    p.sleepiness !== 1 && (p.sleepiness > 1 ? "Sleepy" : "Wide awake"),
    p.pace !== 1 && (p.pace > 1 ? "Speedy" : "Unhurried"),
    p.bounciness > 1 && "Bouncy",
    p.sensitivity > 1 && "Sensitive",
    p.sensitivity < 1 && "Unflappable",
    p.heights < 1 && "Grounded",
    p.leading < 1 && "Happy to follow",
    p.comforting < 1 && "Independent",
    p.bounciness < 1 && "Soft landings",
  ];
  return traits.find(Boolean) || "Easygoing";
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, css = "", text = "") {
  const node = document.createElement(tag);
  if (css) node.className = css;
  if (text) node.textContent = text;
  return node;
}

function button(css: string, label: string, click: () => void, glyph?: string): HTMLButtonElement {
  const node = element("button", css);
  node.type = "button";
  if (glyph) node.append(icon(glyph));
  if (label) node.append(label);
  node.addEventListener("click", click);
  return node;
}

export function setUpCharacters(
  send: (change: SettingsChange) => void,
  editDialogue: (skinId: string) => void,
  notify: (message: string) => void,
) {
  const page = byId("characters");
  const main = byId("main");
  const lineup = byId("lineup");
  const count = byId("character-count");
  const changeAll = byId<HTMLButtonElement>("change-all");
  const surprise = byId<HTMLButtonElement>("surprise-me");
  const failure = byId("character-error");
  const picker = byId<HTMLDialogElement>("character-picker");
  const search = byId<HTMLInputElement>("skin-search");
  const mode = byId("pick-mode");
  const filters = byId("skin-filters");
  const gallery = byId("skin-choices");
  const hint = element("span", "hint");
  let skins: readonly SettingsSkin[] = [];
  let ducks: readonly DuckInfo[] = [];
  let seats: HTMLButtonElement[] = [];
  let cards: ReturnType<typeof card>[] = [];
  let shown = "";
  let paused = false;
  let filter = "all";
  let picking: PickTarget | null = null;
  let pending: CharacterChange | null = null;
  const previews = setUpPreviews(page, () => !paused && !page.hidden && !picker.open);
  const full = () => ducks.length >= DUCK_LIMITS.max;
  const skinOf = (duck: DuckInfo) => skins.find((skin) => skin.id === duck.skinId);

  function nameOf(duck: DuckInfo): string {
    const matches = ducks.filter((other) => other.name === duck.name);
    return matches.length > 1 ? `${duck.name} ${matches.indexOf(duck) + 1}` : duck.name;
  }

  function request(change: CharacterChange): void {
    picker.close();
    previews.stop();
    pending = change;
    send(change);
  }

  function seat(duck: DuckInfo): HTMLButtonElement {
    const name = nameOf(duck);
    const node = button("seat", "", () => manage(duck));
    node.dataset.duckId = String(duck.id);
    node.title = `Change or remove ${name}`;
    node.setAttribute("aria-label", `Manage ${name}`);
    node.setAttribute("aria-haspopup", "dialog");
    const label = element("span", "name");
    label.append(element("span", "", name), icon("chevron"));
    node.append(element("span", "stand"), label);
    return node;
  }

  function invitation(): HTMLButtonElement {
    const node = button("seat empty", "", () => browse("add"));
    node.disabled = !skins.length;
    const stand = element("span", "stand");
    const invite = element("span", "invite");
    invite.append(icon("plus"));
    stand.append(invite);
    const label = element("span", "name");
    label.append(element("span", "", "Add friend"));
    node.append(stand, label);
    return node;
  }

  function drawScene(newLineup: boolean): void {
    ducks.forEach((duck, i) => {
      const skin = skinOf(duck);
      const canNap = i > 0 && skin?.personality.nightOwl && skin.states.sleep;
      const stand = seats[i].firstElementChild!;
      if (!newLineup) seats[i].classList.remove("is-new");
      if (newLineup || canNap) {
        stand.replaceChildren(previews.attach(seats[i], skin, !paused && canNap ? "sleep" : "idle"));
      }
      if (i === 0) {
        const fits = (line: string) => line.length <= 18 && !line.includes("{");
        const greeting = skin?.lines.greet?.find(fits) ?? skin?.lines.muse?.find(fits) ?? "...hi there.";
        if (newLineup) stand.prepend(element("span", "bubble"));
        stand.firstElementChild!.textContent = paused ? "taking five..." : greeting;
      } else if (!paused && canNap) {
        const doze = element("span", "doze", "z");
        doze.append(element("b", "", "z"));
        stand.prepend(doze);
      }
    });
  }

  function popup(title: string, sub: string, actions: HTMLButtonElement[], duck?: DuckInfo): void {
    previews.stop();
    const close = button("ic x", "", () => picker.close(), "close");
    close.setAttribute("aria-label", "Close");
    const header = element("div");
    const heading = element("h2", "", title);
    heading.id = "modal-title";
    if (duck) {
      header.style.textAlign = "center";
      heading.style.margin = "0";
      header.append(portrait(skinOf(duck)));
    }
    header.append(heading, element("p", "sub", sub));
    const choices = element("div", "choices");
    choices.append(...actions);
    picker.replaceChildren(close, header, choices);
    if (duck && ducks.length <= DUCK_LIMITS.min) {
      picker.append(element("p", "sub", "At least one character stays on your taskbar."));
    }
    picker.showModal();
  }

  function manage(duck: DuckInfo): void {
    const skin = skinOf(duck);
    const change = button("btn primary", "Change character", () => browse(duck), "swap");
    change.disabled = !skins.length;
    const edit = button("btn", "Edit dialogue", () => {
      picker.close();
      editDialogue(duck.skinId);
    }, "chat");
    edit.disabled = !skin;
    const add = button("btn", "Add another", () => request({ type: "add-duck", skinId: duck.skinId }), "plus");
    add.disabled = !skin || full();
    const remove = button("btn danger", "Send home", () => {
      request({ type: "remove-duck", duckId: duck.id });
    }, "close");
    remove.disabled = ducks.length <= DUCK_LIMITS.min;
    popup(nameOf(duck), skin ? profile(skin) : "Skin unavailable", [change, edit, add, remove], duck);
  }

  function choose(skin: SettingsSkin): void {
    if (picking === "all") {
      if (ducks.every((duck) => duck.skinId === skin.id)) return cancelPick();
      return request({ type: "set-all-skins", skinId: skin.id });
    }
    const current = ducks.find((duck) => duck.skinId === skin.id);
    if (!picking && current) return manage(current);
    if (picking && picking !== "add") {
      if (picking.skinId === skin.id) return cancelPick();
      return request({ type: "change-duck", duckId: picking.id, skinId: skin.id });
    }
    if (!full()) return request({ type: "add-duck", skinId: skin.id });
    const choices = ducks.map((duck) => {
      const swap = button("choice", "", () => request({ type: "change-duck", duckId: duck.id, skinId: skin.id }));
      swap.dataset.duckId = String(duck.id);
      swap.setAttribute("aria-label", `Replace ${nameOf(duck)} with ${skin.name}`);
      swap.append(portrait(skinOf(duck)), nameOf(duck), element("span", "spacer"), icon("swap"));
      return swap;
    });
    popup(`Make room for ${skin.name}`, "All five spots are taken. Who should go home?", choices);
  }

  function card(skin: SettingsSkin) {
    const tile = button("card tile", "", () => choose(skin));
    tile.dataset.skinId = skin.id;
    const badge = element("span", "badge");
    const description = profile(skin);
    tile.append(
      badge,
      previews.attach(tile, skin),
      element("strong", "", skin.name),
      element("small", "", description),
    );
    return { tile, badge, skin, description };
  }

  function buildLibrary(): void {
    const builtIn = skins.filter((skin) => skin.builtIn).length;
    function pill(key: string, label: string, total: number) {
      const node = button("pill", label, () => {
        filter = key;
        applyFilter();
      });
      node.dataset.filter = key;
      node.append(element("span", "", String(total)));
      return node;
    }
    filters.replaceChildren(
      pill("all", "All", skins.length),
      pill("bundled", "Built-in", builtIn),
      pill("mine", "Yours", skins.length - builtIn),
      element("span", "spacer"),
      hint,
    );
    cards = [...skins].sort((a, b) => rank(a) - rank(b)).map(card);
    applyFilter();
  }

  function applyFilter(): void {
    previews.stop();
    for (const pill of filters.querySelectorAll("button")) {
      pill.setAttribute("aria-pressed", String(filter === pill.dataset.filter));
    }
    const query = search.value.trim().toLowerCase();
    const matches = cards.filter(({ skin, description }) =>
      (filter === "all" || skin.builtIn === (filter === "bundled")) &&
      `${skin.name} ${description}`.toLowerCase().includes(query),
    );
    gallery.replaceChildren(...matches.map(({ tile }) => tile));
    if (matches.length) return;
    const empty = element("div", "none");
    empty.append(icon("searchIcon"), skins.length ? "No matching characters." : "No characters available.");
    if (skins.length) empty.append(button("btn", "Clear search", clearSearch));
    gallery.append(empty);
  }

  function clearSearch(): void {
    filter = "all";
    search.value = "";
    applyFilter();
    search.focus({ preventScroll: true });
  }

  function updateHint(): void {
    if (full()) hint.textContent = "Line-up full · choose one to swap";
    else hint.textContent = paused ? "Previews paused" : previews.reduced.matches ? "" : "Hover to preview";
  }

  function updateActions(): void {
    mode.replaceChildren();
    changeAll.setAttribute("aria-pressed", String(picking === "all"));
    hint.hidden = !!picking;
    if (picking) {
      const banner = element("div", "pick-mode");
      const text = picking === "all"
        ? "Choose one look for everyone on your taskbar"
        : picking === "add"
          ? "Choose a friend to join your taskbar"
          : `Choose a replacement for ${nameOf(picking)}`;
      banner.append(element("span", "", text), button("quiet", "Cancel", cancelPick));
      mode.append(banner);
      search.setAttribute("aria-describedby", mode.id);
    } else search.removeAttribute("aria-describedby");
    const swap = full() || (picking && picking !== "add");
    for (const { tile, skin, description, badge } of cards) {
      const active = !picking && ducks.find((duck) => duck.skinId === skin.id);
      const action = active ? "On your taskbar · manage" : picking === "all" ? "Change everyone to" : swap ? "Swap in" : "Add";
      tile.title = `${action} ${active ? nameOf(active) : skin.name}`;
      tile.setAttribute("aria-label", `${tile.title} · ${description}`);
      if (active || (full() && !picking)) tile.setAttribute("aria-haspopup", "dialog");
      else tile.removeAttribute("aria-haspopup");
      const checked = !!active || (picking === "all" && ducks.every((duck) => duck.skinId === skin.id));
      const glyph = checked ? "check" : swap ? "swap" : "plus";
      if (!badge.firstElementChild?.classList.contains(glyph)) {
        badge.classList.toggle("checked", checked);
        badge.replaceChildren(icon(glyph));
      }
    }
  }

  function browse(target: PickTarget): void {
    picker.close();
    picking = target;
    updateActions();
    clearSearch();
    if (main.clientHeight < 530) {
      const behavior = previews.reduced.matches ? "auto" : "smooth";
      search.closest(".library")?.scrollIntoView({ block: "start", behavior });
    } else main.scrollTop = 0;
  }

  function cancelPick(): void {
    if (!picking) return;
    const target = picking === "all" ? changeAll : picking === "add" ? seats[ducks.length] : seats[ducks.indexOf(picking)];
    picking = null;
    updateActions();
    if (!page.hidden) target?.focus();
  }

  // Don't announce an action until the overlay confirms it, and never on score or option updates.
  function result(next: readonly DuckInfo[]) {
    const action = pending;
    if (!action) return;
    if (action.type === "set-all-skins") {
      if (next.length && next.every((duck) => duck.skinId === action.skinId)) {
        return { index: 0, message: `Everyone is now ${next[0].name}` };
      }
    } else if (action.type === "add-duck") {
      const index = next.findIndex((duck) =>
        (action.skinId === null || duck.skinId === action.skinId) && !ducks.some((old) => old.id === duck.id),
      );
      if (index >= 0) return { index, message: `${next[index].name} joined your taskbar` };
    } else {
      const index = ducks.findIndex((duck) => duck.id === action.duckId);
      if (index < 0) return;
      const before = nameOf(ducks[index]);
      const after = next.find((duck) => duck.id === action.duckId);
      if (!after && action.type === "remove-duck") {
        return { index: Math.min(index, next.length - 1), message: `${before} went home` };
      }
      if (after && action.type === "change-duck" && after.skinId === action.skinId) {
        return { index: next.indexOf(after), message: `${after.name} took ${before}’s spot` };
      }
    }
  }

  function render(state: SettingsState, nextSkins: readonly SettingsSkin[]): void {
    const { characterError, ducks: next } = state;
    if (state.skinProblems) {
      const problems = state.skinProblems;
      byId("skipped-skins").hidden = !problems.length;
      byId("skipped-count").textContent = `${problems.length} ${problems.length === 1 ? "skin" : "skins"} skipped`;
      byId("skin-problems").replaceChildren(...problems.map((problem) => element("li", "", problem)));
    }
    if (failure.textContent !== (characterError ?? "")) {
      failure.hidden = !characterError;
      failure.textContent = characterError ?? "";
      if (characterError && pending && !page.hidden) failure.scrollIntoView({ block: "nearest" });
    }
    if (characterError) pending = null;
    const key = JSON.stringify(next);
    const changed = shown !== key || skins !== nextSkins;
    if (!changed && paused === state.paused) return;
    paused = state.paused;
    if (changed && picker.open) picker.close();
    previews.stop();
    if (changed) {
      const active = document.activeElement;
      const previous = seats.findIndex((node) => node === active);
      const outcome = result(next);
      picking = null;
      shown = key;
      ducks = next;
      if (skins !== nextSkins) {
        skins = nextSkins;
        buildLibrary();
      }
      count.textContent = `${ducks.length} of ${DUCK_LIMITS.max}`;
      changeAll.disabled = !ducks.length || !skins.length;
      surprise.disabled = full() || !skins.length;
      surprise.title = full()
        ? "All five places are taken"
        : skins.length ? "Someone new if possible" : "No skins available";
      seats = ducks.map(seat);
      if (!full()) seats.push(invitation());
      lineup.replaceChildren(...seats);
      updateActions();
      if (outcome && !page.hidden) {
        if (!paused && pending?.type !== "remove-duck") {
          if (pending?.type === "set-all-skins") seats.slice(0, ducks.length).forEach((node) => node.classList.add("is-new"));
          else seats[outcome.index].classList.add("is-new");
        }
        main.scrollTop = 0;
        seats[outcome.index]?.focus({ preventScroll: true });
        notify(outcome.message);
      } else if (previous >= 0 || (active === surprise && surprise.disabled)) {
        const same = seats.find((node) => node.dataset.duckId === active?.getAttribute("data-duck-id"));
        const index = previous < 0 ? ducks.length - 1 : Math.min(previous, ducks.length - 1);
        (same ?? seats[index])?.focus();
      }
      pending = null;
    }
    drawScene(changed);
    updateHint();
  }

  changeAll.addEventListener("click", () => picking === "all" ? cancelPick() : browse("all"));
  surprise.addEventListener("click", () => request({ type: "add-duck", skinId: null }));
  search.addEventListener("input", applyFilter);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && picking && !picker.open && !page.hidden && !event.isComposing) {
      event.preventDefault();
      cancelPick();
    }
  });
  picker.addEventListener("click", (event) => {
    if (event.target !== picker) return;
    const { left, right, top, bottom } = picker.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) picker.close();
  });
  previews.reduced.addEventListener("change", updateHint);
  new MutationObserver(() => {
    if (!page.hidden) return;
    previews.stop();
    cancelPick();
  }).observe(page, { attributes: true, attributeFilter: ["hidden"] });

  return { render };
}
