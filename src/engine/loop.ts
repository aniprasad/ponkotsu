/**
 * The engine's heartbeat. Runs frames with requestAnimationFrame only while
 * something moves (every frame for fast motion, ~15 fps for slow motion) and
 * otherwise sleeps on a timer until the next scheduled event, so ducks
 * standing still cost next to nothing. The clock stops while paused.
 */
import { TUNING as T } from "./tuning";
import { clamp } from "./util";

export interface Tick {
  /** 0 = nothing moves, 1 = slow motion, 2 = fast motion. */
  motion: 0 | 1 | 2;
  /** Engine time (s) of the next timed event when nothing moves. */
  wakeAt: number;
}

export class Loop {
  /** Speeds the clock up (dev tools only). */
  timeScale = 1;
  /** Frame interval for slow motion (`loop.slowFrameMs`, longer in low power mode). */
  slowFrameMs: number = T.loop.slowFrameMs;
  private clock = 0;
  private last = performance.now();
  private running = false;
  private raf = 0;
  private timer: number | undefined;

  constructor(private readonly tick: (t: number, dt: number) => Tick) {}

  /** Engine time in seconds. */
  now(): number {
    return this.clock;
  }

  isRunning(): boolean {
    return this.running;
  }

  /** Brings the clock up to date. Call before reacting to input, so the next frame's step stays small. */
  sync(): void {
    if (!this.running) return;
    const now = performance.now();
    // A long gap means the machine slept; don't fast-forward through it.
    this.clock += (Math.min(Math.max(0, now - this.last), 5000) / 1000) * this.timeScale;
    this.last = now;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.kick();
  }

  stop(): void {
    this.sync();
    this.running = false;
    this.cancel();
  }

  /** Runs a frame as soon as possible (something changed). */
  kick(): void {
    if (!this.running || this.raf) return;
    this.cancel();
    this.raf = requestAnimationFrame(this.frame);
  }

  private cancel(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    window.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private readonly frame = (): void => {
    this.raf = 0;
    if (!this.running) return;
    const before = this.clock;
    this.sync();
    let next: Tick;
    try {
      next = this.tick(this.clock, this.clock - before);
    } catch (err) {
      console.error("[engine] frame failed", err);
      next = { motion: 0, wakeAt: this.clock + 1 };
    }
    this.schedule(next);
  };

  /**
   * Fast motion asks for every frame. Slow motion uses a timer and then a
   * single animation frame: merely requesting frames wakes the renderer and
   * the GPU process every vsync, which costs more than drawing the duck. When
   * nothing moves, the tick runs right in the timer (with `loop.timerTicks`):
   * the browser then only draws a frame if the tick changed something.
   */
  private schedule({ motion, wakeAt }: Tick): void {
    if (!this.running || this.raf || this.timer !== undefined) return;
    if (motion === 2) {
      this.raf = requestAnimationFrame(this.frame);
      return;
    }
    const direct = motion === 0 && T.loop.timerTicks;
    const delay =
      motion === 1
        ? this.slowFrameMs - 8
        : clamp(((wakeAt - this.clock) / this.timeScale) * 1000, 16, T.loop.maxSleepMs) - (direct ? -1 : 8);
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      if (direct) this.frame();
      else this.kick();
    }, Math.max(0, delay));
  }
}
