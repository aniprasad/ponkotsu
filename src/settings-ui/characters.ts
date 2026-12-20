import { DUCK_LIMITS, type DuckInfo } from "../engine/types";
import type { SettingsChange, SettingsSkin, SettingsState } from "../ipc";
import { byId } from "./dom";

const BLURBS: Record<string, string> = {
  axolotl: "Calm and caring",
  "baby-elephant": "First to comfort a friend",
  capybara: "Sleepy and unflappable",
  cat: "Loves a nap up high",
  "corgi-pup": "Born to lead a parade",
  fluff: "Bouncy little sleepyhead",
  "gel-blob": "Gives very bouncy hugs",
  "ice-pack": "Curious with a tender head",
  mallard: "Quiet and easily rattled",
  "night-owl": "Chatty after dark",
  peacock: "A talkative show-off",
  penguin: "Warm heart, cold feet",
  pixel: "Quick feet, short naps",
  "red-panda": "A curious, clumsy climber",
  "rubber-duck": "All bounce and chatter",
  "shy-hedgehog": "Soft-spoken and sensitive",
  "tree-frog": "Leaps for high places",
};

/** A user's version of a bundled skin can have a completely different personality. */
function blurb({ id, source, personality: p }: SettingsSkin): string {
  if (source === "bundled" && BLURBS[id]) return BLURBS[id];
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
    p.heights < 1 && "Prefers the ground",
    p.leading < 1 && "Happy to follow",
    p.comforting < 1 && "Independent",
    p.bounciness < 1 && "Soft landings",
  ];
  return traits.filter(Boolean).slice(0, 2).join(" · ") || "A bit of everything";
}

/** Keep the initial if the idle image is missing or won't load. */
export function portrait(skin?: SettingsSkin): HTMLElement {
  const box = document.createElement("span");
  box.className = "portrait";
  box.setAttribute("aria-hidden", "true");
  box.textContent = Array.from(skin?.name ?? "")[0] ?? "?";
  if (!skin?.image) return box;

  const image = new Image();
  image.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const ctx = canvas.getContext("2d");
    const { naturalWidth: w, naturalHeight: h } = image;
    if (!ctx || !w || !h) return;

    // Fit the whole pose, then draw the missing pupils in the same image coordinates.
    const scale = canvas.width / Math.max(w, h);
    ctx.translate((canvas.width - w * scale) / 2, (canvas.height - h * scale) / 2);
    ctx.scale(scale, scale);
    ctx.imageSmoothingEnabled = !skin.pixelArt;
    if (skin.pixelArt) canvas.style.imageRendering = "pixelated";
    ctx.drawImage(image, 0, 0);
    if (skin.eyes) {
      ctx.fillStyle = skin.eyes.color;
      for (const [x, y] of skin.eyes.positions) {
        ctx.beginPath();
        ctx.arc(x, y, skin.eyes.radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    box.replaceChildren(canvas);
  };
  image.src = skin.image;
  return box;
}

function profile(container: HTMLElement, name: string, description: string, skin?: SettingsSkin): void {
  container.className = "character";
  const label = document.createElement("span");
  label.className = "character-name";
  label.textContent = label.title = name;
  const hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent = description;
  container.append(portrait(skin), label, hint);
}

export function setUpCharacters(send: (change: SettingsChange) => void) {
  const lineup = byId("lineup");
  const count = byId("character-count");
  const add = byId<HTMLButtonElement>("add-character");
  const failure = byId("character-error");
  const picker = byId<HTMLDialogElement>("character-picker");
  const title = byId("picker-title");
  const choices = byId("skin-choices");
  let skins: readonly SettingsSkin[] = [];
  let lineupShown = "";

  add.addEventListener("click", () => openPicker());
  byId("picker-cancel").addEventListener("click", () => picker.close());

  function openPicker(duck?: DuckInfo, name?: string): void {
    title.textContent = duck ? `Change ${name} to…` : "Add a character";
    const options = duck ? skins : [null, ...skins];
    const buttons = options.map((skin) => {
      const button = document.createElement("button");
      button.type = "button";
      const current = skin && duck?.skinId === skin.id;
      if (skin) {
        button.dataset.skinId = skin.id;
        if (current) button.setAttribute("aria-current", "true");
        const label = skin.source === "user" ? `${skin.name} (yours)` : skin.name;
        profile(button, current ? `✓ ${label}` : label, blurb(skin), skin);
      } else {
        button.id = "surprise-me";
        profile(button, "Surprise me", "Someone new if possible");
      }
      button.addEventListener("click", () => {
        picker.close();
        if (!duck) send({ type: "add-duck", skinId: skin?.id ?? null });
        else if (skin && !current) send({ type: "change-duck", duckId: duck.id, skinId: skin.id });
      });
      return button;
    });
    choices.replaceChildren(...buttons);
    picker.showModal();
    choices.scrollTop = 0;
  }

  function rowFor(duck: DuckInfo, ducks: readonly DuckInfo[]): HTMLLIElement {
    const matches = ducks.filter((other) => other.name === duck.name);
    const name = matches.length > 1 ? `${duck.name} ${matches.indexOf(duck) + 1}` : duck.name;
    const skin = skins.find((s) => s.id === duck.skinId);
    const row = document.createElement("li");
    row.dataset.duckId = String(duck.id);
    profile(row, name, skin ? blurb(skin) : "Skin unavailable", skin);

    const change = document.createElement("button");
    change.type = "button";
    change.textContent = "Change…";
    change.setAttribute("aria-label", `Change ${name}`);
    change.setAttribute("aria-haspopup", "dialog");
    change.disabled = skins.length === 0;
    change.addEventListener("click", () => openPicker(duck, name));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-character";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${name}`);
    remove.disabled = ducks.length <= DUCK_LIMITS.min;
    remove.addEventListener("click", () => send({ type: "remove-duck", duckId: duck.id }));
    row.append(change, remove);
    return row;
  }

  function render({ ducks, characterError }: SettingsState, nextSkins: readonly SettingsSkin[]): void {
    failure.hidden = characterError === null;
    failure.textContent = characterError ?? "";

    // Leave focus, portraits and an open picker alone during unrelated settings changes.
    const key = JSON.stringify(ducks);
    if (key === lineupShown && skins === nextSkins) return;
    lineupShown = key;
    skins = nextSkins;
    if (picker.open) picker.close();
    const active = document.activeElement;
    const previous = active?.closest<HTMLElement>("#lineup li");
    const index = previous ? [...lineup.children].indexOf(previous) : ducks.length - 1;
    count.textContent = `${ducks.length} of ${DUCK_LIMITS.max}`;
    add.disabled = ducks.length >= DUCK_LIMITS.max || skins.length === 0;
    const rows = ducks.map((duck) => rowFor(duck, ducks));
    lineup.replaceChildren(...rows);

    if (previous || (active === add && add.disabled)) {
      const same = rows.find((row) => row.dataset.duckId === previous?.dataset.duckId);
      const next = same ?? rows[Math.min(index, rows.length - 1)];
      const remove = active?.matches(".remove-character")
        ? next?.querySelector<HTMLButtonElement>(".remove-character:not(:disabled)")
        : null;
      (remove ?? next?.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus();
    }
  }

  return { render };
}
