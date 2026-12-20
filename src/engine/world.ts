/**
 * Shared state of the running engine: the characters, conversations, the
 * parade, clocks, CPU level and social cooldowns, plus per-skin caches of
 * geometry and states. Characters read everything about their surroundings
 * from here.
 */
import type { Point } from "../geometry";
import type { Overlay } from "../overlay";
import { resolveState, type ResolvedState, type Skin, type StateName } from "../skins";
import { Chat, type ChatOptions } from "./chat";
import type { CrownTag } from "./crownTag";
import type { Duck } from "./duck";
import { measure, measureArt, type ArtInfo, type Metrics } from "./metrics";
import type { Parade } from "./parade";
import type { PenaltyShootout } from "./penalty";
import { Presence } from "./presence";
import { Social } from "./social";
import type { TaskbarToss } from "./toss";
import { TUNING as T } from "./tuning";
import { DEFAULT_ENGINE_OPTIONS, type EngineOptions } from "./types";
import { clamp, ease, pixelRatio, rand, type Range } from "./util";
import type { Box, BubbleView } from "./view";
import { pickChat } from "./voice";
import { IDENTITY, Layout, windowParts, type Area, type Exit, type Remap, type ScreenLayout, type Surface, type WindowInfo } from "./surfaces";

export type { Surface } from "./surfaces";

export interface Layers {
  shadows: HTMLElement;
  bodies: HTMLElement;
  bubbles: HTMLElement;
}

interface Task {
  at: number;
  run: () => void;
}

export class World {
  /** Characters on screen, oldest first (removed ones move to `leaving`). */
  readonly ducks: Duck[] = [];
  /** Removed characters still playing their exit. */
  readonly leaving: Duck[] = [];
  readonly chats = new Set<Chat>();
  parade: Parade | null = null;
  game: TaskbarToss | CrownTag | PenaltyShootout | null = null;
  readonly social: Social;
  /** Engine clock in seconds (stops while paused). */
  now = 0;
  /** Smoothed CPU usage (0-100), the raw latest sample, and a dev override. */
  cpu = 0;
  cpuSample = 0;
  cpuOverride: number | null = null;
  /** Last time the user poked, dragged or hovered near a character (engine time). */
  lastInteraction = 0;
  /** Headaches that start on their own (a CPU spike) wait their turn until this time, so they don't all start at once. */
  nextHeadacheAt = 0;
  /** No chats or parades start before this (a calm moment right after the user came back). */
  quietUntil = 0;
  /** Someone being carried, thrown or dropping in: everyone else watches it. */
  spectacle: { duck: Duck; until: number } | null = null;
  /** Dev override of the night factor (0-1). */
  nightOverride: number | null = null;
  /** Dev override of the screen width (CSS px), to fake a resize. */
  widthOverride: number | null = null;
  /** Called when a skin's metrics improve after its images have been measured. */
  onMetrics: (() => void) | null = null;
  /** The user's options in effect (replaced as a whole by `Engine.setOptions`). */
  options: Readonly<EngineOptions> = DEFAULT_ENGINE_OPTIONS;
  /** Whether the user is around (from the OS idle time): away, back, long stretches of use. */
  readonly presence: Presence;
  /** Longest physics step (s): above the slow frame interval, so slow motion keeps its speed (see `loop.maxStep`). */
  maxStep: number = T.loop.maxStep;
  /**
   * The screens: where characters can be and each screen's floor. Until the
   * overlay reports more than one screen, it's the overlay itself (read live).
   */
  layout: Layout;
  /** Visible parts of windows' top edges that characters can stand on (none until windows are known). */
  parts: Surface[] = [];
  /** The windows as last reported, front to back (empty: none known, or not supported). */
  windows: readonly WindowInfo[] = [];
  /** False while a fresh window list is on its way (a fall started while windows weren't followed): no window catches anyone meanwhile. */
  partsFresh = true;
  /** When (engine time) the last fresh window list came in. */
  windowsAt = Number.NEGATIVE_INFINITY;
  private windowsById = new Map<number, WindowInfo>();

  private readonly metricsCache = new WeakMap<Skin, Metrics>();
  private readonly artCache = new WeakMap<Skin, ArtInfo>();
  private readonly statesCache = new WeakMap<Skin, Map<StateName, ResolvedState>>();
  private readonly cooldowns = new Map<string, number>();
  /** Characters walking past each other, by pair. */
  private readonly passes = new Map<string, { a: Duck; b: Duck }>();
  private tasks: Task[] = [];
  private recentChats: string[] = [];
  private lastAmbientAt = Number.NEGATIVE_INFINITY;
  private nightValue = 0;
  private nightCheckedAt = Number.NEGATIVE_INFINITY;

  constructor(
    readonly overlay: Overlay,
    readonly layers: Layers,
  ) {
    this.social = new Social(this);
    this.presence = new Presence(this);
    this.layout = Layout.single(
      () => this.width(),
      () => this.floor(),
    );
  }

  get toss(): TaskbarToss | null {
    return this.game?.id === "toss" ? this.game : null;
  }

  get crownTag(): CrownTag | null {
    return this.game?.id === "crownTag" ? this.game : null;
  }

  get penalty(): PenaltyShootout | null {
    return this.game?.id === "penalty" ? this.game : null;
  }

  // ------------------------------------------------------- skins (cached)

  /**
   * CSS px per image px for `skin` at the user's size (`sizeScale`). Pixel art
   * snaps to a whole number of screen pixels per art pixel (at least one), so
   * it stays crisp.
   */
  scaleOf(skin: Skin): number {
    let scale = skin.scale * this.options.sizeScale;
    const match = this.penalty;
    if (match?.active) {
      const fit = match.playerSize / Math.max(skin.canvas.width, skin.canvas.height);
      scale = Math.min(scale, fit);
      if (skin.pixelArt) {
        const ratio = pixelRatio();
        return Math.min(Math.max(1, Math.round(scale * ratio)), Math.floor(fit * ratio) || fit * ratio) / ratio;
      }
    }
    if (!skin.pixelArt) return scale;
    const ratio = pixelRatio();
    return Math.max(1, Math.round(scale * ratio)) / ratio;
  }

  /**
   * On-screen geometry of a skin at the current size: estimated at first,
   * measured from its images soon after (`onMetrics` tells when).
   */
  metricsOf(skin: Skin): Metrics {
    const scale = this.scaleOf(skin);
    let metrics = this.metricsCache.get(skin);
    if (metrics && metrics.scale === scale) return metrics;
    const first = !metrics;
    metrics = measure(skin, this.artCache.get(skin) ?? null, scale);
    this.metricsCache.set(skin, metrics);
    if (first) {
      void measureArt(skin).then((art) => {
        if (!art) return;
        this.artCache.set(skin, art);
        this.metricsCache.set(skin, measure(skin, art, this.scaleOf(skin)));
        this.onMetrics?.();
      });
    }
    return metrics;
  }

  /** What to draw for a state of a skin (falls back to idle). */
  resolveFor(skin: Skin, state: StateName): ResolvedState {
    let states = this.statesCache.get(skin);
    if (!states) this.statesCache.set(skin, (states = new Map()));
    let resolved = states.get(state);
    if (!resolved) states.set(state, (resolved = resolveState(skin, state)));
    return resolved;
  }

  // ---------------------------------------------------------------- space

  /** The overlay's height. With one screen, its bottom edge is the floor. */
  floor(): number {
    return this.overlay.size().height;
  }

  /** The overlay's width. With one screen, the floor's. */
  width(): number {
    return this.widthOverride ?? this.overlay.size().width;
  }

  cursor(): Point | null {
    return this.overlay.cursor();
  }

  /** The primary screen's floor: where newcomers drop in. */
  primaryFloor(): Surface {
    return this.layout.primary.floor;
  }

  /** Every surface: each screen's floor, then the visible parts of windows' top edges. */
  surfaces(): Surface[] {
    return [...this.layout.floors(), ...this.parts];
  }

  /** Leftmost and rightmost feet positions on surface `s` (the primary floor by default) that keep a skin's whole image on it. */
  xRange(m: Metrics, s: Surface = this.primaryFloor()): [number, number] {
    if (s.kind === "window") {
      // On a window top the body stays on the visible part (so never over the caption buttons).
      const min = s.x0 + m.body / 2;
      return [min, Math.max(min, s.x1 - m.body / 2)];
    }
    return this.rangeIn(s.x0, s.x1, m);
  }

  /** Feet positions between `left` and `right` that keep a skin's whole image inside them (and off the edges). */
  rangeIn(left: number, right: number, m: Metrics): [number, number] {
    const min = left + m.anchor.x + T.walk.edgeMargin;
    return [min, Math.max(min, right - (m.width - m.anchor.x) - T.walk.edgeMargin)];
  }

  /**
   * Walls for something in the air with its feet at (x, y): the feet range
   * that keeps its image in the space shown at that height. Screens side by
   * side join up; dead zones (no screen shows them) and the outer edges are walls.
   */
  wallsAt(m: Metrics, x: number, y: number, area: Area = this.layout.areaNear(x, y)): [number, number] {
    const run = this.layout.runAt(x, y);
    return run ? this.rangeIn(run[0], run[1], m) : this.rangeIn(area.x0, area.x1, m);
  }

  /** The highest the feet may be at (x, y) with the head still on a screen. */
  ceilingAt(m: Metrics, x: number, y: number): number {
    return this.layout.topAt(x, y) + (m.anchor.y - m.top);
  }

  /** The surface something at (x, y) would land on (`accept` may turn some down), or null. */
  surfaceBelow(x: number, y: number, accept: ((s: Surface) => boolean) | null = null): Surface | null {
    return this.layout.surfaceBelow(x, y, this.partsFresh ? this.parts : [], accept);
  }

  /** What's past the `side` end of a floor (another screen beside it), if a character could go on there. */
  exitFrom(from: Surface, side: 1 | -1): Exit | null {
    return this.layout.exitFrom(from, side, this.parts, T.screens.sameFloor, T.screens.maxHopDown);
  }

  /** The screen a surface is on. */
  areaOf(s: Surface): Area {
    return this.layout.areaOf(s) ?? this.layout.areaNear((s.x0 + s.x1) / 2, s.y - 1);
  }

  /**
   * The screens changed (or `null`: unknown, the overlay is the only one).
   * If the overlay's origin or scale moved (`layout.remap`), everything moves
   * with it first, so it stays where it was on the screens. Then everyone
   * stays on their screen, moving along with it; anyone on a screen that's
   * gone drops in again on the primary.
   */
  setScreens(layout: ScreenLayout | null, t: number): void {
    const before = this.layout;
    const r: Readonly<Remap> = layout?.remap ?? IDENTITY;
    if (r.k !== 1 || r.dx !== 0 || r.dy !== 0) {
      for (const duck of [...this.ducks, ...this.leaving]) duck.remap(r);
      this.parade?.remap(r);
      this.windows = this.windows.map((w) => ({ ...w, rect: remapRect(w.rect, r) }));
      this.windowsById = new Map(this.windows.map((w) => [w.id, w]));
    }
    const width = () => this.width();
    const height = () => this.floor();
    this.layout = layout ? Layout.fromScreens(layout.screens, width, height) : Layout.single(width, height);
    for (const duck of [...this.ducks, ...this.leaving]) duck.relayout(before, this.layout, t, r);
    for (const chat of this.chats) chat.refit(t);
    // Window tops are only parts where a screen shows them.
    this.restand(t);
  }

  /**
   * New window facts (front to back; null: none, or not supported). Window
   * tops are worked out again; anyone sitting on one rides along with its
   * window or falls off. Returns whether anyone moved (so it's worth a frame).
   */
  setWindows(windows: readonly WindowInfo[] | null, t: number, fresh = true): boolean {
    const before = this.windowsById;
    this.windows = windows ?? [];
    this.windowsById = new Map(this.windows.map((w) => [w.id, w]));
    if (fresh) {
      this.partsFresh = true;
      this.windowsAt = t;
    }
    this.updateParts();
    let moved = false;
    for (const duck of [...this.ducks, ...this.leaving]) if (duck.ride(before, this.windowsById, t)) moved = true;
    return moved;
  }

  /** The windows didn't move but what fits on them may have (screens, sizes, who's out): everyone up there checks their spot. */
  restand(t: number): boolean {
    return this.windows.length > 0 || this.parts.length > 0 ? this.setWindows(this.windows, t, false) : false;
  }

  /** What the overlay last said about a window, if it's still listed. */
  windowInfo(id: number | undefined): WindowInfo | undefined {
    return id === undefined ? undefined : this.windowsById.get(id);
  }

  /** Works out the window tops again: with room above and width for the tallest and widest character out. */
  private updateParts(): void {
    if (this.windows.length === 0) {
      this.parts = [];
      return;
    }
    let room = 0;
    let width = 0;
    for (const duck of this.ducks) {
      const m = duck.metrics;
      room = Math.max(room, m.anchor.y - m.top);
      width = Math.max(width, m.body);
    }
    this.parts = windowParts(this.windows, this.layout, room + T.windows.roomMargin, width);
  }

  /** Feet-to-feet distance of two characters standing together (chatting, visiting). */
  gap(a: Duck, b: Duck): number {
    return ((a.metrics.body + b.metrics.body) / 2) * T.chat.gap;
  }

  /** Closer than this, two characters are in each other's way. */
  minGap(a: Duck, b: Duck): number {
    return ((a.metrics.body + b.metrics.body) / 2) * T.chat.minGap;
  }

  /**
   * Whether `duck` could stand at `x` without overlapping anyone who stays put
   * there (standing, chatting, lying down...). Walkers don't count: they move on.
   * With `claims`, a spot someone is on its way to (`Duck.destination`) is
   * taken too: use it when choosing where to go, not to check where one is.
   */
  spotFree(duck: Duck, x: number, ignore: readonly Duck[] = [], claims = false, on: Surface = duck.surface): boolean {
    for (const other of this.ducks) {
      if (other === duck || other.surface !== on || ignore.includes(other)) continue;
      const gap = this.minGap(duck, other);
      if (other.isResting() && Math.abs(other.x - x) < gap) return false;
      if (claims) {
        const to = other.destination();
        if (to !== null && Math.abs(to - x) < gap) return false;
      }
    }
    return true;
  }

  /**
   * The free spot nearest to `x` for `duck` (on screen), preferring to go on
   * in `dir` rather than back (0: no preference); null if the floor is full.
   * `claims` as in `spotFree`.
   */
  freeSpot(
    duck: Duck,
    x: number,
    dir: -1 | 0 | 1,
    ignore: readonly Duck[] = [],
    claims = false,
    on: Surface = duck.surface,
  ): number | null {
    const [min, max] = this.xRange(duck.metrics, on);
    const start = clamp(x, min, max);
    if (this.spotFree(duck, start, ignore, claims, on)) return start;
    let best: number | null = null;
    let bestCost = Number.POSITIVE_INFINITY;
    // Free space starts just past the edge of someone (or of a spot someone is heading to),
    // so those are the only candidates.
    for (const other of this.ducks) {
      if (other === duck || other.surface !== on || ignore.includes(other)) continue;
      const reach = this.minGap(duck, other) + 1;
      for (const taken of [other.isResting() ? other.x : null, claims ? other.destination() : null]) {
        if (taken === null) continue;
        for (const candidate of [taken - reach, taken + reach]) {
          if (candidate < min || candidate > max || !this.spotFree(duck, candidate, ignore, claims, on)) continue;
          const d = candidate - start;
          const cost = Math.abs(d) * (dir === 0 || Math.sign(d) === dir ? 1 : 1.6);
          if (cost < bestCost) {
            best = candidate;
            bestCost = cost;
          }
        }
      }
    }
    return best;
  }

  /** Whether `a` and `b` are walking past each other (they don't get in each other's way meanwhile). */
  passing(a: Duck, b: Duck): boolean {
    return this.passes.has(this.pairKey("pass", a, b));
  }

  /** `walker` walks on past `other`: drawn behind it while they overlap, and they glance at each other. */
  startPass(walker: Duck, other: Duck): void {
    this.passes.set(this.pairKey("pass", walker, other), { a: walker, b: other });
    this.restack();
  }

  /** Ends passes once the two no longer overlap (or one left the floor). Cheap: usually there are none. */
  updatePasses(): void {
    if (this.passes.size === 0) return;
    for (const [key, { a, b }] of this.passes) {
      const apart = Math.abs(a.x - b.x) >= this.minGap(a, b) || a.surface !== b.surface;
      if (apart || !a.present || !b.present || !a.isGrounded() || !b.isGrounded()) this.passes.delete(key);
    }
    this.restack();
  }

  /**
   * Stacking order from all open passes together: every walker is drawn
   * behind whoever it walks past, also when one is in several passes (say it
   * stopped while walking past someone and a third now walks past it).
   * Levels start at 1 and only go up, bounded so a cycle can't hang it, then
   * become ranks (1, 2, ...: at most one per character). Characters in no
   * pass get 0 (drawn as usual).
   */
  private restack(): void {
    const level = new Map<Duck, number>();
    const walkers = new Set<Duck>();
    for (const { a, b } of this.passes.values()) {
      level.set(a, 1);
      level.set(b, 1);
      walkers.add(a);
    }
    for (let round = 0; round < this.ducks.length; round++) {
      let changed = false;
      for (const { a, b } of this.passes.values()) {
        const front = level.get(a)! + 1;
        if (level.get(b)! < front) {
          level.set(b, front);
          changed = true;
        }
      }
      if (!changed) break;
    }
    const ranks = [...new Set(level.values())].sort((p, q) => p - q);
    for (const duck of this.ducks) {
      const at = level.get(duck);
      duck.setLayer(at === undefined ? 0 : ranks.indexOf(at) + 1, walkers.has(duck));
    }
  }

  /**
   * After the characters grew (`sizeScale`): anyone staying put who now
   * overlaps someone moves over to the nearest free spot, in the same frame
   * as the resize. Idle ones are left alone: they step aside by themselves.
   */
  respace(): void {
    for (const duck of [...this.ducks].sort((a, b) => a.x - b.x)) {
      if (!duck.isResting() || duck.activity === "idle") continue;
      const other = this.ducks.find(
        (o) =>
          o !== duck && o.surface === duck.surface && o.isResting() && Math.abs(o.x - duck.x) < this.minGap(duck, o) * 0.8,
      );
      if (!other) continue;
      const spot = this.freeSpot(duck, duck.x, duck.x >= other.x ? 1 : -1, [], true);
      if (spot !== null) duck.x = spot;
    }
  }

  /** A spot on the primary floor for a newcomer, far from everyone else on it. */
  pickSpot(m: Metrics): number {
    const floor = this.primaryFloor();
    const [min, max] = this.xRange(m, floor);
    const there = this.ducks.filter((d) => d.surface === floor);
    let best = (min + max) / 2;
    let bestGap = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < 24; i++) {
      const x = min + (max - min) * (0.08 + Math.random() * 0.84);
      const gap = there.length ? Math.min(...there.map((d) => Math.abs(d.x - x) - (d.metrics.body + m.body) / 2)) : 0;
      if (gap > bestGap) [best, bestGap] = [x, gap];
    }
    return best;
  }

  // ---------------------------------------------------------------- time

  /** Runs `run` after `delay` seconds of engine time. Tasks must re-check that what they act on still applies. */
  later(delay: number, run: () => void): void {
    this.tasks.push({ at: this.now + Math.max(0, delay), run });
  }

  /** Runs due tasks. Returns when the next one is due. */
  runTasks(t: number): number {
    if (this.tasks.length === 0) return Number.POSITIVE_INFINITY;
    const due = this.tasks.filter((task) => task.at <= t);
    if (due.length > 0) {
      this.tasks = this.tasks.filter((task) => task.at > t);
      for (const task of due) {
        try {
          task.run();
        } catch (err) {
          console.error("[engine] task failed", err);
        }
      }
    }
    let next = Number.POSITIVE_INFINITY;
    for (const task of this.tasks) next = Math.min(next, task.at);
    return next;
  }

  clearTasks(): void {
    this.tasks = [];
  }

  /** Whether the cooldown `key` has run out. */
  ready(key: string): boolean {
    return (this.cooldowns.get(key) ?? Number.NEGATIVE_INFINITY) <= this.now;
  }

  coolDown(key: string, seconds: number): void {
    this.cooldowns.set(key, this.now + seconds);
  }

  /** A cooldown key for something between two characters. */
  pairKey(what: string, a: Duck, b: Duck): string {
    return a.id < b.id ? `${what}:${a.id}:${b.id}` : `${what}:${b.id}:${a.id}`;
  }

  /**
   * Late-night factor from the local clock: 1 between `night.start` and
   * `night.end` o'clock, fading over `night.ramp` hours, else 0.
   */
  night(): number {
    if (this.nightOverride !== null) return this.nightOverride;
    const real = performance.now();
    if (real - this.nightCheckedAt > 30_000) {
      this.nightCheckedAt = real;
      const date = new Date();
      this.nightValue = nightAt(date.getHours() + date.getMinutes() / 60);
    }
    return this.nightValue;
  }

  updateCpu(dt: number): void {
    const target = this.cpuOverride ?? this.cpuSample;
    this.cpu += (target - this.cpu) * ease(dt, this.cpuOverride === null ? T.headache.cpuSmoothing : 0.5);
  }

  // --------------------------------------------------------------- chats

  /** Whether two characters can start chatting now. */
  canChat(a: Duck, b: Duck): boolean {
    return a !== b && this.now >= this.quietUntil && a.isChatty() && b.isChatty() && this.ready(this.pairKey("chat", a, b));
  }

  /** Starts a conversation between `members` (the first starts it) if one fits them and there's room to stand. */
  startChat(members: Duck[], t: number): Chat | null {
    const places = Chat.plan(this, members);
    if (!places) return null;
    const reunion = members.length === 2 ? this.social.reunion(members[0], members[1], this.recentChats) : null;
    const picked =
      reunion ??
      pickChat(
        members.map((duck) => duck.skin),
        this.recentChats,
        !this.parade && this.ready("parade") && !this.presence.isSleepy(),
      );
    if (!picked) return null;
    this.recentChats = [picked.key, ...this.recentChats.filter((key) => key !== picked.key)].slice(0, T.chat.memory);
    return this.beginChat(members, picked.lines, t, { approach: true, after: picked.after ?? "wander", places });
  }

  /** Starts an exchange whose lines are already filled in (greetings). */
  beginChat(members: Duck[], lines: string[], t: number, options: ChatOptions): Chat {
    const chat = new Chat(this, members, lines, t, options);
    this.chats.add(chat);
    for (const member of members) member.joinChat(chat, t);
    return chat;
  }

  endChat(chat: Chat): void {
    if (!this.chats.delete(chat)) return;
    const members = chat.members;
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const chattiness = Math.max(0.25, (members[i].chattiness + members[j].chattiness) / 2);
        this.coolDown(this.pairKey("chat", members[i], members[j]), rand(T.chat.cooldown) / chattiness);
      }
    }
  }

  /** Keeps two characters from chatting for a while. */
  coolDownPair(a: Duck, b: Duck, range: Range): void {
    this.coolDown(this.pairKey("chat", a, b), rand(range));
  }

  // ------------------------------------------------------------ bubbles

  /**
   * Whether an unprompted line (musing, bump, cheer...) may be said now. The
   * gap between two follows the user's chattiness setting (9 s at Normal).
   */
  ambientOk(t: number): boolean {
    return t - this.lastAmbientAt >= T.social.ambientGap / this.talkScale() && this.ambientRoom();
  }

  /** How talkative the user's chattiness setting makes everyone together (1 at Normal; see `social.talkCurve`). */
  talkScale(): number {
    const c = this.options.chattiness;
    return c ** (c < 1 ? T.social.talkCurve.quieter : T.social.talkCurve.chattier);
  }

  /** Whether fewer than `social.ambientVisible` unprompted bubbles are up. */
  ambientRoom(): boolean {
    let shown = 0;
    for (const duck of this.ducks) if (duck.bubble.visible && duck.bubble.ambient) shown++;
    return shown < T.social.ambientVisible;
  }

  noteAmbient(t: number): void {
    this.lastAmbientAt = t;
  }

  /** Draws every character, then keeps their bubbles from overlapping. */
  renderAll(t: number): void {
    for (const duck of this.ducks) duck.render(t);
    for (const duck of this.leaving) duck.render(t);
    this.layoutBubbles();
  }

  /**
   * Older bubbles keep their place. A newer one that would overlap moves to
   * the nearest free spot beside or above the others (a speech bubble's tail
   * must still reach its head), or else stacks above them.
   */
  private layoutBubbles(): void {
    const gap = T.bubble.gap;
    const bubbles: BubbleView[] = [];
    for (const duck of this.ducks) if (duck.bubble.visible) bubbles.push(duck.bubble);
    for (const duck of this.leaving) if (duck.bubble.visible) bubbles.push(duck.bubble);
    bubbles.sort((a, b) => a.shownAt - b.shownAt);
    const placed: Box[] = this.crownTag?.obstacles() ?? this.penalty?.obstacles() ?? [];
    const clear = (bubble: BubbleView) => !placed.some((other) => overlaps(other, bubble, gap));
    for (const bubble of bubbles) {
      if (!clear(bubble)) {
        const want = { left: bubble.left, top: bubble.top };
        let best: { left: number; top: number } | null = null;
        let bestCost = Number.POSITIVE_INFINITY;
        for (const other of placed) {
          for (const spot of [
            { left: other.left + other.width + gap, top: want.top },
            { left: other.left - gap - bubble.width, top: want.top },
            { left: want.left, top: other.top - bubble.height - gap },
          ]) {
            // Moving up detaches it from the head more than moving sideways.
            const cost = Math.abs(spot.left - want.left) + 1.5 * Math.abs(spot.top - want.top);
            if (cost >= bestCost || !fits(bubble, spot, gap)) continue;
            bubble.left = spot.left;
            bubble.top = spot.top;
            if (!clear(bubble)) continue;
            best = spot;
            bestCost = cost;
          }
        }
        bubble.left = best?.left ?? want.left;
        bubble.top = best?.top ?? want.top;
        // Nowhere free: stack it above whatever it overlaps.
        for (let i = 0; i < placed.length && !clear(bubble); i++) {
          const hits = placed.filter((other) => overlaps(other, bubble, gap));
          bubble.top = Math.min(...hits.map((other) => other.top)) - bubble.height - gap;
        }
      }
      placed.push(bubble);
    }
    for (const bubble of bubbles) bubble.commit();
  }
}

/** A rect in the previous layout's CSS px, in this one's (`remap`: p' = p·k + d). */
function remapRect(rect: { x: number; y: number; width: number; height: number }, r: Readonly<Remap>) {
  return { x: rect.x * r.k + r.dx, y: rect.y * r.k + r.dy, width: rect.width * r.k, height: rect.height * r.k };
}

/** Whether a bubble can go at `spot`: on its screen, and still pointing at (or, for marks, near) its head. */
function fits(bubble: BubbleView, spot: { left: number; top: number }, gap: number): boolean {
  if (spot.left < bubble.minX + gap || spot.left + bubble.width > bubble.maxX - gap || spot.top < bubble.minY + gap) {
    return false;
  }
  if (bubble.kind === "mark") return Math.abs(spot.left + bubble.width / 2 - bubble.headX) <= 70;
  return bubble.headX >= spot.left + 12 && bubble.headX <= spot.left + bubble.width - 12;
}

function overlaps(a: Box, b: Box, gap: number): boolean {
  return (
    a.left < b.left + b.width + gap &&
    b.left < a.left + a.width + gap &&
    a.top < b.top + b.height + gap &&
    b.top < a.top + a.height + gap
  );
}

/** 1 inside the night window, fading to 0 over `ramp` hours on either side. */
function nightAt(hour: number): number {
  const { start, end, ramp } = T.night;
  const length = (end - start + 24) % 24;
  if ((hour - start + 24) % 24 <= length) return 1;
  const before = (start - hour + 24) % 24;
  if (before <= ramp) return 1 - before / ramp;
  const after = (hour - end + 24) % 24;
  if (after <= ramp) return 1 - after / ramp;
  return 0;
}
