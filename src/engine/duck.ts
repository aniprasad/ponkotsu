/**
 * One character: its behaviour (a small state machine of activities),
 * physics (walking, hops, falls and the dangling swing), mood (the headache
 * meter) and voice. It wears its own skin, whose personality scales how it
 * walks, naps, talks and bounces. `update()` advances it; `look()` describes
 * how to draw it. What it does because of the others lives in `social.ts`.
 *
 * Activities and what leads where:
 *
 *   enter ─► fall ─► idle ◄──────────────────────────────────────────┐
 *   idle ─► walk | idle (look around) | confused | sleep | parade     │ (timers end)
 *   walk ─► chat (met someone) ─► walk away | sleep | parade         │
 *   poke ─► react (hop, "!") | headache (meter ≥ onset)               │
 *   headache ─► dazed ("...huh?") once the meter is low ─────────────┤
 *   idle ─► visit (comfort a friend, or nap next to one) ────────────┤
 *   idle ─► react "yawn" ─► sleep ─► idle | react "startled" ─► dazed
 *   any ─► held (picked up) ─► fall (released) ─► idle | headache | react "oof"
 *   any ─► leave (removed: says bye, hops off)
 */
import type { Point } from "../geometry";
import type { ResolvedState, Skin, StateName } from "../skins";
import type { Chat } from "./chat";
import type { Metrics } from "./metrics";
import type { Parade } from "./parade";
import { isMark, type Category } from "./phrases";
import type { VisitPurpose } from "./social";
import { TUNING as T } from "./tuning";
import { Spring, chance, clamp, ease, pickWeighted, rand, sign, type Range } from "./util";
import { BubbleView, DuckView, headX, type BubbleKind, type Look, type Stage } from "./view";
import { pickLine } from "./voice";
import { IDENTITY, matchArea, type Exit, type Layout, type Remap, type Surface, type WindowInfo } from "./surfaces";
import type { World } from "./world";

export type Activity =
  | "enter"
  | "idle"
  | "walk"
  | "confused"
  | "react"
  | "headache"
  | "dazed"
  | "sleep"
  | "held"
  | "fall"
  | "chat"
  | "visit"
  | "parade"
  | "penalty"
  | "leave";

/** How much animation a character needs: 0 = none (sleep until the next timer), 1 = slow (~20 fps), 2 = every frame. */
export type Motion = 0 | 1 | 2;

type Reaction = "poke" | "annoyed" | "startled" | "oof" | "slip" | "bump" | "bonked" | "cheer" | "yawn";

/** A character dangling from the cursor. */
interface Hold {
  /** Latest pointer position. */
  pointer: Point;
  /** Grab point minus pointer; shrinks to zero so it slides to hang from its grab point. */
  offset: Point;
  /** Where the grab point is drawn. */
  pivot: Point;
  /** Pendulum bob (centre of mass) and its previous position (Verlet). */
  bob: Point;
  prev: Point;
  /** Recent pointer positions with real timestamps (s), to measure the throw. */
  samples: { t: number; x: number; y: number }[];
}

/** Walking over to a friend. */
interface Visit {
  target: Duck;
  purpose: VisitPurpose;
  arrived: boolean;
  /** Give up (on the way) or leave (once there) at this time. */
  until: number;
  side: 1 | -1;
  /** Times it went round to the other side because its spot was taken (`social.visitFlips` at most). */
  flips: number;
  /** Both sides were taken: a nap visit's own spot near the friend instead (`social.napNearGaps`), else null. */
  spot: number | null;
}

export interface SayOptions {
  /** Who it's said to (for `{other}` placeholders). */
  other?: Duck | null;
  duration?: number;
  kind?: BubbleKind;
  /** An unprompted line: only said if the shared budget allows it. */
  ambient?: boolean;
}

/** Activities a headache may interrupt. */
const ACHABLE: ReadonlySet<Activity> = new Set([
  "idle",
  "walk",
  "confused",
  "react",
  "dazed",
  "sleep",
  "chat",
  "visit",
  "parade",
]);
/** Activities with open eyes that can blink. */
const BLINKY: ReadonlySet<Activity> = new Set(["idle", "walk", "confused", "dazed", "chat", "react", "visit", "parade", "penalty"]);
/** Activities in which a character watches what's going on around it. */
const WATCHING: ReadonlySet<Activity> = new Set(["idle", "walk", "confused", "dazed", "chat", "react", "visit", "parade"]);
/**
 * Activities that stand still but can still shuffle off someone they stopped
 * on (see `updateShuffle`). Sleepers can't; idle ones step aside by themselves.
 */
const SHUFFLY: ReadonlySet<Activity> = new Set(["headache", "dazed", "confused", "react", "chat"]);
/** Higher than this above the floor (px) counts as in the air (for the `held` pose). */
const AIRBORNE = 1;

/**
 * `at` moved up onto the shared idle grid (`loop.idleGrid`): blinks, glances,
 * idle decisions and "Zzz" steps of all characters fall on the same instants,
 * so they share frames (each frame of the overlay costs the same, whatever changed).
 */
function onGrid(at: number): number {
  const q = T.loop.idleGrid;
  return q > 0 ? Math.ceil(at / q - 1e-6) * q : at;
}

/** Where the canvas point `p` (CSS px) is drawn for `look`: like `DuckView`, mirrored and squashed, then rotated around the origin. */
function drawnAt(look: Pick<Look, "x" | "y" | "origin" | "mirror" | "rotate" | "scaleX" | "scaleY">, p: Point): Point {
  const dx = (p.x - look.origin.x) * look.scaleX * (look.mirror ? -1 : 1);
  const dy = (p.y - look.origin.y) * look.scaleY;
  const a = (look.rotate * Math.PI) / 180;
  return { x: look.x + dx * Math.cos(a) - dy * Math.sin(a), y: look.y + dx * Math.sin(a) + dy * Math.cos(a) };
}

/** One free-flight step, shared with Taskbar Toss's dotted guide. */
export function fly(body: Point & { vx: number; vy: number }, h: number, maxSpeed: number): void {
  body.vy = Math.min(body.vy + T.fall.gravity * h, maxSpeed);
  body.vx *= Math.exp(-T.fall.airDrag * h);
  body.x += body.vx * h;
  body.y += body.vy * h;
}

let nextId = 1;

export class Duck implements Stage {
  /** Never reused. */
  readonly id = nextId++;
  readonly view: DuckView;
  readonly bubble: BubbleView;
  skin: Skin;

  /** Feet position (overlay CSS px) and velocity (px/s). */
  x: number;
  y: number;
  vx = 0;
  vy = 0;
  /** What it stands on (in the air: what it last stood on, or where it's dropping in). */
  surface: Surface;
  /** Heading: 1 = right, -1 = left. */
  dir: 1 | -1 = chance(0.5) ? 1 : -1;
  activity: Activity = "enter";
  /** Headache meter, 0-100. */
  meter = 0;
  /** False once removed (it may still be playing its exit). */
  present = true;
  /** Set once the exit animation has finished. */
  gone = false;
  chat: Chat | null = null;
  parade: Parade | null = null;
  /** A friend on its way to (or keeping) this one company during a headache. */
  comforter: Duck | null = null;
  /** Recovers faster until then (someone's keeping it company). */
  comfortedUntil = 0;

  private since = 0;
  private until = 0;
  private reaction: Reaction = "poke";

  // Walking.
  private targetX = 0;
  private speed = 30;
  private passThrough = false;
  private striding = false;
  private stepStart = 0;
  private chatWalkTo: number | null = null;
  private visiting: Visit | null = null;
  private moveTo: number | null = null;
  private moveSpeed = 0;
  private moveKeep = false;
  /** Shuffling off someone it stopped on, to this free spot (see `updateShuffle`). */
  private shuffleTo: number | null = null;
  /** Walking off the end of its floor: across to the next screen, or to hop down (see `startExit`). */
  private exit: Exit | null = null;
  /** The surface it just hopped off (it doesn't land back on it), and whether it jumped on its own (no "oof"). */
  private hopFrom: Surface | null = null;
  private voluntary = false;
  /** Dropping in as a newcomer (greeted when it lands), rather than again after its screen went away. */
  private greetOnLanding = true;
  /** The ground under it as last drawn (the shadow goes there). */
  private groundLine = 0;
  /** Up on a window: when it hops down by itself; when its window last moved (for the riding line). */
  private perchUntil = 0;
  private rideAt = Number.NEGATIVE_INFINITY;
  /** Hopping up onto a window by itself (`climbWindows`): no bonks on the way. */
  private climbing = false;

  // Procedural motion.
  private readonly tilt = new Spring(2.4, 0.5, 0.05);
  private readonly spin = new Spring(2.2, 0.6, 0.1);
  private readonly squash = new Spring(6.5, 0.32, 0.002);
  /** Hop height above the floor (px) and its speed (px/s, up is positive). */
  private lift = 0;
  private liftV = 0;
  /** Jumped in surprise: arms up until it lands. */
  private jumping = false;
  /** Extra shake (px), decays. */
  private shake = 0;
  private swingDeg = 0;
  private hold: Hold | null = null;
  private entering = false;
  private oofPending = false;
  /** Clumsy ones (`personality.clumsiness`): where this stroll trips (x, or null), and no slip before `slipReadyAt`. */
  private slipAt: number | null = null;
  private slipReadyAt = 0;
  private readonly bonkedThisFall = new Set<Duck>();

  // Eyes.
  private lookX = 0;
  private lookY = 0;
  /** Following the cursor right now. */
  private tracking = false;
  private glanceAt = 0;
  private glanceUntil = 0;
  private glanceX = 0;
  private glanceY = 0;
  private lookingAround = false;
  private blinkAt = 0;
  private blinkUntil = 0;
  private mouthStart = 0;
  private mouthUntil = 0;
  /** Someone it keeps looking at for a moment (who bumped into it, who hit it...). */
  private focus: { duck: Duck; until: number } | null = null;
  /** Stacking while characters walk past each other (`World.restack`): 0 as usual, higher in front. */
  private layer = 0;
  /** Walking past someone right now (drawn behind them). */
  private walkingPast = false;

  // Mood and timers.
  private stirredAt = Number.NEGATIVE_INFINITY;
  /** Random per-character scaling of sensitivity, so they don't all react at once. */
  private readonly jitter = rand(T.headache.jitter);
  /** This headache's extra pause before getting better, and how fast it does (so a group recovers one by one). */
  private recoverLag = 0;
  private recoverRate = 1;
  /** When it last got over a headache or a daze (it isn't drowsy right after). */
  private calmAt = Number.NEGATIVE_INFINITY;
  private confusedAt: number;
  private napAt = 0;
  /** No nap before this (a nap visit was called off for lack of room: it doesn't lie down short of the group). */
  private napHold = 0;
  private napAfterYawn = false;
  private napTarget: Duck | null = null;
  /** Woken because the user is back: no "wakeUp" line (the hellos are the moment). */
  private quietWake = false;
  private yawnGeneration = 0;
  private lineAt = 0;
  private lastLine: string | null = null;
  private bubbleUntil = 0;
  private remarkAt: number;

  // Leaving.
  private hopAt = 0;
  private hopped = false;

  private wakeAt = Number.POSITIVE_INFINITY;
  private lastLook: Look | null = null;

  /** Creates a character waiting above the screen at `x`; it drops in at `enterAt`. */
  constructor(
    private readonly world: World,
    skin: Skin,
    x: number,
    enterAt: number,
    private inviter?: Duck,
  ) {
    const t = world.now;
    this.skin = skin;
    const area = inviter ? world.layout.areaNear(inviter.x, inviter.y - 1) : world.layout.primary;
    this.surface = area.floor;
    this.view = new DuckView(world.layers.bodies, world.layers.shadows);
    this.bubble = new BubbleView(world.layers.bubbles);
    const m = this.metrics;
    this.x = x;
    if (inviter) {
      const dir = x < (area.x0 + area.x1) / 2 ? 1 : -1;
      const beside = x + dir * world.gap(inviter, this);
      this.x = world.freeSpot(this, beside, dir, [], true) ?? this.clampX(beside);
    }
    this.y = area.y0 - (m.height - m.anchor.y) - 40;
    this.until = enterAt;
    this.since = t;
    this.confusedAt = t + this.confusedPause(T.confused.first, false);
    this.scheduleNap(t, T.nap.first);
    this.blinkAt = onGrid(t + rand(T.blink.every));
    this.glanceAt = onGrid(t + rand(T.idle.glanceEvery));
    this.remarkAt = t + rand(T.social.remarkEvery) / Math.max(0.25, this.chattiness);
  }

  // ------------------------------------------------------------ the skin

  get metrics(): Metrics {
    return this.world.metricsOf(this.skin);
  }

  resolve(state: StateName): ResolvedState {
    return this.world.resolveFor(this.skin, state);
  }

  /** Whether the skin has its own images for a state. */
  has(state: StateName): boolean {
    return this.skin.states[state] !== undefined;
  }

  floor(): number {
    return this.groundLine;
  }

  width(): number {
    return this.world.width();
  }

  get pace(): number {
    return this.skin.personality.pace;
  }

  /**
   * Its personality's chattiness times the user's setting; it fades out while
   * the user is away. A night owl's rises late at night (`night.owlChattiness`).
   */
  get chattiness(): number {
    const w = this.world;
    const chattiness = this.skin.personality.chattiness * w.options.chattiness * (1 - w.presence.level() * T.activity.awayHush);
    return this.skin.personality.nightOwl ? chattiness * (1 + T.night.owlChattiness * w.night()) : chattiness;
  }

  get bounciness(): number {
    return this.skin.personality.bounciness;
  }

  get sensitivity(): number {
    return this.skin.personality.sensitivity * this.jitter;
  }

  /** How much it likes being up high: its own window climbs and stays scale with it. */
  get heights(): number {
    return this.skin.personality.heights;
  }

  /** How keen it is to keep a friend with a headache company. */
  get comforting(): number {
    return this.skin.personality.comforting;
  }

  /** How keen it is to start follow-the-leader. */
  get leading(): number {
    return this.skin.personality.leading;
  }

  /**
   * Sleepiness: its personality's times the user's setting, higher late at
   * night (a night owl's by day instead) and while the user is away.
   */
  sleepiness(): number {
    const w = this.world;
    return (
      this.skin.personality.sleepiness *
      w.options.sleepiness *
      this.nightSleepiness() *
      (1 + T.activity.awaySleepiness * w.presence.level())
    );
  }

  /** Late at night everyone is sleepier (`night.sleepiness`); a night owl is the other way round, dozier by day. */
  private nightSleepiness(): number {
    const night = this.world.night();
    return this.skin.personality.nightOwl ? 1 + T.night.owlDaySleepiness * (1 - night) : 1 + T.night.sleepiness * night;
  }

  /** Hop speeds scale with the square root of bounciness (so heights scale with it). */
  private get spring(): number {
    return Math.sqrt(this.bounciness);
  }

  /** A typical walking speed for this character. */
  walkSpeed(): number {
    return ((T.walk.speed[0] + T.walk.speed[1]) / 2) * this.pace;
  }

  /** 1 when it's alone, plus `k` for every other character out: stretches its own little moments in a crowd. */
  crowd(k: number): number {
    let others = 0;
    for (const duck of this.world.ducks) if (duck !== this && duck.present) others++;
    return 1 + k * others;
  }

  /** Time to its next confused moment: longer in a crowd (`crowded`) and with a quieter chattiness setting. */
  private confusedPause(range: Range, crowded = true): number {
    return (rand(range) * (crowded ? this.crowd(T.confused.crowd) : 1)) / Math.min(1, this.world.talkScale());
  }

  /** Swaps the skin in place. `pop` plays a little hop (a visible change by the user). */
  setSkin(skin: Skin, pop: boolean): void {
    if (skin === this.skin) return;
    this.skin = skin;
    this.refit();
    // A skin with eyes glances around again (an eyeless one stopped scheduling glances).
    this.glanceAt = Math.min(this.glanceAt, onGrid(this.world.now + rand(T.idle.glanceEvery)));
    if (pop && this.isGrounded() && this.lift === 0) {
      this.squash.set(-0.12);
      this.hop(150 * this.spring);
    }
  }

  // ---------------------------------------------------------------- queries

  /** Standing on the floor (not held, falling, arriving or leaving). */
  isGrounded(): boolean {
    return this.activity !== "held" && this.activity !== "fall" && this.activity !== "enter" && this.activity !== "leave";
  }

  /** On the floor and not on its way anywhere, so it takes up its spot (walkers just pass through). */
  isResting(): boolean {
    return this.isGrounded() && !this.striding && this.lift < AIRBORNE;
  }

  /** Walking past someone right now. */
  isPassing(): boolean {
    return this.walkingPast;
  }

  /** Which way it's walking right now (0: not walking). */
  heading(): -1 | 0 | 1 {
    return this.striding ? this.dir : 0;
  }

  /** Stops walking where it is (it caught up with someone slower), unless that's on top of someone: then it steps off first. */
  halt(t: number): void {
    const crowd = this.crowding();
    if (crowd) this.stepAwayFrom(crowd, t);
    else this.startIdle(t);
  }

  /**
   * Stacking while characters walk past each other (see `World.restack`):
   * its level (0 as usual, higher in front), and whether it's walking past someone.
   */
  setLayer(layer: number, passing = false): void {
    this.walkingPast = passing;
    if (layer === this.layer) return;
    this.layer = layer;
    this.view.setLayer(layer);
  }

  /**
   * Where it's on its way to settle (its spot beside a friend it visits, its
   * place in a chat, or where it steps aside to), or null. Others don't pick
   * that spot meanwhile (`World.spotFree` with claims).
   */
  destination(): number | null {
    if (this.shuffleTo !== null) return this.shuffleTo;
    switch (this.activity) {
      case "visit":
        return this.visiting && !this.visiting.arrived ? this.visitSpot(this.visiting) : null;
      case "chat":
        return this.chatWalkTo;
      case "walk":
        return this.passThrough ? this.targetX : null;
      default:
        return null;
    }
  }

  /** Glances at someone walking past (or being walked past) for a moment. */
  notice(other: Duck, t: number, seconds: number): void {
    this.focusOn(other, t, seconds);
    this.wake(t + seconds);
  }

  isAirborne(): boolean {
    return this.activity === "fall" || this.activity === "enter";
  }

  /** Free for something social: standing or strolling (not squeezing past someone), calm, not busy with anyone. */
  isFree(): boolean {
    return (
      this.present &&
      (this.activity === "idle" || this.activity === "walk") &&
      !this.chat &&
      !this.parade &&
      !this.walkingPast &&
      this.lift === 0 &&
      this.meter < T.headache.annoyed
    );
  }

  /** Free to start a chat (chats fade out while the user is away). */
  isChatty(): boolean {
    return this.isFree() && this.world.presence.level() < T.activity.chatsUntil;
  }

  isParading(): boolean {
    return this.activity === "parade" && this.parade !== null;
  }

  canYawn(): boolean {
    return this.world.ready(`yawn:${this.id}`);
  }

  /** Earliest engine time at which this character needs another update. */
  nextWake(): number {
    return this.wakeAt;
  }

  /** Whether the overlay point is over this character. */
  contains(x: number, y: number): boolean {
    if (!this.present) return false;
    const box = this.view.box;
    // Standing on a window (or on a floor with another screen's taskbar below): clickable above the edge only.
    if ((this.surface.kind === "window" || this.world.layout.multi) && this.isGrounded() && y > this.floor() + 1) {
      return false;
    }
    return x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height;
  }

  /** Whether a cursor at this point matters to its eyes. */
  wantsCursor(cursor: Point | null): boolean {
    if (!this.skin.eyes) return false;
    // Tracking it: notice when it leaves, so the eyes return at once.
    if (this.tracking) return true;
    if (!cursor || !this.lastLook) return false;
    const eyes = this.eyesOnScreen(this.lastLook);
    return Math.hypot(cursor.x - eyes.x, cursor.y - eyes.y) < T.eyes.followDistance;
  }

  /** Where the head is drawn (overlay CSS px). */
  headOnScreen(): Point {
    if (this.lastLook) return this.eyesOnScreen(this.lastLook);
    const m = this.metrics;
    return { x: this.x - m.anchor.x + m.head.x, y: this.y - m.anchor.y + m.head.y };
  }

  minX(): number {
    return this.world.xRange(this.metrics, this.surface)[0];
  }

  maxX(): number {
    return this.world.xRange(this.metrics, this.surface)[1];
  }

  clampX(x: number): number {
    const [min, max] = this.world.xRange(this.metrics, this.surface);
    return clamp(x, min, max);
  }

  canStandAt(x: number): boolean {
    const [min, max] = this.world.xRange(this.metrics, this.surface);
    return x >= min && x <= max;
  }

  /** A spot beside `other` (on `side` if there's room, else the other side). */
  private spotBeside(other: Duck, side: 1 | -1): number {
    const gap = this.world.gap(other, this);
    const x = other.x + side * gap;
    return this.canStandAt(x) ? x : this.clampX(other.x - side * gap);
  }

  /** Where a visitor goes: beside its friend, or its own spot near it. */
  private visitSpot(visit: Visit): number {
    return visit.spot ?? this.spotBeside(visit.target, visit.side);
  }

  // ----------------------------------------------------------------- update

  update(t: number, dt: number): Motion {
    this.wakeAt = Number.POSITIVE_INFINITY;
    const step = Math.min(dt, this.world.maxStep);
    this.updateMeter(t, dt);

    const before = this.activity;
    let motion: Motion = 0;
    switch (this.activity) {
      case "enter":
        if (t >= this.until) {
          this.vx = 0;
          this.vy = 0;
          this.startFall(t, true);
          this.world.social.watch(this, Number.POSITIVE_INFINITY);
          motion = 2;
        } else {
          this.wake(this.until);
        }
        break;
      case "idle":
        motion = this.updateIdle(t);
        break;
      case "walk":
        motion = this.updateWalk(t, step);
        break;
      case "confused":
      case "dazed":
      case "react":
        motion = this.updateTimed(t);
        break;
      case "headache":
        motion = this.updateHeadache(t);
        break;
      case "sleep":
        motion = this.updateSleep(t);
        break;
      case "held":
        motion = this.updateHeld(t, dt);
        break;
      case "fall":
        motion = this.updateFall(t, dt);
        break;
      case "chat":
        motion = this.updateChat(t, step);
        break;
      case "visit":
        motion = this.updateVisit(t, step);
        break;
      case "parade":
        motion = this.updateParade(t, step);
        break;
      case "penalty":
        // The match places the players. Their blinks, hops and bubbles still run below.
        break;
      case "leave":
        motion = this.updateLeave(t);
        break;
    }
    // A new activity sets up its own timers on the next (slow) frame; input wakes the loop itself.
    if (this.activity !== before) motion = Math.max(motion, 1) as Motion;

    motion = Math.max(
      motion,
      this.updateShuffle(t, step),
      this.updateLift(step),
      this.updateSprings(dt),
      this.updateEyes(t, dt),
    ) as Motion;
    this.updateBlink(t);
    this.updateBubble(t);
    return motion;
  }

  private wake(at: number): void {
    if (at < this.wakeAt) this.wakeAt = at;
  }

  /**
   * Switches activity. Leaving a chat, parade or visit always tells the
   * others, so nobody is left waiting for someone who walked off.
   */
  private setActivity(next: Activity, t: number): void {
    const prev = this.activity;
    if (this.striding) this.stopStriding(t);
    if (!SHUFFLY.has(next)) this.shuffleTo = null;
    if (next !== "walk") this.exit = null;
    // Sleepers don't schedule blinks (see `updateBlink`): back to blinking soon after waking, however it woke.
    if (prev === "sleep" && next !== "sleep") this.blinkAt = Math.min(this.blinkAt, onGrid(t + 0.3));
    if (prev === "confused" || prev === "dazed" || prev === "headache" || prev === "react") this.tilt.target = 0;
    if (prev === "sleep" || prev === "react") this.squash.target = 0;
    if ((prev === "headache" || prev === "dazed") && next !== "headache" && next !== "dazed") this.settle(t);
    this.activity = next;
    this.since = t;
    this.lookingAround = false;
    this.slipAt = null;
    if (next !== "chat") {
      this.chatWalkTo = null;
      this.mouthUntil = 0;
      const chat = this.chat;
      if (chat) {
        this.chat = null;
        chat.abort(this, t);
      }
    }
    if (next !== "parade") {
      this.moveTo = null;
      const parade = this.parade;
      if (parade) {
        this.parade = null;
        parade.drop(this, t);
      }
    }
    if (next !== "visit" && this.visiting) {
      const target = this.visiting.target;
      if (target.comforter === this) target.comforter = null;
      this.visiting = null;
    }
  }

  // ------------------------------------------------------------------ mood

  private updateMeter(t: number, dt: number): void {
    const H = T.headache;
    const w = this.world;
    // The CPU only counts with `cpuHeadaches`, and not for sleepers while the user is away (they sleep through it).
    const cpu = w.options.cpuHeadaches && !(this.activity === "sleep" && w.presence.isSleepy()) ? w.cpu : 0;
    if (cpu > H.cpuStart) {
      this.meter += ((cpu - H.cpuStart) / (100 - H.cpuStart)) * H.cpuRate * this.sensitivity * dt;
      this.stirredAt = t;
    } else if (t - this.stirredAt > H.calmDelay + (this.activity === "headache" ? this.recoverLag : 0)) {
      let decay = this.activity === "headache" ? H.recoverDecay * this.recoverRate : H.decay;
      if (t < this.comfortedUntil) decay *= T.social.comfortRecovery;
      this.meter -= decay * dt;
    }
    this.meter = clamp(this.meter, 0, 100);
    if (this.meter >= H.onset && ACHABLE.has(this.activity)) {
      // Several at once (a CPU spike): one after another, not all in the same frame.
      if (t >= w.nextHeadacheAt) {
        w.nextHeadacheAt = t + rand(H.onsetStagger);
        this.startHeadache(t, null);
      } else {
        this.wake(w.nextHeadacheAt);
      }
    }
    // Keep ticking while the meter moves, so thresholds are noticed in time.
    if (this.meter > 0 || cpu > H.cpuStart) this.wake(t + 1);
  }

  private startHeadache(t: number, line: string | null): void {
    this.setActivity("headache", t);
    this.recoverLag = rand(T.headache.recoverLag);
    this.recoverRate = rand(T.headache.recoverJitter);
    if (line) {
      this.say(line, t, 1.6);
      this.lineAt = t + rand(T.headache.lineEvery);
    } else {
      // Unprompted (the CPU): it may grumble in a moment, if nobody else just did.
      this.lineAt = t + rand([0.5, 2]);
    }
    this.world.social.headacheStarted(this);
  }

  private updateHeadache(t: number): Motion {
    const H = T.headache;
    if (this.meter < H.recover) {
      // In a group, only a couple of them say so; the rest just look dazed.
      const line = this.world.ambientOk(t) ? (this.line("recovered") ?? "...huh?") : null;
      if (line) this.world.noteAmbient(t);
      this.startDazed(t, line);
      return 0;
    }
    if (t >= this.lineAt) {
      // Grumbles share the budget for unprompted lines, so a group headache is a
      // moment (one or two of them say something), not a wall of bubbles.
      this.sayLine("headache", t, { duration: 2.4, ambient: true });
      this.lineAt = t + rand(H.lineEvery);
    }
    this.wake(this.lineAt);
    if (!this.has("headache")) {
      // No headache frames: jiggle instead.
      this.tilt.target = (Math.floor((t - this.since) * H.jiggleFps) % 2 === 0 ? 1 : -1) * H.jiggleDeg;
    }
    return 1;
  }

  private startDazed(t: number, line: string | null): void {
    this.setActivity("dazed", t);
    this.until = t + T.headache.dazedFor;
    if (!this.has("confused")) this.tilt.target = (chance(0.5) ? 1 : -1) * T.confused.tiltDeg;
    if (line) this.say(line, t, T.headache.dazedFor, "think");
  }

  /**
   * Just over a headache (or a daze): its own confused moments and naps wait a
   * while, so a group that got better together doesn't all go "?" or nod off
   * at once, and it isn't drowsy right away either.
   */
  private settle(t: number): void {
    this.calmAt = t;
    this.confusedAt = Math.max(this.confusedAt, t + this.confusedPause(T.confused.first));
    this.napAt = Math.max(this.napAt, t + rand(T.nap.afterHeadache) / clamp(this.sleepiness(), 0.25, 6));
  }

  /** Roughly how long its headache lasts if nothing else stirs it (s); 0 when it has none. */
  headacheLeft(t: number): number {
    if (this.activity !== "headache") return 0;
    const H = T.headache;
    const calm = Math.max(0, H.calmDelay + this.recoverLag - (t - this.stirredAt));
    return calm + Math.max(0, this.meter - H.recover) / (H.recoverDecay * this.recoverRate);
  }

  private irritate(t: number, amount: number): void {
    this.meter = clamp(this.meter + amount, 0, 100);
    this.stirredAt = t;
  }

  // ------------------------------------------------------- idle and walking

  private startIdle(t: number, duration: Range = T.idle.duration): void {
    this.setActivity("idle", t);
    this.until = onGrid(t + rand(duration));
    this.vx = 0;
  }

  private updateIdle(t: number): Motion {
    // Standing on someone (it landed there, or stopped mid-pass): step aside after a moment.
    // Landed with part of it over the edge of its surface (next to another screen): it steps onto it.
    if (t - this.since > 0.4) {
      if (!this.canStandAt(this.x)) {
        this.startWalk(t, this.clampX(this.x), true);
        return 1;
      }
      const crowd = this.crowding();
      if (crowd) {
        this.stepAwayFrom(crowd, t);
        return 1;
      }
    } else {
      this.wake(onGrid(this.since + 0.41));
    }
    if (t >= this.until) {
      this.decide(t);
      if (this.activity !== "idle") return 0;
    }
    if (t >= this.glanceAt && this.canGlance()) {
      const sideways = chance(0.5) ? 1 : -1;
      this.glance(t, sideways * rand([0.6, 1]), rand([-0.7, 0.3]), rand(T.idle.glanceFor));
      // People blink as they shift their gaze (and it shares the frame).
      if (this.blinkAt - t < 2) this.blinkAt = t;
      this.glanceAt = onGrid(this.lookingAround ? this.glanceUntil + 0.25 : t + rand(T.idle.glanceEvery));
    } else if (t >= this.glanceAt) {
      this.glanceAt = Number.POSITIVE_INFINITY;
    }
    this.wake(Math.min(this.until, this.glanceAt));
    return 0;
  }

  /** Glances only show with eyes, or as a turn of a side-facing character. */
  private canGlance(): boolean {
    return this.skin.eyes !== null || this.skin.facing !== "front";
  }

  private decide(t: number): void {
    const w = this.world;
    // Up on a window long enough: it hops down (or, if no end leads anywhere, stays a while longer).
    if (this.surface.kind === "window" && t >= this.perchUntil) {
      if (this.leaveWindow(t)) return;
      this.perchUntil = t + (rand(T.windows.stay) / 2) * this.heights;
    }
    if (t >= this.confusedAt) {
      if (!w.presence.isSleepy()) return this.startConfused(t);
      // Nobody around to puzzle in front of.
      this.confusedAt = t + rand(T.confused.every);
    }
    const drowsy =
      t - Math.max(w.lastInteraction, this.calmAt) > T.nap.drowsyAfter && chance(T.nap.drowsyChance * this.sleepiness());
    if ((t >= this.napAt || drowsy) && t >= this.napHold) return this.startNap(t);
    if (w.social.idleIdea(this, t)) return;
    // While the user is away, fewer strolls.
    const away = w.presence.level();
    const choices = away > 0 ? { ...T.idle.choices, walk: T.idle.choices.walk * (1 - away * T.activity.awayStill) } : T.idle.choices;
    switch (pickWeighted(choices)) {
      case "walk":
        return this.walkSomewhere(t);
      case "lookAround":
        this.startIdle(t, [2.2, 4]);
        this.lookingAround = this.canGlance();
        this.glanceAt = t;
        return;
      default:
        return this.startIdle(t);
    }
  }

  /** Looks somewhere for a moment (x, y in units of the eye range). */
  private glance(t: number, x: number, y: number, duration: number): void {
    this.glanceX = x;
    this.glanceY = y;
    this.glanceUntil = onGrid(t + duration);
    // Side-facing characters turn around to look behind them.
    if (this.skin.facing !== "front" && Math.abs(x) > 0.3) this.dir = sign(x);
  }

  private pickWalkTarget(): number | { exit: Exit; to: number } {
    const w = this.world;
    if (chance(Math.min(0.85, T.walk.seekFriendChance * this.chattiness))) {
      const friend = w.social.companion(this);
      if (friend) {
        const spot = friend.x + sign(this.x - friend.x) * w.gap(this, friend);
        if (this.canStandAt(spot) && w.spotFree(this, spot, [friend], true)) return spot;
      }
    }
    const [min, max] = w.xRange(this.metrics, this.surface);
    let dir: 1 | -1 = chance(0.5) ? 1 : -1;
    const room = (d: number) => (d > 0 ? max - this.x : this.x - min);
    if (room(dir) < 60 && room(-dir) > room(dir)) dir = -dir as 1 | -1;
    const want = this.x + dir * rand(this.surface.kind === "window" ? T.windows.walkDistance : T.walk.distance);
    const target = clamp(want, min, max);
    // Past the end of a floor where another screen goes on: sometimes it goes on there.
    if (dir > 0 ? want > max : want < min) {
      const exit = w.exitFrom(this.surface, dir);
      if (exit && chance(exit.kind === "across" ? T.screens.acrossChance : T.screens.hopChance)) {
        const to = this.exitTarget(exit);
        if (to !== null) return { exit, to };
      }
    }
    // Somewhere it can stand, not on top of someone (nor where someone is heading).
    return w.freeSpot(this, target, dir, [], true) ?? target;
  }

  /** A stroll along its surface, or now and then, at the end of a floor with another screen beyond, on there. */
  private walkSomewhere(t: number): void {
    const target = this.pickWalkTarget();
    if (typeof target !== "number") return this.startExit(t, target.exit, target.to);
    this.startWalk(t, target);
    // A clumsy one may trip somewhere along the way.
    if (this.mayStumble(t, T.clumsy.strollChance)) this.slipAt = this.x + (this.targetX - this.x) * rand(T.clumsy.tripAt);
  }

  /**
   * Whether a clumsy character (`personality.clumsiness`) slips this time, at
   * `chanceAt1` times its clumsiness (see `clumsy`), never sooner than
   * `clumsy.gap` after its last slip. Others (clumsiness 0) never roll for it.
   */
  private mayStumble(t: number, chanceAt1: number): boolean {
    const clumsiness = this.skin.personality.clumsiness;
    return clumsiness > 0 && t >= this.slipReadyAt && chance(Math.min(T.clumsy.maxChance, chanceAt1 * clumsiness));
  }

  /** Where a walk off the end of a floor ends: a free spot a little way onto the next floor, or the very end (to hop down). */
  private exitTarget(exit: Exit): number | null {
    if (exit.kind === "hop") return exit.edge;
    const x = exit.edge + exit.side * rand(T.screens.crossDistance);
    return this.world.freeSpot(this, x, exit.side, [], true, exit.to);
  }

  /** Walks off the end of its floor: across onto the next screen's floor, or to the very end, to hop down. */
  private startExit(t: number, exit: Exit, to: number): void {
    this.setActivity("walk", t);
    this.exit = exit;
    this.targetX = to;
    this.speed = rand(T.walk.speed) * this.pace;
    this.passThrough = false;
    this.dir = exit.side;
    this.startStriding(t);
  }

  /** Walking across: once its feet are past the end of its floor, it's on the next screen's. */
  private crossOver(): void {
    const exit = this.exit;
    if (!exit || exit.kind !== "across" || (this.x - exit.edge) * exit.side <= 0) return;
    this.exit = null;
    this.surface = exit.to;
    this.y = exit.to.y;
  }

  /** Hops off the end of its floor and drops to whatever is below (no "oof": it meant to). */
  private hopOff(t: number): void {
    const from = this.surface;
    const side = this.exit?.side ?? this.dir;
    this.vx = side * T.screens.hopVx;
    this.vy = -T.screens.hopVy * this.spring;
    this.startFall(t, false);
    this.hopFrom = from;
    this.voluntary = true;
  }

  private startWalk(t: number, target: number, passThrough = false): void {
    this.setActivity("walk", t);
    this.targetX = this.clampX(target);
    this.speed = rand(T.walk.speed) * this.pace;
    this.passThrough = passThrough;
    if (Math.abs(this.targetX - this.x) > 0.5) this.dir = sign(this.targetX - this.x);
    this.startStriding(t);
  }

  private updateWalk(t: number, dt: number): Motion {
    const w = this.world;
    const dx = this.targetX - this.x;
    if (Math.abs(dx) <= 0.5) {
      this.finishWalk(t);
      return this.activity === "walk" ? 1 : 0;
    }
    this.dir = sign(dx);
    if (!this.passThrough) {
      const ahead = this.duckAhead();
      if (ahead) {
        if (ahead.gap <= w.gap(this, ahead.duck) + 2 && w.canChat(this, ahead.duck) && w.social.meet(this, ahead.duck, t)) {
          return 1;
        }
        // Walk past, bump into it, or turn back.
        if (ahead.gap <= w.minGap(this, ahead.duck) && !w.social.encounter(this, ahead.duck, t)) return 0;
      }
    }
    // A little faster while squeezing past someone (and never at a crawl).
    const speed = this.isPassing() ? Math.max(this.speed * T.social.passHurry, T.social.passMinSpeed) : this.speed;
    this.x += this.dir * Math.min(Math.abs(dx), speed * dt);
    if (this.exit) this.crossOver();
    // A clumsy one's trip (not while squeezing past someone: a little later then, if the stroll goes on).
    if (this.slipAt !== null && (this.x - this.slipAt) * this.dir >= 0 && !this.isPassing()) {
      this.react(t, "slip");
      return 1;
    }
    if (Math.abs(this.targetX - this.x) <= 0.5) this.finishWalk(t);
    return this.activity === "walk" ? 1 : 0;
  }

  private finishWalk(t: number): void {
    this.x = this.targetX;
    // At the very end of its floor, on its way down to a lower screen: hop.
    if (this.exit?.kind === "hop") return this.hopOff(t);
    this.exit = null;
    // Never stop on top of someone (or where someone is heading): walk on to the nearest free spot.
    if (!this.world.spotFree(this, this.x, [], true)) {
      const spot = this.world.freeSpot(this, this.x, this.dir, [], true);
      if (spot !== null && Math.abs(spot - this.x) > 1) {
        this.targetX = spot;
        this.dir = sign(spot - this.x);
        return;
      }
    }
    // Turn around at the edges of the screen.
    const [min, max] = this.world.xRange(this.metrics, this.surface);
    if (this.x <= min + 1) this.dir = 1;
    else if (this.x >= max - 1) this.dir = -1;
    this.startIdle(t);
  }

  /** Thinks better of it and turns around (walking back off anyone it's already on top of, rather than stopping there). */
  turnBack(t: number): void {
    this.dir = -this.dir as 1 | -1;
    const crowd = this.crowding();
    if (crowd) this.stepAwayFrom(crowd, t);
    else this.startIdle(t, [0.6, 1.6]);
  }

  /** The nearest character on the floor in front (not one it's walking past), and the distance to it. */
  private duckAhead(): { duck: Duck; gap: number } | null {
    let best: { duck: Duck; gap: number } | null = null;
    for (const other of this.world.ducks) {
      if (other === this || other.surface !== this.surface || !other.isGrounded() || this.world.passing(this, other)) continue;
      const gap = (other.x - this.x) * this.dir;
      if (gap > 0 && (!best || gap < best.gap)) best = { duck: other, gap };
    }
    return best;
  }

  /** Someone staying put that this one overlaps (walkers passing by don't count). */
  private crowding(): Duck | null {
    for (const other of this.world.ducks) {
      if (other === this || other.surface !== this.surface || !other.isResting()) continue;
      if (Math.abs(other.x - this.x) < this.world.minGap(this, other) * 0.8) return other;
    }
    return null;
  }

  /** Steps off `other`, to a free spot nobody else is on their way to (a visitor's or a chat's spot). */
  private stepAwayFrom(other: Duck, t: number): void {
    const side: 1 | -1 = this.x === other.x ? (chance(0.5) ? 1 : -1) : sign(this.x - other.x);
    const beside = this.spotBeside(other, side);
    this.startWalk(t, this.world.freeSpot(this, beside, side, [], true) ?? beside, true);
  }

  /**
   * Never stays on someone: a character that stopped on top of someone staying
   * put (a headache, a daze, a reaction or a chat stopped it mid-pass)
   * shuffles on to the nearest free spot, preferring the way it was going (so
   * it finishes the pass), without stopping what it's doing. Sleepers don't
   * shuffle (the one on top of them does); idle ones step aside instead.
   */
  private updateShuffle(t: number, dt: number): Motion {
    if (!SHUFFLY.has(this.activity) || (this.activity === "chat" && this.chatWalkTo !== null)) {
      this.shuffleTo = null;
      return 0;
    }
    if (this.shuffleTo === null) {
      if (!this.isResting() || !this.crowding()) return 0;
      const spot = this.world.freeSpot(this, this.x, this.dir, [], true);
      if (spot === null || Math.abs(spot - this.x) < 1) return 0;
      this.shuffleTo = spot;
    }
    if (this.stepToward(this.shuffleTo, Math.max(this.walkSpeed(), T.social.passMinSpeed), dt, t)) this.shuffleTo = null;
    return 1;
  }

  /** Steps toward `x`; returns true once there (and then stands exactly on it). Waddles while it moves. */
  private stepToward(x: number, speed: number, dt: number, t: number, keepStriding = false): boolean {
    const dx = x - this.x;
    // Close enough. A step under 2 px isn't worth a waddle: it just settles on the spot,
    // so callers that check the distance agree that it's there.
    if (Math.abs(dx) <= 0.5 || (!this.striding && Math.abs(dx) < 2)) {
      this.x = x;
      if (this.striding && !keepStriding) this.stopStriding(t);
      return true;
    }
    this.startStriding(t);
    this.dir = sign(dx);
    this.x += this.dir * Math.min(Math.abs(dx), speed * dt);
    // On its way somewhere (a chat spot, a friend, its place in line): it goes behind
    // anyone standing in the way, like any passer-by.
    const w = this.world;
    for (const other of w.ducks) {
      if (other === this || other.surface !== this.surface || !other.isResting() || w.passing(this, other)) continue;
      if (Math.abs(other.x - this.x) < w.minGap(this, other) * 0.95) w.startPass(this, other);
    }
    return false;
  }

  private walkFps(): number {
    return this.has("walk") ? this.resolve("walk").fps : T.walk.fallbackFps;
  }

  private swayAt(phase: number): number {
    return this.skin.facing === "front" ? T.walk.swaySign * T.walk.swayDeg * Math.sin(Math.PI * phase) : 0;
  }

  private bobAt(phase: number): number {
    return T.walk.bobPx * Math.abs(Math.sin(Math.PI * phase));
  }

  private startStriding(t: number): void {
    if (this.striding) return;
    this.striding = true;
    this.stepStart = t;
  }

  /** Ends the waddle smoothly: the sway in progress springs back (at the slow rate) instead of snapping; the small bob just drops. */
  private stopStriding(t: number): void {
    if (!this.striding) return;
    this.striding = false;
    // Low power: it just stands up straight (no settle frames).
    if (this.world.options.lowPower) return;
    const phase = (t - this.stepStart) * this.walkFps();
    this.tilt.set(this.tilt.value + this.swayAt(phase));
  }

  // ------------------------------------------------------- little moments

  startConfused(t: number, line: string | null = null): void {
    this.setActivity("confused", t);
    this.until = t + rand(T.confused.duration) + (line ? 0.6 : 0);
    // Further apart in a crowd, so a group isn't a constant stream of "?"s.
    this.confusedAt = t + this.confusedPause(T.confused.every);
    if (!this.has("confused")) this.tilt.target = (chance(0.5) ? 1 : -1) * T.confused.tiltDeg;
    const duration = this.until - t;
    if (line) this.say(line, t, duration, "think");
    else if (
      chance(Math.min(0.9, T.confused.lineChance * this.chattiness)) &&
      this.sayLine("confused", t, { duration, kind: "think" })
    ) {
      // A bubble shows either way, so the shared budget doesn't pick "?" over a line;
      // the line still makes other unprompted remarks wait.
      this.world.noteAmbient(t);
    } else {
      this.say("?", t, duration);
    }
    this.glance(t, (chance(0.5) ? 1 : -1) * 0.5, -0.9, duration * 0.6);
  }

  private react(t: number, kind: Reaction): void {
    const P = T.poke;
    const b = this.bounciness;
    this.setActivity("react", t);
    this.reaction = kind;
    switch (kind) {
      case "poke":
        this.hop(P.hopSpeed * this.spring);
        this.squash.set(clamp(P.squash * b, 0.04, 0.3));
        this.until = t + P.duration;
        this.sayLine("poke", t, { duration: 1.2 });
        break;
      case "annoyed":
        this.squash.set(clamp(P.squash * 1.3 * b, 0.05, 0.32));
        this.shake = 2.5;
        this.until = t + P.annoyedDuration;
        this.sayLine("annoyed", t, { duration: 1.6 });
        break;
      case "startled":
        this.hop(P.startledHopSpeed * this.spring);
        this.squash.set(clamp(P.squash * b, 0.04, 0.3));
        this.until = t + P.duration;
        this.say("!!", t, P.duration);
        break;
      case "oof":
        this.until = t + 1.1;
        this.sayLine("oof", t, { duration: 1.4 });
        break;
      case "slip": {
        // A clumsy trip or stumble: a lurch forward that springs back, and maybe an "oof". Harmless (no meter).
        const C = T.clumsy;
        this.tilt.set(this.tilt.value + this.dir * C.tiltDeg);
        this.squash.set(clamp(C.squash * b, 0.04, 0.25));
        this.until = t + C.duration;
        this.slipReadyAt = t + C.gap;
        if (chance(Math.min(1, C.lineChance * this.chattiness))) this.sayLine("oof", t, { duration: 1.4 });
        break;
      }
      case "bump":
        this.squash.set(clamp(0.08 * b, 0.03, 0.2));
        this.hop(110 * this.spring);
        this.x = this.clampX(this.x - this.dir * 3);
        this.until = t + T.social.bumpDuration;
        break;
      case "bonked":
        this.hop(220 * this.spring);
        this.squash.set(clamp(0.16 * b, 0.05, 0.32));
        this.shake = 3;
        this.until = t + T.social.bonkDuration;
        break;
      case "cheer":
        this.hop(260 * this.spring);
        this.squash.set(clamp(0.08 * b, 0.03, 0.2));
        this.until = t + T.social.cheerDuration;
        break;
      case "yawn":
        this.until = t + T.yawn.duration;
        // A slow stretch upward.
        this.squash.target = -0.05;
        break;
    }
  }

  private updateTimed(t: number): Motion {
    // Still shuffling off someone (see `updateShuffle`): it gets there first, then moves on.
    if (t < this.until || this.shuffleTo !== null) {
      this.wake(this.until);
      // The sweat drops and throbbing are animated by our frames.
      return this.activity === "react" && (this.reaction === "annoyed" || this.reaction === "bonked") ? 1 : 0;
    }
    if (this.activity !== "react") {
      this.startIdle(t, T.idle.shortDuration);
      return 0;
    }
    switch (this.reaction) {
      case "startled":
        this.startDazed(t, this.line("wakeStartled") ?? "...huh?");
        break;
      case "yawn":
        this.afterYawn(t);
        break;
      case "bump":
        this.dir = -this.dir as 1 | -1;
        this.startIdle(t, [0.6, 1.6]);
        break;
      default:
        this.startIdle(t, T.idle.shortDuration);
    }
    return 0;
  }

  // ------------------------------------------------------------ poking

  /** A click without a drag. */
  poke(t: number): void {
    const H = T.headache;
    const gain = H.poke * this.sensitivity;
    this.world.lastInteraction = t;
    if (!this.isGrounded()) return;
    this.world.crownTag?.poke(this, t);
    switch (this.activity) {
      case "penalty":
        this.irritate(t, gain);
        this.jolt(t, null);
        this.sayLine(this.meter >= H.annoyed ? "annoyed" : "poke", t, { duration: 1.2 });
        return;
      case "sleep":
        this.irritate(t, gain * 0.5);
        this.scheduleNap(t, T.nap.every);
        if (this.meter >= H.onset) this.startHeadache(t, this.line("headachePoke"));
        else this.react(t, "startled");
        this.world.social.poked(this);
        return;
      case "headache":
        this.irritate(t, gain);
        this.shake = H.pokeShakePx;
        this.squash.set(clamp(T.poke.squash * this.bounciness, 0.04, 0.3));
        this.sayLine("headachePoke", t, { duration: 1.6 });
        this.lineAt = t + rand(H.lineEvery);
        this.world.social.poked(this);
        return;
    }
    this.irritate(t, gain);
    if (this.meter >= H.onset) {
      this.shake = H.pokeShakePx;
      this.squash.set(clamp(T.poke.squash * this.bounciness, 0.04, 0.3));
      this.startHeadache(t, this.line("headachePoke"));
    } else {
      this.react(t, this.meter >= H.annoyed ? "annoyed" : "poke");
    }
    this.world.social.poked(this);
  }

  /** A neighbour was poked (or jumped): jump too. Returns true if it did (so it spreads). */
  startle(t: number): boolean {
    if (!this.present || !this.isGrounded() || this.lift > 0.5) return false;
    if (this.activity === "sleep") {
      if (chance(T.social.startleWakeChance)) {
        this.scheduleNap(t, T.nap.every);
        this.react(t, "startled");
        return true;
      }
      // Stirs, but sleeps on.
      this.squash.set(0.04);
      return false;
    }
    const busy = this.chat !== null || this.activity === "headache" || this.activity === "react";
    this.jolt(t, busy ? null : chance(0.75) ? "!" : "?");
    return true;
  }

  /** A little jump in surprise, without stopping what it's doing. */
  jolt(t: number, mark: string | null, small = false): void {
    if (!this.isGrounded() || this.lift > 0.5) return;
    const b = this.bounciness;
    this.hop(T.social.jumpSpeed * (small ? 0.6 : 1) * this.spring);
    this.squash.set(clamp(0.07 * b, 0.02, 0.2));
    this.jumping = true;
    if (mark && !(this.chat && this.bubble.visible)) this.say(mark, t, 0.9);
  }

  /** Someone walked into it. */
  nudged(t: number, by: Duck): void {
    if (this.lift > 0) return;
    this.squash.set(clamp(0.05 * this.bounciness, 0.02, 0.15));
    if (this.activity === "idle") this.dir = sign(by.x - this.x);
    this.focusOn(by, t, 1.5);
  }

  /** It walked into someone. */
  bump(t: number, other: Duck): void {
    this.react(t, "bump");
    this.focusOn(other, t, T.social.bumpDuration);
  }

  /** Hit by a thrown friend. */
  bonked(t: number, thrower: Duck): void {
    this.world.lastInteraction = t;
    const wasAsleep = this.activity === "sleep";
    this.irritate(t, T.social.bonkMeter * this.sensitivity);
    this.dir = sign(thrower.x - this.x);
    this.focusOn(thrower, t, 2);
    if (this.meter >= T.headache.onset) {
      this.startHeadache(t, this.line("bonked", thrower));
      return;
    }
    if (wasAsleep) {
      this.scheduleNap(t, T.nap.every);
      this.react(t, "startled");
    } else {
      this.react(t, "bonked");
    }
    this.sayLine("bonked", t, { other: thrower, duration: 1.6 });
  }

  /** Watching a friend fly. */
  cheer(t: number, target: Duck): void {
    this.react(t, "cheer");
    this.dir = sign(target.x - this.x);
    this.sayLine("cheer", t, { other: target, duration: 1.4 });
  }

  private focusOn(duck: Duck, t: number, seconds: number): void {
    this.focus = { duck, until: t + seconds };
  }

  // --------------------------------------------------------------- naps

  private scheduleNap(t: number, range: Range): void {
    this.napAt = t + rand(range) / clamp(this.sleepiness(), 0.25, 6);
  }

  /** Time for a nap: next to a sleeping friend, or right here (usually with a yawn first). */
  private startNap(t: number): void {
    if (this.world.social.napNear(this, t)) return;
    if (chance(T.yawn.beforeNap)) this.startYawn(t, true);
    else this.startSleep(t);
  }

  private startYawn(t: number, thenSleep: boolean, from: Duck | null = null): void {
    this.react(t, "yawn");
    this.napAfterYawn = thenSleep;
    this.world.coolDown(`yawn:${this.id}`, T.yawn.cooldown);
    // A caught yawn is the point of the moment, so it's always said (the yawn
    // cooldown keeps it rare); its own yawn is just a yawn, when there's room.
    if (from) this.sayLine("yawn", t, { other: from, duration: T.yawn.duration + 0.4 });
    else if (this.world.ambientOk(t)) {
      this.say("*yawn*", t, T.yawn.duration + 0.4, "say", true);
      this.world.noteAmbient(t);
    }
    this.world.social.yawned(this, this.yawnGeneration);
    this.yawnGeneration = 0;
  }

  /** Caught a friend's yawn; maybe it goes and naps next to that friend afterwards. */
  catchYawn(t: number, from: Duck, generation: number): void {
    const sleepy = from.activity === "sleep" || (from.activity === "react" && from.napAfterYawn);
    this.yawnGeneration = generation;
    this.startYawn(t, false, from);
    this.napTarget = sleepy && chance(T.yawn.napChance * this.sleepiness()) ? from : null;
  }

  private afterYawn(t: number): void {
    const target = this.napTarget;
    this.napTarget = null;
    if (this.napAfterYawn) {
      this.napAfterYawn = false;
      this.startSleep(t);
    } else if (!(target && target.present && target.activity === "sleep" && this.visit(target, "nap", t))) {
      this.startIdle(t, T.idle.shortDuration);
    }
  }

  /** Dozes off (next to `near` if given: it wakes up around the same time). */
  startSleep(t: number, near: Duck | null = null): void {
    this.setActivity("sleep", t);
    this.quietWake = false;
    let length = Math.min(T.nap.maxDuration, rand(T.nap.duration) * clamp(this.sleepiness(), 0.4, 2.5));
    if (near && near.activity === "sleep") {
      length = clamp(near.until - t + rand([-4, 6]), 10, T.nap.maxDuration);
      this.dir = sign(near.x - this.x);
    }
    this.until = t + length;
    this.scheduleNap(this.until, T.nap.every);
    this.bubble.hide();
    if (!this.has("sleep")) this.squash.target = 0.03;
  }

  private updateSleep(t: number): Motion {
    if (t >= this.until && this.world.presence.isSleepy()) {
      // The user is away: sleep on until they're back (see `userBack`); rechecks land on whole seconds, like the "Zzz".
      this.until = Math.ceil(t + T.activity.checkEvery - 1e-6);
    }
    if (t >= this.until) {
      this.scheduleNap(t, T.nap.every);
      const quiet = this.quietWake;
      this.quietWake = false;
      if (!quiet && chance(Math.min(1, 0.6 * this.chattiness))) {
        this.sayLine("wakeUp", t, { duration: 1.8, kind: "think", ambient: true });
      }
      this.startIdle(t, T.idle.shortDuration);
      this.blinkAt = t + 0.3;
      return 0;
    }
    // Deep away: the "Zzz" moves once a second, on whole seconds of the engine clock, so every sleeper shares that frame.
    const next = this.world.presence.isDeep()
      ? (Math.floor(t * T.activity.deepZzzFps + 1e-6) + 1) / T.activity.deepZzzFps
      : onGrid(t + 1 / T.nap.zzzFps);
    this.wake(Math.min(this.until, next));
    return 0;
  }

  // ------------------------------------------------------- the user (presence)

  /** The user stepped away: its next nap comes soon (each at its own time, so they doze off one by one). */
  userAway(t: number): void {
    this.napAt = Math.min(this.napAt, t + rand(T.activity.napWithin));
  }

  /**
   * The user is back (or away naps are over): a sleeper wakes up in a moment,
   * quietly; with `perk`, a free one perks up (a little hop or a look at the
   * cursor). Returns when it's ready to say hello, or null if it's busy.
   */
  userBack(t: number, perk: boolean): number | null {
    if (!this.present) return null;
    // Its own puzzled moments wait a little, so waking up isn't a row of "?"s.
    this.confusedAt = Math.max(this.confusedAt, t + this.confusedPause(T.confused.first));
    if (this.activity === "sleep") {
      this.until = t + rand(T.activity.wakeJitter);
      this.quietWake = true;
      return this.until + 0.8;
    }
    // Wide awake now: no nap right away (being away made them due).
    this.napAt = Math.max(this.napAt, t + rand(T.nap.every) / clamp(this.sleepiness(), 0.25, 6));
    this.napAfterYawn = false;
    this.napTarget = null;
    if (this.activity === "visit" && this.visiting?.purpose === "nap") this.endVisit(t);
    if (!this.isFree()) return null;
    if (!perk) return t;
    const at = t + rand(T.activity.perkWithin);
    this.world.later(at - t, () => this.perkUp(this.world.now));
    return at + 0.4;
  }

  /** A little hop, or a look toward the cursor (up at the screen when it isn't known). */
  private perkUp(t: number): void {
    if (!this.isFree()) return;
    if (this.canGlance() && chance(0.5)) {
      const cursor = this.world.cursor();
      const head = this.headOnScreen();
      const dx = cursor ? cursor.x - head.x : (chance(0.5) ? 1 : -1) * 0.4;
      const dy = cursor ? cursor.y - head.y : -1;
      const d = Math.hypot(dx, dy) || 1;
      this.glance(t, dx / d, Math.max(-0.9, dy / d), 1.6);
      if (this.blinkAt - t < 2) this.blinkAt = t;
    } else {
      this.jolt(t, null, true);
    }
  }

  // ---------------------------------------------------------- springs, hops

  private hop(speed: number): void {
    this.liftV = Math.max(this.liftV, speed);
  }

  private updateLift(dt: number): Motion {
    if (this.lift <= 0 && this.liftV <= 0) {
      this.lift = 0;
      this.liftV = 0;
      this.jumping = false;
      return 0;
    }
    this.liftV -= T.fall.gravity * dt;
    this.lift += this.liftV * dt;
    // Landed (a hop requested in a zero-length frame hasn't taken off yet).
    if (this.lift <= 0 && this.liftV <= 0) {
      const impact = -this.liftV;
      this.lift = 0;
      this.liftV = 0;
      this.jumping = false;
      if (impact > 120) this.squash.set(clamp((impact / 2500) * this.bounciness, 0.02, 0.2));
    }
    return 2;
  }

  private updateSprings(dt: number): Motion {
    if (this.skin.pixelArt) {
      // Drawn without rotation or squash: nothing of these shows, so they ask for no frames.
      this.tilt.reset(this.tilt.target);
      this.spin.reset(this.spin.target);
      this.squash.reset(this.squash.target);
    }
    const tilting = this.tilt.step(dt);
    const spinning = this.spin.step(dt);
    const squashing = this.squash.step(dt);
    this.shake = this.shake > 0.05 ? this.shake * Math.exp(-dt / 0.25) : 0;
    if (!tilting && !spinning && !squashing && this.shake === 0) return 0;
    // Big moves get every frame; small leftovers (like the sway at the end of a walk, up to `walk.swayDeg`) settle at the slow rate.
    const big =
      Math.abs(this.tilt.value - this.tilt.target) + Math.abs(this.tilt.velocity) * 0.05 > T.walk.swayDeg + 0.5 ||
      Math.abs(this.spin.value - this.spin.target) + Math.abs(this.spin.velocity) * 0.05 > 1.5 ||
      Math.abs(this.squash.value - this.squash.target) + Math.abs(this.squash.velocity) * 0.05 > 0.02 ||
      this.shake > 0.8;
    return big ? 2 : 1;
  }

  // ------------------------------------------------- picking up, throwing

  /** Starts dangling from the pointer. Returns false if it can't be picked up. */
  pickUp(pointer: Point, t: number): boolean {
    if (!this.present) return false;
    const w = this.world;
    const m = this.metrics;
    w.lastInteraction = t;
    const wasAsleep = this.activity === "sleep";

    // Start from where the grab point is drawn now, so nothing jumps.
    const grab = drawnAt(this.lastLook ?? this.look(t), m.grab);
    const bob = { x: grab.x, y: grab.y + m.swing };
    this.hold = {
      pointer: { ...pointer },
      offset: { x: grab.x - pointer.x, y: grab.y - pointer.y },
      pivot: grab,
      bob,
      prev: { ...bob },
      samples: [{ t: performance.now() / 1000, x: pointer.x, y: pointer.y }],
    };
    this.setActivity("held", t);
    this.lift = 0;
    this.liftV = 0;
    this.jumping = false;
    this.vx = 0;
    this.vy = 0;
    this.swingDeg = 0;
    this.spin.reset(0);
    this.squash.set(-0.06);
    this.squash.target = 0;
    if (wasAsleep) {
      this.scheduleNap(t, T.nap.every);
      this.say("!!", t, 1);
    } else if (chance(Math.min(1, T.poke.pickupLineChance * this.chattiness))) {
      this.sayLine("pickup", t, { duration: 1.2 });
    }
    w.social.pickedUp(this);
    return true;
  }

  /** The pointer moved while holding it. */
  drag(pointer: Point): void {
    const hold = this.hold;
    if (!hold) return;
    hold.pointer = { ...pointer };
    const now = performance.now() / 1000;
    hold.samples.push({ t: now, x: pointer.x, y: pointer.y });
    while (hold.samples.length > 2 && now - hold.samples[0].t > 0.25) hold.samples.shift();
  }

  private updateHeld(t: number, dt: number): Motion {
    if (this.world.toss?.aiming === this) return 0;
    const hold = this.hold;
    if (!hold) {
      this.vx = 0;
      this.vy = 0;
      this.startFall(t, false);
      return 2;
    }
    const m = this.metrics;
    const D = T.drag;
    const k = ease(dt, D.settleTau);
    hold.offset.x -= hold.offset.x * k;
    hold.offset.y -= hold.offset.y * k;
    // Hanging straight down, the feet may touch the floor (of the screen it's over) but not go through it.
    const below = this.world.layout.screenAt(hold.pointer.x + hold.offset.x, hold.pointer.y + hold.offset.y);
    const lowest = below.floor.y - (m.anchor.y - m.grab.y);
    hold.pivot = { x: hold.pointer.x + hold.offset.x, y: Math.min(hold.pointer.y + hold.offset.y, lowest) };

    // Pendulum: a bob on a rigid rod, integrated with Verlet so it follows the pivot's moves.
    const limit = (D.maxSwingDeg * Math.PI) / 180;
    let left = Math.min(dt, 0.1);
    while (left > 1e-6) {
      const h = Math.min(left, 1 / 240);
      left -= h;
      const keep = 1 - D.swingDamping * h;
      const nx = hold.bob.x + (hold.bob.x - hold.prev.x) * keep;
      const ny = hold.bob.y + (hold.bob.y - hold.prev.y) * keep + D.swingGravity * h * h;
      hold.prev.x = hold.bob.x;
      hold.prev.y = hold.bob.y;
      let angle = Math.atan2(nx - hold.pivot.x, ny - hold.pivot.y);
      if (Math.abs(angle) > limit) {
        angle = clamp(angle, -limit, limit);
        hold.prev.x = hold.pivot.x + Math.sin(angle) * m.swing;
        hold.prev.y = hold.pivot.y + Math.cos(angle) * m.swing;
      }
      hold.bob.x = hold.pivot.x + Math.sin(angle) * m.swing;
      hold.bob.y = hold.pivot.y + Math.cos(angle) * m.swing;
    }
    // Bob to the right of the pivot = feet swung right = counter-clockwise on screen.
    this.swingDeg = (-Math.atan2(hold.bob.x - hold.pivot.x, hold.bob.y - hold.pivot.y) * 180) / Math.PI;
    return 2;
  }

  /** Let go: it keeps the pointer's momentum and falls. */
  release(t: number): void {
    const hold = this.hold;
    if (!hold) return;
    this.hold = null;
    const m = this.metrics;

    const now = performance.now() / 1000;
    const recent = hold.samples.filter((s) => now - s.t <= T.drag.throwWindow);
    let vx = 0;
    let vy = 0;
    if (recent.length >= 2) {
      const first = recent[0];
      const last = recent[recent.length - 1];
      const span = last.t - first.t;
      if (span > 0.012) {
        vx = (last.x - first.x) / span;
        vy = (last.y - first.y) / span;
      }
    }
    const speed = Math.hypot(vx, vy);
    if (speed > T.fall.maxSpeed) {
      vx *= T.fall.maxSpeed / speed;
      vy *= T.fall.maxSpeed / speed;
    }

    // The feet, where the pose being shown has them (mirrored, squashed and
    // rotated like the drawing; pixel art is only shifted by the swing).
    // Falling then keeps the same rotation around the feet, so nothing jumps.
    const feet = drawnAt(this.lastLook ?? this.look(t), m.anchor);
    this.x = feet.x;
    this.y = feet.y;
    this.vx = vx;
    this.vy = vy;
    this.spin.set(this.spin.value + this.swingDeg);
    this.spin.target = 0;
    this.swingDeg = 0;
    this.startFall(t, false);
    if (speed > 1400 && chance(Math.min(1, 0.5 * this.chattiness))) this.sayLine("thrown", t, { duration: 1.2 });
    this.world.social.thrown(this, Math.min(speed, T.fall.maxSpeed));
  }

  /** Puts it in the air at (x, y) with a velocity (Taskbar Toss and dev tools). */
  launch(t: number, x: number, y: number, vx: number, vy: number): void {
    if (!this.present) return;
    this.hold = null;
    this.x = x;
    this.y = y;
    this.vx = vx;
    this.vy = vy;
    this.startFall(t, false);
    this.world.social.thrown(this, Math.hypot(vx, vy));
  }

  private startFall(t: number, entering: boolean, greet = true): void {
    this.setActivity("fall", t);
    this.entering = entering;
    this.greetOnLanding = greet;
    this.hopFrom = null;
    this.voluntary = false;
    this.climbing = false;
    this.oofPending = false;
    this.lift = 0;
    this.liftV = 0;
    this.jumping = false;
    this.bonkedThisFall.clear();
  }

  /**
   * What it lands on from where it is: a newcomer the floor it's dropping onto;
   * anyone else the first surface below its feet (not the one it just hopped
   * off, and only one with room for it), else the floor of the nearest screen.
   */
  private groundBelow(x = this.x, y = this.y): Surface {
    if (this.entering) return this.surface;
    const w = this.world;
    const arena = w.toss?.arenaFor(this);
    if (arena) return arena.floor;
    const from = this.hopFrom;
    // Not back onto what it just hopped off (nor another part of that window).
    const accept = (s: Surface) => s !== from && !(from?.window !== undefined && s.window === from.window) && this.canLandOn(s);
    return w.surfaceBelow(x, y, accept) ?? w.layout.areaNear(x, y).floor;
  }

  /** Whether it can land on `s`: any floor; a window top only with a free spot for it (see `World.parts`). */
  private canLandOn(s: Surface): boolean {
    return s.kind === "floor" || this.world.freeSpot(this, this.x, 0, [], false, s) !== null;
  }

  /** Walls while in the air: a newcomer stays above its floor; anyone else stays in the space screens show. */
  private airWalls(): [number, number] {
    const arena = this.world.toss?.arenaFor(this);
    if (arena) return this.world.xRange(this.metrics, arena.floor);
    return this.entering || this.activity === "enter"
      ? this.world.xRange(this.metrics, this.surface)
      : this.world.wallsAt(this.metrics, this.x, this.y);
  }

  private updateFall(t: number, dt: number): Motion {
    const F = T.fall;
    const b = this.bounciness;
    const m = this.metrics;
    const w = this.world;
    const maxSpeed = this.entering ? T.enter.maxSpeed : F.maxSpeed;
    const arena = w.toss?.arenaFor(this);
    // What it would land on, the walls and the ceiling are looked up every step: it may fly past screens, windows and dead zones.
    let ground = this.groundBelow();
    let floor = ground.y;
    let left = Math.min(dt, 0.25);
    while (left > 1e-6 && this.activity === "fall") {
      const h = Math.min(left, 1 / 120);
      left -= h;
      ground = this.groundBelow();
      floor = ground.y;
      const [minX, maxX] = this.airWalls();
      // Highest feet position that keeps the head on screen.
      const ceiling = arena ? arena.y0 + m.anchor.y - m.top : w.ceilingAt(m, this.x, this.y);
      const airborne = this.y < floor || this.vy < 0;
      if (airborne) {
        fly(this, h, maxSpeed);
      } else {
        this.vx *= Math.exp(-F.friction * h);
        this.x += this.vx * h;
        this.y += this.vy * h;
      }

      if (this.x < minX) {
        this.x = minX;
        this.vx = Math.abs(this.vx) * F.wallBounce;
      } else if (this.x > maxX) {
        this.x = maxX;
        this.vx = -Math.abs(this.vx) * F.wallBounce;
      }
      if (!this.entering && this.y < ceiling && this.vy < 0) {
        this.y = ceiling;
        this.vy = 0;
      }
      if (arena) w.toss?.hit(this, t);
      if (!this.entering && !this.climbing) this.checkBonk(t);
      if (this.y >= floor) {
        this.y = floor;
        this.surface = ground;
        // On a window top the body never hangs over the end (nor over the caption buttons): in at touchdown.
        if (ground.kind === "window") this.x = clamp(this.x, ...w.xRange(m, ground));
        if (this.vy > 0) this.land(t, this.vy, b);
        if (this.vy === 0 && Math.abs(this.vx) < 12) {
          this.landed(t);
          return 2;
        }
      }
    }
    this.squash.target = this.y < floor ? -clamp(Math.abs(this.vy) / F.stretchPer, 0, F.stretchMax) : 0;
    return 2;
  }

  /** Flying into someone standing: bonk (once per friend per flight). */
  private checkBonk(t: number): void {
    if (Math.hypot(this.vx, this.vy) < T.social.bonkMinSpeed) return;
    const m = this.metrics;
    for (const other of this.world.ducks) {
      if (other === this || this.bonkedThisFall.has(other) || !other.isGrounded()) continue;
      const om = other.metrics;
      if (Math.abs(this.x - other.x) > ((m.body + om.body) / 2) * 0.72) continue;
      // Its feet must reach below the top of the other's drawing (and its own top be above the other's feet).
      if (this.y < other.y - (om.anchor.y - om.top) + 8 || this.y - (m.anchor.y - m.top) > other.y) continue;
      this.bonkedThisFall.add(other);
      this.world.social.bonk(this, other, t);
    }
  }

  /** Bounces off someone it hit. */
  bounceOff(target: Duck): void {
    const away = this.x === target.x ? -target.dir : sign(this.x - target.x);
    this.vx = away * (Math.abs(this.vx) * 0.35 + 120);
    if (this.vy > 0) this.vy = -Math.min(this.vy * 0.3, 380) - 80;
    this.spin.velocity += away * 240;
    this.oofPending = true;
  }

  private land(t: number, speed: number, bounciness: number): void {
    const F = T.fall;
    this.squash.set(clamp((speed / F.squashPer) * bounciness, 0.04, F.squashMax * Math.min(1.5, bounciness)));
    this.squash.target = 0;
    const bounce = Math.min(F.maxBounce, F.bounce * bounciness);
    this.vy = speed > F.bounceAbove / bounciness ? -speed * bounce : 0;
    if (speed > F.oofAbove && !this.entering && !this.voluntary) {
      this.irritate(t, F.oofMeter * this.sensitivity);
      this.oofPending = true;
    }
  }

  private landed(t: number): void {
    const arriving = this.entering && this.greetOnLanding;
    const dropIn = this.entering;
    const voluntary = this.voluntary;
    this.vx = 0;
    this.vy = 0;
    this.entering = false;
    this.hopFrom = null;
    this.voluntary = false;
    this.climbing = false;
    // Slid toward the end of a window top: it stands on it, not half over the edge.
    if (this.surface.kind === "window") this.x = this.clampX(this.x);
    if (this.meter >= T.headache.onset) this.startHeadache(t, null);
    else if (this.oofPending) {
      this.oofPending = false;
      this.react(t, "oof");
    } else if (!dropIn && this.mayStumble(t, T.clumsy.landChance)) {
      this.react(t, "slip");
    } else {
      this.startIdle(t, T.idle.shortDuration);
    }
    if (this.surface.kind === "window") this.perch(t, voluntary);
    this.world.social.landed(this, t, arriving, this.inviter);
    this.inviter = undefined;
  }

  // ------------------------------------------------------------ windows

  /** Landed on a window top: it stays a while (personality-weighted), and may say something if it was put there. */
  private perch(t: number, voluntary: boolean): void {
    const W = T.windows;
    const p = this.skin.personality;
    const h = p.heights;
    const stay = rand(W.stay) * Math.sqrt(Math.max(0.2, p.sleepiness) / Math.max(0.2, p.bounciness)) * h;
    this.perchUntil = t + clamp(stay, W.stayClamp[0] * h, W.stayClamp[1] * h);
    if (!voluntary && this.activity === "idle" && chance(Math.min(1, W.landLineChance * this.chattiness))) {
      this.sayLine("windowLand", t, { duration: 1.6 });
    }
  }

  /** Time to get down from its window: it walks to an end (never the caption buttons' end) and hops off. */
  private leaveWindow(t: number): boolean {
    const s = this.surface;
    const w = this.world;
    const end = (side: -1 | 1) => (side > 0 ? s.x1 : s.x0);
    const sides = ([-1, 1] as const)
      .filter((side) => s.caption !== side)
      .sort((a, b) => Math.abs(this.x - end(a)) - Math.abs(this.x - end(b)));
    for (const side of sides) {
      const edge = end(side);
      const beyond = edge + side * (this.metrics.body / 2 + 2);
      // Only where a screen shows what's beyond the end, and something is below to land on.
      if (!w.layout.areaAt(beyond, s.y - 1)) continue;
      const to = w.surfaceBelow(beyond, s.y + 1, (o) => o.window === undefined || o.window !== s.window);
      if (!to) continue;
      this.startExit(t, { kind: "hop", side, edge, to }, edge);
      this.sayLine("windowHop", t, { ambient: true });
      return true;
    }
    return false;
  }

  /**
   * The windows changed. On a window top, it rides along with its window
   * (keeping its place along the edge) and stands on the visible part there;
   * if its spot is gone (closed, minimized, maximized, covered, no room above)
   * it falls. Returns whether it moved or fell.
   */
  ride(before: ReadonlyMap<number, WindowInfo>, now: ReadonlyMap<number, WindowInfo>, t: number): boolean {
    const s = this.surface;
    if (s.kind !== "window" || s.window === undefined || !this.isGrounded()) return false;
    const was = before.get(s.window);
    const is = now.get(s.window);
    if (!is) return this.fallOff(t);
    const dx = was ? is.rect.x - was.rect.x : 0;
    const dy = was ? is.rect.y - was.rect.y : 0;
    const moving = dx !== 0 || dy !== 0;
    if (moving) {
      // Chats, parades and visits up here were planned where the window was: they end, and it rides.
      if (this.chat || this.parade || this.visiting) this.startIdle(t, T.idle.shortDuration);
      this.shift(dx, dy);
      if (t - this.rideAt > T.windows.rideQuiet && this.activity !== "sleep") {
        if (chance(Math.min(1, T.windows.rideLineChance * this.chattiness))) this.sayLine("windowRide", t, { duration: 1.6 });
      }
      this.rideAt = t;
    }
    const part = this.world.parts.find((p) => p.window === s.window && this.x >= p.x0 && this.x <= p.x1);
    if (!part) return this.fallOff(t);
    const x = this.x;
    this.surface = part;
    this.y = part.y;
    // Partly over a covered stretch, or the edge got shorter: it shuffles onto the visible part.
    if (!this.canStandAt(this.x)) this.x = this.clampX(this.x);
    if (this.activity === "walk") this.targetX = this.exit ? this.targetX : this.clampX(this.targetX);
    return moving || this.x !== x || part !== s;
  }

  /** Its spot on a window went away: it falls from where it is (and may say so). Returns true. */
  private fallOff(t: number): boolean {
    const asleep = this.activity === "sleep";
    this.vx = 0;
    this.vy = 0;
    this.startFall(t, false);
    if (!asleep && chance(Math.min(1, T.windows.fallLineChance * this.chattiness))) {
      this.sayLine("windowFall", t, { duration: 1.4 });
    } else if (asleep) {
      this.say("!!", t, 1);
    }
    return true;
  }

  /** On its way down from a window or to another screen (the platform should follow windows closely). */
  isHopping(): boolean {
    return this.activity === "walk" && this.exit?.kind === "hop";
  }

  /**
   * Climbs onto a window by itself (`climbWindows`): says so and crouches,
   * then (if it's still free, on its floor, and the spot is still there) a
   * cartoon hop up onto `x` on that window's top. Everything else about
   * windows (riding, falling off, hopping down) then applies as usual.
   */
  climb(part: Surface, x: number, t: number): void {
    const w = this.world;
    const window = part.window;
    const floor = this.surface;
    this.sayLine("windowClimb", t, { duration: 1.4 });
    this.squash.set(clamp(0.1 * this.bounciness, 0.04, 0.2));
    this.dir = sign(x - this.x) || this.dir;
    this.startIdle(t, [T.climb.windup + 0.5, T.climb.windup + 0.5]);
    w.later(T.climb.windup, () => {
      if (!this.isFree() || this.activity !== "idle" || this.surface !== floor) return;
      // Where the window top is now (it may have moved a little): the same window, still with room for it there.
      const now = w.parts.find((p) => p.window === window && x >= p.x0 && x <= p.x1);
      if (!now || w.freeSpot(this, x, 0, [], true, now) === null) return;
      this.hopUpTo(clamp(x, ...w.xRange(this.metrics, now)), now.y, w.now);
    });
  }

  /** The hop: up past the edge by `climb.clearance`, then down onto (x, y), with the throw physics (air drag on vx). */
  private hopUpTo(x: number, y: number, t: number): void {
    const g = T.fall.gravity;
    const ceiling = this.world.ceilingAt(this.metrics, x, y);
    const clearance = Math.max(6, Math.min(T.climb.clearance, y - ceiling - 2));
    const up = Math.sqrt(2 * g * (this.y - y + clearance));
    const flight = up / g + Math.sqrt((2 * clearance) / g);
    const k = T.fall.airDrag;
    this.vx = ((x - this.x) * k) / (1 - Math.exp(-k * flight));
    this.vy = -up;
    this.startFall(t, false);
    this.voluntary = true;
    this.climbing = true;
  }

  /** Dropping in as a newcomer (it lands on its floor whatever is in the way). */
  isEntering(): boolean {
    return this.entering || this.activity === "enter";
  }

  // ----------------------------------------------------------------- chat

  joinChat(chat: Chat, t: number): void {
    this.setActivity("chat", t);
    this.chat = chat;
    const focus = chat.focusFor(this);
    if (focus.x !== this.x) this.dir = sign(focus.x - this.x);
    this.speed = rand(T.walk.speed) * this.pace * T.chat.approachHurry;
  }

  /** Walk up to `x` before talking. */
  approach(x: number): void {
    if (this.activity === "chat") this.chatWalkTo = this.clampX(x);
  }

  speak(text: string, t: number, duration: number): void {
    this.say(text, t, duration, isMark(text) ? "mark" : "say");
    this.mouthStart = t;
    this.mouthUntil = t + Math.min(duration * 0.75, 0.3 + text.length * 0.07);
  }

  /** The conversation ended: wander off to `side` (0: just stand there). */
  chatOver(t: number, side: -1 | 0 | 1): void {
    this.chat = null;
    if (side === 0) {
      this.startIdle(t, T.idle.shortDuration);
      return;
    }
    const target = this.clampX(this.x + side * rand(T.chat.leaveDistance));
    if (Math.abs(target - this.x) > 20) this.startWalk(t, target);
    else this.startIdle(t, T.idle.shortDuration);
  }

  /** Someone left mid-conversation; `leaver` (if given) is who it remarks on. */
  chatAborted(t: number, leaver: Duck | null): void {
    this.chat = null;
    if (this.activity !== "chat") return;
    if (leaver) this.sayLine("partnerLeft", t, { other: leaver, duration: 1.4, kind: "think" });
    this.startIdle(t, T.idle.shortDuration);
  }

  private updateChat(t: number, dt: number): Motion {
    if (this.chatWalkTo !== null) {
      if (!this.stepToward(this.chatWalkTo, this.speed, dt, t)) return 1;
      this.chatWalkTo = null;
    }
    const chat = this.chat;
    if (!chat) {
      // Shouldn't happen, but never get stuck chatting alone.
      this.startIdle(t, T.idle.shortDuration);
      return 0;
    }
    // Face whoever is talking.
    const focus = chat.focusFor(this);
    if (Math.abs(focus.x - this.x) > 1) this.dir = sign(focus.x - this.x);
    if (t < this.mouthUntil) {
      // Only the beak moves: a frame per flap (just after it, so the flap has changed) is enough.
      const step = 1 / T.chat.mouthFps;
      const next = this.mouthStart + (Math.floor((t - this.mouthStart) / step) + 1) * step;
      this.wake(Math.min(next, this.mouthUntil) + 0.01);
    }
    return 0;
  }

  // ---------------------------------------------------------------- visits

  /**
   * Walks over to a friend to comfort it, or to nap next to it. Returns false
   * if there's no room beside it (for a nap: nor close by, see `napSpotNear`).
   */
  visit(target: Duck, purpose: VisitPurpose, t: number): boolean {
    if (target.surface !== this.surface) return false;
    const side = this.freeSideOf(target);
    const spot = side === null && purpose === "nap" ? this.napSpotNear(target) : null;
    if (side === null && spot === null) return false;
    this.setActivity("visit", t);
    this.speed = rand(T.walk.speed) * this.pace * 1.15;
    const to = spot ?? this.spotBeside(target, side!);
    // Time to walk there, plus some slack.
    const until = t + T.social.visitTimeout + Math.abs(to - this.x) / this.speed;
    this.visiting = { target, purpose, arrived: false, until, side: side ?? sign(to - target.x), flips: 0, spot };
    return true;
  }

  /**
   * With both sides of a sleeping friend taken: the free spot nearest it (on
   * this side if there's one about as near, so it doesn't walk across its
   * friend), if within `social.napNearGaps`, else null.
   */
  private napSpotNear(target: Duck): number | null {
    const w = this.world;
    const near: -1 | 0 | 1 = this.x === target.x ? 0 : sign(this.x - target.x);
    const spot = w.freeSpot(this, target.x, near, [], true);
    return spot !== null && Math.abs(spot - target.x) <= T.social.napNearGaps * w.gap(target, this) ? spot : null;
  }

  /** A side of `other` with a free spot for this one (the side it's on first), or null. */
  private freeSideOf(other: Duck): 1 | -1 | null {
    const near: 1 | -1 = this.x === other.x ? (chance(0.5) ? 1 : -1) : sign(this.x - other.x);
    for (const side of [near, -near as 1 | -1]) {
      const x = other.x + side * this.world.gap(other, this);
      if (this.canStandAt(x) && this.world.spotFree(this, x, [other], true)) return side;
    }
    return null;
  }

  /** Once there, keeps its friend company this long. */
  stayFor(seconds: number): void {
    if (this.visiting) this.visiting.until = this.world.now + seconds;
  }

  private updateVisit(t: number, dt: number): Motion {
    const visit = this.visiting;
    if (!visit || !visit.target.present || visit.target.surface !== this.surface) {
      this.endVisit(t);
      return 0;
    }
    const target = visit.target;
    const stillNeeded =
      visit.purpose === "comfort"
        ? target.activity === "headache"
        : target.activity === "sleep" || (target.activity === "react" && target.napAfterYawn);
    if (!visit.arrived) {
      if (!stillNeeded || t > visit.until) {
        this.endVisit(t);
        return 0;
      }
      const w = this.world;
      const spot = this.visitSpot(visit);
      // Look before stepping onto it (from a couple of steps away): someone may have settled there meanwhile.
      if (Math.abs(spot - this.x) <= T.social.visitLookAhead * w.gap(target, this) && !w.spotFree(this, spot, [target])) {
        return this.visitBlocked(visit, t);
      }
      if (!this.stepToward(spot, this.speed, dt, t)) return 1;
      if (!w.spotFree(this, this.x, [target])) return this.visitBlocked(visit, t);
      return this.arriveAtVisit(visit, t);
    }
    // There, keeping it company. Once the friend is better, wander off soon.
    if (!stillNeeded) visit.until = Math.min(visit.until, t + 1.5);
    if (Math.abs(target.x - this.x) > 1) this.dir = sign(target.x - this.x);
    if (t >= visit.until) {
      this.startIdle(t, T.idle.shortDuration);
      return 0;
    }
    this.wake(Math.min(visit.until, t + 1));
    return 0;
  }

  /** There: keeps its friend company, or lies down next to it. */
  private arriveAtVisit(visit: Visit, t: number): Motion {
    visit.arrived = true;
    this.dir = sign(visit.target.x - this.x);
    this.world.social.visitArrived(this, visit.target, visit.purpose, t);
    return 2;
  }

  /**
   * Its spot beside the friend is taken. It goes round to the other side (once,
   * see `social.visitFlips`), so it never keeps going back and forth. With both
   * sides taken, a nap visit lies down at the free spot nearest its friend if
   * that's close enough (`social.napNearGaps`; tried once); anything else is
   * called off.
   */
  private visitBlocked(visit: Visit, t: number): Motion {
    const target = visit.target;
    if (visit.spot === null && visit.flips < T.social.visitFlips) {
      const side = this.freeSideOf(target);
      if (side !== null && side !== visit.side) {
        visit.side = side;
        visit.flips++;
        return 1;
      }
    }
    if (visit.purpose === "nap" && visit.spot === null) {
      const spot = this.napSpotNear(target);
      if (spot !== null) {
        visit.spot = spot;
        return 1;
      }
    }
    // No room near the friend: it doesn't lie down short of the group either (not right away, not even drowsy).
    if (visit.purpose === "nap") this.napHold = t + rand(T.social.napNearRetry);
    this.endVisit(t);
    return 0;
  }

  /** Calls off a visit on the way: walks off anyone it's on (or a spot someone is heading to), else stops there. */
  private endVisit(t: number): void {
    const w = this.world;
    const spot = w.spotFree(this, this.x, [], true) ? null : w.freeSpot(this, this.x, this.dir, [], true);
    if (spot !== null && Math.abs(spot - this.x) > 1) this.startWalk(t, spot, true);
    else this.startIdle(t, T.idle.shortDuration);
  }

  // ---------------------------------------------------------------- parade

  joinParade(parade: Parade, t: number): void {
    this.setActivity("parade", t);
    this.parade = parade;
    this.moveTo = null;
  }

  /** Where the parade wants it, and how fast it may go. */
  paradeMove(x: number | null, speed: number): void {
    this.moveTo = x === null ? null : this.clampX(x);
    this.moveSpeed = speed;
    this.moveKeep = this.parade?.phase === "march";
  }

  /** The parade is over for it: "lost" (the leader forgot), "puzzled" (it broke up) or "done". */
  paradeOver(t: number, how: "lost" | "puzzled" | "done"): void {
    // Cleared first, so leaving the activity doesn't report back to the parade.
    this.parade = null;
    if (how === "lost") {
      this.startConfused(t, this.line("lost") ?? "...");
      return;
    }
    this.startIdle(t, T.idle.shortDuration);
    if (how === "puzzled") this.say(chance(0.5) ? "?" : "...", t, 1.2);
  }

  private updateParade(t: number, dt: number): Motion {
    const parade = this.parade;
    if (!parade) {
      this.startIdle(t, T.idle.shortDuration);
      return 0;
    }
    if (this.moveTo !== null && !this.stepToward(this.moveTo, this.moveSpeed, dt, t, this.moveKeep)) return 1;
    if (!this.striding) this.dir = parade.dir;
    return parade.phase === "march" ? 1 : 0;
  }

  // ---------------------------------------------------------------- leave

  /** Says goodbye (usually), then hops off and fades; `gone` is set when done. */
  leave(t: number): void {
    const canWave = this.isGrounded() && this.activity !== "sleep" && this.lift === 0;
    this.present = false;
    this.world.social.forget(this);
    this.hold = null;
    this.setActivity("leave", t);
    this.view.el.classList.add("leaving");
    this.hopAt = t;
    this.hopped = false;
    if (canWave && chance(T.social.byeChance * clamp(this.chattiness, 0.3, 1))) {
      const friend = this.world.ducks.reduce<Duck | null>(
        (best, d) =>
          d.surface !== this.surface ? best : !best || Math.abs(d.x - this.x) < Math.abs(best.x - this.x) ? d : best,
        null,
      );
      const text = this.line("bye", friend);
      if (text) {
        this.say(text, t, T.social.byeFor + T.leave.duration);
        this.hopAt = t + T.social.byeFor;
        this.world.social.leaving(this, t);
      }
    }
    if (this.hopAt === t) this.bubble.hide();
    this.until = this.hopAt + T.leave.duration;
  }

  private updateLeave(t: number): Motion {
    if (!this.hopped) {
      if (t < this.hopAt) {
        this.wake(this.hopAt);
        return 0;
      }
      this.hopped = true;
      if (this.lift === 0) this.liftV = T.leave.hopSpeed * this.spring;
    }
    if (t >= this.until) this.gone = true;
    return 2;
  }

  // ----------------------------------------------------------------- eyes

  private updateEyes(t: number, dt: number): Motion {
    const w = this.world;
    const eyes = this.skin.eyes;
    const awake = this.activity !== "sleep" && this.activity !== "leave";
    let tx = 0;
    let ty = 0;
    let following = false;
    const cursor = eyes && awake ? w.cursor() : null;
    if (eyes && cursor && this.lastLook) {
      const centre = this.eyesOnScreen(this.lastLook);
      const dx = cursor.x - centre.x;
      const dy = cursor.y - centre.y;
      const distance = Math.hypot(dx, dy);
      if (distance < T.eyes.followDistance) {
        const reach = (Math.min(1, distance / T.eyes.closeDistance) * eyes.range) / (distance || 1);
        tx = dx * reach;
        ty = dy * reach;
        following = true;
        w.lastInteraction = t;
      }
    }
    this.tracking = following;
    let moving: Motion = 0;
    if (!following && awake) {
      const target = this.watchTarget(t);
      if (target) {
        // Side-facing characters turn to see (but not mid-stride).
        if (this.skin.facing !== "front" && !this.striding && Math.abs(target.x - this.x) > 4) {
          this.dir = sign(target.x - this.x);
        }
        if (eyes) {
          const v = this.lookVector(target, T.eyes.watchLook * eyes.range);
          tx = v.x;
          ty = v.y;
        }
        // Keep up with something that moves (it's in motion itself, so frames come anyway).
        if (target.isAirborne() || target.activity === "held") moving = 1;
      } else if (eyes && t < this.glanceUntil) {
        tx = this.glanceX * eyes.range;
        ty = this.glanceY * eyes.range;
        this.wake(this.glanceUntil);
      } else if (eyes && this.striding && this.skin.facing === "front") {
        tx = this.dir * T.eyes.walkLook * eyes.range;
      }
    }
    if (!eyes) return moving;
    // Eyes track the cursor smoothly but jump between other targets (like real
    // saccades), which also saves the frames an eased glance would need.
    const k = following ? ease(dt, T.eyes.tau) : 1;
    this.lookX += (tx - this.lookX) * k;
    this.lookY += (ty - this.lookY) * k;
    if (Math.abs(tx - this.lookX) < 0.02 && Math.abs(ty - this.lookY) < 0.02) {
      this.lookX = tx;
      this.lookY = ty;
      return moving;
    }
    return 1;
  }

  /** Someone to look at: a friend being thrown or arriving, whoever is talking, a friend it's with. */
  private watchTarget(t: number): Duck | null {
    if (!WATCHING.has(this.activity)) return null;
    const spectacle = this.world.spectacle;
    if (spectacle && spectacle.duck !== this && spectacle.until > t) {
      if (spectacle.until < Number.POSITIVE_INFINITY) this.wake(spectacle.until);
      return spectacle.duck;
    }
    if (this.chat) return this.chat.focusFor(this);
    if (this.visiting?.arrived) return this.visiting.target;
    if (this.focus && this.focus.until > t && this.focus.duck.present) {
      this.wake(this.focus.until);
      return this.focus.duck;
    }
    return null;
  }

  /** Pupil offset (image px) toward another character's head. */
  private lookVector(target: Duck, reach: number): Point {
    const from = this.headOnScreen();
    const to = target.headOnScreen();
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distance = Math.hypot(dx, dy) || 1;
    return { x: (dx / distance) * reach, y: (dy / distance) * reach * 0.7 };
  }

  private eyesOnScreen(look: Look): Point {
    const m = this.metrics;
    return { x: look.x - look.origin.x + headX(look, m), y: look.y - look.origin.y + m.head.y };
  }

  private updateBlink(t: number): void {
    if (t >= this.blinkAt) {
      if (BLINKY.has(this.activity)) {
        this.blinkUntil = onGrid(t + T.blink.duration);
        this.blinkAt = onGrid(chance(T.blink.doubleChance) ? this.blinkUntil + 0.12 : t + rand(T.blink.every));
      } else {
        // Sleepers don't check at all (waking up re-arms it, see `setActivity`): no ticks that change nothing.
        this.blinkAt = this.activity === "sleep" ? Number.POSITIVE_INFINITY : onGrid(t + 1);
      }
    }
    this.wake(this.blinkUntil > t ? this.blinkUntil : this.blinkAt);
  }

  private isBlinking(t: number): boolean {
    return t < this.blinkUntil && BLINKY.has(this.activity);
  }

  // --------------------------------------------------------------- voice

  /** A line of `category` (said to `other`, if someone), filled in, or null if none fits. */
  line(category: Category, other: Duck | null = null): string | null {
    return pickLine(this.skin, category, other?.skin ?? null, this.lastLine);
  }

  /** Says a line of `category`. Returns whether it said something (ambient lines may be held back). */
  sayLine(category: Category, t: number, options: SayOptions = {}): boolean {
    if (options.ambient && !this.world.ambientOk(t)) return false;
    const text = this.line(category, options.other ?? null);
    if (!text) return false;
    this.say(text, t, options.duration, options.kind, options.ambient ?? false);
    if (options.ambient) this.world.noteAmbient(t);
    return true;
  }

  /** Shows a line (or a "?"/"!" mark) above it for `duration` seconds. */
  say(text: string, t: number, duration?: number, kind?: BubbleKind, ambient = false): void {
    const resolvedKind = isMark(text) ? "mark" : (kind ?? "say");
    this.bubble.show(text, resolvedKind, t, ambient);
    this.lastLine = text;
    this.bubbleUntil = t + (duration ?? (resolvedKind === "mark" ? T.bubble.markDuration : T.bubble.duration));
  }

  /** Whether it may make an unprompted remark (musing, grumble) now. */
  remarkReady(t: number): boolean {
    return t >= this.remarkAt;
  }

  remarked(t: number, pause: Range = T.social.remarkEvery): void {
    this.remarkAt = t + rand(pause) / Math.max(0.25, this.chattiness);
  }

  private updateBubble(t: number): void {
    if (!this.bubble.visible) return;
    if (t >= this.bubbleUntil) this.bubble.hide();
    else this.wake(this.bubbleUntil);
  }

  // --------------------------------------------------------------- drawing

  /** Whether it's drawn mirrored: a side-facing skin heading the other way. */
  private mirrored(): boolean {
    const facing = this.skin.facing;
    return facing === "right" ? this.dir < 0 : facing === "left" ? this.dir > 0 : false;
  }

  /** Pixel art's stand-in for the dangling swing: a whole-pixel shift toward where the feet swing. */
  private pixelSwing(): number {
    return Math.round(T.pixelArt.swingShift * Math.sin((-this.swingDeg * Math.PI) / 180));
  }

  look(t: number): Look {
    const m = this.metrics;
    const skin = this.skin;
    let state: StateName = "idle";
    let time = t - this.since;
    let origin = m.anchor;
    let x = this.x;
    let y = this.y - this.lift;
    let rotate = this.tilt.value + this.spin.value;
    let squash = this.squash.value;
    let opacity = 1;
    let eyesClosed = false;
    let sweat: number | null = null;
    let throb: number | null = null;
    let zzz: number | null = null;
    let feetY = y;
    let shadowX = this.x;

    switch (this.activity) {
      case "enter":
      case "fall":
        // Arms up in the air; feet down once it's sliding along the ground.
        state = this.y >= this.groundAt(this.x, this.y) - 0.5 && this.vy === 0 ? "idle" : "held";
        break;
      case "held":
        if (this.world.toss?.aiming === this) {
          state = "held";
        } else if (this.hold) {
          state = "held";
          origin = m.grab;
          x = this.hold.pivot.x;
          y = this.hold.pivot.y;
          rotate += this.swingDeg;
          // Pixel art doesn't rotate: the swing shows as a small sideways shift instead.
          if (skin.pixelArt) x += this.pixelSwing();
          feetY = this.hold.bob.y + (m.anchor.y - m.grab.y - m.swing);
          shadowX = this.hold.bob.x;
        }
        break;
      case "confused":
      case "dazed":
        state = "confused";
        break;
      case "headache":
        state = "headache";
        sweat = throb = t - this.since;
        eyesClosed = true;
        break;
      case "react":
        // `held` only in the air: skins may draw it hanging above the anchor line.
        switch (this.reaction) {
          case "poke":
          case "cheer":
            if (this.lift > AIRBORNE) state = "held";
            break;
          case "startled":
            state = this.lift > AIRBORNE ? "held" : "confused";
            break;
          case "oof":
          case "slip":
            state = "headache";
            break;
          case "bonked":
            state = this.lift > AIRBORNE ? "held" : "headache";
            throb = t - this.since;
            break;
          case "annoyed":
            sweat = t - this.since;
            break;
          case "bump":
            state = "confused";
            break;
          case "yawn":
            if (this.has("blink")) state = "blink";
            else eyesClosed = true;
            break;
        }
        break;
      case "sleep": {
        state = "sleep";
        eyesClosed = true;
        // Deep away: the "Zzz" and the breathing only change once a second (whole seconds of the engine clock), slowly.
        const deep = this.world.presence.isDeep();
        const fps = T.activity.deepZzzFps;
        const asleep = deep ? Math.max(0, Math.floor(t * fps + 1e-6) / fps - this.since) : t - this.since;
        zzz = deep ? asleep * T.activity.deepZzzPace : asleep;
        squash += 0.012 * Math.sin((asleep / 3.2) * 2 * Math.PI);
        break;
      }
      case "chat":
        if (t < this.mouthUntil) {
          const flap = Math.floor((t - this.mouthStart) * T.chat.mouthFps) % 2 === 0;
          if (this.has("talk")) {
            if (flap) state = "talk";
          } else if (skin.pixelArt) {
            if (flap) y -= T.pixelArt.talkHop;
          } else {
            squash -= flap ? 0.03 : 0;
          }
        }
        break;
      case "leave":
        opacity = t < this.hopAt ? 1 : clamp(1 - (t - this.hopAt) / T.leave.duration, 0, 1);
        break;
    }

    if (this.striding) {
      const phase = (t - this.stepStart) * this.walkFps();
      state = "walk";
      time = t - this.stepStart;
      rotate += this.swayAt(phase);
      y -= this.bobAt(phase);
      feetY = y;
    }
    if (this.jumping && this.lift > AIRBORNE && (state === "idle" || state === "walk" || state === "talk")) state = "held";
    if (this.isBlinking(t)) {
      if (state === "idle" && this.has("blink")) state = "blink";
      else eyesClosed = true;
    }
    const shake = (this.activity === "headache" ? T.headache.shakePx : 0) + this.shake;
    if (shake > 0.05) x += shake * (0.6 * Math.sin(t * 71 + this.id) + 0.4 * Math.sin(t * 109 + this.id * 2));

    // Pixel art is drawn crisply: no rotation or squash (and `DuckView` puts it on whole pixels).
    const crisp = skin.pixelArt;
    // The shadow goes on the ground under it: what it stands on, or what it would land on.
    this.groundLine = this.groundAt(shadowX, feetY);
    const look: Look = {
      state,
      time,
      x,
      y,
      origin,
      rotate: crisp ? 0 : rotate,
      scaleX: crisp ? 1 : 1 + squash * 0.7,
      scaleY: crisp ? 1 : 1 - squash,
      mirror: this.mirrored(),
      opacity,
      lookX: this.lookX,
      lookY: this.lookY,
      eyesClosed,
      shadowX,
      lift: Math.max(0, this.groundLine - feetY),
      sweat,
      throb,
      zzz,
      held: this.activity === "held",
    };
    if (this.activity === "penalty" && this.world.penalty) {
      this.groundLine = this.world.penalty.floor;
      this.world.penalty.posePlayer(this, look, t);
    }
    this.lastLook = look;
    return look;
  }

  /** The ground's y under (x, y): what it stands on, or in the air what it would land on. */
  private groundAt(x: number, y: number): number {
    return this.activity === "fall" || this.activity === "held" ? this.groundBelow(x, y).y : this.surface.y;
  }

  /** Draws it and places its bubble (the world then keeps bubbles apart and commits them). */
  render(t: number): void {
    const look = this.look(t);
    this.view.render(look, this);
    const tag = this.world.crownTag;
    if (this.bubble.visible || tag?.carrier === this) {
      const m = this.metrics;
      const left = look.x - look.origin.x;
      const top = look.y - look.origin.y;
      // Above the drawing of the pose actually shown (poses differ in height, e.g. sleeping or dangling),
      // and on the screen showing its head.
      const drawn = m.tops[this.resolve(look.state).state] ?? m.top;
      const headAt = left + headX(look, m);
      const area = this.world.layout.areaNear(headAt, top + drawn);
      if (tag?.carrier === this) tag.place(headAt, top + drawn, area);
      this.bubble.place(headAt, top + drawn, m.headRadius, area.x0, area.x1, area.y0);
    }
  }

  /** Keep the desktop position separate from the temporary line-up on the pitch. */
  joinPenalty(t: number): void {
    this.setActivity("penalty", t);
    this.inviter = undefined;
    this.hold = null;
    this.surface = this.world.areaOf(this.surface).floor;
    this.y = this.surface.y;
    this.vx = this.vy = this.lift = this.liftV = this.swingDeg = 0;
    this.jumping = false;
    this.spin.reset(0);
    this.bubble.hide();
    if (this.world.spectacle?.duck === this) this.world.spectacle = null;
  }

  /** Skips the entrance: stands on the floor right away. */
  stand(t: number): void {
    this.inviter = undefined;
    this.y = this.surface.y;
    this.vx = 0;
    this.vy = 0;
    this.startIdle(t, T.idle.shortDuration);
  }

  /** After the screen, skin or size changed: back onto its surface and inside it (in the air: inside the space shown). */
  refit(): void {
    // A walk off the end of its floor was planned for the old geometry: it becomes an ordinary walk.
    this.exit = null;
    if (this.activity === "fall" || this.activity === "enter") this.x = clamp(this.x, ...this.airWalls());
    else if (this.activity !== "held" && this.activity !== "leave") this.x = this.clampX(this.x);
    if (this.isGrounded()) this.y = this.surface.y;
    if (this.activity === "walk") this.targetX = this.clampX(this.targetX);
    if (this.chatWalkTo !== null) this.chatWalkTo = this.clampX(this.chatWalkTo);
    // A spot of its own near a friend was worked out for the old sizes: go by the friend's sides again.
    if (this.visiting && !this.visiting.arrived) this.visiting.spot = null;
  }

  remove(): void {
    this.view.remove();
    this.bubble.remove();
  }

  // -------------------------------------------------------------- screens

  /**
   * The screens changed (`before` → `next`): it stays on its screen, moving
   * along with it, or drops in again on the primary if its screen is gone.
   */
  relayout(before: Layout, next: Layout, t: number, r: Readonly<Remap> = IDENTITY): void {
    // On a window: it moves with the window (the next window update), not with the screen.
    if (this.surface.kind === "window") return;
    const old = before.areaOf(this.surface) ?? before.areaNear(this.x, this.y);
    const area = matchArea(old, next);
    if (!area) return this.redrop(t, next);
    if (this.surface.kind === "floor") this.surface = area.floor;
    // Already moved along with the overlay (`remap`); now along with its screen, if that moved too.
    this.shift(area.x0 - (old.x0 * r.k + r.dx), area.y0 - (old.y0 * r.k + r.dy));
    this.refit();
  }

  /** The overlay's origin or scale moved (p' = p·k + d): it stays where it was on the screen, plans included. */
  remap(r: Readonly<Remap>): void {
    const fx = (x: number) => x * r.k + r.dx;
    this.x = fx(this.x);
    this.y = this.y * r.k + r.dy;
    this.vx *= r.k;
    this.vy *= r.k;
    this.targetX = fx(this.targetX);
    if (this.chatWalkTo !== null) this.chatWalkTo = fx(this.chatWalkTo);
    if (this.moveTo !== null) this.moveTo = fx(this.moveTo);
    if (this.shuffleTo !== null) this.shuffleTo = fx(this.shuffleTo);
    if (this.visiting?.spot != null) this.visiting.spot = fx(this.visiting.spot);
    if (this.exit) this.exit = { ...this.exit, edge: fx(this.exit.edge) };
    if (this.hold) {
      for (const p of [this.hold.pointer, this.hold.pivot, this.hold.bob, this.hold.prev]) {
        p.x = fx(p.x);
        p.y = p.y * r.k + r.dy;
      }
    }
  }

  /** Moves it (and everywhere it's heading) by (dx, dy), along with what it stands on. */
  shift(dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    this.x += dx;
    this.y += dy;
    this.targetX += dx;
    if (this.chatWalkTo !== null) this.chatWalkTo += dx;
    if (this.moveTo !== null) this.moveTo += dx;
    if (this.shuffleTo !== null) this.shuffleTo += dx;
    if (this.visiting?.spot != null) this.visiting.spot += dx;
    if (this.exit) this.exit = { ...this.exit, edge: this.exit.edge + dx };
    if (this.hold) {
      for (const p of [this.hold.pointer, this.hold.pivot, this.hold.bob, this.hold.prev]) {
        p.x += dx;
        p.y += dy;
      }
    }
  }

  /** Its screen went away: it drops in again on the primary (no greeting: it was here all along). */
  private redrop(t: number, next: Layout): void {
    this.surface = next.primary.floor;
    // Carried or on its way out: it falls (or fades) where it is; the walls bring it back onto a screen.
    if (this.activity === "held" || this.activity === "leave") return;
    const m = this.metrics;
    this.x = this.world.pickSpot(m);
    this.y = next.primary.y0 - (m.height - m.anchor.y) - 40;
    this.vx = 0;
    this.vy = 0;
    this.startFall(t, true, false);
  }

  // ---------------------------------------------------------------- debug

  /** A snapshot for the dev tools. */
  describe(): Record<string, unknown> {
    return {
      id: this.id,
      skin: this.skin.id,
      activity: this.activity,
      reaction: this.activity === "react" ? this.reaction : undefined,
      x: Math.round(this.x),
      y: Math.round(this.y),
      surface: this.surface.key,
      meter: Math.round(this.meter),
      state: this.lastLook?.state,
      chat: this.chat ? this.chat.members.map((d) => d.id) : null,
      parade: this.parade ? `${this.parade.leader === this ? "leader" : "follower"}:${this.parade.phase}` : null,
      visit: this.visiting ? `${this.visiting.purpose}:${this.visiting.target.id}` : null,
      line: this.bubble.visible ? this.lastLine : null,
    };
  }

  /** Dev-only shortcuts to behaviours (see `Debug.trigger` in index.ts). */
  trigger(what: string, t: number): void {
    const w = this.world;
    switch (what) {
      case "confused":
        this.startConfused(t);
        break;
      case "sleep":
        this.startSleep(t);
        break;
      case "nap":
        this.startNap(t);
        break;
      case "yawn":
        this.startYawn(t, false);
        break;
      case "wake":
        if (this.activity === "sleep") this.until = t;
        break;
      case "headache":
        this.irritate(t, 100);
        if (ACHABLE.has(this.activity)) this.startHeadache(t, this.line("headache"));
        break;
      case "calm":
        this.meter = 0;
        this.stirredAt = Number.NEGATIVE_INFINITY;
        break;
      case "poke":
        this.poke(t);
        break;
      case "slip":
        // A clumsy stumble on the spot, whatever its clumsiness (for testing).
        if (this.activity === "idle" || this.activity === "walk") this.react(t, "slip");
        break;
      case "walk":
        if (this.isGrounded()) this.walkSomewhere(t);
        break;
      case "stand":
        if (this.isGrounded()) this.startIdle(t, [600, 600]);
        break;
      case "parade":
        w.social.startParade(this, t, true);
        break;
      case "muse":
        this.sayLine("muse", t, { kind: "think" });
        break;
      case "drop":
      case "arrive":
        if (this.isGrounded()) {
          const m = this.metrics;
          // From the top of its screen: dropped in again (onto its floor), or just dropped (onto whatever is below).
          const area = w.areaOf(this.surface);
          if (what === "arrive") this.surface = area.floor;
          this.y = what === "arrive" ? area.y0 - (m.height - m.anchor.y) - 40 : area.y0 + (m.anchor.y - m.top) + 10;
          this.vx = 0;
          this.vy = 0;
          this.startFall(t, what === "arrive");
          if (what === "arrive") w.social.watch(this, Number.POSITIVE_INFINITY);
        }
        break;
      case "hop": {
        // Down from its window now; on a floor, off the end if another screen goes on there (the way it faces first).
        if (this.activity !== "idle" && this.activity !== "walk") break;
        if (this.surface.kind === "window") {
          this.leaveWindow(t);
          break;
        }
        for (const side of [this.dir, -this.dir as 1 | -1]) {
          const exit = w.exitFrom(this.surface, side);
          const to = exit && this.exitTarget(exit);
          if (exit && to !== null) {
            this.startExit(t, exit, to);
            break;
          }
        }
        break;
      }
      default: {
        const friend = what.startsWith("seek:") ? w.ducks.find((d) => d.id === Number(what.slice(5))) : null;
        if (!friend) {
          console.warn(`[engine] unknown trigger "${what}"`);
        } else if (friend !== this && this.isGrounded()) {
          const side: 1 | -1 = this.x === friend.x ? 1 : sign(this.x - friend.x);
          this.startWalk(t, this.spotBeside(friend, side));
        }
      }
    }
  }
}
