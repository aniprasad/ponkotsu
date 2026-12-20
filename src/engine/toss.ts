/** Taskbar Toss. Only an explicit drag can launch a shot; the cups and guide never take input. */
import type { Point } from "../geometry";
import { fly, type Duck } from "./duck";
import type { Area } from "./surfaces";
import { TUNING as T } from "./tuning";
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

interface Aim {
  duck: Duck;
  pointer: Point;
  start: Point;
  vx: number;
  vy: number;
}

export class TaskbarToss {
  private readonly board = div("toss-board");
  private readonly stack = div("toss-stack");
  private readonly label = div("toss-label");
  private readonly tip = div("toss-tip");
  private readonly cups: Cup[] = [];
  private readonly dots = Array.from({ length: C.dots }, () => div("toss-dot"));
  private area: Area;
  private target = 0;
  private aim: Aim | null = null;
  private shot: Duck | null = null;
  private tumbling = false;
  private standing = 0;
  private score = 0;
  private throws = 0;

  constructor(private readonly world: World, layer: HTMLElement) {
    this.area = world.layout.primary;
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
    for (const dot of this.dots) dot.hidden = true;
    this.board.append(...this.dots, this.stack, sign);
    layer.append(this.board);
    this.reset();
  }

  get aiming(): Duck | undefined {
    return this.aim?.duck;
  }

  /** A shot stays on the picked screen and sails past window tops. */
  arenaFor(duck: Duck): Area | null {
    return duck === this.aiming || (duck === this.shot && duck.activity === "fall") ? this.area : null;
  }

  /** Put the stack across from the player, within throwing distance even on a wide display. */
  private place(area: Area, from: number): void {
    this.area = area;
    const width = area.x1 - area.x0;
    const margin = Math.min(width / 2, 3 * C.cup);
    const direction = from < (area.x0 + area.x1) / 2 ? 1 : -1;
    this.target = clamp(from + direction * Math.min(width * 0.6, C.maxDistance), area.x0 + margin, area.x1 - margin);
    this.board.style.left = `${area.x0}px`;
    this.board.style.top = `${area.y0}px`;
    this.board.style.width = `${width}px`;
    this.board.style.height = `${area.y1 - area.y0}px`;
    this.board.style.setProperty("--target", `${this.target - area.x0}px`);
  }

  reset(player = this.world.ducks[0]): void {
    const area = player ? this.world.layout.areaNear(player.x, player.y) : this.world.layout.primary;
    this.place(area, player?.x ?? area.x0);
    this.shot = null;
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

  begin(duck: Duck, pointer: Point): void {
    const area = this.world.layout.screenAt(pointer.x, pointer.y);
    if (!this.standing) this.reset(duck);
    const distance = Math.abs(duck.x - this.target);
    if (area !== this.area || distance < C.minDistance || distance > C.maxDistance) this.place(area, duck.x);
    this.shot = null;
    this.aim = { duck, pointer, start: { x: duck.x, y: duck.y }, vx: 0, vy: 0 };
  }

  pull(point: Point): void {
    const aim = this.aim;
    if (!aim) return;
    const { duck, pointer, start } = aim;
    const dx = point.x - pointer.x;
    const dy = point.y - pointer.y;
    const area = this.area;
    // At the edge of a screen even a short pull should be enough for a full-strength shot.
    const room = dx < 0 ? pointer.x - area.x0 : area.x1 - pointer.x;
    const pull = clamp(dx / clamp(room, 1, C.pull), -1, 1);
    const m = duck.metrics;
    const height = m.anchor.y - m.top;
    const [left, right] = this.world.xRange(m, area.floor);
    duck.x = clamp(start.x + clamp(dx, -C.pull, C.pull), left, right);
    duck.y = clamp(start.y + clamp(dy, -C.pull, C.pull) * 0.3 - 12 * Math.abs(pull), area.y0 + height, area.y1);
    const headroom = Math.max(0, duck.y - height - area.y0);
    aim.vx = -pull * C.speed;
    const lift = Math.abs(pull) * C.lift + dy * C.verticalGain;
    aim.vy = -clamp(lift, 0, Math.min(C.maxLift, Math.sqrt(2 * T.fall.gravity * headroom)));

    // Draw the first arc, up to the floor or a wall, only when the pointer moves.
    const p = { x: duck.x, y: duck.y, vx: aim.vx, vy: aim.vy };
    const gravity = T.fall.gravity;
    const seconds = (Math.sqrt(p.vy ** 2 + 2 * gravity * (area.y1 - p.y)) - p.vy) / gravity;
    const stride = Math.max(1, Math.ceil((seconds * 120) / C.dots));
    let used = 0;
    for (const dot of this.dots) {
      for (let i = 0; i < stride; i++) fly(p, 1 / 120, T.fall.maxSpeed);
      if (p.x < left || p.x > right || p.y >= area.y1) break;
      used++;
      dot.hidden = false;
      dot.style.transform = `translate(${p.x - area.x0}px, ${p.y - area.y0 - height / 2}px)`;
    }
    for (let i = used; i < this.dots.length; i++) this.dots[i].hidden = true;
  }

  release(t: number, cancelled: boolean): void {
    if (!this.aim) return;
    const { duck, vx, vy } = this.aim;
    this.aim = null;
    for (const dot of this.dots) dot.hidden = true;
    if (cancelled || (!vx && !vy)) {
      duck.launch(t, duck.x, duck.y, 0, 0);
      return;
    }
    this.shot = duck;
    this.throws++;
    this.showScore();
    duck.launch(t, duck.x, duck.y, vx, vy);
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
      hit = true;
    }
    if (!hit) return;
    this.tumbling = true;
    this.showScore();
    if (!this.standing) {
      const score = this.score;
      this.world.later(C.reset, () => {
        if (this.world.toss === this && !this.standing && this.score === score) this.reset(duck.present ? duck : undefined);
      });
    }
  }

  /** Request fast frames only until the last cup has tumbled off the floor. */
  update(t: number): boolean {
    if (this.shot && this.shot.activity !== "fall") this.shot = null;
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

  remove(): void {
    this.board.remove();
  }
}
