/*
 * Virtual time for the demo recording. Loaded first in the app page (before the app's own
 * code), so the app only ever sees this clock.
 *
 * Time stands still until the recorder calls `__demoClock.step(ms)`: performance.now(),
 * Date, timers and animation frames all follow it, CSS animations are seeked to it, and
 * Math.random is seeded (?seed=N). So a run draws exactly the same frames however fast or
 * slow the machine is, and the page can wait for its images before the clock starts.
 */
(() => {
  "use strict";

  // ------------------------------------------------------------ random
  // mulberry32: small and good enough for picking lines and timings.
  let state = Number(new URLSearchParams(location.search).get("seed")) >>> 0 || 1;
  Math.random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // -------------------------------------------------------------- time
  let now = 0;
  // A fixed local afternoon, so the late-night behaviour never kicks in.
  const EPOCH = new Date(2026, 5, 16, 14, 0, 0).getTime();
  performance.now = () => now;

  const RealDate = Date;
  function FakeDate(...args) {
    if (!new.target) return new RealDate(EPOCH + now).toString();
    return args.length > 0 ? new RealDate(...args) : new RealDate(EPOCH + now);
  }
  FakeDate.prototype = RealDate.prototype;
  FakeDate.now = () => EPOCH + now;
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  window.Date = FakeDate;

  // Timers: due time, then the order they were set in.
  const timers = new Map();
  let nextTimer = 1;
  let order = 0;
  function addTimer(fn, delay, args, repeat) {
    const id = nextTimer++;
    if (typeof fn !== "function") return id;
    const ms = Math.max(0, Number(delay) || 0);
    timers.set(id, { due: now + ms, order: order++, fn, args, every: repeat ? Math.max(1, ms) : 0 });
    return id;
  }
  window.setTimeout = (fn, delay, ...args) => addTimer(fn, delay, args, false);
  window.setInterval = (fn, delay, ...args) => addTimer(fn, delay, args, true);
  window.clearTimeout = window.clearInterval = (id) => {
    timers.delete(id);
  };

  const frames = new Map();
  let nextFrame = 1;
  window.requestAnimationFrame = (fn) => {
    const id = nextFrame++;
    frames.set(id, fn);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };

  // A real task boundary between callbacks, so each one's promises settle before the next
  // runs, as in a browser.
  const channel = new MessageChannel();
  let wake = null;
  channel.port1.onmessage = () => {
    const resolve = wake;
    wake = null;
    resolve?.();
  };
  const nextTask = () =>
    new Promise((resolve) => {
      wake = resolve;
      channel.port2.postMessage(0);
    });

  // CSS animations (the bubbles' pop) are paused when they appear and seeked to the clock.
  const animations = new Map();
  const seen = new WeakSet();
  function noteAnimations() {
    for (const animation of document.getAnimations()) {
      if (seen.has(animation)) continue;
      seen.add(animation);
      animation.pause();
      animations.set(animation, now);
    }
  }
  function seekAnimations() {
    noteAnimations();
    for (const [animation, start] of animations) {
      const end = animation.effect?.getComputedTiming().endTime ?? 0;
      animation.currentTime = Math.min(Math.max(0, now - start), end);
      if (animation.playState === "idle" || now - start >= end) animations.delete(animation);
    }
  }

  async function run(fn, args) {
    try {
      fn(...args);
    } catch (err) {
      console.error(err);
    }
    noteAnimations();
    await nextTask();
  }

  function dueTimer(limit) {
    let pick = null;
    for (const [id, timer] of timers) {
      if (timer.due > limit) continue;
      if (!pick || timer.due < pick.timer.due || (timer.due === pick.timer.due && timer.order < pick.timer.order)) {
        pick = { id, timer };
      }
    }
    return pick;
  }

  window.__demoClock = {
    now: () => now,
    /**
     * Moves the clock `ms` forward: runs the timers that come due on the way (each at its
     * own time), then, unless `frame` is false, one animation frame at the new time.
     */
    async step(ms, frame = true) {
      const target = now + Math.max(0, ms);
      for (let guard = 0; guard < 10000; guard++) {
        const due = dueTimer(target);
        if (!due) break;
        const { id, timer } = due;
        now = Math.max(now, timer.due);
        if (timer.every) {
          timer.due = now + timer.every;
          timer.order = order++;
        } else {
          timers.delete(id);
        }
        await run(timer.fn, timer.args);
      }
      now = target;
      if (frame && frames.size > 0) {
        const callbacks = [...frames.values()];
        frames.clear();
        for (const fn of callbacks) await run(fn, [now]);
      }
      seekAnimations();
      return now;
    },
  };
})();
