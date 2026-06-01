/**
 * Request validation schemas (zod) for the HTTP API.
 *
 * Query/body inputs arrive as strings (or untyped JSON) and are coerced and
 * validated here so route handlers receive fully-typed, sane values. The
 * parsed outputs line up exactly with the typed query shapes in `@bv/core`
 * (TimeRange, AppsQuery, DestsQuery, TimeseriesQuery, Settings).
 */

import { z } from "zod";

/** Epoch-ms timestamp: accept number or numeric string, require a finite int. */
const epochMs = z.coerce.number().int().nonnegative();

/** Chain filter shared across endpoints. */
const chainFilter = z.enum(["all", "proxy", "direct"]);

/**
 * A from/to time range. `to` defaults to "now" and `from` to "24h ago" so the
 * endpoints are usable without explicit params. We do not force from <= to at
 * the schema level (queries simply return empty for inverted ranges), but we do
 * guarantee both are present integers.
 */
const DAY_MS = 86_400_000;

export const TimeRangeSchema = z
  .object({
    from: epochMs.optional(),
    to: epochMs.optional(),
  })
  .transform((q) => {
    const to = q.to ?? Date.now();
    const from = q.from ?? to - DAY_MS;
    return { from, to };
  });

export const SummaryQuerySchema = TimeRangeSchema;

export const AppsQuerySchema = z
  .object({
    from: epochMs.optional(),
    to: epochMs.optional(),
    chain: chainFilter.default("all"),
    sort: z.enum(["total", "down", "up", "destCount"]).default("total"),
  })
  .transform((q) => {
    const to = q.to ?? Date.now();
    const from = q.from ?? to - DAY_MS;
    return { from, to, chain: q.chain, sort: q.sort };
  });

export const DestsQuerySchema = z
  .object({
    from: epochMs.optional(),
    to: epochMs.optional(),
    app: z.string().min(1).optional(),
    chain: chainFilter.default("all"),
  })
  .transform((q) => {
    const to = q.to ?? Date.now();
    const from = q.from ?? to - DAY_MS;
    return { from, to, app: q.app, chain: q.chain };
  });

export const TimeseriesQuerySchema = z
  .object({
    from: epochMs.optional(),
    to: epochMs.optional(),
    groupBy: z.enum(["app", "chain"]).default("chain"),
    bucket: z.enum(["minute", "hour"]).default("minute"),
    app: z.string().min(1).optional(),
    dest: z.string().min(1).optional(),
  })
  .transform((q) => {
    const to = q.to ?? Date.now();
    const from = q.from ?? to - DAY_MS;
    return { from, to, groupBy: q.groupBy, bucket: q.bucket, app: q.app, dest: q.dest };
  });

/** GET /api/geo?from&to&chain&groupBy=country */
export const GeoQuerySchema = z
  .object({
    from: epochMs.optional(),
    to: epochMs.optional(),
    chain: chainFilter.default("all"),
    groupBy: z.literal("country").default("country"),
  })
  .transform((q) => {
    const to = q.to ?? Date.now();
    const from = q.from ?? to - DAY_MS;
    return { from, to, chain: q.chain, groupBy: q.groupBy };
  });

/** GET /api/insights?from&to */
export const InsightsQuerySchema = TimeRangeSchema;

/** GET /api/total/summary | /api/total/dests — from/to only. */
export const TotalQuerySchema = TimeRangeSchema;

/** GET /api/total/timeseries?from&to&bucket — nettop口径 trend by category. */
export const TotalTimeseriesQuerySchema = z
  .object({
    from: epochMs.optional(),
    to: epochMs.optional(),
    bucket: z.enum(["minute", "hour"]).default("hour"),
  })
  .transform((q) => {
    const to = q.to ?? Date.now();
    const from = q.from ?? to - DAY_MS;
    return { from, to, bucket: q.bucket };
  });

/** GET /api/total/apps?from&to&sort */
export const TotalAppsQuerySchema = z
  .object({
    from: epochMs.optional(),
    to: epochMs.optional(),
    sort: z.enum(["total", "direct", "local", "inbound"]).default("total"),
  })
  .transform((q) => {
    const to = q.to ?? Date.now();
    const from = q.from ?? to - DAY_MS;
    return { from, to, sort: q.sort };
  });

/** Settings body (PUT /api/settings). Mirrors the `Settings` contract. */
export const SettingsSchema = z.object({
  clashEndpoint: z.string().url(),
  pollIntervalMs: z.number().int().positive(),
  retentionMinuteDays: z.number().int().positive(),
  retentionHourDays: z.number().int().positive(),
  excludeProcesses: z.array(z.string()),
});

export type SettingsInput = z.infer<typeof SettingsSchema>;

// ---------------------------------------------------------------------------
// Response schemas — validate handler output to the EXACT contract shapes.
// ---------------------------------------------------------------------------

const intBytes = z.number().int().nonnegative();
const chainKind = z.enum(["proxy", "direct"]);

/** GET /api/live response. */
export const LiveResponseSchema = z.object({
  down: intBytes,
  up: intBytes,
  activeConnections: z.number().int().nonnegative(),
  connections: z.array(
    z.object({
      id: z.string(),
      app: z.string(),
      displayName: z.string(),
      dest: z.string(),
      isDomain: z.boolean(),
      country: z.string().nullable(),
      countryName: z.string().nullable(),
      chain: chainKind,
      down: intBytes,
      up: intBytes,
      ageMs: z.number().int().nonnegative(),
    }),
  ),
});

/** GET /api/geo response. */
export const GeoResponseSchema = z.object({
  rows: z.array(
    z.object({
      country: z.string().nullable(),
      countryName: z.string(),
      down: intBytes,
      up: intBytes,
      total: intBytes,
      destCount: z.number().int().nonnegative(),
    }),
  ),
});

/** GET /api/insights response. */
export const InsightsResponseSchema = z.object({
  busiestHour: z.number().int().min(0).max(23).nullable(),
  busiestHourBytes: intBytes,
  topApp: z
    .object({
      app: z.string(),
      displayName: z.string(),
      total: intBytes,
    })
    .nullable(),
  newDests: z.array(
    z.object({
      dest: z.string(),
      country: z.string().nullable(),
      firstSeen: z.number().int().nonnegative(),
    }),
  ),
});
