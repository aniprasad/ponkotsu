import type { SettingsSkin } from "../ipc";
import type { SkinState, StateName } from "../skins/types";

function load(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image.naturalWidth && image.naturalHeight ? image : null);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

function makePortrait(skin?: SettingsSkin, pose: StateName = "idle") {
  const pet = document.createElement("span");
  pet.className = "pet";
  pet.setAttribute("aria-hidden", "true");
  const initial = Array.from(skin?.name ?? "")[0] ?? "?";
  pet.textContent = initial;
  const canvas = document.createElement("canvas");
  if (skin?.pixelArt) {
    canvas.style.imageRendering = "pixelated";
    canvas.style.bottom = "0";
  }
  const resting = skin?.states[pose] ?? skin?.states.idle;
  const images = new Map<string, Promise<HTMLImageElement | null>>();
  let timer: number | undefined;
  let request = 0;

  async function draw(state: SkinState | undefined, walking = false, index = 0): Promise<void> {
    if (!skin || !state || (walking && !pet.isConnected)) return;
    window.clearTimeout(timer);
    const ticket = ++request;
    const src = state.frames[index];
    if (src && !images.has(src)) images.set(src, load(src));
    const image = await images.get(src);
    if (ticket !== request) return; // A pointer can leave before the image loads.
    pet.classList.toggle("is-playing", walking && !skin.pixelArt);
    if (!image) {
      if (state !== skin.states.idle) return draw(skin.states.idle);
      pet.textContent = initial;
      return;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { naturalWidth: w, naturalHeight: h } = image;
    const extent = Math.max(w, h);
    const size = skin.pixelArt ? Math.min(extent, 192) : 192;
    if (canvas.width !== size) canvas.width = canvas.height = size;
    ctx.resetTransform();
    ctx.clearRect(0, 0, size, size);
    // Fit the whole image, keeping pupil positions and radius in the pose's own coordinates.
    const scale = size / extent;
    ctx.setTransform(scale, 0, 0, scale, (size - w * scale) / 2, (size - h * scale) / 2);
    ctx.imageSmoothingEnabled = !skin.pixelArt;
    ctx.drawImage(image, 0, 0);
    if (skin.eyes && state.eyes) {
      ctx.fillStyle = skin.eyes.color;
      for (const { x, y } of state.eyes) {
        ctx.beginPath();
        ctx.arc(x, y, skin.eyes.radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (!canvas.parentNode) pet.replaceChildren(canvas);
    if (walking && state.frames.length > 1) {
      const next = (index + 1) % state.frames.length;
      const fps = Math.min(10, Math.max(0.25, state.fps));
      timer = window.setTimeout(() => void draw(state, true, next), 1000 / fps);
    }
  }

  void draw(resting);
  return { pet, play: (walking: boolean) => void draw(walking ? skin?.states.walk : resting, walking) };
}

export function portrait(skin?: SettingsSkin, pose?: StateName): HTMLElement {
  return makePortrait(skin, pose).pet;
}

/** Only one preview walks, and its frames are fetched only when first shown. */
export function setUpPreviews(page: HTMLElement, enabled: () => boolean) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const views = new WeakMap<HTMLButtonElement, ReturnType<typeof makePortrait>>();
  let active: ReturnType<typeof makePortrait> | undefined;

  function stop(): void {
    active?.play(false);
    active = undefined;
  }

  function preview(event: PointerEvent | FocusEvent): void {
    const button = event.target instanceof Element && event.target.closest("button");
    if (!button || (event.relatedTarget instanceof Node && button.contains(event.relatedTarget))) return;
    const view = views.get(button);
    if (!view) return;
    if (event.type === "pointerout" || event.type === "focusout") {
      if (active === view) stop();
    } else if (active !== view && enabled() && !document.hidden && !reduced.matches) {
      stop();
      active = view;
      view.play(true);
    }
  }

  page.addEventListener("pointerover", preview);
  page.addEventListener("pointerout", preview);
  page.addEventListener("focusin", preview);
  page.addEventListener("focusout", preview);
  document.addEventListener("visibilitychange", stop);
  window.addEventListener("blur", stop);
  reduced.addEventListener("change", stop);

  function attach(button: HTMLButtonElement, skin?: SettingsSkin, pose?: StateName): HTMLElement {
    const view = makePortrait(skin, pose);
    if (skin?.states.walk?.frames.length) views.set(button, view);
    return view.pet;
  }

  return { attach, stop, reduced };
}
