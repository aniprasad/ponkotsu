/** Penalty Shootout: land the first arc in the half the keeper isn't looking at. */
import type { Point } from "../geometry";
import type { Duck } from "./duck";
import { PullBack } from "./pullBack";
import type { Area } from "./surfaces";
import { TUNING as T } from "./tuning";
import type { GameState } from "./types";
import { chance, clamp, pixelRatio, sign } from "./util";
import { div, renderEyes, style, type Box } from "./view";
import type { World } from "./world";

const C = T.penalty;

export class PenaltyShootout extends PullBack {
  readonly id = "penalty";
  private readonly keeper = div("penalty-keeper");
  private readonly sprite = document.createElement("img");
  private readonly eyes = div("duck-eyes");
  private readonly glance = div("penalty-glance");
  private readonly label = div("penalty-label");
  private readonly tip = div("penalty-tip");
  private readonly attempts = Array.from({ length: C.shots }, () => div("penalty-attempt"));
  private width: number = C.width;
  private goalHeight: number = C.height;
  private side = chance(0.5) ? -1 : 1;
  private dive: { at: number; travel: number; landed?: number } | null = null;
  private shots = 0;
  private score = 0;
  private result = "";

  constructor(world: World, layer: HTMLElement, changed: () => void) {
    super(world, layer, changed, "penalty-board", C.width / 2 + C.keeper / 2);
    const goal = div("penalty-goal");
    const sign = div("penalty-sign");
    const score = div("penalty-score");
    this.sprite.className = "penalty-sprite";
    this.sprite.alt = "";
    this.sprite.draggable = false;
    this.keeper.append(this.sprite, this.eyes);
    goal.append(div("penalty-net"), this.keeper, this.glance);
    score.append(this.label, ...this.attempts);
    sign.append(score, this.tip);
    this.landing = div("penalty-landing");
    this.landing.hidden = true;
    this.board.append(goal, sign, this.landing);
    this.reset();
  }

  get finished(): boolean {
    return this.shots === C.shots;
  }

  get inFlight(): Duck | null {
    return this.dive && this.dive.landed === undefined ? this.shot : null;
  }

  state(): GameState {
    return { id: this.id, score: this.score, shots: this.shots, finished: this.finished };
  }

  protected override place(area: Area, from: number): void {
    super.place(area, from);
    this.width = clamp(area.x1 - area.x0 - 24, 1, C.width);
    this.goalHeight = clamp(area.y1 - area.y0 - 80, 1, C.height);
    style(this.board, "--goal-width", `${this.width}px`);
    style(this.board, "--goal-height", `${this.goalHeight}px`);
  }

  obstacles(): Box[] {
    const height = this.goalHeight + 70;
    return [{ left: this.target - this.width / 2 - 8, top: this.area.y1 - height, width: this.width + 16, height }];
  }

  override reset(player?: Duck): void {
    super.reset(player);
    this.ready();
  }

  private ready(): void {
    if (this.dive?.landed !== undefined && !this.finished) this.side = chance(0.5) ? -1 : 1;
    this.dive = null;
    this.board.classList.remove("diving");
    this.refreshKeeper();
    this.showScore();
  }

  /** Borrow only a pose, not a player. Even a skin with painted eyes can lean and show a glance. */
  refreshKeeper(): void {
    if (this.shot && !this.shot.present) return this.reset();
    const ducks = this.world.ducks;
    const skin = (ducks.find((d) => d.skin.states.idle.eyes?.length) ?? ducks[0])?.skin;
    if (!skin) return;
    const idle = skin.states.idle;
    const fit = Math.min(C.keeper / Math.max(skin.canvas.width, skin.canvas.height), this.goalHeight / skin.canvas.height);
    const scale = skin.pixelArt ? Math.floor(fit * pixelRatio()) / pixelRatio() || fit : fit;
    const mirror = skin.facing === "left" ? this.side > 0 : skin.facing === "right" && this.side < 0;
    if (this.sprite.getAttribute("src") !== idle.frames[0]) this.sprite.src = idle.frames[0];
    this.keeper.classList.toggle("pixel-art", skin.pixelArt);
    style(this.keeper, "width", `${skin.canvas.width * scale}px`);
    style(this.keeper, "height", `${skin.canvas.height * scale}px`);
    style(this.keeper, "--mirror", mirror ? "-1" : "1");
    const lookX = this.finished ? 0 : this.side * (skin.eyes?.range ?? 0);
    renderEyes(this.eyes, { mirror, lookX, lookY: 0, eyesClosed: false }, idle.eyes ?? [], skin, scale);
    this.glance.hidden = this.finished || !!this.dive;
    style(this.glance, "transform", `translateX(${this.side * (C.keeper / 2 + 7)}px) scaleX(${this.side})`);
    if (!this.dive) this.pose(0);
  }

  private pose(progress: number): void {
    const dx = this.side * progress * this.width / 4;
    const dy = -12 * Math.sin(Math.PI * progress);
    const tilt = this.keeper.classList.contains("pixel-art") ? 0 : this.side * ((this.finished ? 0 : 5) + 38 * progress);
    style(this.keeper, "transform", `translateX(-50%) translate(${dx}px, ${dy}px) rotate(${tilt}deg) scaleX(var(--mirror))`);
  }

  private showScore(): void {
    const goals = `${this.score}/${C.shots}`;
    this.label.textContent = this.finished ? `Full time · ${goals}` : this.result ? `${this.result} · ${goals}` : "Penalty Shootout";
    this.tip.textContent = this.finished ? `${this.result} All five shots taken` : "Pull back · Aim opposite the arrow";
    this.board.classList.toggle("finished", this.finished);
  }

  override begin(duck: Duck, pointer: Point): void {
    if (this.finished || this.inFlight) return;
    if (this.dive) this.ready();
    super.begin(duck, pointer);
  }

  protected launched(t: number, vx: number): void {
    this.dive = { at: t, travel: sign(vx) };
    this.glance.hidden = true;
    this.board.classList.add("diving");
    this.tip.textContent = `Shot ${this.shots + 1} of ${C.shots}`;
  }

  /** A wall is wide. The first touchdown decides everything; sliding and rebounds never count. */
  hit(duck: Duck, t: number): void {
    if (!this.dive || duck !== this.inFlight || !duck.present) return;
    const wall = duck.vx * this.dive.travel < 0;
    if (!wall && duck.y < this.area.y1) return;
    this.dive.landed = t;
    const offset = duck.x - this.target;
    const wide = wall || Math.abs(offset) > this.width / 2;
    const goal = !wide && this.side * offset < 0;
    this.result = wide ? "Wide!" : goal ? "Goal!" : "Saved!";
    const mark = this.attempts[this.shots++];
    mark.textContent = goal ? "✓" : "×";
    mark.classList.add(goal ? "goal" : "miss");
    if (goal) this.score++;
    this.showScore();
    this.changed();
  }

  protected animate(t: number): boolean {
    if (!this.dive) return false;
    const out = clamp((t - this.dive.at) / C.dive, 0, 1);
    const back = this.dive.landed === undefined ? 0 : (t - this.dive.landed) / C.recover;
    if (back >= 1 || (!this.shot && this.dive.landed === undefined)) {
      this.ready();
      return false;
    }
    this.pose(Math.sin(out * Math.PI / 2) * (1 - back * back));
    return out < 1 || this.dive.landed !== undefined;
  }
}
