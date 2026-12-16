/**
 * The overlay API used by the engine and the app wiring (`main.ts`). See
 * `types.ts` for the interface and `docs/architecture.md` for the big picture.
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { backend } from "../ipc";
import { ClickThroughController } from "./clickThrough";
import type {
  HitTest,
  Overlay,
  Point,
  ScreenLayout,
  Size,
  TrayAction,
  Unsubscribe,
  WindowSnapshot,
} from "./types";

export * from "./types";

/** How often the hit test re-runs while the cursor stands still (ducks move too). */
const HIT_TEST_INTERVAL_MS = 100;

/**
 * Connects to the overlay window. The window stays hidden until `show()`, so
 * the first frame can be drawn before anything appears on screen.
 */
export async function createOverlay(): Promise<Overlay> {
  const appWindow = getCurrentWindow();
  const resizeListeners = new Set<(size: Size) => void>();
  const cursorListeners = new Set<(cursor: Point | null) => void>();
  const trayListeners = new Set<(action: TrayAction) => void>();
  const idleListeners = new Set<(seconds: number | null) => void>();
  const screenListeners = new Set<(layout: ScreenLayout) => void>();
  const windowListeners = new Set<(snapshot: WindowSnapshot) => void>();

  let size = readSize();
  // `source` is the backend's latest layout (null if it couldn't tell); what
  // the engine sees is `layout`, with our own `seq` (see `adoptLayout`).
  let source: ScreenLayout | null = await backend.overlayScreens().catch((err) => {
    console.error("[overlay] overlay_screens failed", err);
    return null;
  });
  let layoutSeq = 0;
  let warnedScale = false;
  let layout = adoptLayout(source, IDENTITY_REMAP);
  const windowsSupported = await backend.windowsSupported().catch(() => false);
  // The latest window snapshot as the backend sent it (its `layoutSeq` is the
  // backend's), and one that arrived before its layout did.
  let windowsRaw: WindowSnapshot | null = null;
  let windowsPending: WindowSnapshot | null = null;
  let windowsSeen: WindowSnapshot | null = null;
  let tracking = "";
  let cursor: Point | null = null;
  let hitTest: HitTest | null = null;
  let pointerHeld = false;
  let shown = false;
  let disposed = false;
  let hitTestTimer: number | undefined;

  // The backend makes the window click-through when it shows it.
  const clickThrough = new ClickThroughController(
    { apply: (ignore) => appWindow.setIgnoreCursorEvents(ignore) },
    true,
  );

  const unlistenTray = await backend.onTrayAction((action) => notify(trayListeners, action));
  const unlistenCursor = await backend.onCursor(setCursor);
  const unlistenIdle = await backend.onUserIdle((seconds) => {
    if (!disposed) notify(idleListeners, seconds);
  });
  const unlistenScreens = await backend.onScreens((next) => {
    if (disposed) return;
    source = next;
    deliverLayout(next.remap);
  });
  const unlistenWindows = windowsSupported
    ? await backend.onWindows((raw) => {
        acceptWindows(raw);
      })
    : () => {};

  /**
   * Hands a backend snapshot to the engine, stamped with our layout `seq`. One
   * measured against a layout we haven't received yet waits for it; older
   * ones are dropped.
   */
  function acceptWindows(raw: WindowSnapshot): WindowSnapshot | null {
    if (disposed) return null;
    if (source && raw.layoutSeq !== source.seq) {
      if (raw.layoutSeq > source.seq) windowsPending = raw;
      return null;
    }
    windowsPending = null;
    windowsRaw = raw;
    windowsSeen = { ...raw, layoutSeq: layout.seq };
    notify(windowListeners, windowsSeen);
    return windowsSeen;
  }

  const onResize = () => {
    const next = readSize();
    if (next.width === size.width && next.height === size.height) return;
    size = next;
    notify(resizeListeners, size);
    // Same displays, new DOM size (the backend's own update brings any remap).
    deliverLayout(IDENTITY_REMAP);
  };

  /**
   * The engine's view of a backend layout. With one display its work area is
   * the whole overlay: the floor is `size().height` (the
   * DOM's own numbers, not a recomputed fraction). `seq` counts every layout
   * delivered here, including re-deliveries after a DOM resize.
   */
  function adoptLayout(from: ScreenLayout | null, remap: ScreenLayout["remap"]): ScreenLayout {
    const dpr = window.devicePixelRatio || 1;
    const scale = from?.scale ?? dpr;
    if (from && !warnedScale && Math.abs(from.scale - dpr) > 0.01) {
      // Maybe Windows text scaling: the backend's CSS px would not match the page's.
      warnedScale = true;
      console.warn(`[overlay] devicePixelRatio ${dpr} differs from the window scale ${from.scale}`);
    }
    const whole = { x: 0, y: 0, width: size.width, height: size.height };
    if (!from || from.screens.length < 2) {
      const only = from?.screens[0];
      return {
        seq: layoutSeq,
        scale,
        size: { ...size },
        screens: [
          {
            id: only?.id ?? "primary",
            primary: true,
            scale: only?.scale ?? scale,
            bounds: only ? { ...only.bounds } : { ...whole },
            workArea: whole,
          },
        ],
        remap: { ...remap },
      };
    }
    return {
      seq: layoutSeq,
      scale,
      size: { ...size },
      screens: from.screens.map((s) => ({ ...s, bounds: { ...s.bounds }, workArea: { ...s.workArea } })),
      remap: { ...remap },
    };
  }

  function deliverLayout(remap: ScreenLayout["remap"]): void {
    layoutSeq += 1;
    layout = adoptLayout(source, remap);
    notify(screenListeners, layout);
    // Windows measured against this backend layout (re)apply to the new one.
    const raw = windowsPending ?? windowsRaw;
    if (raw && (!source || raw.layoutSeq === source.seq)) acceptWindows(raw);
  }

  // A drag must not lose the mouse when the cursor slips off the duck, so the
  // primary button pressed inside the overlay keeps it interactive until
  // released. (A right-click opens a menu instead, which can swallow the release.)
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    pointerHeld = true;
    evaluate();
  };
  const onPointerUp = () => {
    pointerHeld = false;
    evaluate();
  };
  const onPointerMove = (event: PointerEvent) => {
    if (pointerHeld && event.buttons === 0) onPointerUp();
  };

  window.addEventListener("resize", onResize);
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointerup", onPointerUp, true);
  window.addEventListener("pointercancel", onPointerUp, true);
  window.addEventListener("pointermove", onPointerMove, true);
  window.addEventListener("blur", onPointerUp);

  function evaluate(): void {
    if (!shown || disposed) return;
    let overTarget = false;
    if (cursor && hitTest) {
      try {
        overTarget = hitTest(cursor.x, cursor.y);
      } catch (err) {
        console.error("[overlay] hit test failed", err);
      }
    }
    clickThrough.update(pointerHeld || overTarget);
  }

  function setCursor(position: [number, number] | null): void {
    if (disposed) return;
    const next = position ? { x: position[0], y: position[1] } : null;
    if (next?.x !== cursor?.x || next?.y !== cursor?.y) {
      cursor = next;
      notify(cursorListeners, cursor);
    }
    evaluate();
  }

  return {
    size: () => size,
    onResize: (listener) => subscribe(resizeListeners, listener),
    screens: () => layout,
    onScreens: (listener) => subscribe(screenListeners, listener),
    windowsSupported: () => windowsSupported,
    windows: () => windowsSeen,
    onWindows: (listener) => subscribe(windowListeners, listener),
    async snapshotWindows() {
      if (!windowsSupported || disposed) return null;
      const raw = await backend.windowsSnapshot().catch((err) => {
        console.error("[overlay] windows_snapshot failed", err);
        return null;
      });
      // Null too if it belongs to a layout still on its way (onWindows brings it).
      return raw ? acceptWindows(raw) : null;
    },
    setWindowTracking(mode, ids) {
      if (!windowsSupported || disposed) return;
      const list = mode === "watch" && ids ? [...ids] : null;
      const key = `${mode}:${list?.join(",") ?? ""}`;
      if (key === tracking) return;
      tracking = key;
      backend.setWindowTracking(mode, list).catch((err) => console.error("[overlay] setWindowTracking failed", err));
    },
    cursor: () => cursor,
    onCursor: (listener) => subscribe(cursorListeners, listener),
    setCursorFocus(areas) {
      backend.setCursorFocus(areas).catch((err) => console.error("[overlay] setCursorFocus failed", err));
    },
    setHitTest(next) {
      hitTest = next;
      evaluate();
    },
    isInteractive: () => clickThrough.interactive,
    cpuUsage: () => backend.cpuUsage(),
    userIdle: () => backend.userIdle(),
    onUserIdle: (listener) => subscribe(idleListeners, listener),
    onTrayAction: (listener) => subscribe(trayListeners, listener),
    setTrayState: (state) => backend.setTrayState(state),
    async show() {
      if (shown || disposed) return;
      await backend.overlayReady();
      shown = true;
      onResize();
      setCursor(await backend.overlayCursor().catch(() => null));
      // Cursor events re-run the hit test; this catches ducks moving under a still cursor.
      hitTestTimer = window.setInterval(evaluate, HIT_TEST_INTERVAL_MS);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      window.clearInterval(hitTestTimer);
      clickThrough.stop();
      unlistenTray();
      unlistenCursor();
      unlistenIdle();
      unlistenScreens();
      unlistenWindows();
      if (windowsSupported && tracking && !tracking.startsWith("off:")) {
        backend.setWindowTracking("off", null).catch(() => {});
      }
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("blur", onPointerUp);
      resizeListeners.clear();
      cursorListeners.clear();
      trayListeners.clear();
      idleListeners.clear();
      screenListeners.clear();
      windowListeners.clear();
    },
  };
}

function readSize(): Size {
  return { width: window.innerWidth, height: window.innerHeight };
}

const IDENTITY_REMAP: ScreenLayout["remap"] = { k: 1, dx: 0, dy: 0 };

function subscribe<T>(set: Set<(value: T) => void>, listener: (value: T) => void): Unsubscribe {
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

function notify<T>(set: Set<(value: T) => void>, value: T): void {
  for (const listener of [...set]) {
    try {
      listener(value);
    } catch (err) {
      console.error("[overlay] listener failed", err);
    }
  }
}
