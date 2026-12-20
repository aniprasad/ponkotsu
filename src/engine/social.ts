/**
 * Group life: what characters do because of each other. Greeting newcomers,
 * comforting a friend with a headache, catching yawns and napping together,
 * jumping when a neighbour is poked, bumping and bonking into each other,
 * watching and cheering when one is thrown, 3-way chats, follow-the-leader,
 * musings and late-night grumbles.
 *
 * Everything here runs on events (or when a character decides what to do
 * next), never every frame, so a quiet desktop costs nothing. Chances scale
 * with the characters' chattiness (or sleepiness), and cooldowns plus the
 * world's ambient-line budget keep it from getting chatty.
 */
import type { ChatOptions } from "./chat";
import type { Duck } from "./duck";
import { Parade } from "./parade";
import { AFTER_COMFORT, IN_JOKES } from "./phrases";
import type { Surface } from "./surfaces";
import { TUNING as T } from "./tuning";
import { chance, clamp, pick, pickWeightedItem, rand, shuffled } from "./util";
import type { PickedChat } from "./voice";
import type { World } from "./world";

export type VisitPurpose = "comfort" | "nap";

interface Friendship {
  closeness: number;
  helper: number | null;
  joke: string[];
}

export class Social {
  private readonly friends = new Map<string, Friendship>();

  constructor(private readonly world: World) {}

  // --------------------------------------------------------- friendships

  /** By individual, not skin. Only completed moments count, never an attempted visit or an interrupted chat. */
  private together(a: Duck, b: Duck, comfort = false): Friendship {
    const key = this.world.pairKey("friends", a, b);
    const bond = this.friends.get(key) ?? { closeness: 0, helper: null, joke: pick(IN_JOKES) };
    bond.closeness = Math.min(T.friendship.max, bond.closeness + (comfort ? T.friendship.comfort : 1));
    if (comfort) bond.helper = a.id;
    this.friends.set(key, bond);
    return bond;
  }

  forget(duck: Duck): void {
    for (const other of this.world.ducks) this.friends.delete(this.world.pairKey("friends", duck, other));
  }

  private closeness(a: Duck, b: Duck): number {
    return this.friends.get(this.world.pairKey("friends", a, b))?.closeness ?? 0;
  }

  /** A stroll still gives newcomers a chance. */
  companion(duck: Duck): Duck | undefined {
    const candidates = this.world.ducks
      .filter((other) => other.surface === duck.surface && this.world.canChat(duck, other))
      .map((other) => ({ other, weight: 1 + this.closeness(duck, other) }));
    return pickWeightedItem(candidates)?.other;
  }

  reunion(a: Duck, b: Duck, recent: readonly string[]): PickedChat | null {
    const key = this.world.pairKey("friends", a, b);
    const bond = this.friends.get(key);
    if (!bond) return null;
    if (bond.helper !== null) {
      return { key: `comfort:${key}`, lines: bond.helper === a.id ? AFTER_COMFORT.helper : AFTER_COMFORT.patient };
    }
    if (bond.closeness < T.friendship.jokeAfter || recent[0] === key || !chance(T.friendship.jokeChance)) return null;
    return { key, lines: bond.joke };
  }

  finishedChat(members: Duck[], after: ChatOptions["after"], t: number): void {
    if (after === "idle") return; // A hello from across the screen.
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const bond = this.together(members[i], members[j]);
        if (members.length === 2) bond.helper = null;
      }
    }
    if (after === "wander" || t < this.world.quietUntil) return;
    const [first] = members;
    if (!members.every((d) => d.isFree() && d.surface === first.surface && this.world.spotFree(d, d.x))) return;
    if (after === "nap") {
      first.startSleep(t);
      for (const other of members.slice(1)) other.startSleep(t, first);
    } else if (!this.world.presence.isSleepy()) {
      this.startParade(first, t, false, members);
    }
  }

  // ------------------------------------------------------------- arrivals

  /** Someone is dropping in or being thrown about: everyone else watches it. */
  watch(duck: Duck, until: number): void {
    this.world.spectacle = { duck, until };
  }

  /** A character finished falling. Newcomers get greeted. */
  landed(duck: Duck, t: number, arriving: boolean, inviter?: Duck): void {
    const spectacle = this.world.spectacle;
    if (spectacle?.duck === duck) spectacle.until = t + T.social.watchFor;
    if (arriving) this.greet(duck, inviter);
  }

  private greet(newcomer: Duck, inviter?: Duck): void {
    const w = this.world;
    if (!w.ready("greet")) return;
    const host = inviter?.isFree() && inviter.surface === newcomer.surface ? inviter : null;
    const greeter = host ?? this.nearest(newcomer, (duck) => duck.isFree(), T.social.greetRange);
    if (!greeter || (!host && !chance(T.social.greetChance * greeter.chattiness))) return;
    w.coolDown("greet", T.social.greetCooldown);
    w.later(rand(T.social.greetDelay), () => {
      if (!greeter.isFree() || !newcomer.isFree() || greeter.surface !== newcomer.surface) return;
      const hello = greeter.line("greet", newcomer);
      if (!hello) return;
      const reply = newcomer.line("greetReply", greeter);
      w.beginChat([greeter, newcomer], reply ? [hello, reply] : [hello], w.now, { approach: false, after: "idle" });
    });
  }

  /** A character is saying goodbye: the others look at it. */
  leaving(duck: Duck, t: number): void {
    this.watch(duck, t + T.social.byeFor + T.leave.duration);
  }

  // ------------------------------------------------------------- comfort

  /** Someone got a headache: a friend may come over to keep it company (if it can get there in time). */
  headacheStarted(sufferer: Duck): void {
    const w = this.world;
    w.later(rand(T.social.comfortDelay), () => {
      const key = `comfort:${sufferer.id}`;
      if (sufferer.activity !== "headache" || sufferer.comforter || !sufferer.present || !w.ready(key)) return;
      // Only someone who'd arrive well before it's better anyway: the nearest such friend, where the keenest
      // comforters (`comforting`) count as nearer and are willing to walk further.
      const left = sufferer.headacheLeft(w.now);
      const friend = this.nearest(
        sufferer,
        (duck) => {
          if (!duck.isFree() || duck.meter >= T.headache.recover) return false;
          const walk = Math.max(0, Math.abs(duck.x - sufferer.x) - w.gap(duck, sufferer)) / (duck.walkSpeed() * 1.15);
          return walk <= Math.min(T.social.comfortMaxTravel * duck.comforting, left * 0.8);
        },
        T.social.comfortRange,
        (duck) => duck.comforting * (1 + this.closeness(duck, sufferer) * T.friendship.reach),
      );
      if (!friend || !chance(T.social.comfortChance * friend.chattiness * friend.comforting)) return;
      if (!friend.visit(sufferer, "comfort", w.now)) return;
      w.coolDown(key, T.social.comfortCooldown);
      sufferer.comforter = friend;
    });
  }

  /** A friend walked up to someone: comfort it, or lie down next to it. */
  visitArrived(visitor: Duck, target: Duck, purpose: VisitPurpose, t: number): void {
    const w = this.world;
    this.together(visitor, target, purpose === "comfort");
    if (purpose === "nap") {
      visitor.startSleep(t, target);
      return;
    }
    const stay = rand(T.social.comfortStay);
    visitor.stayFor(stay);
    target.comfortedUntil = t + stay;
    visitor.sayLine("comfort", t, { other: target, duration: 2.4 });
    w.later(2.7, () => {
      if (target.activity === "headache" && target.comforter === visitor) {
        target.sayLine("comforted", w.now, { other: visitor, duration: 2.2 });
      }
    });
  }

  // ---------------------------------------------------------- yawns, naps

  /** Someone yawned: friends nearby may catch it (and that one may spread it a little further). */
  yawned(yawner: Duck, generation: number): void {
    if (generation >= T.yawn.generations) return;
    const w = this.world;
    for (const other of w.ducks) {
      if (other === yawner || other.surface !== yawner.surface || !other.isFree() || !other.canYawn()) continue;
      if (Math.abs(other.x - yawner.x) > T.yawn.catchRange) continue;
      if (!chance(T.yawn.catchChance * other.sleepiness())) continue;
      w.later(rand(T.yawn.catchDelay), () => {
        if (other.isFree() && other.canYawn()) other.catchYawn(w.now, yawner, generation + 1);
      });
    }
  }

  /** Someone sleepy may lie down next to a friend who's already asleep (reaching further while the user is away). Returns true if it's going. */
  napNear(duck: Duck, t: number): boolean {
    if (!chance(T.nap.nearChance * clamp(duck.sleepiness(), 0.25, 1.6))) return false;
    const range = T.nap.nearRange * (1 + this.world.presence.level() * T.activity.nearReach);
    const sleeper = this.nearest(
      duck,
      (other) => other.activity === "sleep",
      range,
      (other) => 1 + this.closeness(duck, other) * T.friendship.reach,
    );
    return sleeper !== null && duck.visit(sleeper, "nap", t);
  }

  // -------------------------------------------------------------- startle

  /** A character was poked: its neighbours jump, then theirs, a little later each. */
  poked(source: Duck): void {
    const w = this.world;
    const shaken = new Set<Duck>([source]);
    const spread = (from: Duck, generation: number) => {
      if (generation >= T.social.startleGenerations) return;
      const near = w.ducks
        .filter(
          (duck) =>
            !shaken.has(duck) &&
            duck.surface === from.surface &&
            duck.isGrounded() &&
            Math.abs(duck.x - from.x) <= (T.social.startleRange * (duck.metrics.body + from.metrics.body)) / 2,
        )
        .sort((a, b) => Math.abs(a.x - from.x) - Math.abs(b.x - from.x));
      near.forEach((duck, i) => {
        shaken.add(duck);
        w.later(T.social.startleDelay + i * T.social.startleStep, () => {
          if (duck.startle(w.now)) spread(duck, generation + 1);
        });
      });
    };
    spread(source, 0);
  }

  // ---------------------------------------------------------- pass, bump, bonk

  /**
   * A walker reached someone it isn't going to chat with. Usually it walks on
   * past (they glance at each other as it goes by); sometimes it bumps into
   * them, or thinks better of it and turns back. Sleepers are never bumped.
   * Returns true if the walker keeps walking.
   */
  encounter(walker: Duck, other: Duck, t: number): boolean {
    const S = T.social;
    // It can't stop on top of someone it's squeezing past: it goes on past this one too.
    if (walker.isPassing()) return this.pass(walker, other, t);
    // Caught up with someone walking the same way: it stops behind them.
    if (other.heading() === walker.dir) {
      walker.halt(t);
      return false;
    }
    if (other.activity === "sleep") {
      if (chance(0.5 * walker.chattiness)) walker.sayLine("tiptoe", t, { other, ambient: true, kind: "think" });
      if (chance(S.sleeperPass)) return this.pass(walker, other, t);
      walker.turnBack(t);
      return false;
    }
    const roll = Math.random();
    if (roll < S.passChance) return this.pass(walker, other, t);
    if (roll < S.passChance + S.bumpChance) this.bump(walker, other, t);
    else walker.turnBack(t);
    return false;
  }

  /** The walker goes on past `other`, drawn behind it, and they glance at each other. */
  private pass(walker: Duck, other: Duck, t: number): boolean {
    const w = this.world;
    w.startPass(walker, other);
    // About as long as they overlap (the walker hurries a little).
    const speed = Math.max(walker.walkSpeed() * T.social.passHurry, T.social.passMinSpeed);
    const seconds = clamp((2 * w.minGap(walker, other)) / speed, 1, 5);
    walker.notice(other, t, seconds);
    if (other.activity !== "sleep") other.notice(walker, t, seconds + 0.5);
    return true;
  }

  /** The walker walks right into `other`. */
  private bump(walker: Duck, other: Duck, t: number): void {
    const w = this.world;
    walker.bump(t, other);
    const key = w.pairKey("bump", walker, other);
    if (w.ready(key) && chance(T.social.bumpLineChance * walker.chattiness)) {
      if (walker.sayLine("bump", t, { other, ambient: true })) w.coolDown(key, T.social.bumpCooldown);
    }
    if (other.isFree()) {
      other.nudged(t, walker);
      if (chance(T.social.bumpReplyChance * other.chattiness)) {
        w.later(0.35, () => {
          if (other.isFree() && !other.bubble.visible) other.say(pick(["!", "?"]), w.now);
        });
      }
    }
  }

  /** A thrown character hit someone standing. */
  bonk(thrower: Duck, target: Duck, t: number): void {
    target.bonked(t, thrower);
    thrower.bounceOff(target);
  }

  // ------------------------------------------------------- watch, cheer

  pickedUp(duck: Duck): void {
    this.watch(duck, Number.POSITIVE_INFINITY);
  }

  /** Someone was let go. A good throw gets a cheer or two. */
  thrown(duck: Duck, speed: number): void {
    const w = this.world;
    this.watch(duck, Number.POSITIVE_INFINITY);
    if (speed < T.social.cheerMinSpeed || !w.ready("cheer")) return;
    w.coolDown("cheer", T.social.cheerCooldown);
    let fans = 0;
    for (const fan of shuffled(w.ducks)) {
      if (fans >= T.social.cheerMax) break;
      if (fan === duck || !fan.isFree() || !chance(T.social.cheerChance * fan.chattiness)) continue;
      fans++;
      w.later(rand(T.social.cheerDelay), () => {
        if (fan.isFree() && duck.present) fan.cheer(w.now, duck);
      });
    }
  }

  // ---------------------------------------------------------------- chats

  /** A walker met someone it can chat with: a third friend nearby may join in. */
  meet(walker: Duck, partner: Duck, t: number): boolean {
    const w = this.world;
    // With a quieter setting, some meetings don't become a chat: the walker passes, bumps or turns back instead.
    if (!chance(w.talkScale())) {
      w.coolDownPair(walker, partner, T.chat.skipCooldown);
      return false;
    }
    const third = this.nearest(
      partner,
      (duck) => duck !== walker && w.canChat(duck, walker) && w.canChat(duck, partner),
      T.chat.threeRange * w.gap(walker, partner),
    );
    if (third && chance((T.chat.threeChance * (walker.chattiness + partner.chattiness + third.chattiness)) / 3)) {
      if (w.startChat([walker, partner, third], t)) return true;
    }
    return w.startChat([walker, partner], t) !== null;
  }

  // ---------------------------------------------------------- idle ideas

  /**
   * An idle character is deciding what to do next: maybe lead a parade, or
   * think out loud. Returns true if it started something.
   */
  idleIdea(duck: Duck, t: number): boolean {
    if (this.startParade(duck, t, false)) return true;
    const night = this.world.night();
    if (night > 0.3 && duck.remarkReady(t) && chance(T.night.lineChance * night * duck.chattiness)) {
      if (duck.sayLine("lateNight", t, { ambient: true, kind: "think" })) duck.remarked(t, T.night.lineEvery);
      return false;
    }
    // Musings: a lone character thinks out loud; in a crowd each one does so less. Up on a window, often about the view.
    const crowd = duck.crowd(T.social.museCrowd);
    if (duck.remarkReady(t) && chance((T.social.museChance * duck.chattiness) / crowd)) {
      const [min, max] = T.social.remarkEvery;
      const category = duck.surface.kind === "window" && chance(T.windows.museShare) ? "windowMuse" : "muse";
      if (duck.sayLine(category, t, { ambient: true, kind: "think" })) duck.remarked(t, [min * crowd, max * crowd]);
    }
    return false;
  }

  /** Chat partners have already agreed to march, but still need room and a break between parades. */
  startParade(leader: Duck, t: number, force: boolean, invited?: Duck[]): boolean {
    const w = this.world;
    if (w.parade || !leader.isFree()) return false;
    if (!force && (t < w.quietUntil || !w.ready("parade"))) return false;
    const agreed = force || invited !== undefined;
    if (!agreed && !chance(T.parade.chance * leader.chattiness * leader.leading)) return false;
    const willing = (invited ?? w.ducks)
      .filter(
        (duck) =>
          duck !== leader &&
          duck.surface === leader.surface &&
          duck.isFree() &&
          Math.abs(duck.x - leader.x) <= T.parade.joinRange &&
          (agreed || chance(T.parade.joinChance * clamp(duck.chattiness, 0.3, 1.2))),
      )
      .sort((a, b) => Math.abs(a.x - leader.x) - Math.abs(b.x - leader.x));
    // It marches away from its followers, so only those already behind it join
    // (anyone in front would have to walk back past the leader), and it needs
    // room to march: the way with the most followers behind, the roomier on a tie.
    const [min, max] = w.xRange(leader.metrics, leader.surface);
    const room = (d: 1 | -1) => (d > 0 ? max - leader.x : leader.x - min);
    const behind = (d: 1 | -1) => willing.filter((duck) => (duck.x - leader.x) * d < 0);
    const ways = ([1, -1] as const).filter((d) => room(d) >= T.parade.distance[0] && behind(d).length > 0);
    if (ways.length === 0) return false;
    const dir = ways.reduce((a, b) => {
      const more = behind(b).length - behind(a).length;
      return more > 0 || (more === 0 && room(b) > room(a)) ? b : a;
    });
    w.parade = new Parade(w, leader, behind(dir).slice(0, 4), dir, t);
    return true;
  }

  // ------------------------------------------------------------- climbing

  /** Who may climb onto a window by itself now: free characters standing about on a floor. */
  private climbers(): Duck[] {
    return this.world.ducks.filter((d) => d.isFree() && d.activity === "idle" && d.surface.kind === "floor");
  }

  /**
   * How keen the possible climbers are, for the chance of a climb now: their
   * `heights`, averaged with the weights they're picked by (exactly 1 when
   * they're all 1). With the pick weights times `heights` too, each one's own
   * climbs scale with its own `heights`, and the others' stay as they were.
   * 0 when nobody can climb.
   */
  climbLean(): number {
    let weights = 0;
    let keen = 0;
    for (const duck of this.climbers()) {
      const weight = climbWeight(duck);
      weights += weight;
      keen += weight * duck.heights;
    }
    return weights > 0 ? keen / weights : 0;
  }

  /**
   * Who climbs onto a window by itself, and where (`climbWindows`): a free
   * character standing on a floor (`force`, or one picked at random, bouncier
   * ones and those fond of heights more often), and the nearest window top on
   * its own screen within reach with a free spot for it. Never the window the
   * user is using, nor one that's moving. Null if nobody can.
   */
  planClimb(force: Duck | null): { duck: Duck; part: Surface; x: number } | null {
    const w = this.world;
    const candidates = force ? [force] : this.climbers();
    const pickedOne = pickWeightedItem(candidates.map((duck) => ({ duck, weight: climbWeight(duck) * duck.heights })));
    const duck = pickedOne?.duck;
    if (!duck || duck.surface.kind !== "floor" || !duck.isGrounded()) return null;
    const C = T.climb;
    const screen = w.areaOf(duck.surface);
    let best: { duck: Duck; part: Surface; x: number } | null = null;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const part of w.parts) {
      const info = w.windowInfo(part.window);
      if (!info || !info.eligible || info.focused || info.moving || info.transient || info.maximized || info.fullscreen) continue;
      const height = duck.y - part.y;
      if (height < C.minHeight || height > C.maxHeight || w.areaOf(part) !== screen) continue;
      const [min, max] = w.xRange(duck.metrics, part);
      const x = w.freeSpot(duck, clamp(duck.x, min, max), 0, [], true, part);
      if (x === null || Math.abs(x - duck.x) > C.maxDistance) continue;
      const cost = Math.abs(x - duck.x) + height * 0.5;
      if (cost < bestCost) [best, bestCost] = [{ duck, part, x }, cost];
    }
    return best;
  }

  /**
   * The closest character on the same surface within `range` (px, along it)
   * that passes `filter`. With `reach`, each one's distance counts divided by
   * it (and so does the range): the keen ones count as nearer.
   */
  private nearest(from: Duck, filter: (duck: Duck) => boolean, range: number, reach?: (duck: Duck) => number): Duck | null {
    let best: Duck | null = null;
    let bestDistance = range;
    for (const duck of this.world.ducks) {
      if (duck === from || duck.surface !== from.surface || !filter(duck)) continue;
      const distance = reach ? Math.abs(duck.x - from.x) / reach(duck) : Math.abs(duck.x - from.x);
      if (distance <= bestDistance) {
        best = duck;
        bestDistance = distance;
      }
    }
    return best;
  }
}

/** How likely a free character is to be the one who climbs (before `heights`): bouncier ones more often. */
function climbWeight(duck: Duck): number {
  return Math.max(0.1, duck.bounciness);
}
