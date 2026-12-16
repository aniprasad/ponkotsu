/**
 * The user's options (`EngineOptions` in `types.ts`): merging a partial
 * update into the options in effect, with every value checked.
 */
import type { EngineOptions } from "./types";
import { clamp } from "./util";

/** Allowed range of each numeric option (as documented on `EngineOptions`). */
const RANGES = {
  sizeScale: [0.7, 1.5],
  chattiness: [0.5, 1.5],
  sleepiness: [0.5, 1.5],
} as const satisfies Partial<Record<keyof EngineOptions, readonly [number, number]>>;

/** Allowed values of each option that has a few (as documented on `EngineOptions`, in order): other numbers snap to the nearest. */
const CHOICES = {
  breakEvery: [30, 45, 60, 90],
} as const satisfies Partial<Record<keyof EngineOptions, readonly number[]>>;

const FLAGS = ["cpuHeadaches", "activityAwareness", "breakReminders", "lowPower", "climbWindows"] as const satisfies readonly (keyof EngineOptions)[];

/** `current` with the valid values of `patch` applied: numbers clamped or snapped, unknown keys, wrong types and NaN ignored. */
export function mergeOptions(current: Readonly<EngineOptions>, patch: unknown): EngineOptions {
  const next: EngineOptions = { ...current };
  if (!patch || typeof patch !== "object") return next;
  const p = patch as Record<string, unknown>;
  for (const key of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
    const value = p[key];
    if (typeof value === "number" && Number.isFinite(value)) next[key] = clamp(value, RANGES[key][0], RANGES[key][1]);
  }
  for (const key of Object.keys(CHOICES) as (keyof typeof CHOICES)[]) {
    const value = p[key];
    if (typeof value === "number" && Number.isFinite(value)) next[key] = nearest(value, CHOICES[key]);
  }
  for (const key of FLAGS) {
    const value = p[key];
    if (typeof value === "boolean") next[key] = value;
  }
  return next;
}

/** The allowed value closest to `value`; on a tie, the larger one (`allowed` is in increasing order). */
function nearest(value: number, allowed: readonly number[]): number {
  let best = allowed[0];
  for (const option of allowed) if (Math.abs(option - value) <= Math.abs(best - value)) best = option;
  return best;
}
