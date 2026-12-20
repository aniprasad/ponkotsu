/**
 * DOM for the characters: one element per character (sprite, pupils and
 * effects), its floor shadow, and its speech bubble. Views only draw what
 * `Duck.look()` describes, and only touch the DOM when a value actually
 * changed, so a character standing still costs nothing.
 */
import type { Point } from "../geometry";
import { frameAt, type ResolvedState, type Skin, type StateName } from "../skins";
import type { Metrics } from "./metrics";
import { TUNING as T } from "./tuning";
import { clamp } from "./util";

/** What a duck looks like right now. Produced by `Duck.look()`, drawn by `DuckView.render()`. */
export interface Look {
  /** Skin state to show (falls back to idle when the skin lacks it). */
  state: StateName;
  /** Seconds into that state, for multi-frame states. */
  time: number;
  /** Where `origin` is on screen (overlay CSS px). */
  x: number;
  y: number;
  /** The transform origin inside the canvas (CSS px): the feet, or the grab point while held. */
  origin: Point;
  rotate: number;
  scaleX: number;
  scaleY: number;
  /** Draw mirrored (side-facing skins walking the other way). */
  mirror: boolean;
  opacity: number;
  /** Pupil offset in image px, in screen directions (unmirrored). */
  lookX: number;
  lookY: number;
  /** Engine-drawn pupils shut (blinking or sleeping without the skin's own images). */
  eyesClosed: boolean;
  /** Shadow centre on the floor, and how high above the floor the duck is (px). */
  shadowX: number;
  lift: number;
  /** Seconds into the sweat / throbbing / "Zzz" loops, or null when not shown. */
  sweat: number | null;
  throb: number | null;
  zzz: number | null;
  held: boolean;
}

/** What a view needs to draw a character: its skin, geometry and surroundings. */
export interface Stage {
  readonly skin: Skin;
  readonly metrics: Metrics;
  floor(): number;
  width(): number;
  resolve(state: StateName): ResolvedState;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export class DuckView {
  readonly el = div("duck");
  readonly shadow = div("duck-shadow");
  /** The drawn canvas rectangle (unrotated), for hit tests and bubbles. */
  box: Box = { left: -1e4, top: -1e4, width: 0, height: 0 };
  private readonly body = div("duck-body");
  private readonly sprite = document.createElement("img");
  private readonly eyes = div("duck-eyes");
  private readonly fx = div("duck-fx");
  private readonly sweat = div("duck-sweat");
  private readonly drops = [div("duck-drop"), div("duck-drop")];
  private readonly throb = div("duck-throb");
  private readonly zzz = div("duck-zzz");
  private readonly zs: HTMLSpanElement[] = [];
  private metrics: Metrics | null = null;

  constructor(bodies: HTMLElement, shadows: HTMLElement) {
    this.sprite.className = "duck-sprite";
    this.sprite.alt = "";
    this.sprite.draggable = false;
    this.sweat.append(...this.drops);
    this.throb.append(div("duck-throb-line"), div("duck-throb-line"), div("duck-throb-line"));
    for (let i = 0; i < 3; i++) {
      const z = document.createElement("span");
      z.textContent = "z";
      this.zs.push(z);
      this.zzz.append(z);
    }
    this.fx.append(this.sweat, this.throb, this.zzz);
    this.body.append(this.sprite, this.eyes);
    this.el.append(this.body, this.fx);
    bodies.append(this.el);
    shadows.append(this.shadow);
  }

  /** Sizes everything for a (new) skin, or for its metrics once its images were measured. */
  applySkin(stage: Stage): void {
    const { metrics: m } = stage;
    this.metrics = m;
    toggle(this.el, "pixel-art", stage.skin.pixelArt);
    style(this.el, "width", `${m.width}px`);
    style(this.el, "height", `${m.height}px`);
    const r = m.headRadius;
    // Effects are placed with left/top: `transform` animates them (see renderSweat and friends).
    const at = (el: HTMLElement, x: number, y: number) => {
      style(el, "left", `${px(x)}px`);
      style(el, "top", `${px(y)}px`);
    };
    at(this.drops[0], m.head.x - r * 1.05, m.head.y - r * 0.5);
    at(this.drops[1], m.head.x + r * 0.95, m.head.y - r * 0.7);
    at(this.throb, m.head.x - r * 0.95, m.head.y - r * 1.0);
    at(this.zzz, m.head.x + r * 0.7, (m.tops.sleep ?? m.top) + r * 0.5);
    const shadowWidth = m.body * 0.85;
    style(this.shadow, "width", `${px(shadowWidth)}px`);
    style(this.shadow, "height", `${px(Math.max(4, shadowWidth * 0.16))}px`);
    while (this.eyes.firstChild) this.eyes.firstChild.remove();
  }

  render(look: Look, stage: Stage): void {
    const { skin, metrics: m } = stage;
    if (m !== this.metrics) this.applySkin(stage);

    const crisp = skin.pixelArt;
    let left = look.x - look.origin.x;
    let top = look.y - look.origin.y;
    // A mirrored sprite is flipped around the origin, so with an off-centre
    // anchor its canvas is drawn somewhere else than the element's box.
    let drawnLeft = look.mirror ? look.x + look.origin.x - m.width : left;
    if (crisp) {
      // Pixel art: the canvas as drawn (mirrored or not) starts on a whole screen pixel.
      const snapped = snap(drawnLeft);
      left += snapped - drawnLeft;
      drawnLeft = snapped;
      top = snap(top);
    }
    // Pixel art is placed exactly (px() rounds to a tenth).
    const at = crisp ? exact : px;
    this.box = { left: drawnLeft, top, width: m.width, height: m.height };
    style(this.el, "transform", `translate3d(${at(left)}px, ${at(top)}px, 0)`);
    style(this.el, "opacity", look.opacity >= 1 ? "" : look.opacity.toFixed(2));
    toggle(this.el, "held", look.held);

    style(this.body, "transform-origin", `${at(look.origin.x)}px ${at(look.origin.y)}px`);
    const flip = look.mirror ? -1 : 1;
    style(
      this.body,
      "transform",
      crisp
        ? `scaleX(${flip})`
        : `rotate(${look.rotate.toFixed(2)}deg) scale(${(look.scaleX * flip).toFixed(3)}, ${look.scaleY.toFixed(3)})`,
    );
    // Effects follow the (possibly mirrored) head, but aren't flipped themselves, so the "z"s stay readable.
    style(this.fx, "transform", `translateX(${px(headX(look, m) - m.head.x)}px)`);

    const state = stage.resolve(look.state);
    const src = frameAt(state, look.time * 1000);
    if (this.sprite.getAttribute("src") !== src) this.sprite.src = src;

    renderEyes(this.eyes, look, skin.eyes ? (state.eyes ?? []) : [], skin, m.scale);

    toggle(this.el, "sweating", look.sweat !== null);
    toggle(this.el, "throbbing", look.throb !== null);
    toggle(this.el, "sleeping", look.zzz !== null);
    // Effects grow and shrink with the character (the user's size setting); 1 at the skin's own size.
    const fx = m.scale / skin.scale;
    if (look.sweat !== null) this.renderSweat(look.sweat, fx);
    if (look.throb !== null) this.renderThrob(look.throb, fx);
    if (look.zzz !== null) this.renderZzz(look.zzz, fx);

    this.renderShadow(look, stage);
  }

  remove(): void {
    this.el.remove();
    this.shadow.remove();
  }

  /** Stacking among characters walking past each other: 0 as usual, else its level (higher in front). */
  setLayer(layer: number): void {
    style(this.el, "z-index", layer > 0 ? String(layer) : "");
  }

  // Effects are animated by the engine's own (slow) frames rather than CSS
  // animations, which would make the compositor redraw at full rate.

  /** Two sweat drops sliding down the head and fading, half a cycle apart. */
  private renderSweat(time: number, fx: number): void {
    this.drops.forEach((drop, i) => {
      const p = (time / 1.1 + i * 0.5) % 1;
      const appear = Math.min(1, p / 0.2);
      const slide = Math.max(0, (p - 0.2) / 0.8);
      const y = -2 + 2 * appear + 14 * slide * slide;
      const scale = 0.5 + 0.5 * appear - 0.15 * slide;
      style(drop, "transform", `translate(0px, ${px(y * fx)}px) rotate(45deg) scale(${(scale * fx).toFixed(2)})`);
      style(drop, "opacity", (appear * (1 - slide)).toFixed(2));
    });
  }

  /** Pain lines pulsing at the top of the head. */
  private renderThrob(time: number, fx: number): void {
    const k = 0.5 - 0.5 * Math.cos((time / 0.9) * 2 * Math.PI);
    style(this.throb, "transform", `scale(${((0.75 + 0.45 * k) * fx).toFixed(2)})`);
    style(this.throb, "opacity", (0.55 + 0.45 * k).toFixed(2));
  }

  /** Three "z"s drifting up and fading, each a third of a cycle apart. */
  private renderZzz(time: number, fx: number): void {
    this.zs.forEach((z, i) => {
      const p = (time / T.nap.zzzCycle + i / 3) % 1;
      const opacity = p < 0.15 ? p / 0.15 : p > 0.7 ? (1 - p) / 0.3 : 1;
      style(
        z,
        "transform",
        `translate(${px((p * 12 + i) * fx)}px, ${px(-p * 24 * fx)}px) scale(${((0.6 + 0.6 * p) * fx).toFixed(2)})`,
      );
      style(z, "opacity", opacity.toFixed(2));
    });
  }

  private renderShadow(look: Look, stage: Stage): void {
    const { skin, metrics: m } = stage;
    if (!skin.shadow) {
      style(this.shadow, "display", "none");
      return;
    }
    style(this.shadow, "display", "");
    const k = clamp(look.lift / 260, 0, 1);
    const width = m.body * 0.85;
    const height = Math.max(4, width * 0.16);
    const scale = 1 - 0.45 * k;
    style(
      this.shadow,
      "transform",
      `translate3d(${px(look.shadowX - width / 2)}px, ${px(stage.floor() - height)}px, 0) scale(${scale.toFixed(3)})`,
    );
    style(this.shadow, "opacity", ((1 - 0.7 * k) * look.opacity).toFixed(2));
  }
}

/** Also used by the shootout keeper: the skin may leave its pupils out of the image. */
export function renderEyes(
  eyes: HTMLElement,
  look: Pick<Look, "mirror" | "lookX" | "lookY" | "eyesClosed">,
  centres: Point[],
  skin: Skin,
  scale: number,
): void {
  while (eyes.childElementCount > centres.length) eyes.lastElementChild!.remove();
  while (eyes.childElementCount < centres.length) eyes.append(div("duck-pupil"));
  if (!skin.eyes || centres.length === 0) return;
  const r = skin.eyes.radius * scale;
  const dx = (look.mirror ? -look.lookX : look.lookX) * scale;
  const dy = look.lookY * scale;
  const squash = look.eyesClosed ? " scaleY(0.18)" : "";
  // Pixel art: pupils move in whole pixels too.
  const at = skin.pixelArt ? (v: number) => exact(snap(v)) : px;
  centres.forEach((centre, i) => {
    const pupil = eyes.children[i] as HTMLElement;
    style(pupil, "width", `${px(2 * r)}px`);
    style(pupil, "height", `${px(2 * r)}px`);
    style(pupil, "background", skin.eyes!.color);
    style(
      pupil,
      "transform",
      `translate(${at(centre.x * scale - r + dx)}px, ${at(centre.y * scale - r + dy)}px)${squash}`,
    );
  });
}

export type BubbleKind = "say" | "think" | "mark";

/**
 * Where the head is drawn, in canvas CSS px from the element's left edge:
 * `metrics.head`, mirrored around the transform origin when the sprite is.
 */
export function headX(look: Look, m: Metrics): number {
  return look.mirror ? 2 * look.origin.x - m.head.x : m.head.x;
}

/** One speech bubble (or floating "?"/"!" mark) per character, kept on screen. */
export class BubbleView {
  visible = false;
  kind: BubbleKind = "say";
  /** An unprompted line (counts against the shared budget). */
  ambient = false;
  /** When it was shown (engine time); older bubbles keep their place when they'd overlap. */
  shownAt = 0;
  /** Where it goes (overlay CSS px): set by `place`, adjusted by the world's layout, written by `commit`. */
  left = 0;
  top = 0;
  width = 0;
  height = 0;
  /** The x the tail points at. */
  headX = 0;
  /** The work area of the screen it's on (overlay CSS px): it stays inside. */
  minX = 0;
  maxX = 0;
  minY = 0;
  private readonly el = div("duck-bubble");
  private readonly box = div("duck-bubble-box");

  constructor(layer: HTMLElement) {
    this.el.append(this.box);
    layer.append(this.el);
  }

  show(text: string, kind: BubbleKind, t: number, ambient: boolean): void {
    this.kind = kind;
    this.ambient = ambient;
    this.shownAt = t;
    this.box.className = `duck-bubble-box ${kind}`;
    this.box.textContent = text;
    // Hidden for a moment (a style flush), so a replaced bubble pops in again,
    // then shown and measured.
    this.el.classList.remove("show");
    void this.el.offsetWidth;
    this.el.classList.add("show");
    this.width = this.box.offsetWidth;
    this.height = this.box.offsetHeight;
    this.visible = true;
  }

  hide(): void {
    if (!this.visible) return;
    this.el.classList.remove("show");
    this.visible = false;
  }

  /**
   * Works out where it wants to be: above a head centred at `headX`, over a
   * drawing whose top is at `topY`, inside the screen spanning `minX`-`maxX`
   * whose work area starts at `minY`.
   */
  place(headX: number, topY: number, headRadius: number, minX: number, maxX: number, minY: number): void {
    if (!this.visible) return;
    const margin = 4;
    this.headX = headX;
    this.minX = minX;
    this.maxX = maxX;
    this.minY = minY;
    let left: number;
    let top: number;
    if (this.kind === "mark") {
      left = headX + headRadius * 0.45;
      top = topY - this.height;
    } else {
      left = headX - this.width * 0.3;
      top = topY - this.height - 10;
    }
    this.left = clamp(left, minX + margin, Math.max(minX + margin, maxX - this.width - margin));
    this.top = top;
  }

  /** Writes the (laid out) position. */
  commit(): void {
    if (!this.visible) return;
    const top = Math.max(this.minY + 4, this.top);
    style(this.el, "transform", `translate3d(${px(this.left)}px, ${px(top)}px, 0)`);
    style(this.box, "--tail-x", `${px(clamp(this.headX + 4 - this.left, 12, Math.max(12, this.width - 12)))}px`);
  }

  remove(): void {
    this.el.remove();
  }
}

const written = new WeakMap<HTMLElement, Map<string, string>>();

/** Sets a style property only when it changes (DOM writes are the expensive part). */
export function style(el: HTMLElement, property: string, value: string): void {
  let values = written.get(el);
  if (!values) written.set(el, (values = new Map()));
  if (values.get(property) === value) return;
  values.set(property, value);
  el.style.setProperty(property, value);
}

function toggle(el: HTMLElement, className: string, on: boolean): void {
  if (el.classList.contains(className) !== on) el.classList.toggle(className, on);
}

function px(value: number): string {
  return (Math.round(value * 10) / 10).toString();
}

/** A CSS px value without the rounding to a tenth (for positions already put on whole pixels). */
function exact(value: number): string {
  return (Math.round(value * 1000) / 1000).toString();
}

/** The nearest whole screen (device) pixel, in CSS px. */
function snap(value: number): number {
  const ratio = typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.round(value * ratio) / ratio;
}

export function div(className: string): HTMLDivElement {
  const el = document.createElement("div");
  el.className = className;
  return el;
}
