/**
 * Whether the user is around, from the OS idle time only (`Engine.setUserIdle`:
 * seconds since the last keyboard or mouse input, never which keys).
 *
 * - Away (no input for `activity.awayAfter`): with `activityAwareness`,
 *   everyone gets sleepier (naps come sooner and last until the user is back,
 *   nap-near reaches further, musings, chats and walks fade out).
 * - Back (input again): sleepers wake one by one, the others perk up, and one
 *   or two say hello (at most one such moment per `welcomeCooldown`).
 * - Busy (a long stretch of use without being away): with `breakReminders`,
 *   one of them gently suggests a break, after `breakEvery` minutes of it
 *   and then at most once per `breakEvery` minutes.
 *
 * Reports are only looked at in the engine's own ticks (which come at least
 * every `loop.maxSleepMs`), so a report never asks for a frame by itself.
 */
import type { Duck } from "./duck";
import { TUNING as T } from "./tuning";
import { chance, clamp, rand } from "./util";
import type { World } from "./world";

const A = T.activity;

export class Presence {
  /** OS idle seconds as last reported (null: unknown), and a dev override (`debug.setIdle`). */
  reported: number | null = null;
  override: number | null = null;
  /** The user has been away since this engine time, or null (here, or unknown). */
  private awaySince: number | null = null;
  /** The characters are acting on it (away naps): away, with `activityAwareness` on. */
  private sleepy = false;
  /** When the current stretch of use began (engine time), or null (away or unknown). */
  private usingSince: number | null = null;
  private welcomedAt = Number.NEGATIVE_INFINITY;
  private nudgedAt = Number.NEGATIVE_INFINITY;
  /** Bumped when the user leaves or comes back, so hellos planned for an earlier moment are dropped. */
  private moment = 0;
  private dirty = true;
  private checkAt = 0;

  constructor(private readonly world: World) {}

  /** The idle seconds in use: the dev override, else the latest report. */
  idle(): number | null {
    return this.override ?? this.reported;
  }

  /** Something to look at again (a report, an option): done on the next tick. */
  changed(): void {
    this.dirty = true;
  }

  /** Away naps are on: the user is away and `activityAwareness` is on. */
  isSleepy(): boolean {
    return this.sleepy;
  }

  /** Away for a long while (`activity.deepAfter`): sleepers barely move (the "Zzz" at `deepZzzFps`). */
  isDeep(): boolean {
    return this.sleepy && (this.idle() ?? 0) >= A.deepAfter;
  }

  /** How sleepy being away makes everyone: 0 (the user is here) to 1, reached `awayRamp` after `awayAfter`. */
  level(): number {
    if (!this.sleepy) return 0;
    const idle = this.idle();
    return idle === null ? 0 : clamp((idle - A.awayAfter) / A.awayRamp, 0, 1);
  }

  /** Called every tick: cheap unless a report came in or a check is due. */
  tick(t: number): void {
    if (!this.dirty && t < this.checkAt) return;
    this.dirty = false;
    this.checkAt = t + A.checkEvery;
    const idle = this.idle();
    let back = false;
    if (idle === null) {
      this.awaySince = null;
      this.usingSince = null;
    } else if (idle >= A.awayAfter) {
      this.awaySince ??= t;
      this.usingSince = null;
    } else {
      if (this.awaySince !== null) back = idle < A.backBelow;
      this.awaySince = null;
      this.usingSince ??= t;
    }
    const sleepy = this.awaySince !== null && this.world.options.activityAwareness;
    if (sleepy !== this.sleepy) {
      this.sleepy = sleepy;
      if (sleepy) this.goneAway(t);
      else this.returned(t, back && this.world.options.activityAwareness);
    }
    this.checkBusy(t);
  }

  /** The user just left: everyone's next nap comes soon (one by one). */
  private goneAway(t: number): void {
    this.moment++;
    for (const duck of this.world.ducks) duck.userAway(t);
  }

  /**
   * Away naps are over: sleepers wake up one by one. When the user is `back`
   * (and not too soon after the last time), the others perk up and one or
   * two say hello, whoever is ready first.
   */
  private returned(t: number, back: boolean): void {
    const w = this.world;
    this.moment++;
    // Someone's here again: nobody is drowsy for want of company (see `nap.drowsyAfter`), and the first moments
    // stay calm (no chats or parades yet: the hellos are the moment).
    if (back) {
      w.lastInteraction = t;
      w.quietUntil = Math.max(w.quietUntil, t + A.calmAfterBack);
    }
    const welcome = back && t - this.welcomedAt >= A.welcomeCooldown;
    if (welcome) this.welcomedAt = t;
    const ready: { duck: Duck; at: number }[] = [];
    for (const duck of w.ducks) {
      const at = duck.userBack(t, welcome);
      if (at !== null) ready.push({ duck, at });
    }
    if (!welcome || ready.length === 0) return;
    ready.sort((a, b) => a.at - b.at);
    const said = new Set<Duck>();
    const first = Math.max(t + rand(A.welcomeIn), ready[0].at);
    this.welcomeLine(ready[0].duck, first, said);
    if (ready.length > 1 && chance(A.secondChance)) {
      this.welcomeLine(ready[1].duck, Math.max(first + rand(A.secondAfter), ready[1].at), said);
    }
  }

  /**
   * A hello at `at` from `duck`, or from another free character if it's
   * busy by then (never twice from the same one: `said`). The two hellos of
   * a moment may come close together, but they count as unprompted lines:
   * with two such bubbles already up it waits a little (up to
   * `welcomeWait`). Dropped if the user left again meanwhile.
   */
  private welcomeLine(duck: Duck, at: number, said: Set<Duck>, deadline = at + A.welcomeWait): void {
    const w = this.world;
    const moment = this.moment;
    w.later(at - w.now, () => {
      if (moment !== this.moment || !w.options.activityAwareness) return;
      const t = w.now;
      const free = (d: Duck) => d.present && d.isFree() && !d.bubble.visible && !said.has(d);
      const speaker = free(duck) ? duck : w.ducks.find(free);
      if (!speaker || !w.ambientRoom()) {
        if (t + 0.5 <= deadline) this.welcomeLine(duck, t + 0.5, said, deadline);
        return;
      }
      const text = speaker.line("welcomeBack");
      if (!text) return;
      said.add(speaker);
      speaker.say(text, t, A.welcomeFor, "say", true);
      w.noteAmbient(t);
    });
  }

  /**
   * A long stretch of use (`breakEvery` minutes, and as long since the last
   * nudge): one free character suggests a break (when the line budget
   * allows; else soon after). The option applies live, to the stretch
   * already under way.
   */
  private checkBusy(t: number): void {
    const w = this.world;
    if (!w.options.breakReminders || this.usingSince === null) return;
    const every = breakSeconds(w);
    if (t - this.usingSince < every || t - this.nudgedAt < every) return;
    const free = w.ducks.filter((duck) => duck.isFree() && !duck.bubble.visible);
    if (free.length === 0) return;
    const speaker = free[Math.floor(Math.random() * free.length)];
    if (speaker.sayLine("breakNudge", t, { ambient: true, duration: A.nudgeFor })) this.nudgedAt = t;
  }

  /** A snapshot for the dev tools (seconds). */
  describe(t: number): Record<string, unknown> {
    const every = breakSeconds(this.world);
    return {
      idle: this.idle(),
      override: this.override,
      away: this.awaySince !== null,
      sleepy: this.sleepy,
      level: Math.round(this.level() * 100) / 100,
      awayFor: this.awaySince === null ? null : Math.round(t - this.awaySince),
      usingFor: this.usingSince === null ? null : Math.round(t - this.usingSince),
      welcomeReadyIn: Math.max(0, Math.round(this.welcomedAt + A.welcomeCooldown - t)),
      nudgeIn:
        this.usingSince === null
          ? null
          : Math.max(0, Math.round(Math.max(this.usingSince + every, this.nudgedAt + every) - t)),
    };
  }
}

/** The break-reminder interval in seconds: both the stretch before a nudge and the least time between two. */
function breakSeconds(world: World): number {
  return world.options.breakEvery * 60;
}
