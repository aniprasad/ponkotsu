// Headless environment for running the real engine in Node: a minimal DOM, plus a
// fake clock with fake timers / requestAnimationFrame that the scenario advances.
class FakeClassList {
  private readonly names = new Set<string>();
  add(...names: string[]): void {
    for (const name of names) if (!this.names.has(name)) (this.names.add(name), domLog.writes++);
  }
  remove(...names: string[]): void {
    for (const name of names) if (this.names.delete(name)) domLog.writes++;
  }
  contains(name: string): boolean {
    return this.names.has(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const on = force ?? !this.names.has(name);
    if (on !== this.names.has(name)) domLog.writes++;
    if (on) this.names.add(name);
    else this.names.delete(name);
    return on;
  }
}

/** Every DOM change the engine makes (style writes, class changes, image swaps), for frame analysis. */
export const domLog = {
  writes: 0,
  hook: null as null | ((el: FakeElement, key: string, value: string, old: string | undefined) => void),
};

export class FakeElement {
  className = "";
  textContent = "";
  private _src = "";
  alt = "";
  draggable = true;
  readonly classList = new FakeClassList();
  readonly style = ((el: FakeElement) => ({
    props: new Map<string, string>(),
    setProperty(key: string, value: string) {
      domLog.writes++;
      domLog.hook?.(el, key, value, this.props.get(key));
      this.props.set(key, value);
    },
  }))(this);
  get src(): string {
    return this._src;
  }
  set src(value: string) {
    if (value !== this._src) domLog.writes++;
    this._src = value;
  }
  readonly children: FakeElement[] = [];
  parent: FakeElement | null = null;
  constructor(readonly tagName: string) {}
  get childElementCount(): number {
    return this.children.length;
  }
  get lastElementChild(): FakeElement | null {
    return this.children[this.children.length - 1] ?? null;
  }
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get offsetWidth(): number {
    // Roughly like the real bubble: 7 px per character + padding.
    return this.textContent.length <= 3 ? 16 : 22 + this.textContent.length * 6.5;
  }
  get offsetHeight(): number {
    return this.textContent.length <= 3 ? 26 : 22;
  }
  append(...elements: FakeElement[]): void {
    for (const element of elements) {
      element.remove();
      element.parent = this;
      this.children.push(element);
    }
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  getAttribute(name: string): string | null {
    return name === "src" ? this.src : null;
  }
  readonly listeners = new Map<string, Set<(event: any) => void>>();
  addEventListener(type: string, fn: (event: any) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (event: any) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  /** Calls this element's listeners for `type` (no bubbling: dispatch to the window separately). */
  dispatch(type: string, event: any): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
  }
  captured: number | null = null;
  setPointerCapture(id: number): void {
    this.captured = id;
  }
  releasePointerCapture(id: number): void {
    if (this.captured === id) this.captured = null;
  }
}

/** The fake window's event listeners (pointer events, blur), and a way to fire them. */
const windowListeners = new Map<string, Set<(event: any) => void>>();
export function dispatchWindow(type: string, event: any): void {
  for (const fn of [...(windowListeners.get(type) ?? [])]) fn(event);
}

// ------------------------------------------------------------- fake time
interface Timer {
  id: number;
  at: number;
  fn: () => void;
  every?: number;
  frame?: boolean;
}
let nowMs = 0;
let nextId = 1;
const timers = new Map<number, Timer>();
export const stats = { frames: 0, timeouts: 0 };
/** True while a requestAnimationFrame callback runs (false for plain timers). */
export let inFrame = false;
/** Whether the last timer that ran was a requestAnimationFrame callback. */
export let stepWasFrame = false;

function add(fn: () => void, at: number, every?: number, frame = false): number {
  const id = nextId++;
  timers.set(id, { id, at, fn, every, frame });
  return id;
}

const g = globalThis as Record<string, unknown>;
g.window ??= globalThis;
// SIM_SEED=n (run.mjs --seed): Math.random becomes a seeded generator (mulberry32), so a run is reproducible and
// two engine versions can be compared step by step (see trace.ts). The wall clock is fixed too (noon on a fixed
// day, advancing with the fake time): `World.night()` reads `new Date()` until a scenario calls `debug.setNight()`
// (e.g. while the characters are created), so otherwise a run would depend on the time of day (after 22:00 the
// night factor ramps up). Unset: the usual unseeded Math.random and the real clock.
if (process.env.SIM_SEED) {
  let seed = Number(process.env.SIM_SEED) >>> 0;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const NOON = new Date(2026, 0, 15, 12, 0, 0).getTime();
  class FixedDate extends Date {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(NOON + nowMs);
      else super(...(args as [string]));
    }
    static now(): number {
      return NOON + nowMs;
    }
  }
  g.Date = FixedDate;
}
g.addEventListener = (type: string, fn: (event: any) => void) => {
  if (!windowListeners.has(type)) windowListeners.set(type, new Set());
  windowListeners.get(type)!.add(fn);
};
g.removeEventListener = (type: string, fn: (event: any) => void) => void windowListeners.get(type)?.delete(fn);
g.document = { createElement: (tag: string) => new FakeElement(tag) };
Object.defineProperty(globalThis, "performance", { value: { now: () => nowMs }, configurable: true, writable: true });
g.setTimeout = (fn: () => void, ms?: number) => add(fn, nowMs + Math.max(0, ms ?? 0));
g.clearTimeout = (id: number) => void timers.delete(id);
g.setInterval = (fn: () => void, ms: number) => add(fn, nowMs + ms, ms);
g.clearInterval = (id: number) => void timers.delete(id);
g.requestAnimationFrame = (fn: (t: number) => void) =>
  add(() => fn(nowMs), Math.max(nowMs + 0.001, Math.ceil((nowMs + 0.001) / (1000 / 60)) * (1000 / 60)), undefined, true);
g.cancelAnimationFrame = (id: number) => void timers.delete(id);
g.Image = class {
  crossOrigin = "";
  src = "";
  decode(): Promise<void> {
    return Promise.reject(new Error("no images in the simulation"));
  }
};

export function now(): number {
  return nowMs;
}

/** Runs timers and frames in order for `ms` of fake time, calling `onStep` after each. */
export function advance(ms: number, onStep?: () => void): void {
  const end = nowMs + ms;
  for (;;) {
    let next: Timer | null = null;
    for (const timer of timers.values()) if (timer.at <= end && (!next || timer.at < next.at)) next = timer;
    if (!next) break;
    nowMs = next.at;
    timers.delete(next.id);
    if (next.every) add(next.fn, nowMs + next.every, next.every);
    if (next.frame) stats.frames++;
    else stats.timeouts++;
    inFrame = !!next.frame;
    stepWasFrame = inFrame;
    next.fn();
    inFrame = false;
    onStep?.();
  }
  nowMs = end;
}
