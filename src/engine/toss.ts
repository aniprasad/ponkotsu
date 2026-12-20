/** Taskbar Toss. Only an explicit drag can launch a shot; the cups and guide never take input. */
import type { Point } from "../geometry";
import type { Duck } from "./duck";
import { PullBack } from "./pullBack";
import { TUNING as T } from "./tuning";
import type { GameState } from "./types";
import { clamp } from "./util";
import { div } from "./view";
import type { World } from "./world";

const C = T.toss;

interface Cup {
  el: HTMLElement;
  row: number;
  dx: number;
  hit: { at: number; vx: number } | null;
}

export class TaskbarToss extends PullBack {
  readonly id = "toss";
  private readonly stack = div("toss-stack");
  private readonly label = div("toss-label");
  private readonly tip = div("toss-tip");
  private readonly cups: Cup[] = [];
  private tumbling = false;
  private standing = 0;
  private score = 0;
  private throws = 0;
  private lastThrow = 0;

  constructor(world: World, layer: HTMLElement, changed: () => void) {
    super(world, layer, changed, "toss-board", 3 * C.cup);
    this.stack.style.setProperty("--cup", `${C.cup}px`);
    for (let row = 0; row < 3; row++) {
      for (let i = 0; i < 3 - row; i++) {
        const dx = (i - 1 + row / 2) * C.cup;
        const el = div("toss-cup");
        el.style.left = `${dx - C.cup / 2}px`;
        el.style.bottom = `${row * C.cup}px`;
        this.stack.append(el);
        this.cups.push({ el, row, dx, hit: null });
      }
    }
    const sign = div("toss-sign");
    sign.append(this.label, this.tip);
    sign.style.bottom = `${3 * C.cup + 10}px`;
    this.board.append(this.stack, sign);
    this.reset();
  }

  state(): GameState {
    return { id: this.id, score: this.score, throws: this.throws, lastThrow: this.lastThrow };
  }

  override reset(player?: Duck): void {
    super.reset(player);
    this.standing = this.cups.length;
    this.tumbling = false;
    for (const cup of this.cups) {
      cup.hit = null;
      cup.el.hidden = false;
      cup.el.style.transform = "";
      cup.el.style.opacity = "";
    }
    this.showScore();
  }

  private showScore(): void {
    this.label.textContent = this.standing ? "Taskbar Toss" : "Stack cleared!";
    this.tip.textContent = this.throws
      ? `${this.score} ${this.score === 1 ? "cup" : "cups"} · ${this.throws} ${this.throws === 1 ? "throw" : "throws"}`
      : "Pull back a pet, then let go";
  }

  override begin(duck: Duck, pointer: Point): void {
    if (!this.standing) this.reset(duck);
    super.begin(duck, pointer);
  }

  protected launched(): void {
    this.throws++;
    this.lastThrow = 0;
    this.showScore();
    this.changed();
  }

  /** Checked on each physics substep. Bottom row first, so losing a support topples the cups above it. */
  hit(duck: Duck, t: number): void {
    if (duck !== this.shot || !this.standing) return;
    const m = duck.metrics;
    const y = this.area.y1 - duck.y;
    let hit = false;
    for (const cup of this.cups) {
      if (cup.hit) continue;
      const touches =
        Math.abs(duck.x - this.target - cup.dx) < C.cup * 0.45 + m.body * 0.36 &&
        y < (cup.row + 1) * C.cup &&
        y + m.anchor.y - m.top > cup.row * C.cup;
      const unsupported = hit && this.cups.some((c) => c.hit && c.row === cup.row - 1 && Math.abs(c.dx - cup.dx) < C.cup);
      if (!touches && !unsupported) continue;
      cup.hit = { at: t, vx: clamp(duck.vx * 0.16, -230, 230) + cup.dx * 3 };
      this.standing--;
      this.score++;
      this.lastThrow++;
      hit = true;
    }
    if (!hit) return;
    this.tumbling = true;
    this.showScore();
    this.changed();
    if (!this.standing) {
      const score = this.score;
      this.world.later(C.reset, () => {
        if (this.world.toss === this && !this.standing && this.score === score) this.reset(duck.present ? duck : undefined);
      });
    }
  }

  /** Request fast frames only until the last cup has tumbled off the floor. */
  protected animate(t: number): boolean {
    if (!this.tumbling) return false;
    this.tumbling = false;
    for (const { el, hit, row } of this.cups) {
      if (!hit || el.hidden) continue;
      const dt = t - hit.at;
      if (dt >= C.tumble) {
        el.hidden = true;
        continue;
      }
      const y = dt * (T.fall.gravity * dt / 2 - 330 - row * 80);
      el.style.transform = `translate(${hit.vx * dt}px, ${y}px) rotate(${(hit.vx < 0 ? -1 : 1) * 600 * dt}deg)`;
      el.style.opacity = String(Math.min(1, 2 * (1 - dt / C.tumble)));
      this.tumbling = true;
    }
    return this.tumbling;
  }
}
