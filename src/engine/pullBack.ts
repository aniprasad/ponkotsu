/** A pull-back game borrows one real character and its screen, never a new hit area. */
import type { Point } from "../geometry";
import { fly, type Duck } from "./duck";
import type { Area } from "./surfaces";
import { TUNING as T } from "./tuning";
import { clamp } from "./util";
import { div } from "./view";
import type { World } from "./world";

const C = T.toss;

interface Aim {
  duck: Duck;
  pointer: Point;
  start: Point;
  vx: number;
  vy: number;
}

export abstract class PullBack {
  protected readonly board: HTMLDivElement;
  protected area: Area;
  protected target = 0;
  protected shot: Duck | null = null;
  protected landing: HTMLElement | null = null;
  private readonly dots = Array.from({ length: C.dots }, () => div("toss-dot"));
  private aim: Aim | null = null;

  constructor(
    protected readonly world: World,
    layer: HTMLElement,
    protected readonly changed: () => void,
    boardClass: string,
    private readonly margin: number,
  ) {
    this.area = world.layout.primary;
    this.board = div(boardClass);
    for (const dot of this.dots) dot.hidden = true;
    this.board.append(...this.dots);
    layer.append(this.board);
  }

  get aiming(): Duck | undefined {
    return this.aim?.duck;
  }

  /** A shot stays on the picked screen and sails past window tops. */
  arenaFor(duck: Duck): Area | null {
    return duck === this.aiming || (duck === this.shot && duck.activity === "fall") ? this.area : null;
  }

  /** Across from the player, within throwing distance even on a wide display. */
  protected place(area: Area, from: number): void {
    this.area = area;
    const width = area.x1 - area.x0;
    const margin = Math.min(width / 2, this.margin);
    const direction = from < (area.x0 + area.x1) / 2 ? 1 : -1;
    this.target = clamp(from + direction * Math.min(width * 0.6, C.maxDistance), area.x0 + margin, area.x1 - margin);
    this.board.style.left = `${area.x0}px`;
    this.board.style.top = `${area.y0}px`;
    this.board.style.width = `${width}px`;
    this.board.style.height = `${area.y1 - area.y0}px`;
    this.board.style.setProperty("--target", `${this.target - area.x0}px`);
  }

  reset(player = this.world.ducks[0]): void {
    const area = player ? this.world.layout.areaNear(player.x, player.y - 1) : this.world.layout.primary;
    this.place(area, player?.x ?? area.x0);
    this.shot = null;
  }

  begin(duck: Duck, pointer: Point): void {
    const area = this.world.layout.screenAt(pointer.x, pointer.y);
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
    // Catching a falling pet picks it up straight away; a shaky click isn't a shot.
    if (Math.hypot(dx, dy) < T.drag.threshold) {
      duck.x = start.x;
      duck.y = start.y;
      aim.vx = aim.vy = 0;
      this.hideGuide();
      return;
    }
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
    arc: for (const dot of this.dots) {
      for (let i = 0; i < stride; i++) {
        fly(p, 1 / 120, T.fall.maxSpeed);
        if (p.x < left || p.x > right || p.y >= area.y1) break arc;
      }
      used++;
      dot.hidden = false;
      dot.style.transform = `translate(${p.x - area.x0}px, ${p.y - area.y0 - height / 2}px)`;
    }
    for (let i = used; i < this.dots.length; i++) this.dots[i].hidden = true;
    if (this.landing) {
      this.landing.hidden = p.x < left || p.x > right || p.y < area.y1;
      this.landing.style.left = `${p.x - area.x0}px`;
    }
  }

  private hideGuide(): void {
    for (const dot of this.dots) dot.hidden = true;
    if (this.landing) this.landing.hidden = true;
  }

  release(t: number, cancelled: boolean): void {
    if (!this.aim) return;
    const { duck, vx, vy } = this.aim;
    this.aim = null;
    this.hideGuide();
    if (cancelled || (!vx && !vy)) {
      duck.launch(t, duck.x, duck.y, 0, 0);
      return;
    }
    this.shot = duck;
    duck.launch(t, duck.x, duck.y, vx, vy);
    this.launched(t, vx);
  }

  protected abstract launched(t: number, vx: number): void;
  /** Checked on each physics substep, before the landing bounce. */
  abstract hit(duck: Duck, t: number): void;
  /** True only while the game itself needs extra frames. */
  protected abstract animate(t: number): boolean;

  update(t: number): boolean {
    if (this.shot && this.shot.activity !== "fall") this.shot = null;
    return this.animate(t);
  }

  remove(): void {
    this.board.remove();
  }
}
