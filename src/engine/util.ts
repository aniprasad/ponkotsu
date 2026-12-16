/** Small math and randomness helpers for the engine. */

/** A `[min, max]` range; `rand` picks a number inside it. */
export type Range = readonly [number, number];

export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export const lerp = (from: number, to: number, t: number): number => from + (to - from) * t;

/** Frame-rate independent smoothing: the share of the remaining distance to cover in `dt` seconds. */
export const ease = (dt: number, tau: number): number => (tau <= 0 ? 1 : 1 - Math.exp(-dt / tau));

export const rand = ([min, max]: Range): number => min + Math.random() * (max - min);

export const chance = (probability: number): boolean => Math.random() < probability;

export const sign = (value: number): 1 | -1 => (value < 0 ? -1 : 1);

/** Device pixels per CSS px (1 outside a browser). */
export function pixelRatio(): number {
  return typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1;
}

export function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

/** Like `pick`, but avoids repeating `last` when there is a choice. */
export function pickFresh<T>(items: readonly T[], last: T | null | undefined): T {
  if (items.length < 2) return items[0];
  let item = pick(items);
  while (item === last) item = pick(items);
  return item;
}

/** Picks a key with probability proportional to its weight. */
export function pickWeighted<K extends string>(weights: Readonly<Record<K, number>>): K {
  const entries = Object.entries(weights) as [K, number][];
  let roll = Math.random() * entries.reduce((sum, [, weight]) => sum + Math.max(0, weight), 0);
  for (const [key, weight] of entries) {
    roll -= Math.max(0, weight);
    if (roll < 0) return key;
  }
  return entries[0][0];
}

/** Picks an item with probability proportional to its `weight`, or null if there are none. */
export function pickWeightedItem<T extends { weight: number }>(items: readonly T[]): T | null {
  const total = items.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
  if (!(total > 0)) return items[0] ?? null;
  let roll = Math.random() * total;
  for (const item of items) {
    roll -= Math.max(0, item.weight);
    if (roll < 0) return item;
  }
  return items[items.length - 1];
}

/** The items in random order (a copy). */
export function shuffled<T>(items: readonly T[]): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * A damped spring that pulls `value` toward `target`. Used for squash and
 * stretch, head tilts and righting a tumbling duck.
 */
export class Spring {
  value = 0;
  velocity = 0;
  target = 0;

  /**
   * @param frequency Oscillation frequency in Hz (stiffness).
   * @param damping Damping ratio: below 1 it overshoots and wobbles, 1 settles without overshoot.
   * @param epsilon How close to the target counts as settled (in the value's own units).
   */
  constructor(
    private readonly frequency: number,
    private readonly damping: number,
    private readonly epsilon: number,
  ) {}

  /** Advances the spring by `dt` seconds. Returns whether it is still moving. */
  step(dt: number): boolean {
    if (this.settled()) {
      this.value = this.target;
      this.velocity = 0;
      return false;
    }
    const omega = 2 * Math.PI * this.frequency;
    const stiffness = omega * omega;
    const friction = 2 * this.damping * omega;
    let left = Math.min(dt, 0.1);
    while (left > 1e-6) {
      const h = Math.min(left, 1 / 240);
      this.velocity += (-stiffness * (this.value - this.target) - friction * this.velocity) * h;
      this.value += this.velocity * h;
      left -= h;
    }
    return true;
  }

  settled(): boolean {
    return Math.abs(this.value - this.target) < this.epsilon && Math.abs(this.velocity) < this.epsilon * 10;
  }

  /** Jumps straight to `value` (the target is unchanged). */
  set(value: number): void {
    this.value = value;
    this.velocity = 0;
  }

  /** Jumps to `value` and stays there. */
  reset(value = 0): void {
    this.value = this.target = value;
    this.velocity = 0;
  }
}
