/*
 * The demo's director: the words scene.mjs is written in (place a character, start a chat,
 * trigger a behaviour, move the cursor and click, check what's happening), on top of the
 * recorder's stage. Characters are named by skin id. Times are seconds of the loop: setup runs
 * before 0, and frames are recorded from 0 to the loop's length.
 *
 * Behaviours go through the engine's dev handle (`engine.debug`: trigger, launch, world) and
 * real pointer events on the characters, so what the GIF shows is what the app does.
 */
import { VSYNC_HZ } from "./recorder.mjs";

export class Director {
  /**
   * `start`: loop time of the first display frame (negative: setup time before the loop).
   * `onFrame(png, loopTime)`: called for each recorded frame (every `fps`-th of a second
   * from 0 while recording).
   */
  constructor(stage, { start, fps, onFrame = null }) {
    this.stage = stage;
    this.start = start;
    this.fps = fps;
    this.onFrame = onFrame;
    this.recording = false;
    this.cursor = null;
    this.tween = null;
    this.pressedAt = null;
    this.pending = null;
    this.clicks = [];
    this.log = [];
  }

  /** Loop time now (s). */
  get t() {
    return this.start + this.stage.frame / VSYNC_HZ;
  }

  /** Runs the clock to loop time `t`, recording frames on the way when recording. */
  async until(t) {
    const perFrame = VSYNC_HZ / this.fps;
    while (this.t < t - 1e-9) {
      await this.stage.step(this.cursorUpdate());
      const loopFrame = Math.round(this.t * VSYNC_HZ);
      if (this.recording && this.onFrame && loopFrame >= 0 && loopFrame % perFrame === 0) {
        await this.onFrame(await this.stage.capture(), loopFrame / VSYNC_HZ);
      }
    }
  }

  /** Runs the clock until nobody is busy (airborne, walking, chatting, talking), at the latest to loop time `t`. */
  async untilQuiet(t) {
    for (;;) {
      await this.until(Math.min(t, this.t + 0.25));
      const busy = await this.run(
        `(rec) => rec.world.chats.size > 0 || rec.world.ducks.some((d) => d.activity !== "idle" || d.bubble.visible)`,
      );
      if (!busy || this.t >= t - 1e-9) return;
    }
  }

  /** Runs `fn(rec, ...args)` in the page (see `Stage.call`). */
  run(fn, ...args) {
    return this.stage.call(fn, ...args);
  }

  // ------------------------------------------------------------ characters

  /** Runs `fn(rec, duck, ...args)` in the page for the character wearing `id`. */
  async with(id, fn, ...args) {
    return this.stage.call(
      `(rec, id, ...args) => {
        const duck = rec.world.ducks.find((d) => d.skin.id === id);
        if (!duck) throw new Error("nobody is wearing " + id);
        return (${fn})(rec, duck, ...args);
      }`,
      id,
      ...args,
    );
  }

  /** Where everyone is, unrounded, and what they're doing (for the seam check). */
  places() {
    return this.stage.call(
      `(rec) => rec.world.ducks.map((d) => ({ id: d.skin.id, x: d.x, y: d.y, activity: d.activity, surface: d.surface.key }))`,
    );
  }

  /** Drops a character onto the floor (or, `onWindow`, the window top) at `x` from just above. */
  place(id, x, { onWindow = false } = {}) {
    return this.with(
      id,
      `(rec, duck, x, onWindow, top) => {
        const i = rec.world.ducks.indexOf(duck);
        const y = onWindow ? top - 24 : rec.app.innerHeight - 24;
        return rec.debug.launch(i, x, y, 0, 0);
      }`,
      x,
      onWindow,
      this.stage.scene.stage.window.y,
    );
  }

  /** `debug.trigger`: "climb", "hop", "sleep", "nap", "wake", "stand", "poke", "headache", "calm"... */
  async trigger(id, what) {
    const ok = await this.with(id, `(rec, duck, what) => rec.debug.trigger(rec.world.ducks.indexOf(duck), what)`, what);
    if (!ok) throw new Error(`${id} couldn't "${what}" at ${this.t.toFixed(2)} s`);
    this.note(`${id}: ${what}`);
  }

  /**
   * A conversation with these lines (one of the skins' own chats): the first one starts it,
   * the second stays put, and they take turns. `after`: "idle" (stay) or "wander" (walk off).
   */
  async chat(ids, lines, after = "idle") {
    const ok = await this.stage.call(
      `(rec, ids, lines, after) => {
        const members = ids.map((id) => rec.world.ducks.find((d) => d.skin.id === id));
        if (members.some((d) => !d)) return false;
        rec.debug.loop.sync();
        rec.world.now = rec.debug.loop.now();
        rec.world.beginChat(members, lines, rec.world.now, { approach: true, after });
        rec.debug.loop.kick();
        return true;
      }`,
      ids,
      lines,
      after,
    );
    if (!ok) throw new Error(`no chat for ${ids.join(", ")}`);
    this.note(`chat ${ids.join(" + ")}`);
  }

  /** Where to poke a character: the middle of its drawing (overlay CSS px). */
  async pointOn(id) {
    return this.with(
      id,
      `(rec, duck) => {
        const { box } = duck.view;
        const m = duck.metrics;
        return { x: duck.x, y: box.top + m.top + (box.height - m.top) * 0.45 };
      }`,
    );
  }

  /** Checks the scene went as planned, so a change in the app can't quietly spoil the GIF. */
  async expect(id, what, test) {
    const state = await this.with(id, `(rec, duck) => duck.describe()`);
    if (!test(state)) {
      throw new Error(`at ${this.t.toFixed(2)} s, ${id} should be ${what}, but: ${JSON.stringify(state)}`);
    }
  }

  // ---------------------------------------------------------------- cursor

  /** Glides the cursor to (x, y) over `seconds`, smoothly in and out, from `from` or from where it is. */
  moveCursor(x, y, seconds, from = null) {
    const start = from ?? this.cursor ?? { x, y };
    this.tween = { from: { ...start }, to: { x, y }, t0: this.t, t1: this.t + seconds };
    if (!this.cursor) this.cursor = { ...start };
  }

  /** Press and release where the cursor is (a poke, unless it moves in between). */
  async click(hold = 0.12) {
    this.pressedAt = this.t;
    this.clicks.push(this.t);
    this.pending = "pointerdown";
    await this.until(this.t + hold);
    this.pressedAt = null;
    this.pending = "pointerup";
  }

  /** What to tell the page this display frame: where the cursor is, and any press or release. */
  cursorUpdate() {
    const t = this.t + 1 / VSYNC_HZ;
    if (this.tween && this.cursor) {
      const { from, to, t0, t1 } = this.tween;
      const k = t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 1;
      const e = k * k * (3 - 2 * k);
      this.cursor = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e };
      if (k >= 1) this.tween = null;
    }
    const ring = this.clicks.map((c) => (t - c) / 0.4).find((k) => k >= 0 && k < 1) ?? null;
    const press = this.pressedAt === null ? 0 : Math.min(1, (t - this.pressedAt) / 0.06);
    const cursor = this.cursor && { x: round(this.cursor.x), y: round(this.cursor.y) };
    const update = { cursor, press, ring, event: this.pending };
    this.pending = null;
    return update;
  }

  note(text) {
    this.log.push(`${this.t.toFixed(2)} ${text}`);
  }
}

const round = (v) => Math.round(v * 100) / 100;
