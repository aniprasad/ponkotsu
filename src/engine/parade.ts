/**
 * Follow-the-leader: a leader announces a walk, the others line up behind it
 * and march along, until the leader forgets where it was going. Then the
 * line bunches up, everyone bumps into the one in front, and it falls apart.
 */
import type { Duck } from "./duck";
import { TUNING as T } from "./tuning";
import { clamp, pick, rand } from "./util";
import type { World } from "./world";

export type ParadePhase = "gather" | "march" | "lost" | "over";

export class Parade {
  phase: ParadePhase = "gather";
  /** The leader first, then the followers in line. */
  readonly members: Duck[];
  private phaseAt: number;
  private endX: number;
  private readonly speed: number;
  private readonly bumped = new Set<Duck>();

  constructor(
    private readonly world: World,
    leader: Duck,
    followers: Duck[],
    /** Which way it marches. */
    readonly dir: 1 | -1,
    t: number,
  ) {
    this.members = [leader, ...followers];
    this.phaseAt = t;
    const [min, max] = world.xRange(leader.metrics, leader.surface);
    this.endX = clamp(leader.x + dir * rand(T.parade.distance), min, max);
    this.speed = T.parade.speed * leader.pace;
    for (const member of this.members) member.joinParade(this, t);
    leader.dir = dir;
    leader.sayLine("lead", t, { other: followers[0] ?? null });
    followers.slice(0, T.parade.followLines).forEach((follower, i) => {
      world.later(0.8 + i * 0.7, () => {
        if (follower.parade === this && this.phase !== "over") follower.sayLine("follow", world.now, { other: leader });
      });
    });
  }

  get leader(): Duck {
    return this.members[0];
  }

  /** The overlay's origin or scale moved (p' = p·k + d): the march still ends at the same place on the screen. */
  remap(r: { k: number; dx: number }): void {
    this.endX = this.endX * r.k + r.dx;
  }

  /** Advances the parade. Returns when it next needs attention. */
  update(t: number): number {
    const step = t + 0.1;
    switch (this.phase) {
      case "gather": {
        const slots = this.slotsBehind(this.leader.x, 1);
        let lined = true;
        this.members.forEach((member, i) => {
          if (i === 0) return member.paradeMove(null, 0);
          const slot = this.clear(member, slots[i]);
          member.paradeMove(slot, member.walkSpeed() * T.parade.catchUp);
          if (Math.abs(member.x - slot) > 6) lined = false;
        });
        if (lined || t - this.phaseAt > T.parade.gatherFor) this.setPhase("march", t);
        return step;
      }
      case "march": {
        const leader = this.leader;
        // Clamped each time: if the screen shrinks, the march ends at the new edge (never on top of anyone).
        const end = this.clear(leader, leader.clampX(this.endX));
        leader.paradeMove(end, this.speed);
        this.follow(1, this.speed * T.parade.catchUp);
        if (Math.abs(leader.x - end) < 1 || this.blockedAhead()) this.getLost(t);
        return step;
      }
      case "lost": {
        // Followers don't notice at once: they bunch up and bump into the one in front, then back off a step.
        for (let i = 1; i < this.members.length; i++) {
          const member = this.members[i];
          if (!member.isParading()) continue;
          const prev = this.members[i - 1];
          if (this.bumped.has(member)) {
            member.paradeMove(this.clear(member, prev.x - this.dir * this.world.minGap(prev, member) * 1.05), this.speed);
            continue;
          }
          const target = this.clear(member, prev.x - this.dir * this.spacing(prev, member) * T.parade.bunch);
          member.paradeMove(target, this.speed * T.parade.catchUp);
          if (Math.abs(member.x - target) < 1.5) {
            this.bumped.add(member);
            member.jolt(t, i === 1 ? "!" : pick(["?", "!", null]), true);
          }
        }
        if (t - this.phaseAt > T.parade.lostFor) {
          this.disband(t, false);
          return Number.POSITIVE_INFINITY;
        }
        return step;
      }
      default:
        return Number.POSITIVE_INFINITY;
    }
  }

  /** A member was interrupted (poked, picked up, headache, removed...). */
  drop(duck: Duck, t: number): void {
    if (this.phase === "over") return;
    if (duck === this.leader) {
      // Without a leader there's no parade.
      this.disband(t, true, duck);
      return;
    }
    const i = this.members.indexOf(duck);
    if (i > 0) this.members.splice(i, 1);
    if (this.members.length < 2) this.disband(t, false, duck);
  }

  /** Followers move up behind the one in front, `squeeze` times the usual spacing. */
  private follow(squeeze: number, speed: number): void {
    for (let i = 1; i < this.members.length; i++) {
      const prev = this.members[i - 1];
      const member = this.members[i];
      if (!member.isParading()) continue;
      member.paradeMove(prev.x - this.dir * this.spacing(prev, member) * squeeze, speed);
    }
  }

  /** Where everyone would stand in line behind a leader at `x`. */
  private slotsBehind(x: number, squeeze: number): number[] {
    const slots = [x];
    for (let i = 1; i < this.members.length; i++) {
      const [min, max] = this.world.xRange(this.members[i].metrics, this.members[i].surface);
      slots.push(clamp(slots[i - 1] - this.dir * this.spacing(this.members[i - 1], this.members[i]) * squeeze, min, max));
    }
    return slots;
  }

  private spacing(a: Duck, b: Duck): number {
    return ((a.metrics.body + b.metrics.body) / 2) * T.parade.spacing;
  }

  /**
   * `x`, or else the nearest spot (forward first) where `member` doesn't stop
   * on top of anyone outside the parade staying put (a sleeper, say): it
   * walks on past them instead. Members may bunch up on each other.
   */
  private clear(member: Duck, x: number): number {
    const w = this.world;
    if (w.spotFree(member, x, this.members)) return x;
    return w.freeSpot(member, x, this.dir, this.members) ?? x;
  }

  /** Someone who isn't marching stands in the leader's way. */
  private blockedAhead(): boolean {
    const leader = this.leader;
    return this.world.ducks.some(
      (other) =>
        !this.members.includes(other) &&
        other.surface === leader.surface &&
        other.isGrounded() &&
        (other.x - leader.x) * this.dir > 0 &&
        (other.x - leader.x) * this.dir <= this.world.minGap(leader, other),
    );
  }

  /** The leader forgets where it was going. */
  private getLost(t: number): void {
    this.setPhase("lost", t);
    this.leader.paradeOver(t, "lost");
  }

  private setPhase(phase: ParadePhase, t: number): void {
    this.phase = phase;
    this.phaseAt = t;
  }

  /** Everyone stops. When it broke up early, the followers wonder why. */
  private disband(t: number, early: boolean, quitter: Duck | null = null): void {
    if (this.phase === "over") return;
    this.phase = "over";
    if (this.world.parade === this) this.world.parade = null;
    const chattiness = Math.max(0.25, this.leader.chattiness);
    this.world.coolDown("parade", rand(T.parade.every) / chattiness / this.leader.leading);
    for (const member of this.members) {
      if (member === quitter || !member.isParading()) continue;
      member.paradeOver(t, early ? "puzzled" : "done");
    }
  }
}
