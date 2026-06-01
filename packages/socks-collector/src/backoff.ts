/**
 * Exponential backoff helper for the SOCKS nettop poll loop.
 *
 * The daemon polls `nettop` on a fixed cadence (cfg.socksPollIntervalMs). When a
 * poll fails (nettop spawn / read error) we back off exponentially (base, 2x,
 * 4x, ...) up to a ceiling so we do not spin on a permanently-broken binary,
 * then reset to the base delay the moment a poll succeeds again.
 *
 * Mirrors packages/ls-collector/src/backoff.ts so the daemons reason alike.
 */

/** Base delay between polls when healthy (~1s). */
export const DEFAULT_BASE_RESTART_MS = 1_000;

/** Default ceiling for the backoff delay (~30s, matching the other collectors). */
export const DEFAULT_MAX_BACKOFF_MS = 30_000;

export interface BackoffOptions {
  /** The healthy poll delay, used as the backoff base. */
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

  /** Reset to the healthy cadence after a poll succeeds. */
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
   * The delay to wait before the next poll. base when healthy, otherwise
   * base * 2^(failures-1) clamped to maxMs.
   */
  nextDelayMs(): number {
    if (this.failures === 0) return this.baseMs;
    const factor = 2 ** (this.failures - 1);
    const delay = this.baseMs * factor;
    return Math.min(delay, this.maxMs);
  }
}
