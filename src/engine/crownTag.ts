/** Crown Tag: follow a character with a crown and a score, never a new hit area. */
import type { Duck } from "./duck";
import type { Area } from "./surfaces";
import { TUNING as T } from "./tuning";
import type { GameState } from "./types";
import { clamp, pick, rand } from "./util";
import { div, style, type Box } from "./view";
import type { World } from "./world";

/** A falling character is caught rather than poked. A passer can be hidden behind a friend. */
function playable(duck: Duck): boolean {
  return duck.present && duck.isGrounded() && !duck.isPassing();
}

export class CrownTag {
  readonly id = "crownTag";
  /** The score stays with the last player during a solo wait, but there's no crown to tag. */
  carrier: Duck | null = null;
  private waiting = false;
  private until = 0;
  private score = 0;
  private streak = 0;
  private readonly board = div("crown-tag");
  private readonly crown = div("crown-tag-crown");
  private readonly sign = div("crown-tag-sign");
  private readonly label = div("crown-tag-score");
  private readonly time = div("crown-tag-time");
  private readonly crownBox: Box;
  private readonly signBox: Box = { left: 0, top: 0, width: 0, height: 0 };

  constructor(private readonly world: World, layer: HTMLElement, private readonly changed: () => void) {
    this.sign.append(this.label, this.time);
    this.board.append(this.crown, this.sign);
    layer.append(this.board);
    this.crownBox = { left: 0, top: 0, width: this.crown.offsetWidth, height: this.crown.offsetHeight };
  }

  state(): GameState {
    return { id: this.id, score: this.score, streak: this.streak };
  }

  get target(): Duck | null {
    return this.waiting ? null : this.carrier;
  }

  private move(t: number): void {
    const others = this.world.ducks.filter((d) => d !== this.carrier && playable(d));
    if (others.length) {
      this.carrier = pick(others);
      this.waiting = false;
    } else if (this.carrier && playable(this.carrier)) {
      this.waiting = !this.waiting;
    } else {
      this.carrier = null;
      this.waiting = false;
    }
    this.until = t + (this.waiting ? rand(T.crownTag.soloGap) : T.crownTag.duration);
  }

  private breakStreak(): void {
    if (!this.streak) return;
    this.streak = 0;
    this.changed();
  }

  poke(duck: Duck, t: number): void {
    // A release can arrive just after the deadline but before the next engine tick.
    if (duck !== this.target || t >= this.until) {
      this.breakStreak();
      return;
    }
    this.score++;
    this.streak++;
    this.move(t);
    this.changed();
  }

  /** When idle, wake only for the next whole second on the clock or the end of a solo wait. */
  update(t: number): number {
    if (!this.carrier || !playable(this.carrier)) {
      this.move(t);
    } else if (t >= this.until) {
      if (!this.waiting) this.breakStreak();
      this.move(t);
    }
    if (!this.carrier) {
      if (!this.board.hidden) this.board.hidden = true;
      return Infinity;
    }
    if (this.board.hidden) this.board.hidden = false;
    if (this.crown.hidden !== this.waiting) this.crown.hidden = this.waiting;
    const seconds = Math.ceil(this.until - t);
    const time = this.waiting ? "Wait" : `${seconds}s`;
    if (this.time.textContent !== time) {
      this.time.textContent = time;
      this.time.classList.toggle("last", !this.waiting && seconds === 1);
    }
    const label = `Score ${this.score} · Streak ${this.streak}`;
    if (this.label.textContent !== label) {
      this.label.textContent = label;
      this.signBox.width = this.sign.offsetWidth;
      this.signBox.height = this.sign.offsetHeight;
    }
    return this.waiting ? this.until : this.until - seconds + 1;
  }

  /** Above the current pose, with the sign beside the crown on high window tops. */
  place(headX: number, top: number, area: Area): void {
    const crown = this.crownBox;
    const sign = this.signBox;
    const margin = 4;
    const left = area.x0 + margin;
    const right = area.x1 - margin;
    const ceiling = area.y0 + margin;
    crown.left = clamp(Math.round(headX - crown.width / 2), left, right - crown.width);
    crown.top = Math.max(ceiling, Math.round(top) - crown.height);
    const above = (this.waiting ? Math.round(top) : crown.top) - margin - sign.height;
    let x = headX - sign.width / 2;
    if (above < ceiling) {
      x = headX < (left + right) / 2 ? crown.left + crown.width + margin : crown.left - sign.width - margin;
    }
    sign.left = clamp(Math.round(x), left, right - sign.width);
    sign.top = Math.max(ceiling, above);
    style(this.crown, "transform", `translate(${crown.left}px, ${crown.top}px)`);
    style(this.sign, "transform", `translate(${sign.left}px, ${sign.top}px)`);
  }

  /** Speech bubbles can move around the game just as they do around older bubbles. */
  obstacles(): Box[] {
    if (!this.carrier) return [];
    return this.waiting ? [this.signBox] : [this.signBox, this.crownBox];
  }

  remove(): void {
    this.board.remove();
  }
}
