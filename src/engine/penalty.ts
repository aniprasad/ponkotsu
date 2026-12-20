/** Five kicks on one pitch. Only the real pets take input; the keeper borrows a pose. */
import type { Point } from "../geometry";
import type { Duck } from "./duck";
import { matchArea, type Area } from "./surfaces";
import { TUNING as T } from "./tuning";
import type { GameState } from "./types";
import { chance, clamp, lerp, pixelRatio, sign } from "./util";
import { div, renderEyes, style, type Box, type Look } from "./view";
import type { World } from "./world";

const C = T.penalty;
const ball = { x: C.ballX, y: C.radius + 2 };
const half = C.width / 2;
const restY = C.line + C.keeper / 2;
const maxAimY = C.line + C.height + C.aimMargin;
const scoreBottom = maxAimY + 22;
const scoreHeight = 64;
const progress = (k: number) => clamp(k, 0, 1);
const smooth = (k: number) => k * k * (3 - 2 * k);

type Result = "Goal!" | "Saved!" | "Wide!" | "Over!";

interface Kick {
  at: number;
  aim: Point;
  from: number;
  dive: Point;
  result?: Result;
}

/** The preview and the moving football follow exactly the same path. */
function arc(to: Point, k: number): Point {
  return { x: lerp(ball.x, to.x, k), y: lerp(ball.y, to.y, k) + 4 * C.arc * k * (1 - k) };
}

function place(el: HTMLElement, p: Point, extra = ""): void {
  style(el, "transform", `translate(${p.x.toFixed(1)}px, ${(-p.y).toFixed(1)}px) translate(-50%, -50%)${extra}`);
}

export class PenaltyShootout {
  readonly id = "penalty";
  private readonly board = div("penalty-board");
  private readonly pitch = div("penalty-pitch");
  private readonly net = div("penalty-net");
  private readonly keeper = div("penalty-keeper");
  private readonly sprite = document.createElement("img");
  private readonly eyes = div("duck-eyes");
  private readonly football = div("penalty-ball");
  private readonly shadow = div("penalty-shadow");
  private readonly impact = div("penalty-impact");
  private readonly guide = div("penalty-guide");
  private readonly dots = Array.from({ length: C.dots }, () => div("toss-dot"));
  private readonly ring = div("penalty-aim");
  private readonly label = div("penalty-label");
  private readonly tip = div("penalty-tip");
  private readonly attempts = Array.from({ length: C.shots }, () => div("penalty-attempt"));

  private area: Area;
  private target = 0;
  private scale = 1;
  private scoreScale = 1;
  private team: Duck[] = [];
  private starts: number[] = [];
  private gatherAt = 0;
  private lean = chance(0.5) ? -C.lean : C.lean;
  private keeperX = 0;
  private aimAt = 0;
  private readAt = 0;
  private aimPoint: Point | null = null;
  private kick: Kick | null = null;
  private shots = 0;
  private score = 0;
  private playing = true;
  aiming: Duck | null = null;

  constructor(private readonly world: World, layer: HTMLElement, private readonly changed: () => void) {
    const first = world.ducks[0];
    this.area = first ? world.areaOf(first.surface) : world.layout.primary;
    this.sprite.className = "penalty-sprite";
    this.sprite.alt = "";
    this.sprite.draggable = false;
    this.keeper.append(this.sprite, this.eyes, div("penalty-glove"), div("penalty-glove"));
    const goal = div("penalty-goal");
    goal.append(this.net, this.keeper);
    const sign = div("penalty-sign");
    const score = div("penalty-score");
    score.append(this.label, ...this.attempts);
    sign.append(score, this.tip);
    this.guide.append(...this.dots, this.ring);
    this.pitch.append(goal, div("penalty-spot"), this.shadow, this.guide, this.impact, this.football, sign);
    this.board.append(this.pitch);
    layer.append(this.board);
    style(this.pitch, "--goal-width", `${C.width}px`);
    style(this.pitch, "--goal-height", `${C.height}px`);
    style(this.pitch, "--line", `${C.line}px`);
    style(this.pitch, "--ball-x", `${C.ballX}px`);
    style(this.pitch, "--ball-size", `${C.radius * 2}px`);
    style(this.pitch, "--score-bottom", `${scoreBottom}px`);
    this.reset();
  }

  get active(): boolean {
    return this.playing;
  }

  get busy(): boolean {
    return this.kick !== null;
  }

  get finished(): boolean {
    return this.shots === C.shots;
  }

  get floor(): number {
    return this.area.y1;
  }

  get playerSize(): number {
    return C.player * this.scale;
  }

  state(): GameState {
    return { id: this.id, score: this.score, shots: this.shots, finished: this.finished };
  }

  obstacles(): Box[] {
    const top = this.floor - scoreBottom * this.scale - scoreHeight * this.scoreScale;
    const height = this.active ? this.floor - top : scoreHeight * this.scoreScale;
    const width = (C.width + 22) * this.scoreScale;
    return [{ left: this.target - width / 2, top, width, height }];
  }

  /** Only a layout change moves the posts. An unresolved shot is void, not a miss. */
  reset(): void {
    this.area = matchArea(this.area, this.world.layout) ?? this.world.layout.primary;
    const { x0, x1, y0, y1 } = this.area;
    this.scale = Math.min(1, (x1 - x0) / C.fieldWidth, (y1 - y0) / (scoreBottom + scoreHeight));
    this.target = (x0 + x1) / 2 + C.centre * this.scale;
    // Keep the score legible even when the pitch has to shrink to fit five players.
    this.scoreScale = Math.min(1, (x1 - this.target) / (half + 6), (y1 - y0 - scoreBottom * this.scale) / scoreHeight);
    style(this.board, "left", `${x0}px`);
    style(this.board, "top", `${y0}px`);
    style(this.board, "width", `${x1 - x0}px`);
    style(this.board, "height", `${y1 - y0}px`);
    style(this.pitch, "transform", `translateX(${this.target - x0}px) scale(${this.scale})`);
    style(this.pitch, "--score-zoom", String(this.scoreScale / this.scale));
    this.ready();
  }

  private ready(): void {
    this.aiming = null;
    this.aimPoint = null;
    this.guide.hidden = true;
    this.impact.hidden = true;
    this.kick = null;
    if (this.finished) {
      this.dismiss();
      this.board.classList.add("finished");
      this.tip.textContent = "Play again in Settings → Games";
      return;
    }
    style(this.net, "transform", "");
    this.drawBall(ball, 0, 1);
    this.label.textContent = this.shots ? `${this.score} of ${this.shots} scored` : "Penalty Shootout";
    this.tip.textContent = "Drag from any pet to the net";
    this.label.className = "penalty-label";
  }

  /** A roster change should not move the goal or interrupt another pet's kick. */
  refresh(): void {
    if (!this.active) return;
    const ducks = this.world.ducks;
    this.board.hidden = !ducks.length;
    if (this.board.hidden) return;
    if (this.team[0] && !this.team[0].present && !this.kick?.result) this.ready();
    if (ducks.length !== this.team.length || ducks.some((d) => d.activity !== "penalty")) {
      this.lineUp(this.team[0]?.present ? this.team[0] : ducks[0]);
    }
    this.dressKeeper();
  }

  private lineUp(kicker: Duck): void {
    // Swap only the two players changing places; the other fans stay put.
    this.team = this.team.filter((d) => d.present);
    for (const duck of this.world.ducks) if (!this.team.includes(duck)) this.team.push(duck);
    const index = this.team.indexOf(kicker);
    this.team[index] = this.team[0];
    this.team[0] = kicker;
    this.gatherAt = this.world.now;
    this.starts = this.team.map((duck, i) => {
      const box = duck.view.box;
      const x = (box.left + box.width / 2 - this.target) / this.scale;
      if (duck.activity !== "penalty") duck.joinPenalty(this.world.now);
      const edge = (C.fieldWidth - C.player) / 2;
      return box.width ? clamp(x, -edge - C.centre, edge - C.centre) : this.spot(i);
    });
  }

  private spot(index: number): number {
    if (index > 0) return C.sidelines[index - 1];
    return ball.x - this.team[0].metrics.body * 0.36 / this.scale;
  }

  private dismiss(): void {
    this.playing = false;
    for (const duck of this.team) {
      if (duck.present && duck.activity === "penalty") {
        duck.stand(this.world.now);
        duck.refit();
      }
    }
    this.team = [];
  }

  /** Pose the actual characters (and therefore their hit boxes), without throwing or resaving them. */
  posePlayer(duck: Duck, look: Look, t: number): void {
    const index = this.team.indexOf(duck);
    if (index < 0) return;
    const spot = this.spot(index);
    const gather = progress((t - this.gatherAt) / C.gather);
    let x = lerp(this.starts[index], spot, smooth(gather));
    let step = gather < 1 && Math.abs(this.starts[index] - spot) > 5 ? gather * 4 : 0;
    let tilt = 0;
    if (index === 0) {
      if (this.aiming) {
        const back = progress((t - this.aimAt) / C.windUp);
        x -= C.stride * smooth(back);
        tilt = -7 * back;
        if (back < 1) step = back * 2;
      } else if (this.kick) {
        const run = progress((t - this.kick.at) / C.runUp);
        const back = progress((t - this.aimAt) / C.windUp);
        const follow = progress((t - this.kick.at - C.runUp) / C.recoil);
        x += lerp(-C.stride * smooth(back), 10, run * run) - 10 * smooth(follow);
        tilt = lerp(-7 * back, 13, run) * (1 - follow);
        step = run < 1 ? run * 2 : 0;
      }
    }
    const facing = sign(-spot);
    let lift = look.lift;
    if (step > 0) {
      look.state = "walk";
      look.time = step / duck.resolve("walk").fps;
      lift += Math.abs(Math.sin(step * Math.PI)) * 5 * this.scale;
    }
    if (this.kick?.result) {
      const elapsed = t - this.kick.at - C.runUp - C.flight - index * C.stagger;
      const reaction = Math.sin(Math.PI * progress(elapsed / C.cheer));
      if (this.kick.result === "Goal!") {
        lift += 20 * reaction * this.scale * Math.sqrt(duck.bounciness);
        if (reaction > 0.1) look.state = "held";
      } else {
        if (reaction > 0.1) look.state = "confused";
        tilt -= facing * 10 * reaction;
        if (!duck.skin.pixelArt) look.scaleY *= 1 - 0.08 * reaction;
      }
    }
    if (!duck.skin.pixelArt) look.rotate += tilt;
    look.mirror = duck.skin.facing === "left" ? facing > 0 : duck.skin.facing === "right" && facing < 0;
    look.lookX = facing * (duck.skin.eyes?.range ?? 0) * 0.72;
    look.x = look.shadowX = this.target + x * this.scale;
    look.y = this.floor - lift;
    look.lift = lift;
  }

  begin(duck: Duck, t: number): void {
    if (!this.active || this.busy) return;
    if (duck !== this.team[0]) this.lineUp(duck);
    this.aiming = duck;
    this.aimAt = t;
    this.world.lastInteraction = t;
    this.label.textContent = `Shot ${this.shots + 1} of ${C.shots}`;
  }

  /** One-to-one aiming: the pointer, sight and eventual point of impact agree. */
  aim(point: Point): void {
    const x = (point.x - this.target) / this.scale;
    const y = (this.floor - point.y) / this.scale;
    if (Math.abs(x) > half + C.aimMargin || y < 0 || y > maxAimY) {
      this.aimPoint = null;
      if (!this.guide.hidden) this.guide.hidden = true;
      if (this.tip.textContent !== "Drag into the goal to aim") this.tip.textContent = "Drag into the goal to aim";
      return;
    }
    const aim = { x, y: Math.max(y, C.line + C.radius * 0.75) };
    if (!this.aimPoint) {
      this.readAt = this.world.now + C.readDelay;
      this.guide.hidden = false;
    }
    this.aimPoint = aim;
    this.dots.forEach((dot, i) => place(dot, arc(aim, (i + 1) / (this.dots.length + 1))));
    place(this.ring, aim);
    const outside = this.miss(aim) !== null;
    this.ring.classList.toggle("outside", outside);
    const tip = outside ? "Outside the goal" : "Release to kick";
    if (this.tip.textContent !== tip) this.tip.textContent = tip;
  }

  release(t: number, cancelled: boolean): void {
    const aim = this.aimPoint;
    if (cancelled || !aim) {
      this.ready();
      return;
    }
    this.aiming = null;
    this.aimPoint = null;
    this.guide.hidden = true;
    const from = this.keeperX;
    const dx = clamp(aim.x - from, -C.diveReach, C.diveReach);
    const dive = {
      x: clamp(from + dx, -half + C.gloveReach, half - C.gloveReach),
      y: clamp(aim.y, restY, C.height + C.line - C.keeper * 0.35),
    };
    const at = Math.max(t, this.gatherAt + C.gather - C.runUp);
    this.kick = { at, aim, from, dive };
    this.tip.textContent = `${this.score} ${this.score === 1 ? "goal" : "goals"}`;
  }

  private miss(aim: Point): Result | null {
    if (Math.abs(aim.x) > half) return "Wide!";
    return aim.y > C.line + C.height ? "Over!" : null;
  }

  private resolve(kick: Kick): void {
    const { aim, dive } = kick;
    const caught = Math.hypot(aim.x - dive.x, aim.y - dive.y) <= C.gloveReach;
    kick.result = this.miss(aim) ?? (caught ? "Saved!" : "Goal!");
    const goal = kick.result === "Goal!";
    const mark = this.attempts[this.shots++];
    mark.textContent = goal ? "✓" : "×";
    mark.classList.add(goal ? "goal" : "miss");
    if (goal) this.score++;
    if (goal || kick.result === "Saved!") {
      this.impact.hidden = false;
      this.impact.classList.toggle("goal", goal);
    }
    this.label.className = `penalty-label ${goal ? "goal" : "miss"}`;
    this.label.textContent = this.finished ? `Full time · ${this.score}/${C.shots}` : kick.result;
    this.tip.textContent = this.finished ? kick.result : `${this.score} of ${this.shots} scored`;
    this.changed();
  }

  private dressKeeper(): void {
    const skin = (this.world.ducks[1] ?? this.world.ducks[0]).skin;
    const idle = skin.states.idle;
    const fit = C.keeper / Math.max(skin.canvas.width, skin.canvas.height);
    const scale = skin.pixelArt ? Math.floor(fit * pixelRatio()) / pixelRatio() || fit : fit;
    const side = sign(this.keeperX || this.lean);
    const mirror = skin.facing === "left" ? side > 0 : skin.facing === "right" && side < 0;
    if (this.sprite.getAttribute("src") !== idle.frames[0]) this.sprite.src = idle.frames[0];
    this.keeper.classList.toggle("pixel-art", skin.pixelArt);
    style(this.keeper, "width", `${skin.canvas.width * scale}px`);
    style(this.keeper, "height", `${skin.canvas.height * scale}px`);
    style(this.keeper, "--mirror", mirror ? "-1" : "1");
    renderEyes(this.eyes, { mirror, lookX: side * (skin.eyes?.range ?? 0), lookY: 0, eyesClosed: false }, idle.eyes ?? [], skin, scale);
  }

  private poseKeeper(x: number, y: number, tilt: number): void {
    const turned = sign(x || this.lean) !== sign(this.keeperX || this.lean);
    this.keeperX = x;
    if (turned) this.dressKeeper();
    const angle = this.keeper.classList.contains("pixel-art") ? 0 : tilt;
    place(this.keeper, { x, y }, ` rotate(${angle.toFixed(1)}deg) scaleX(var(--mirror))`);
  }

  private drawBall(p: Point, spin: number, size: number): void {
    place(this.football, p, ` rotate(${spin.toFixed(1)}deg) scale(${size.toFixed(2)})`);
    const shade = progress(1 - p.y / 190);
    place(this.shadow, { x: p.x, y: 3 }, ` scale(${shade.toFixed(2)})`);
  }

  private shuffle(t: number, dt: number): boolean {
    const reading = t >= this.readAt ? this.aimPoint : null;
    const want = reading ? clamp(reading.x, -C.diveReach, C.diveReach) : this.lean;
    // Only move as far as this frame permits, even after a long hold followed by a feint.
    const step = Math.min(dt, this.world.maxStep) * (reading ? C.trackSpeed : C.lean / C.shuffle);
    const dx = want - this.keeperX;
    const moving = Math.abs(dx) > step;
    const x = moving ? this.keeperX + sign(dx) * step : want;
    const bob = moving ? Math.abs(Math.sin(2 * Math.PI * x / C.lean)) * 3 : 0;
    this.poseKeeper(x, restY + bob, x * 0.18);
    const windingUp = this.aiming !== null && t < this.aimAt + C.windUp;
    return moving || windingUp || t < this.gatherAt + C.gather || (this.aimPoint !== null && !reading);
  }

  private followThrough(kick: Kick, p: Point, after: number): void {
    if (!this.impact.hidden) {
      const pulse = progress(after * 2.2);
      place(this.impact, kick.aim, ` scale(${0.6 + pulse})`);
      style(this.impact, "opacity", String(1 - pulse));
    }
    if (kick.result === "Goal!") {
      const ripple = Math.sin(after * Math.PI * 3) * (1 - after);
      style(this.net, "transform", `scale(${1 + 0.045 * ripple}, ${1 + 0.095 * ripple})`);
      p.y = lerp(p.y, C.line + C.radius, after * after);
    } else if (kick.result === "Saved!") {
      // Return even a far-post save to clear ground between the kicker and the near post.
      p.x = lerp(p.x, (ball.x - half) / 2, after * (2 - after));
      p.y = lerp(p.y, C.radius, after) + 4 * C.reboundHeight * after * (1 - after);
    } else if (kick.result === "Wide!") {
      p.x = lerp(p.x, sign(p.x) * (half + C.aimMargin), after);
      p.y = lerp(p.y, -C.radius, after * after);
    } else if (kick.result === "Over!") {
      // Carry on above the bar without disappearing behind the scoreboard.
      p.x += C.aimMargin * after;
      p.y = lerp(p.y, maxAimY, after);
    }
  }

  /** All phases use the same pausable clock. Only the first frame at the goal scores. */
  update(t: number, dt: number): boolean {
    if (!this.active) return false;
    const kick = this.kick;
    if (!kick) return this.shuffle(t, dt);
    const time = t - kick.at - C.runUp;
    const flight = progress(time / C.flight);
    const dive = progress((time - C.flight + C.dive) / C.dive);
    const after = kick.result ? progress((time - C.flight - C.contact) / C.followThrough) : 0;
    if (flight === 1 && !kick.result) this.resolve(kick);
    const stretch = Math.sin(dive * Math.PI / 2);
    const hold = 1 - smooth(after);
    const dx = kick.dive.x - kick.from;
    this.poseKeeper(
      lerp(kick.from, kick.dive.x, stretch) * hold,
      lerp(restY, kick.dive.y, stretch * hold) + 10 * Math.sin(Math.PI * dive),
      lerp(kick.from * 0.18, dx * 0.72, stretch) * hold,
    );
    const p = arc(kick.aim, flight);
    if (kick.result) this.followThrough(kick, p, after);
    this.drawBall(p, flight * 540 + after * 240, (1 - 0.22 * flight) * progress((1 - after) * 4));
    if (after < 1) return true;
    this.lean = chance(0.5) ? -C.lean : C.lean;
    this.ready();
    if (this.active) this.dressKeeper();
    return this.active;
  }

  remove(): void {
    if (this.active) this.dismiss();
    this.board.remove();
  }
}
