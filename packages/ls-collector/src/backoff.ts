/**
 * Exponential backoff helper for the Little Snitch stream child restart loop.
 *
 * Unlike the Clash collector (which polls on a fixed cadence), this daemon keeps
 * a single long-lived `littlesnitch log-traffic -s` child alive. When that child
 * exits / errors we restart it; if it keeps dying we back off exponentially
 * (base, 2x, 4x, ...) up to a ceiling so we do not spin on a permanently-broken
 * binary, then reset to the base delay the moment the child runs healthily again.
 *
 * Mirrors packages/collector/src/backoff.ts so the two daemons reason alike.
 */

/** Base delay between stream-child restarts when healthy (~1s). */
export const DEFAULT_BASE_RESTART_MS = 1_000;

/** Default ceiling for the backoff delay (~30s, matching the Clash collector). */
export const DEFAULT_MAX_BACKOFF_MS = 30_000;

export interface BackoffOptions {
  /** The healthy restart delay, used as the backoff base. */
  baseMs: number;
  /** Upper bound for the computed delay. */
  maxMs?: number;
}

/**
 * Tracks a consecutive-failure count and derives the next sleep duration.
 * Stateful but trivial; kept separate so it can be unit-reasoned in isolation.
 */
export class Backoff {
  private readonly baseMs: number;
  private readonly maxMs: number;
  private failures = 0;

  constructor(options: BackoffOptions) {
    this.baseMs = Math.max(1, Math.floor(options.baseMs));
    this.maxMs = Math.max(this.baseMs, Math.floor(options.maxMs ?? DEFAULT_MAX_BACKOFF_MS));
  }

  /** Reset to the healthy cadence after the child has run successfully. */
  reset(): void {
    this.failures = 0;
  }

  /** Record a failure (advances the exponent for the next delay). */
  fail(): void {
    // Cap the exponent so the doubling cannot overflow on long outages.
    if (this.failures < 30) this.failures += 1;
  }

  /** True when at least one consecutive failure has been recorded. */
  get isFailing(): boolean {
    return this.failures > 0;
  }

  /**
   * The delay to wait before the next restart. base when healthy, otherwise
   * base * 2^(failures-1) clamped to maxMs.
   */
  nextDelayMs(): number {
    if (this.failures === 0) return this.baseMs;
    const factor = 2 ** (this.failures - 1);
    const delay = this.baseMs * factor;
    return Math.min(delay, this.maxMs);
  }
}
