/**
 * Ingest pipeline: turn raw `log-traffic` CSV lines into persisted minute
 * buckets. PURE of any child-process / spawn concerns so it can be exercised in
 * tests against a captured fixture without ever invoking the Little Snitch CLI.
 *
 * Pipeline (spec §3.1, §4.1):
 *   raw CSV lines ─parseLsLogLine─▶ LsLogRow[]
 *               ─foldLsBuckets(classify+dedup)─▶ LsMinuteBucket[]
 *               ─upsertLsMinuteBuckets─▶ ls_traffic_minute
 *
 * Two entrypoints:
 *  - {@link ingestRows}  : fold + persist an already-parsed batch (used by both
 *    the backfill path and the streaming line buffer once a batch is ready).
 *  - {@link parseLines}  : tolerant line→row parser that skips the header, blank
 *    and malformed lines (so a garbled stream line cannot crash the daemon).
 *
 * Folding keys each row by its OWN `date` column (Little Snitch byteCount* are
 * per-interval increments), so a batch may span many minutes; `nowMs` is only a
 * fallback for rows whose date is unparseable.
 */

import {
  type LsDb,
  type LsLogRow,
  type LsMinuteBucket,
  type ProxyEndpoint,
  type FoldLsOptions,
  parseLsLogLine,
  lsDateToMs,
  foldLsBuckets,
  upsertLsMinuteBuckets,
  setLsWatermark,
} from "@bv/core";

/** Options for an ingest call: how to classify + the wall clock for fallbacks. */
export interface IngestOptions {
  proxyEndpoints: readonly ProxyEndpoint[];
  excludeProcesses: readonly string[];
  /** Wall clock (epoch ms) used as the minute fallback for undated rows. */
  nowMs: number;
  /** Keep app_public rows (default true; collector stores for bypass cross-check). */
  keepAppPublic?: boolean;
}

/** Result of ingesting a batch: what was written and the new high-water mark. */
export interface IngestResult {
  /** Rows that parsed (pre-classification). */
  parsedRows: number;
  /** Distinct minute buckets written (post fold + dedup). */
  bucketsWritten: number;
  /** Sum of bytes (down+up) across all written buckets. */
  bytesTotal: number;
  /**
   * Highest row `date` seen in this batch, as epoch ms, or null if the batch
   * carried no parseable dates. Used to advance the collector watermark so the
   * next backfill resumes from here.
   */
  maxRowTs: number | null;
}

/**
 * Parse a batch of raw CSV lines into rows, tolerantly. Header, blank and
 * malformed lines are dropped (never throw). Exposed so the streaming reader can
 * reuse the exact same parsing as the backfill path.
 */
export function parseLines(lines: Iterable<string>): LsLogRow[] {
  const rows: LsLogRow[] = [];
  for (const line of lines) {
    let row: LsLogRow | null;
    try {
      row = parseLsLogLine(line);
    } catch {
      // A single garbled line must never break the batch.
      row = null;
    }
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * Fold + persist an already-parsed batch of rows. Returns ingest metrics. The
 * watermark is NOT advanced here (the daemon owns that, so it can decide when a
 * window is fully consumed); {@link maxRowTs} is provided for it to use.
 */
export function ingestRows(
  db: LsDb,
  rows: readonly LsLogRow[],
  opts: IngestOptions,
): IngestResult {
  const foldOpts: FoldLsOptions = {
    proxyEndpoints: opts.proxyEndpoints,
    excludeProcesses: opts.excludeProcesses,
    keepAppPublic: opts.keepAppPublic ?? true,
  };

  const buckets: LsMinuteBucket[] = foldLsBuckets(rows, opts.nowMs, foldOpts);

  if (buckets.length > 0) {
    upsertLsMinuteBuckets(db, buckets);
  }

  let bytesTotal = 0;
  for (const b of buckets) bytesTotal += b.bytesDown + b.bytesUp;

  return {
    parsedRows: rows.length,
    bucketsWritten: buckets.length,
    bytesTotal,
    maxRowTs: maxRowTimestamp(rows),
  };
}

/** Convenience: parse raw lines then ingest in one call. */
export function ingestLines(
  db: LsDb,
  lines: Iterable<string>,
  opts: IngestOptions,
): IngestResult {
  return ingestRows(db, parseLines(lines), opts);
}

/**
 * The maximum parseable row `date` (epoch ms) across a batch, or null if none
 * parse. Used as the collector's resume watermark.
 */
export function maxRowTimestamp(rows: readonly LsLogRow[]): number | null {
  let max: number | null = null;
  for (const r of rows) {
    const ms = lsDateToMs(r.date);
    if (Number.isFinite(ms) && (max === null || ms > max)) max = ms;
  }
  return max;
}

/**
 * Advance the persisted watermark for the next backfill resume. Wraps
 * {@link setLsWatermark} so the daemon (and tests) have a single place that
 * encodes "stamp last_ts = max(existing, batch max) and last_poll_ts = now".
 * No-op when the batch carried no parseable dates.
 */
export function advanceWatermark(db: LsDb, result: IngestResult, pollTs: number): void {
  if (result.maxRowTs !== null) {
    setLsWatermark(db, result.maxRowTs, pollTs);
  }
}
