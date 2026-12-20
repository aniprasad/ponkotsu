/**
 * Conversations: two or three characters stand together and take turns
 * saying the lines of a short script (already filled in for them), looking
 * at whoever is talking, then go their separate ways.
 */
import type { ChatScript } from "../skins";
import type { Duck } from "./duck";
import { TUNING as T } from "./tuning";
import { clamp } from "./util";
import type { World } from "./world";

export interface ChatOptions {
  /** Walk up to each other first (meetings), or talk where they stand (greetings). */
  approach: boolean;
  /** Afterwards: wander off, stand there, or do what they just agreed on. */
  after: "wander" | "idle" | NonNullable<ChatScript["after"]>;
  /** Where each member stands to talk (`Chat.plan`); planned on the first update if missing. */
  places?: (number | null)[];
}

export class Chat {
  /** Who is talking, or who talked last. */
  speaker: Duck | null = null;
  private line = -1;
  private nextAt: number;
  private over = false;
  private readonly startedAt: number;
  /** Where each member stands to talk (null: stays where it is). */
  private places: (number | null)[] | null = null;
  /** When to give up waiting for everyone to get there. */
  private approachUntil = Number.POSITIVE_INFINITY;
  /** Everyone is at their place (a third may still be walking in while the first two talk). */
  private gathered = false;

  constructor(
    private readonly world: World,
    /** The first one started it and speaks first; the second is who it walked up to. */
    readonly members: Duck[],
    private readonly lines: readonly string[],
    t: number,
    readonly options: ChatOptions,
  ) {
    this.nextAt = t + 0.35;
    this.startedAt = t;
  }

  /** Who `duck` looks at: whoever is talking, or (while it talks) the next speaker. */
  focusFor(duck: Duck): Duck {
    const n = this.members.length;
    if (this.speaker && this.speaker !== duck) return this.speaker;
    const next = this.members[(this.line + 1 + n) % n];
    return next !== duck ? next : this.members[(this.members.indexOf(duck) + 1) % n];
  }

  /** Advances the conversation. Returns when it next needs attention. */
  update(t: number): number {
    if (this.over) return Number.POSITIVE_INFINITY;
    if (this.options.approach && !this.gathered) {
      if (!this.places) {
        const places = this.options.places ?? Chat.plan(this.world, this.members) ?? this.members.map(() => null);
        this.places = places;
        // Enough time for the slowest of them to walk there, plus some slack.
        const walk = Math.max(
          0,
          ...this.members.map((member, i) => {
            const x = places[i];
            return x === null ? 0 : Math.abs(member.x - x) / (0.75 * member.walkSpeed());
          }),
        );
        this.approachUntil = this.startedAt + T.chat.approachTimeout + walk;
      }
      let waiting = false;
      let everyone = true;
      for (let i = 0; i < this.members.length; i++) {
        const member = this.members[i];
        const x = this.places[i];
        if (x === null) continue;
        // The same spot the member walks to (it settles exactly on it).
        const spot = member.clampX(x);
        if (Math.abs(member.x - spot) <= 1) continue;
        everyone = false;
        if (!this.world.spotFree(member, spot, this.members)) {
          // Someone settled there meanwhile: find other spots, or talk where they are
          // (if nobody stands on anyone), or call it off.
          const again =
            Chat.plan(this.world, this.members) ??
            (this.members.every((m) => this.world.spotFree(m, m.x, this.members)) ? this.members.map(() => null) : null);
          if (!again) {
            this.end(t, null);
            return Number.POSITIVE_INFINITY;
          }
          this.places = again;
          return t + 0.05;
        }
        member.approach(spot);
        // The first two start talking once they're both there; a third joins in late: it
        // only has to be there by its own first line.
        if (i < 2 ? this.line < 0 : this.line + 1 >= i) waiting = true;
      }
      this.gathered = everyone;
      if (waiting) {
        if (t > this.approachUntil) {
          this.end(t, null);
          return Number.POSITIVE_INFINITY;
        }
        this.nextAt = Math.max(this.nextAt, t + 0.3);
        return t + 0.25;
      }
    }
    if (t < this.nextAt) return this.gathered || !this.options.approach ? this.nextAt : Math.min(this.nextAt, t + 0.25);

    this.line++;
    if (this.line >= this.lines.length) {
      this.finish(t);
      return Number.POSITIVE_INFINITY;
    }
    const speaker = this.members[this.line % this.members.length];
    const text = this.lines[this.line];
    const C = T.chat;
    const duration = clamp(C.lineBase + text.length * C.linePerChar, C.lineMin, C.lineMax);
    this.speaker = speaker;
    speaker.speak(text, t, duration);
    this.nextAt = t + duration + C.pause;
    return this.nextAt;
  }

  /** `quitter` was interrupted (poked, picked up, headache, removed): the others are left wondering. */
  abort(quitter: Duck, t: number): void {
    this.end(t, quitter);
  }

  /**
   * The characters changed size: places still being walked to were planned
   * with the old gaps, so plan them again (or call it off if there's no room
   * now). Once everyone is there, they talk where they stand.
   */
  refit(t: number): void {
    if (this.over || !this.options.approach || this.gathered || !this.places) return;
    const again = Chat.plan(this.world, this.members);
    if (again) this.places = again;
    else this.end(t, null);
  }

  /**
   * Where everyone stands to talk, or null if there's no room: the partner
   * (second member) stays put; the starter comes up beside it, on the side it
   * comes from if that spot is free; a third member stands at whichever free
   * end of the pair is nearer to it (so it doesn't walk through them). Spots
   * taken by anyone else (standing, chatting, asleep...), or that someone is
   * on their way to, aren't used.
   */
  static plan(world: World, members: readonly Duck[]): (number | null)[] | null {
    const [starter, partner, third] = members;
    // Only characters on the same surface (floor or window top) talk together.
    if (members.some((duck) => duck.surface !== partner.surface)) return null;
    // A free spot it can get to soon enough: the starter before the first line, a third
    // (who joins in late) before its own.
    const fits = (duck: Duck, x: number, within: number) =>
      duck.canStandAt(x) &&
      world.spotFree(duck, x, members, true) &&
      Math.abs(duck.x - x) / (0.85 * duck.walkSpeed() * T.chat.approachHurry) <= within;
    if (!world.spotFree(partner, partner.x, members)) return null;
    const near: 1 | -1 = starter.x >= partner.x ? 1 : -1;
    const side = ([near, -near] as (1 | -1)[]).find((s) =>
      fits(starter, partner.x + s * world.gap(partner, starter), T.chat.maxApproach),
    );
    if (side === undefined) return null;
    const starterX = partner.x + side * world.gap(partner, starter);
    if (!third) return [starterX, null];
    const ends = [partner.x - side * world.gap(partner, third), starterX + side * world.gap(starter, third)].filter((x) =>
      fits(third, x, T.chat.joinWithin),
    );
    if (ends.length === 0) return null;
    const thirdX = ends.reduce((a, b) => (Math.abs(b - third.x) < Math.abs(a - third.x) ? b : a));
    return [starterX, null, thirdX];
  }

  /** Let everyone out of the chat before starting any shared activity. */
  private finish(t: number): void {
    this.over = true;
    this.world.endChat(this);
    const sorted = [...this.members].sort((a, b) => a.x - b.x);
    sorted.forEach((member, i) => {
      const side = this.options.after !== "wander" ? 0 : i === 0 ? -1 : i === sorted.length - 1 ? 1 : 0;
      member.chatOver(t, side);
    });
    this.world.social.finishedChat(this.members, this.options.after, t);
  }

  private end(t: number, quitter: Duck | null): void {
    if (this.over) return;
    this.over = true;
    this.world.endChat(this);
    this.members
      .filter((member) => member !== quitter)
      .forEach((member, i) => member.chatAborted(t, i === 0 ? quitter : null));
  }
}
