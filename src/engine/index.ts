/**
 * The engine: behaviour, physics and drawing for up to `limits.max`
 * characters, each wearing its own skin, behind the `Engine` interface in
 * `types.ts`.
 *
 * - `duck.ts`: one character's state machine, physics, mood and look.
 * - `social.ts`: group life (greetings, comfort, yawns, startles, bumps,
 *   bonks, cheers, 3-way chats, parades, musings).
 * - `chat.ts`, `parade.ts`: conversations and follow-the-leader.
 * - `toss.ts`, `crownTag.ts`, `penalty.ts`: the optional taskbar games.
 * - `voice.ts`: picking lines and chats, filling in placeholders.
 * - `world.ts`: shared state, per-skin caches, cooldowns, scheduler, bubble layout.
 * - `view.ts`: DOM drawing (sprite, pupils, effects, shadow, bubbles).
 * - `loop.ts`: the frame scheduler (rAF only while something moves).
 * - `metrics.ts`: geometry measured from each skin's images.
 * - `tuning.ts` and `phrases.ts`: every knob and every default line.
 *
 * In dev builds, `window.ponkotsu.engine.debug` exposes triggers for every
 * behaviour (see `Debug` below).
 */
import "./engine.css";
import type { Point, Rect } from "../geometry";
import type { Skin } from "../skins";
import { CrownTag } from "./crownTag";
import { Duck, type Motion } from "./duck";
import { Loop, type Tick } from "./loop";
import { mergeOptions } from "./options";
import { PenaltyShootout } from "./penalty";
import { IDENTITY, type ScreenInfo, type ScreenLayout, type WindowInfo, type WindowSnapshot } from "./surfaces";
import { TaskbarToss } from "./toss";
import { TUNING as T } from "./tuning";
import type { DuckId, DuckInfo, Engine, EngineContext, EngineOptions, GameId, GameState } from "./types";
import { chance, clamp, rand } from "./util";
import { div } from "./view";
import { World } from "./world";

export * from "./types";

/** The primary button held on a character: a poke until it moves far enough to be a pick-up. */
interface Press {
  duck: Duck;
  pointerId: number;
  x: number;
  y: number;
  picked: boolean;
}

/** `onChange` waits for this long a quiet moment after a change, but never longer than the max. */
const NOTIFY_QUIET_MS = 80;
const NOTIFY_MAX_MS = 400;
const GAMES = { toss: TaskbarToss, crownTag: CrownTag, penalty: PenaltyShootout };

export function startEngine(ctx: EngineContext): Engine {
  const { overlay, root, limits } = ctx;
  const layer = div("duck-layer");
  const shadows = div("duck-shadows");
  const bodies = div("duck-bodies");
  const bubbles = div("duck-bubbles");
  layer.append(shadows, bodies, bubbles);
  root.append(layer);

  const world = new World(overlay, { shadows, bodies, bubbles });
  world.options = mergeOptions(world.options, ctx.options);
  // Several screens (when the overlay can tell): read before anyone drops in, so newcomers land on the primary.
  // (Checked at run time too: test doubles of the overlay may leave these members out.)
  const desktop: Partial<typeof overlay> = overlay;
  let realLayout: ScreenLayout | null = typeof desktop.screens === "function" ? desktop.screens() : null;
  let fakeLayout: ScreenLayout | null = null;
  let appliedSeq = realLayout ? realLayout.seq : -1;
  if (realLayout) world.setScreens(realLayout, world.now);
  // Windows to sit on (Windows only): followed only as closely as needed (see `updateTracking`).
  const windowsOk = typeof desktop.windowsSupported === "function" && desktop.windowsSupported();
  let realWindows: WindowSnapshot | null = windowsOk ? (desktop.windows?.() ?? null) : null;
  let fakeWindows: WindowInfo[] | null = null;
  let tracking = "off";
  let snapshotAsk = 0;
  let climbTask = false;
  if (realWindows && realWindows.layoutSeq === realLayout?.seq) world.setWindows(realWindows.windows, world.now);
  const loop = new Loop(tick);
  applyFrameRate();
  const listeners = new Set<(ducks: DuckInfo[]) => void>();
  let paused = false;
  let destroyed = false;
  let starting = true;
  let notifyTimer: number | undefined;
  let burstStart = 0;
  let press: Press | null = null;
  let focusSent: Rect[] | null = null;
  let focusAt = Number.NEGATIVE_INFINITY;

  function everyDuck(): Duck[] {
    return [...world.ducks, ...world.leaving];
  }

  /** Brings the engine clock up to date (before reacting to input or API calls). */
  function sync(): number {
    loop.sync();
    world.now = loop.now();
    return world.now;
  }

  function tick(t: number, dt: number): Tick {
    world.now = t;
    world.updateCpu(dt);
    world.presence.tick(t);
    let wakeAt = Math.min(t + T.loop.maxSleepMs / 1000, world.runTasks(t));
    for (const chat of [...world.chats]) wakeAt = Math.min(wakeAt, chat.update(t));
    if (world.parade) wakeAt = Math.min(wakeAt, world.parade.update(t));
    let motion: Motion = 0;
    for (const duck of everyDuck()) {
      motion = Math.max(motion, duck.update(t, dt)) as Motion;
      wakeAt = Math.min(wakeAt, duck.nextWake());
    }
    if (world.toss?.update(t) || world.penalty?.update(t, dt)) motion = 2;
    world.updatePasses();
    for (let i = world.leaving.length - 1; i >= 0; i--) {
      if (!world.leaving[i].gone) continue;
      world.leaving[i].remove();
      world.leaving.splice(i, 1);
    }
    if (world.crownTag) wakeAt = Math.min(wakeAt, world.crownTag.update(t));
    world.renderAll(t);
    updateFocus(t, false);
    updateTracking();
    return { motion, wakeAt };
  }

  /**
   * Tells the overlay how closely to follow windows: every
   * change while someone is carried, falling or about to hop off ("fast"),
   * the windows people sit on ("watch"), else not at all ("off"). Sent only
   * when it changes. Going "fast", the engine asks for a fresh list and lets
   * no window top catch anyone until it's there.
   */
  function updateTracking(): void {
    if (!windowsOk || typeof desktop.setWindowTracking !== "function" || fakeWindows || destroyed) return;
    let fast = false;
    const ids: number[] = [];
    for (const duck of world.ducks) {
      if (world.toss?.arenaFor(duck)) continue;
      if (duck.activity === "held" || (duck.activity === "fall" && !duck.isEntering()) || duck.isHopping()) {
        fast = true;
        break;
      }
      const id = duck.surface.window;
      if (id !== undefined && duck.isGrounded() && !ids.includes(id)) ids.push(id);
    }
    const mode = fast ? "fast" : ids.length > 0 ? "watch" : "off";
    const key = mode === "watch" ? `watch:${ids.sort((a, b) => a - b).join(",")}` : mode;
    if (key === tracking) return;
    const wasFast = tracking === "fast";
    tracking = key;
    desktop.setWindowTracking(mode, mode === "watch" ? ids : undefined);
    if (mode === "fast" && !wasFast && typeof desktop.snapshotWindows === "function") {
      const ask = ++snapshotAsk;
      // Unless the list is only just in (a climb fetched it a moment ago), no window top catches anyone until it's fresh.
      if (world.now - world.windowsAt > 1) world.partsFresh = false;
      desktop
        .snapshotWindows()
        .then((snapshot) => {
          // Null (its layout is still on its way) or from an older layout: the fresh one comes through `onWindows`,
          // and until then no window top catches anyone (falling to a floor is always safe).
          if (ask === snapshotAsk) applyWindows(snapshot);
        })
        .catch(() => {
          if (ask === snapshotAsk) world.partsFresh = true;
        });
    }
  }

  /**
   * New window facts: riders ride along (a frame only if someone moved or
   * fell). A snapshot from an older screen layout is dropped: a fresh one follows.
   */
  function applyWindows(snapshot: WindowSnapshot | null): void {
    if (destroyed || !snapshot || (realLayout && snapshot.layoutSeq !== realLayout.seq)) return;
    realWindows = snapshot;
    if (fakeWindows) return;
    if (world.setWindows(snapshot.windows, sync())) refresh();
  }

  /** A new screen layout (the newest wins, by `seq`): everyone moves along with the overlay and their screen. */
  function applyLayout(layout: ScreenLayout): void {
    if (destroyed || layout.seq <= appliedSeq) return;
    appliedSeq = layout.seq;
    realLayout = layout;
    if (fakeLayout) return;
    world.setScreens(layout, sync());
    refitGame();
    refresh();
  }

  function refitGame(): void {
    const game = world.toss ?? world.penalty;
    if (!game) return;
    endPress(true);
    game.reset();
  }

  /**
   * Climbing onto windows by themselves (`climbWindows`): every 30-60 s,
   * now and then (at most once per 10+ minutes across everyone, never while
   * someone's up on a window), a free character on a floor hops up onto a
   * window top within reach. A fresh window list is asked for only then, so
   * tracking stays off the rest of the time. Nothing runs while it's off.
   */
  function scheduleClimb(): void {
    if (climbTask || destroyed || !world.options.climbWindows) return;
    climbTask = true;
    world.later(rand(T.climb.every), () => {
      climbTask = false;
      if (destroyed || !world.options.climbWindows) return;
      tryClimb(null);
      scheduleClimb();
    });
  }

  /** Tries a climb now (`force`: that character, whatever the timing). Returns false if nobody went for it. */
  function tryClimb(force: Duck | null): boolean {
    if (paused || destroyed) return false;
    if (!force) {
      if (!world.ready("climb") || world.ducks.some((d) => d.surface.kind === "window")) return false;
      // Nobody free on a floor: 0. Else the chance follows how fond of heights they are (exactly as usual at 1).
      const lean = world.social.climbLean();
      if (lean === 0 || !chance(T.climb.chance * lean)) return false;
    }
    const go = () => {
      const plan = world.social.planClimb(force);
      if (!plan) return;
      if (!force) world.coolDown("climb", rand(T.climb.cooldown));
      plan.duck.climb(plan.part, plan.x, sync());
      loop.kick();
    };
    if (windowsOk && !fakeWindows && typeof desktop.snapshotWindows === "function") {
      // Fresh facts first (the window in use, the moving ones); none (its layout is on its way): not this time.
      desktop
        .snapshotWindows()
        .then((snapshot) => {
          applyWindows(snapshot);
          if (snapshot && realWindows === snapshot && !destroyed) go();
        })
        .catch(() => {});
    } else {
      go();
    }
    return true;
  }

  /**
   * Smooth cursor updates are only needed near the characters (a held one gets
   * DOM pointer events instead), so focus on a margin around each one. The
   * margin is generous, so the areas only need refreshing when one moved a bit.
   */
  function updateFocus(t: number, force: boolean): void {
    if (paused || destroyed) return;
    if (!force && focusSent && t - focusAt < T.loop.focusEvery) return;
    const margin = T.loop.focusMargin;
    const rects = world.ducks.map(({ view: { box } }) => ({
      x: box.left - margin,
      y: box.top - margin,
      width: box.width + 2 * margin,
      height: box.height + 2 * margin,
    }));
    if (!force && focusSent && sameRects(focusSent, rects, T.loop.focusSlack)) return;
    focusSent = rects;
    focusAt = t;
    overlay.setCursorFocus(rects);
  }

  /** Something changed outside the loop: redraw now (even when paused) and let the loop pick it up. */
  function refresh(): void {
    // Sizes or who's out may have changed what fits on the window tops: anyone up there checks its spot.
    world.restand(loop.now());
    world.crownTag?.update(loop.now());
    world.penalty?.refresh();
    world.renderAll(loop.now());
    focusSent = null;
    loop.kick();
  }

  /** Makes options that changed (from `before` to `world.options`) take effect. */
  function applyOptions(before: Readonly<EngineOptions>): void {
    const next = world.options;
    if (before === next) return;
    sync();
    applyFrameRate();
    world.presence.changed();
    // Climbing onto windows was just switched on: the rare checks start.
    if (next.climbWindows && !before.climbWindows) scheduleClimb();
    // No polling while CPU headaches are off: forget the last sample (it's stale by the time they're back on).
    if (!next.cpuHeadaches) world.cpuSample = 0;
    // Resized in place: the feet stay on the floor; spacing, bubbles and hit boxes follow the new metrics.
    if (next.sizeScale !== before.sizeScale) {
      if (world.penalty) refitGame();
      for (const duck of everyDuck()) duck.refit();
      if (next.sizeScale > before.sizeScale) world.respace();
      // Then chats still walking up plan their places with the new gaps (around anyone respaced).
      for (const chat of [...world.chats]) chat.refit(world.now);
    }
    refresh();
  }

  /** Low power mode: slow motion at a lower frame rate (and a physics step to match). */
  function applyFrameRate(): void {
    const low = world.options.lowPower;
    loop.slowFrameMs = low ? T.loop.lowPower.slowFrameMs : T.loop.slowFrameMs;
    world.maxStep = low ? T.loop.lowPower.maxStep : T.loop.maxStep;
  }

  /**
   * Tells `onChange` listeners once per burst of changes: after a short quiet
   * moment, so a skin reload (one `replaceSkin` per skin, with loading in
   * between) is a single notification, but never later than `NOTIFY_MAX_MS`.
   */
  function changed(): void {
    if (starting || destroyed) return;
    const now = performance.now();
    if (notifyTimer === undefined) burstStart = now;
    else window.clearTimeout(notifyTimer);
    const wait = Math.max(0, Math.min(NOTIFY_QUIET_MS, burstStart + NOTIFY_MAX_MS - now));
    notifyTimer = window.setTimeout(notify, wait);
  }

  function notify(): void {
    notifyTimer = undefined;
    if (destroyed) return;
    const list = info();
    for (const listener of [...listeners]) {
      try {
        listener(list);
      } catch (err) {
        console.error("[engine] onChange listener failed", err);
      }
    }
  }

  function info(): DuckInfo[] {
    return world.ducks.map((duck) => ({ id: duck.id, skinId: duck.skin.id, name: duck.skin.name }));
  }

  // --------------------------------------------------------------- input

  // A press starts on a character; moves and its end are heard on the whole
  // window (capture phase), so a press always ends even when pointer capture
  // failed (synthetic input) or the release happened elsewhere.
  function attach(duck: Duck): void {
    const el = duck.view.el;
    el.addEventListener("pointerdown", (e) => onDown(duck, e));
    el.addEventListener("lostpointercapture", (e) => {
      if (press?.duck === duck && e.pointerId === press.pointerId) endPress(true);
    });
  }

  function onDown(duck: Duck, event: PointerEvent): void {
    // Only the primary button pokes and drags; right-click opens the character's menu.
    if (event.button !== 0 || !event.isPrimary || press || paused || destroyed || !duck.present) return;
    if (world.penalty?.busy) return;
    event.preventDefault();
    try {
      duck.view.el.setPointerCapture(event.pointerId);
    } catch {
      // The pointer may already be gone; the window-level listeners still end the press.
    }
    const t = sync();
    press = { duck, pointerId: event.pointerId, x: event.clientX, y: event.clientY, picked: false };
    // Catching a falling character picks it up straight away.
    if (duck.isAirborne()) {
      press.picked = duck.pickUp(pointOf(event), t);
      if (press.picked) world.toss?.begin(duck, press);
    }
    loop.kick();
  }

  function onMove(event: PointerEvent): void {
    if (!press || event.pointerId !== press.pointerId) return;
    // The button was let go without a pointerup reaching us: end the press (a held character drops).
    if ((event.buttons & 1) === 0) {
      endPress(true);
      return;
    }
    const duck = press.duck;
    if (!press.picked && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= T.drag.threshold) {
      const t = sync();
      if (world.penalty?.active) {
        world.penalty.begin(duck, t);
        press.picked = true;
      } else {
        press.picked = duck.pickUp(pointOf(event), t);
        if (press.picked) world.toss?.begin(duck, press);
      }
    }
    if (press.picked) {
      if (world.penalty?.aiming === duck) world.penalty.aim(pointOf(event));
      else if (world.toss?.aiming === duck) world.toss.pull(pointOf(event));
      else duck.drag(pointOf(event));
      loop.kick();
    }
  }

  function onUp(event: PointerEvent, cancelled: boolean): void {
    if (!press || event.pointerId !== press.pointerId) return;
    if (!cancelled && world.penalty?.aiming === press.duck) world.penalty.aim(pointOf(event));
    endPress(cancelled);
  }

  /**
   * Ends the press: a held character is let go (it falls, keeping the
   * pointer's momentum); a press that didn't move is a poke, unless `cancelled`.
   */
  function endPress(cancelled: boolean): void {
    if (!press) return;
    const { duck, pointerId, picked } = press;
    press = null;
    const t = sync();
    if (picked && world.penalty?.aiming === duck) world.penalty.release(t, cancelled);
    else if (picked && world.toss?.aiming === duck) world.toss.release(t, cancelled);
    else if (picked) duck.release(t);
    else if (!cancelled) duck.poke(t);
    try {
      duck.view.el.releasePointerCapture(pointerId);
    } catch {
      // Not captured any more.
    }
    loop.kick();
  }

  const onWindowMove = (e: PointerEvent) => onMove(e);
  const onWindowUp = (e: PointerEvent) => onUp(e, false);
  const onWindowCancel = (e: PointerEvent) => onUp(e, true);
  const onWindowBlur = () => endPress(true);
  window.addEventListener("pointermove", onWindowMove, true);
  window.addEventListener("pointerup", onWindowUp, true);
  window.addEventListener("pointercancel", onWindowCancel, true);
  window.addEventListener("blur", onWindowBlur);

  // ----------------------------------------------------- overlay wiring

  const offResize = overlay.onResize(() => {
    // The screens may have changed with it: the newest layout decides (by `seq`).
    if (typeof desktop.screens === "function") applyLayout(desktop.screens());
    refitGame();
    for (const duck of everyDuck()) duck.refit();
    refresh();
  });

  const offScreens = desktop.onScreens?.((layout) => applyLayout(layout)) ?? (() => {});

  const offWindows = windowsOk ? (desktop.onWindows?.((snapshot) => applyWindows(snapshot)) ?? (() => {})) : () => {};

  // Spacing and bubbles follow each skin's measured drawing as soon as it's known.
  world.onMetrics = () => {
    if (destroyed) return;
    for (const duck of everyDuck()) duck.refit();
    refresh();
  };

  // Eyes follow the cursor, so wake up when it comes near someone.
  const offCursor = overlay.onCursor((cursor) => {
    if (paused || destroyed) return;
    if (world.ducks.some((duck) => duck.wantsCursor(cursor))) loop.kick();
  });

  const cpuTimer = window.setInterval(() => {
    // Only needed for CPU headaches (and not while everyone sleeps it off, deep in the user's absence).
    if (paused || destroyed || !world.options.cpuHeadaches || world.presence.isDeep()) return;
    overlay
      .cpuUsage()
      .then((usage) => {
        if (world.options.cpuHeadaches && Number.isFinite(usage)) world.cpuSample = clamp(usage, 0, 100);
      })
      .catch(() => {
        // Not fatal: the characters just don't feel the CPU.
      });
  }, T.headache.cpuPollSeconds * 1000);

  // ------------------------------------------------------------ public API

  function addDuck(skin: Skin, enterDelay = 0, inviter?: Duck): DuckId | null {
    if (destroyed || world.ducks.length >= limits.max) return null;
    const t = sync();
    const x = inviter?.x ?? world.pickSpot(world.metricsOf(skin));
    const duck = new Duck(world, skin, x, t + enterDelay, inviter);
    for (const other of world.ducks) world.coolDownPair(duck, other, T.chat.firstCooldown);
    world.ducks.push(duck);
    attach(duck);
    // A paused engine can't play the entrance, so it just appears.
    if (paused) duck.stand(t);
    refresh();
    changed();
    return duck.id;
  }

  function removeDuck(id?: DuckId): boolean {
    if (destroyed || world.ducks.length <= limits.min) return false;
    let duck: Duck | undefined;
    if (id === undefined) {
      // The newest one that isn't being held.
      for (let i = world.ducks.length - 1; i >= 0 && !duck; i--) {
        if (world.ducks[i] !== press?.duck) duck = world.ducks[i];
      }
    } else {
      duck = world.ducks.find((d) => d.id === id);
    }
    if (!duck) return false;
    if (press?.duck === duck) endPress(true);
    world.ducks.splice(world.ducks.indexOf(duck), 1);
    duck.leave(sync());
    if (paused) duck.remove();
    else world.leaving.push(duck);
    refresh();
    changed();
    return true;
  }

  function findDuck(id: DuckId): Duck | undefined {
    return world.ducks.find((duck) => duck.id === id);
  }

  function game(): GameState | null {
    return world.game?.state() ?? null;
  }

  function gameChanged(): void {
    try {
      ctx.onGameChange?.(game());
    } catch (err) {
      console.error("[engine] onGameChange listener failed", err);
    }
  }

  function setGame(id: GameId | null): void {
    if (destroyed || (id === (world.game?.id ?? null) && !world.penalty?.finished)) return;
    endPress(true);
    sync();
    world.game?.remove();
    world.game = id ? new GAMES[id](world, layer, gameChanged) : null;
    refresh();
    gameChanged();
  }

  sync();
  world.coolDown("parade", rand(T.parade.first));
  ctx.ducks.slice(0, limits.max).forEach((skin, i) => addDuck(skin, T.enter.firstDelay + i * T.enter.stagger));
  starting = false;
  loop.start();
  scheduleClimb();

  const engine: Engine = {
    addDuck: (skin, invitedBy) => addDuck(skin, 0, invitedBy === undefined ? undefined : findDuck(invitedBy)),
    removeDuck,
    setDuckSkin(id, skin) {
      const duck = findDuck(id);
      if (destroyed || !duck || duck.skin === skin) return;
      sync();
      duck.setSkin(skin, true);
      refresh();
      changed();
    },
    setAllSkins(skin) {
      if (destroyed) return;
      sync();
      let any = false;
      for (const duck of world.ducks) {
        if (duck.skin === skin) continue;
        duck.setSkin(skin, true);
        any = true;
      }
      if (!any) return;
      refresh();
      changed();
    },
    replaceSkin(skin) {
      if (destroyed) return;
      let any = false;
      for (const duck of everyDuck()) {
        if (duck.skin.id !== skin.id || duck.skin === skin) continue;
        duck.setSkin(skin, false);
        any = true;
      }
      if (!any) return;
      refresh();
      changed();
    },
    ducks: info,
    duckCount: () => world.ducks.length,
    duckAt(x, y) {
      if (destroyed) return null;
      if (press?.picked && press.duck.contains(x, y)) return press.duck.id;
      for (let i = world.ducks.length - 1; i >= 0; i--) {
        if (world.ducks[i].contains(x, y)) return world.ducks[i].id;
      }
      return null;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setPaused(next) {
      if (destroyed || next === paused) return;
      if (next) {
        endPress(true);
        loop.stop();
        paused = true;
        layer.classList.add("paused");
        // Paused characters are click-through, so no smooth cursor updates are needed.
        overlay.setCursorFocus([]);
        focusSent = null;
      } else {
        paused = false;
        layer.classList.remove("paused");
        loop.start();
      }
    },
    isPaused: () => paused,
    setGame,
    game,
    setToss(enabled) {
      if (enabled || world.toss) setGame(enabled ? "toss" : null);
    },
    isTossEnabled: () => world.toss !== null,
    setCrownTag(enabled) {
      if (enabled || world.crownTag) setGame(enabled ? "crownTag" : null);
    },
    isCrownTagEnabled: () => world.crownTag !== null,
    setOptions(patch) {
      if (destroyed) return;
      const before = world.options;
      world.options = mergeOptions(before, patch);
      applyOptions(before);
    },
    options: (): EngineOptions => ({ ...world.options }),
    setUserIdle(seconds) {
      if (destroyed) return;
      // Looked at on the next tick (at most `loop.maxSleepMs` away): a report never asks for a frame itself.
      world.presence.reported = typeof seconds === "number" && Number.isFinite(seconds) ? Math.max(0, seconds) : null;
      world.presence.changed();
    },
    hitTest(x, y) {
      if (paused || destroyed) return false;
      if (press) return true;
      for (const duck of world.ducks) if (duck.contains(x, y)) return true;
      return false;
    },
    destroy() {
      if (destroyed) return;
      if (world.toss?.aiming || world.penalty?.active) endPress(true);
      destroyed = true;
      press = null;
      window.clearTimeout(notifyTimer);
      world.onMetrics = null;
      listeners.clear();
      loop.stop();
      window.clearInterval(cpuTimer);
      window.removeEventListener("pointermove", onWindowMove, true);
      window.removeEventListener("pointerup", onWindowUp, true);
      window.removeEventListener("pointercancel", onWindowCancel, true);
      window.removeEventListener("blur", onWindowBlur);
      offResize();
      offScreens();
      offWindows();
      if (tracking !== "off") desktop.setWindowTracking?.("off");
      offCursor();
      overlay.setCursorFocus(null);
      for (const duck of everyDuck()) duck.remove();
      world.ducks.length = 0;
      world.leaving.length = 0;
      world.chats.clear();
      world.parade = null;
      if (world.game) {
        world.game.remove();
        world.game = null;
        gameChanged();
      }
      world.clearTasks();
      layer.remove();
    },
  };

  if (import.meta.env.DEV) {
    const at = (index: number): Duck | undefined => world.ducks[index];
    const debug: Debug = {
      world,
      loop,
      tuning: T,
      ducks: () => world.ducks.map((duck) => duck.describe()),
      trigger(index, what) {
        const duck = at(index);
        if (!duck || paused) return false;
        // Climbing goes by the windows (fresh ones first), whatever the option and the timing.
        if (what === "climb") return sync() >= 0 && tryClimb(duck);
        duck.trigger(what, sync());
        loop.kick();
        return true;
      },
      setCpu(usage) {
        world.cpuOverride = usage;
        loop.kick();
      },
      setNight(value) {
        world.nightOverride = value === null ? null : clamp(value, 0, 1);
        loop.kick();
      },
      setWidth(width) {
        world.widthOverride = width === null ? null : Math.max(1, width);
        refitGame();
        for (const duck of everyDuck()) duck.refit();
        refresh();
      },
      setScreens(screens) {
        fakeLayout =
          screens === null
            ? null
            : Array.isArray(screens)
              ? { seq: 0, scale: 1, size: overlay.size(), screens, remap: IDENTITY }
              : screens;
        world.setScreens(fakeLayout ?? realLayout, sync());
        refitGame();
        refresh();
      },
      setWindows(windows) {
        const list = windows === null ? null : Array.isArray(windows) ? windows : windows.windows;
        // Copies: a caller may move a window in place and call again (the move is the difference from last time).
        fakeWindows = list && list.map((w) => ({ ...w, rect: { ...w.rect }, captionZone: { ...w.captionZone } }));
        world.setWindows(fakeWindows ?? realWindows?.windows ?? null, sync());
        refresh();
      },
      surfaces: () =>
        world.surfaces().map((s) => ({
          key: s.key,
          kind: s.kind,
          x0: s.x0,
          x1: s.x1,
          y: s.y,
          ducks: world.ducks.filter((duck) => duck.surface === s).map((duck) => duck.id),
        })),
      launch(index, x, y, vx = 0, vy = 0) {
        const duck = at(index);
        if (!duck || paused) return false;
        duck.launch(sync(), x, y, vx, vy);
        loop.kick();
        return true;
      },
      setTimeScale(scale) {
        loop.sync();
        loop.timeScale = scale > 0 ? scale : 1;
        loop.kick();
      },
      setIdle(seconds) {
        world.presence.override = typeof seconds === "number" && Number.isFinite(seconds) ? Math.max(0, seconds) : null;
        world.presence.changed();
        loop.kick();
      },
      presence: () => world.presence.describe(world.now),
      meet(a = 0, b = 1, c) {
        const members = [a, b, ...(c === undefined ? [] : [c])].map(at);
        if (members.some((duck) => !duck) || paused) return false;
        const ducks = members as Duck[];
        const t = sync();
        for (const x of ducks) for (const y of ducks) if (x !== y) world.coolDown(world.pairKey("chat", x, y), 0);
        const chat = world.startChat(ducks, t);
        loop.kick();
        return chat !== null;
      },
      throwAt(index, target) {
        const duck = at(index);
        const other = at(target);
        if (!duck || !other || duck === other || paused) return false;
        const t = sync();
        const side = duck.x < other.x ? -1 : 1;
        const m = other.metrics;
        // Launch from above and to the side, aimed at the other's head.
        const startX = clamp(other.x + side * 150, duck.minX(), duck.maxX());
        const startY = other.y - (m.anchor.y - m.top) - 60;
        duck.launch(t, startX, startY, -side * 520, 260);
        loop.kick();
        return true;
      },
    };
    Object.defineProperty(engine, "debug", { value: debug });
  }

  return engine;
}

/** Dev-only handle: `window.ponkotsu.engine.debug` in the dev tools. */
interface Debug {
  world: World;
  loop: Loop;
  /** The live tunables (edit them to experiment; changes are lost on reload). */
  tuning: typeof T;
  /** A snapshot of every character. */
  ducks(): Record<string, unknown>[];
  /**
   * Makes character `index` do something now: "confused", "sleep", "nap"
   * (yawn first, maybe next to a sleeper), "yawn", "wake", "headache" (a
   * friend may come to comfort it), "calm", "poke" (neighbours jump),
   * "walk", "stand" (idle for 10 minutes), "parade" (lead one), "muse",
   * "drop", "arrive" (drop in again, gets greeted), "hop" (down from its
   * window, or off the end of its floor to another screen), "climb" (up onto
   * a window within reach now, if there is one), "slip" (a clumsy stumble,
   * whatever its clumsiness) or "seek:<id>".
   */
  trigger(index: number, what: string): boolean;
  /** Pretends the CPU is this busy (0-100); null uses the real value. */
  setCpu(usage: number | null): void;
  /** Pretends it's this late (0 = day, 1 = deep night); null uses the clock. */
  setNight(value: number | null): void;
  /** Pretends the screen is this wide (CSS px), like a resize: everyone is refitted. null uses the real width. */
  setWidth(width: number | null): void;
  /**
   * Pretends these are the screens (overlay CSS px): a list, or a whole layout
   * with its `remap` (as the overlay sends it), like plugging screens in or
   * out: everyone stays on their screen or drops in again on the primary.
   * null uses the real ones.
   */
  setScreens(screens: ScreenInfo[] | ScreenLayout | null): void;
  /**
   * Pretends these are the windows (front to back, overlay CSS px; a list or a
   * snapshot, as the overlay sends it): characters land on, ride along with
   * and fall off them exactly as with real ones. Call again with moved or
   * changed ones (a window moving is a series of calls); they're copied, so
   * moving one in place and calling again works. A list, even `[]` (no
   * windows), keeps the fakes on; null goes back to the real ones.
   */
  setWindows(windows: WindowInfo[] | WindowSnapshot | null): void;
  /** Every surface (floors, window tops) and who's on it. */
  surfaces(): Record<string, unknown>[];
  /** Puts character `index` in the air at (x, y) with a velocity (px/s), as if dropped or thrown. */
  launch(index: number, x: number, y: number, vx?: number, vy?: number): boolean;
  /** Speeds up (or slows down) every timer and motion. */
  setTimeScale(scale: number): void;
  /**
   * Pretends the user has been idle this many seconds (fixed until changed;
   * e.g. 1000 = away, then 0 = back); null uses the platform's reports again.
   */
  setIdle(seconds: number | null): void;
  /** What the engine thinks of the user: away, how sleepy, the stretch of use, the welcome/nudge timers (s). */
  presence(): Record<string, unknown>;
  /** Starts a chat between characters `a` and `b` (and `c`): `a` walks up to `b`. */
  meet(a?: number, b?: number, c?: number): boolean;
  /** Throws character `index` into character `target` (bonk). */
  throwAt(index: number, target: number): boolean;
}

function pointOf(event: PointerEvent): Point {
  return { x: event.clientX, y: event.clientY };
}

function sameRects(a: Rect[], b: Rect[], slack: number): boolean {
  return (
    a.length === b.length &&
    a.every((r, i) => Math.abs(r.x - b[i].x) < slack && Math.abs(r.y - b[i].y) < slack && r.width === b[i].width)
  );
}
