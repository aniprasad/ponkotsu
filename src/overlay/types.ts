import type { Point, Rect, Size } from "../geometry";
import type { TrayAction, TrayDuck, TrayState, TraySkin } from "../ipc";

export type { Point, Rect, Size, TrayAction, TrayDuck, TrayState, TraySkin };

/**
 * Answers "is this overlay point (CSS px) over something the user can grab?",
 * normally a duck. Called ~30 times a second, so keep it cheap.
 */
export type HitTest = (x: number, y: number) => boolean;

/** Removes the listener it was returned for. */
export type Unsubscribe = () => void;

/** One display, in overlay CSS px. */
export interface ScreenInfo {
  /** Stable while the display stays connected (Windows: `\\.\DISPLAY2`); may change after a replug. */
  id: string;
  /** New characters drop in on the primary screen. */
  primary: boolean;
  /** The display's own scale (1, 1.25, 1.5, 2...). Can differ from `ScreenLayout.scale`. */
  scale: number;
  /** Everything the display shows. */
  bounds: Rect;
  /**
   * The display minus taskbars or the Dock. Its bottom (`y + height`) is that
   * screen's floor (may be fractional). Anything outside every screen's work
   * area is a wall: nothing is drawn there.
   */
  workArea: Rect;
}

/** All displays, in overlay CSS px ((0, 0) is the overlay's top-left corner). */
export interface ScreenLayout {
  /** 0 for the first layout, +1 for each change. */
  seq: number;
  /** CSS px to physical px for the overlay window (its devicePixelRatio). */
  scale: number;
  /** The overlay's CSS size for this layout. */
  size: Size;
  /** Primary first, then left to right and top to bottom. Never empty. */
  screens: ScreenInfo[];
  /**
   * Maps positions from the previous layout to this one, so things stay where
   * they were on screen: `x' = x * k + dx`, `y' = y * k + dy`. Identity for the
   * first layout.
   */
  remap: { k: number; dx: number; dy: number };
}

/** A window's caption buttons: the last `width` CSS px of its top edge, from `side`. Never sit there. */
export interface CaptionZone {
  side: "left" | "right";
  width: number;
}

/** One top-level window on the desktop (Windows only): its position, size and a few flags, nothing else. */
export interface WindowInfo {
  /** Unique while the window exists (Windows may reuse it after the window closes). */
  id: number;
  /** The visible frame (no shadow), in overlay CSS px. May extend past the overlay. */
  rect: Rect;
  /** A normal app window. Characters may sit on it only if it's also not `maximized` or `fullscreen`. */
  eligible: boolean;
  maximized: boolean;
  /** Its frame covers its whole display. */
  fullscreen: boolean;
  /** The window the user is using (the foreground window, or the owner of a foreground dialog). */
  focused: boolean;
  /** Being moved or resized, or it moved in the last 300 ms. */
  moving: boolean;
  topmost: boolean;
  /** A menu, tooltip or other small caption-less popup: ignore it (it neither covers nor carries anyone). */
  transient: boolean;
  captionZone: CaptionZone;
}

/** The desktop's windows, front to back. */
export interface WindowSnapshot {
  /** +1 per snapshot. */
  seq: number;
  /** The `ScreenLayout.seq` whose coordinates these are. */
  layoutSeq: number;
  /** Front to back. */
  windows: WindowInfo[];
}

/**
 * Which window updates the engine needs:
 * - `"off"`: none. Costs nothing; `windows()` may be stale.
 * - `"watch"`: someone sits on the windows in `ids`. Updates when anything
 *   changes, smoothly (~60 a second) while a window moves.
 * - `"fast"`: someone is falling, thrown or held. Updates ~60 times a second
 *   while anything changes.
 */
export type WindowTracking = "off" | "watch" | "fast";

/**
 * The transparent window the ducks live in. On Windows it covers every
 * display's work area (their bounding box); elsewhere, and with one display,
 * the primary display's work area. `screens()` says where each display and
 * its floor (the top of its taskbar or the Dock) are. All coordinates are CSS
 * pixels relative to the overlay's top-left corner.
 *
 * The window ignores the mouse except while the cursor is over something the
 * hit test accepts, or while a mouse button pressed inside the overlay is
 * still held (so drags never get cut off).
 */
export interface Overlay {
  /** Current size in CSS px. With one display, the floor is at `y = height`. */
  size(): Size;
  /** Called after the overlay was resized (display or work area changed). */
  onResize(listener: (size: Size) => void): Unsubscribe;

  /** The displays, their work areas (floors) and scales. With one display: one screen covering the overlay. */
  screens(): ScreenLayout;
  /** Called after the displays changed (added, removed, moved, resized, rescaled; within ~2 s). */
  onScreens(listener: (layout: ScreenLayout) => void): Unsubscribe;

  /** Whether the desktop's windows can be seen here (Windows only). Elsewhere `windows()` is always null. */
  windowsSupported(): boolean;
  /** The latest window snapshot, or null. May be stale while tracking is "off". */
  windows(): WindowSnapshot | null;
  /** Called with each new snapshot (while tracking is on, and after `snapshotWindows`). */
  onWindows(listener: (snapshot: WindowSnapshot) => void): Unsubscribe;
  /** A fresh snapshot now (say, when a throw starts), or null where unsupported. */
  snapshotWindows(): Promise<WindowSnapshot | null>;
  /** Which window updates are needed (see `WindowTracking`). The latest call wins. */
  setWindowTracking(mode: WindowTracking, ids?: readonly number[]): void;

  /** Latest global cursor position (overlay CSS px; may be outside it), or null if unknown. */
  cursor(): Point | null;
  /**
   * Called whenever the cursor moves: ~30 times a second inside the cursor
   * focus areas, at most ~4 times a second outside them.
   */
  onCursor(listener: (cursor: Point | null) => void): Unsubscribe;
  /**
   * Where the engine needs smooth cursor updates (overlay CSS px; may extend
   * past the overlay, e.g. over the taskbar), typically one rect around each
   * duck. Must cover every duck, since hit testing uses these updates. Each
   * update costs a little CPU, so keep the areas tight and refresh them as
   * ducks move (a generous margin means a few times a second is plenty).
   * Null (the default) means everywhere.
   */
  setCursorFocus(areas: Rect[] | null): void;

  /** Decides where the overlay accepts the mouse. Pass null to make it fully click-through. */
  setHitTest(hitTest: HitTest | null): void;
  /** Whether the window currently receives mouse events. */
  isInteractive(): boolean;

  /** Overall CPU usage, 0-100 (sampled about once a second by the backend). */
  cpuUsage(): Promise<number>;

  /**
   * Seconds since the user's last keyboard or mouse input anywhere (the OS
   * idle time; never which keys), or null where the OS can't tell (Linux).
   */
  userIdle(): Promise<number | null>;
  /** Called with the OS idle time about every 2 s (Windows and macOS only; see `userIdle`). */
  onUserIdle(listener: (seconds: number | null) => void): Unsubscribe;

  /** Tray menu clicks. */
  onTrayAction(listener: (action: TrayAction) => void): Unsubscribe;
  /** Reports app state so the tray menu matches it. Call after every change. */
  setTrayState(state: TrayState): Promise<void>;

  /** Shows the window and starts click-through handling. Call once, after the first render. */
  show(): Promise<void>;
  /** Stops polling and removes listeners (the window itself stays). */
  dispose(): void;
}
