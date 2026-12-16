/**
 * Debounced switching between "click-through" and "interactive".
 *
 * Toggling the native ignore-cursor-events flag is relatively expensive, and
 * rapid toggling has been known to crash some platforms. So the controller
 * only toggles when the wanted state differs from the applied one, never
 * more often than `minIntervalMs`, never with two calls in flight, and only
 * goes back to click-through after the cursor has been off every duck for
 * `releaseDelayMs` (hysteresis at the edges of a duck).
 */
export interface ClickThroughOptions {
  /** Applies the native state; `ignore = true` means click-through. */
  apply(ignore: boolean): Promise<void>;
  /** Minimum time between two toggles. */
  minIntervalMs?: number;
  /** How long "not over a duck" must last before becoming click-through again. */
  releaseDelayMs?: number;
}

export class ClickThroughController {
  private ignoring: boolean;
  private wantInteractive = false;
  private busy = false;
  private lastToggleAt = Number.NEGATIVE_INFINITY;
  private releaseSince: number | null = null;
  private failures = 0;
  private timer: number | undefined;
  private stopped = false;
  private readonly minIntervalMs: number;
  private readonly releaseDelayMs: number;

  /** `initiallyIgnoring` must match the native state when the controller starts. */
  constructor(
    private readonly options: ClickThroughOptions,
    initiallyIgnoring = true,
  ) {
    this.ignoring = initiallyIgnoring;
    this.minIntervalMs = options.minIntervalMs ?? 100;
    this.releaseDelayMs = options.releaseDelayMs ?? 150;
  }

  /** Whether the window currently receives mouse events. */
  get interactive(): boolean {
    return !this.ignoring;
  }

  /** Feeds the wanted state. Cheap; call it on every cursor poll and pointer event. */
  update(wantInteractive: boolean): void {
    this.wantInteractive = wantInteractive;
    this.pump();
  }

  stop(): void {
    this.stopped = true;
    window.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private pump(): void {
    if (this.stopped) return;
    const now = performance.now();
    const wantIgnore = !this.wantInteractive;
    if (wantIgnore === this.ignoring) {
      this.releaseSince = null;
      return;
    }
    if (wantIgnore) {
      this.releaseSince ??= now;
      const wait = this.releaseSince + this.releaseDelayMs - now;
      if (wait > 0) return this.retryIn(wait);
    }
    const backoff = this.failures > 0 ? Math.min(5000, 250 * 2 ** this.failures) : 0;
    const wait = this.lastToggleAt + Math.max(this.minIntervalMs, backoff) - now;
    if (wait > 0) return this.retryIn(wait);
    if (this.busy) return; // re-pumped when the call in flight settles
    void this.toggle(wantIgnore);
  }

  private async toggle(ignore: boolean): Promise<void> {
    this.busy = true;
    this.lastToggleAt = performance.now();
    try {
      await this.options.apply(ignore);
      this.ignoring = ignore;
      this.failures = 0;
    } catch (err) {
      this.failures++;
      console.warn("[overlay] could not change click-through state", err);
    } finally {
      this.busy = false;
      this.releaseSince = null;
      this.pump();
    }
  }

  private retryIn(ms: number): void {
    if (this.timer !== undefined) return;
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      this.pump();
    }, Math.ceil(ms));
  }
}
