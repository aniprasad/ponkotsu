/**
 * On-screen geometry derived from a skin. Skins describe their canvas,
 * anchor and eyes, and may say where they're held (`grab`). The rest is
 * estimated from those (the head, and the grab point when the skin doesn't
 * set one) or, once `measureArt` has looked at the images' pixels, taken from
 * where the drawing actually is (its width, for spacing ducks apart, and the
 * top of each pose, for placing bubbles).
 */
import type { Point, Size } from "../geometry";
import type { Skin, SkinState, StateName } from "../skins";

export interface Metrics {
  /** CSS px per image px. */
  scale: number;
  /** Canvas size on screen (CSS px). */
  width: number;
  height: number;
  /** The feet point, inside the canvas (CSS px). */
  anchor: Point;
  /** Where a picked-up duck hangs from, inside the canvas (CSS px): the skin's `grab`, or an estimate. */
  grab: Point;
  /** Between the eyes, inside the canvas (CSS px). */
  head: Point;
  /** Rough head radius (CSS px), for placing sweat drops and the like. */
  headRadius: number;
  /** Where the idle drawing starts at the top (CSS px from the canvas top). */
  top: number;
  /** The same for each state the skin has, when measured. */
  tops: Partial<Record<StateName, number>>;
  /** Width of the drawn character (CSS px), for spacing ducks apart. */
  body: number;
  /** Distance from the grab point to the centre of mass (CSS px), for the pendulum swing. */
  swing: number;
}

/** Where a skin's images are opaque, in image px inside the canvas. */
export interface ArtInfo {
  /** Left and right edges and top of the idle drawing. */
  left: number;
  right: number;
  top: number;
  /** Top of each state's first frame. */
  tops: Partial<Record<StateName, number>>;
}

/** Geometry of `skin` drawn at `scale` CSS px per image px (its own `skin.scale` unless resized). */
export function measure(skin: Skin, art: ArtInfo | null = null, scale = skin.scale): Metrics {
  const width = skin.canvas.width * scale;
  const height = skin.canvas.height * scale;
  const anchor = { x: skin.anchor.x * scale, y: skin.anchor.y * scale };

  const eyes = skin.states.idle.eyes;
  const head =
    eyes && eyes.length > 0
      ? {
          x: (eyes.reduce((sum, p) => sum + p.x, 0) / eyes.length) * scale,
          y: (eyes.reduce((sum, p) => sum + p.y, 0) / eyes.length) * scale,
        }
      : { x: anchor.x, y: height * 0.42 };

  // The skin's own grab point (the loader only keeps one inside the canvas), else near the top of the head, above the feet.
  const grab = skin.grab
    ? { x: skin.grab.x * scale, y: skin.grab.y * scale }
    : { x: anchor.x, y: Math.max(2, Math.min(height * 0.17, head.y * 0.5)) };
  const centre = head.y + (anchor.y - head.y) * 0.55;
  return {
    scale,
    width,
    height,
    anchor,
    grab,
    head,
    headRadius: width * 0.28,
    top: art ? art.top * scale : Math.max(0, head.y - height * 0.36),
    tops: art ? scaleTops(art.tops, scale) : {},
    body: art ? (art.right - art.left) * scale : width * 0.7,
    swing: Math.max(12, centre - grab.y),
  };
}

function scaleTops(tops: Partial<Record<StateName, number>>, scale: number): Partial<Record<StateName, number>> {
  const out: Partial<Record<StateName, number>> = {};
  for (const [name, top] of Object.entries(tops) as [StateName, number][]) out[name] = top * scale;
  return out;
}

const measured = new WeakMap<Skin, Promise<ArtInfo | null>>();

/**
 * Looks at the pixels of each state's first frame (once per loaded skin).
 * Best effort: resolves to null if the images can't be read, and the
 * estimates in `measure` are used instead.
 */
export function measureArt(skin: Skin): Promise<ArtInfo | null> {
  let art = measured.get(skin);
  if (!art) {
    art = scanArt(skin).catch((err) => {
      console.warn(`[engine] could not measure the "${skin.id}" images; using estimates`, err);
      return null;
    });
    measured.set(skin, art);
  }
  return art;
}

async function scanArt(skin: Skin): Promise<ArtInfo | null> {
  const states = Object.entries(skin.states) as [StateName, SkinState][];
  const bounds = await Promise.all(states.map(([, state]) => opaqueBounds(state.frames[0], skin.canvas)));
  const tops: Partial<Record<StateName, number>> = {};
  states.forEach(([name], i) => {
    const box = bounds[i];
    if (box) tops[name] = box.top;
  });
  const idle = bounds[states.findIndex(([name]) => name === "idle")];
  if (!idle) return null;
  return { left: idle.left, right: idle.right, top: idle.top, tops };
}

/** Scan resolution limit (px on the longest side); plenty for spacing and bubbles. */
const SCAN_SIZE = 256;
/** Pixels at least this opaque (0-255) count as drawing. */
const SCAN_ALPHA = 24;

/** The opaque bounding box of an image, in the skin's image px, or null if it's empty. */
async function opaqueBounds(url: string, canvas: Size) {
  const image = new Image();
  // The asset protocol sends CORS headers, so the pixels stay readable.
  image.crossOrigin = "anonymous";
  image.src = url;
  await image.decode();
  const k = Math.min(1, SCAN_SIZE / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * k));
  const h = Math.max(1, Math.round(canvas.height * k));
  const scratch = document.createElement("canvas");
  scratch.width = w;
  scratch.height = h;
  const context = scratch.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, 0, 0, w, h);
  const pixels = context.getImageData(0, 0, w, h).data;
  let left = w;
  let right = -1;
  let top = h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (pixels[(y * w + x) * 4 + 3] <= SCAN_ALPHA) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
    }
  }
  if (right < 0) return null;
  return { left: left / k, right: (right + 1) / k, top: top / k };
}
