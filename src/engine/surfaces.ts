/**
 * Where characters can be. Each screen's work area is space they live in, and
 * its bottom edge (the top of its taskbar) is that screen's floor. Parts of
 * the overlay no screen shows are dead zones: walls for walking, falling and
 * bubbles. The visible parts of windows' top edges are surfaces too (Windows
 * only). Everything is in overlay CSS px.
 *
 * With no screen list, or just one screen, the layout is the overlay itself,
 * read live from its size.
 */
import type { Rect } from "../geometry";
import type { ScreenInfo, ScreenLayout, WindowInfo, WindowSnapshot } from "../overlay";

export type { ScreenInfo, ScreenLayout, WindowInfo, WindowSnapshot };

/** The previous layout's CSS px → the new one's: p' = p·k + d (`ScreenLayout.remap`). */
export type Remap = ScreenLayout["remap"];

export const IDENTITY: Readonly<Remap> = Object.freeze({ k: 1, dx: 0, dy: 0 });

/**
 * A line characters stand and walk on: a screen's floor, or the visible part
 * of a window's top edge. Each character is on one surface at a time; walking,
 * spacing and group life happen within it.
 */
export interface Surface {
  /** Stable while the surface exists: `floor` (the only screen) or `floor:<screen>`, or `win:<window>:<part>`. */
  readonly key: string;
  readonly kind: "floor" | "window";
  /** The span it covers (overlay CSS px); `World.xRange` keeps each character's drawing inside it. */
  readonly x0: number;
  readonly x1: number;
  /** The feet line (overlay CSS px). */
  readonly y: number;
  /** A window top: which window (its id), and which end touches its caption buttons (-1 left, 1 right, 0 neither). */
  readonly window?: number;
  readonly caption?: -1 | 0 | 1;
}

/**
 * The parts of windows' top edges characters can stand on, from the windows
 * front to back (a pure function: real and fake windows go through it alike).
 * A part is the top edge of an eligible window that isn't maximized or
 * fullscreen, without its caption buttons, without whatever a window in front
 * covers (the edge itself, or the `room` px above it), only where a screen
 * shows the edge and the room above it, and at least `minWidth` px wide.
 */
export function windowParts(windows: readonly WindowInfo[], layout: Layout, room: number, minWidth: number): Surface[] {
  const parts: Surface[] = [];
  // Small popups (menus, tooltips) come and go: they neither hold nor cover anyone.
  const solid = windows.filter((w) => w && !w.transient);
  for (let i = 0; i < solid.length; i++) {
    const w = solid[i];
    if (!w.eligible || w.maximized || w.fullscreen || !rectOk(w.rect)) continue;
    const { x: left, y, width } = w.rect;
    const right = left + width;
    let spans: Span[] = [[left, right]];
    const zone = w.captionZone && Number.isFinite(w.captionZone.width) ? Math.max(0, w.captionZone.width) : 0;
    const captionLeft = w.captionZone?.side === "left";
    if (zone > 0) spans = captionLeft ? cut(spans, left, left + zone) : cut(spans, right - zone, right);
    const top = y - room;
    for (let j = 0; j < i; j++) {
      const front = solid[j].rect;
      if (!rectOk(front) || front.y >= y + 1 || front.y + front.height <= top) continue;
      spans = cut(spans, front.x, front.x + front.width);
    }
    // Only where a screen shows the edge and the room above it (never in a dead zone, never below a floor).
    const shown: Span[] = [];
    for (const area of layout.areas) {
      if (area.y0 > top || area.y1 - 1 < y) continue;
      for (const [a, b] of spans) {
        const x0 = Math.max(a, area.x0);
        const x1 = Math.min(b, area.x1);
        if (x1 > x0) shown.push([x0, x1]);
      }
    }
    let index = 0;
    for (const [x0, x1] of merge(shown)) {
      if (x1 - x0 < minWidth) continue;
      const caption: -1 | 0 | 1 =
        zone > 0 && !captionLeft && Math.abs(x1 - (right - zone)) < 0.5 ? 1 : zone > 0 && captionLeft && Math.abs(x0 - (left + zone)) < 0.5 ? -1 : 0;
      parts.push({ key: `win:${w.id}:${index++}`, kind: "window", x0, x1, y, window: w.id, caption });
    }
  }
  return parts;
}

type Span = [number, number];

/** `spans` without [a, b]. */
function cut(spans: Span[], a: number, b: number): Span[] {
  const out: Span[] = [];
  for (const [x0, x1] of spans) {
    if (b <= x0 || a >= x1) out.push([x0, x1]);
    else {
      if (a > x0) out.push([x0, a]);
      if (b < x1) out.push([b, x1]);
    }
  }
  return out;
}

/** Sorted, with overlapping or touching spans joined. */
function merge(spans: Span[]): Span[] {
  const sorted = [...spans].sort((p, q) => p[0] - q[0]);
  const out: Span[] = [];
  for (const [x0, x1] of sorted) {
    const last = out[out.length - 1];
    if (last && x0 <= last[1] + 0.5) last[1] = Math.max(last[1], x1);
    else out.push([x0, x1]);
  }
  return out;
}

/** One screen's share of the overlay: its work area (where characters can be) and its floor. */
export interface Area {
  /** The screen's id, or null for the overlay itself (no screen list). */
  readonly id: string | null;
  readonly primary: boolean;
  /** The work area. */
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  /** The whole screen (taskbar included). */
  readonly bx0: number;
  readonly by0: number;
  readonly bx1: number;
  readonly by1: number;
  readonly floor: Surface;
}

/** What's past the end of a floor: another screen's floor at the same height, or a drop to something lower. */
export interface Exit {
  kind: "across" | "hop";
  /** Which end: 1 = right, -1 = left. */
  side: 1 | -1;
  /** The end of the floor (x). */
  edge: number;
  /** Where it gets to (for "hop", where it would land if it went straight down). */
  to: Surface;
}

/** Areas closer than this (px) count as touching. */
const TOUCH = 0.5;

export class Layout {
  readonly primary: Area;

  private constructor(
    readonly areas: readonly Area[],
    /** False: the overlay itself (no screen list, or one screen). */
    readonly multi: boolean,
  ) {
    this.primary = areas.find((area) => area.primary) ?? areas[0];
  }

  /** The overlay itself as the only screen, read live (so resizes and `debug.setWidth` apply at once). */
  static single(width: () => number, height: () => number, id: string | null = null): Layout {
    const floor: Surface = {
      key: "floor",
      kind: "floor",
      x0: 0,
      get x1() {
        return width();
      },
      get y() {
        return height();
      },
    };
    const area: Area = {
      id,
      primary: true,
      x0: 0,
      y0: 0,
      get x1() {
        return width();
      },
      get y1() {
        return height();
      },
      bx0: 0,
      by0: 0,
      get bx1() {
        return width();
      },
      get by1() {
        return height();
      },
      floor,
    };
    return new Layout([area], false);
  }

  /**
   * The layout for a screen list. One usable screen keeps the overlay itself
   * (its own floor and origin, see `single`); screens whose work areas are
   * identical (mirrored) count once.
   */
  static fromScreens(screens: readonly ScreenInfo[], width: () => number, height: () => number): Layout {
    const usable = screens.filter((s) => s && rectOk(s.workArea) && rectOk(s.bounds));
    const unique: ScreenInfo[] = [];
    for (const screen of usable) {
      const twin = unique.find((u) => sameRect(u.workArea, screen.workArea));
      if (!twin) unique.push(screen);
      else if (screen.primary && !twin.primary) unique[unique.indexOf(twin)] = screen;
    }
    if (unique.length <= 1) return Layout.single(width, height, unique[0]?.id ?? null);
    const areas = unique.map((s): Area => {
      const { x, y, width: w, height: h } = s.workArea;
      return {
        id: s.id,
        primary: s.primary,
        x0: x,
        y0: y,
        x1: x + w,
        y1: y + h,
        bx0: s.bounds.x,
        by0: s.bounds.y,
        bx1: s.bounds.x + s.bounds.width,
        by1: s.bounds.y + s.bounds.height,
        floor: { key: `floor:${s.id}`, kind: "floor", x0: x, x1: x + w, y: y + h },
      };
    });
    if (!areas.some((area) => area.primary)) (areas[0] as { primary: boolean }).primary = true;
    return new Layout(areas, true);
  }

  floors(): Surface[] {
    return this.areas.map((area) => area.floor);
  }

  /** The area a floor belongs to. */
  areaOf(floor: Surface): Area | undefined {
    return this.areas.find((area) => area.floor === floor);
  }

  /** The area whose work area contains the point (edges included), or null (a dead zone). */
  areaAt(x: number, y: number): Area | null {
    for (const area of this.areas) {
      if (x >= area.x0 && x <= area.x1 && y >= area.y0 && y <= area.y1) return area;
    }
    return null;
  }

  /** The area containing the point, else the nearest one. */
  areaNear(x: number, y: number): Area {
    const inside = this.areaAt(x, y);
    if (inside || this.areas.length === 1) return inside ?? this.areas[0];
    let best = this.areas[0];
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const area of this.areas) {
      const dx = Math.max(area.x0 - x, 0, x - area.x1);
      const dy = Math.max(area.y0 - y, 0, y - area.y1);
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) [best, bestDistance] = [area, distance];
    }
    return best;
  }

  /** The screen under the point (taskbar included, like the cursor), else the nearest work area. */
  screenAt(x: number, y: number): Area {
    for (const area of this.areas) {
      if (x >= area.bx0 && x <= area.bx1 && y >= area.by0 && y <= area.by1) return area;
    }
    return this.areaNear(x, y);
  }

  /**
   * The stretch of shown space at height `y` around `x` (screens side by side
   * at that height join up), or null if the point is in a dead zone.
   */
  runAt(x: number, y: number): [number, number] | null {
    const start = this.areaAt(x, y);
    if (!start) return null;
    let left = start.x0;
    let right = start.x1;
    for (let grew = this.multi; grew; ) {
      grew = false;
      for (const area of this.areas) {
        if (area.y0 > y || area.y1 < y) continue;
        if (area.x0 <= right + TOUCH && area.x1 > right) [right, grew] = [area.x1, true];
        if (area.x1 >= left - TOUCH && area.x0 < left) [left, grew] = [area.x0, true];
      }
    }
    return [left, right];
  }

  /** The top of the shown space above (x, y) (screens stacked at that x join up). */
  topAt(x: number, y: number): number {
    const start = this.areaNear(x, y);
    let top = start.y0;
    for (let grew = this.multi; grew; ) {
      grew = false;
      for (const area of this.areas) {
        if (area.x0 > x || area.x1 < x) continue;
        if (area.y1 >= top - TOUCH && area.y0 < top) [top, grew] = [area.y0, true];
      }
    }
    return top;
  }

  /**
   * The first surface at or below the feet at (x, y): the one a falling
   * character lands on (floors, plus `extra` such as window parts), or null.
   * `accept` can turn some down (no room there for this character).
   */
  surfaceBelow(
    x: number,
    y: number,
    extra: readonly Surface[] = [],
    accept: ((surface: Surface) => boolean) | null = null,
  ): Surface | null {
    let best: Surface | null = null;
    for (const list of [this.areas, extra] as const) {
      for (const item of list) {
        const surface = "floor" in item ? item.floor : item;
        if (x < surface.x0 || x > surface.x1 || surface.y < y || (best && surface.y >= best.y)) continue;
        if (accept && !accept(surface)) continue;
        best = surface;
      }
    }
    return best;
  }

  /**
   * What's past an end of a floor, if anything: another screen's floor at
   * about the same height (`sameFloor` px) to walk across to, or a drop of at
   * most `maxDrop` px to hop down. Nothing if no screen shows the space beyond
   * the end or what's there is higher. Window tops never lead anywhere.
   */
  exitFrom(from: Surface, side: 1 | -1, extra: readonly Surface[], sameFloor: number, maxDrop: number): Exit | null {
    if (!this.multi || from.kind !== "floor") return null;
    const edge = side > 0 ? from.x1 : from.x0;
    const x = edge + side;
    const probe = from.y - sameFloor - 1;
    if (!this.areaAt(x, probe)) return null;
    const to = this.surfaceBelow(x, probe, extra, (s) => s !== from);
    if (!to) return null;
    if (to.kind === "floor" && Math.abs(to.y - from.y) <= sameFloor) return { kind: "across", side, edge, to };
    if (to.y > from.y + sameFloor && to.y - from.y <= maxDrop) return { kind: "hop", side, edge, to };
    return null;
  }
}

/**
 * The area in `next` that `old` became (the same screen), or null if that
 * screen is gone. Without ids (the overlay itself) it's the primary.
 */
export function matchArea(old: Area, next: Layout): Area | null {
  if (old.id === null) return next.primary;
  const same = next.areas.find((area) => area.id === old.id);
  if (same) return same;
  // No screen list any more: everything is on the overlay itself.
  if (!next.multi && next.primary.id === null) return next.primary;
  return null;
}

function rectOk(rect: Rect | undefined): boolean {
  return (
    !!rect &&
    [rect.x, rect.y, rect.width, rect.height].every((v) => typeof v === "number" && Number.isFinite(v)) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
