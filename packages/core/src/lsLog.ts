/**
 * Little Snitch `log-traffic` CSV parsing — pure, no I/O.
 *
 * The macOS Little Snitch CLI
 *   `/Applications/Little Snitch.app/Contents/Components/littlesnitch log-traffic`
 * emits CSV with this fixed header (verified on-machine):
 *
 *   date,direction,uid,ipAddress,remoteHostname,protocol,port,connectCount,
 *   denyCount,byteCountIn,byteCountOut,connectingExecutable,parentAppExecutable
 *
 * Notes on the real data (see test-fixtures/ls_sample.csv):
 *  - `date` is ISO-8601 UTC, e.g. "2026-05-30T09:50:37Z" (the historic `-b/-e`
 *    arguments use "YYYY-MM-DD HH:MM:SS" but the *output* column is ISO-8601).
 *  - `remoteHostname` is frequently EMPTY (no reverse DNS / sniffed name).
 *  - `ipAddress` may be an IPv6 literal (which contains ':' — must not be split
 *    as a CSV delimiter; it never is, but the parser must not choke on it).
 *  - Path fields (`connectingExecutable`, `parentAppExecutable`) are usually
 *    double-quoted and CAN contain commas / spaces, hence the quote-aware
 *    tokenizer below.
 *
 * This module ONLY parses text into typed rows. Classification, dedup and
 * folding live in lsAggregate.ts.
 */

/** One parsed `log-traffic` row (all fields as strings except the numerics). */
export interface LsLogRow {
  /** Raw date string from the CSV (ISO-8601 UTC, e.g. "2026-05-30T09:50:37Z"). */
  date: string;
  /** Connection direction: "out" (we initiated) or "in" (inbound to us). */
  direction: "in" | "out";
  /** Owning unix uid (0 = root; sing-box TUN mirror rows are usually uid 0). */
  uid: number;
  /** Remote IP literal (IPv4 or IPv6). */
  ipAddress: string;
  /** Reverse-DNS / sniffed hostname; OFTEN empty. */
  remoteHostname: string;
  /** IP protocol number (6 = TCP, 17 = UDP). */
  protocol: number;
  /** Remote port. */
  port: number;
  /** Number of connections folded into this row. */
  connectCount: number;
  /** Number of denied connections folded into this row. */
  denyCount: number;
  /** Bytes received (download) over the row's interval. */
  byteCountIn: number;
  /** Bytes sent (upload) over the row's interval. */
  byteCountOut: number;
  /** Absolute path to the process that owns the connection. */
  connectingExecutable: string;
  /** Absolute path to the parent .app bundle executable (may be empty). */
  parentAppExecutable: string;
}

/** The canonical header, in column order, that LsLogRow maps onto. */
export const LS_LOG_COLUMNS = [
  "date",
  "direction",
  "uid",
  "ipAddress",
  "remoteHostname",
  "protocol",
  "port",
  "connectCount",
  "denyCount",
  "byteCountIn",
  "byteCountOut",
  "connectingExecutable",
  "parentAppExecutable",
] as const;

/**
 * Split a single CSV line into raw string fields, honouring double-quoted
 * fields (which may contain commas) and the `""` escape for a literal quote.
 *
 * This is a minimal RFC-4180-style tokenizer scoped to single physical lines
 * (Little Snitch never embeds newlines inside a field). It is exported so the
 * collector can reuse it for streaming line-at-a-time parsing.
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];

    if (inQuotes) {
      if (ch === '"') {
        // A doubled quote ("") inside a quoted field is a literal quote.
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }

  fields.push(cur);
  return fields;
}

/** Coerce a string field to a finite integer, defaulting to 0. */
function intOr0(value: string | undefined): number {
  const n = Number((value ?? "").trim());
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/** Is this line the CSV header row (starts with the literal "date,")? */
export function isLsHeaderLine(line: string): boolean {
  return line.trimStart().toLowerCase().startsWith("date,direction,");
}

/**
 * Parse one already-tokenized field array into an LsLogRow. Returns null when
 * the row is malformed (too few columns). The header row also returns null via
 * the non-numeric `uid`/`port` guard, but callers should skip it with
 * {@link isLsHeaderLine} first.
 *
 * Direction normalizes to "in" only for an exact (case-insensitive) "in";
 * everything else is "out" (the dominant, safe default for byte accounting).
 */
export function rowFromFields(fields: readonly string[]): LsLogRow | null {
  if (fields.length < LS_LOG_COLUMNS.length) return null;

  const direction = (fields[1] ?? "").trim().toLowerCase() === "in" ? "in" : "out";

  return {
    date: (fields[0] ?? "").trim(),
    direction,
    uid: intOr0(fields[2]),
    ipAddress: (fields[3] ?? "").trim(),
    remoteHostname: (fields[4] ?? "").trim(),
    protocol: intOr0(fields[5]),
    port: intOr0(fields[6]),
    connectCount: intOr0(fields[7]),
    denyCount: intOr0(fields[8]),
    byteCountIn: intOr0(fields[9]),
    byteCountOut: intOr0(fields[10]),
    connectingExecutable: (fields[11] ?? "").trim(),
    parentAppExecutable: (fields[12] ?? "").trim(),
  };
}

/** Parse a single CSV line into an LsLogRow (or null for header/malformed). */
export function parseLsLogLine(line: string): LsLogRow | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (isLsHeaderLine(trimmed)) return null;
  return rowFromFields(parseCsvLine(trimmed));
}

/**
 * Parse a whole `log-traffic` CSV blob into rows. The header line (if present)
 * is skipped; blank and malformed lines are dropped. Handles both "\n" and
 * "\r\n" line endings.
 */
export function parseLsLog(csv: string): LsLogRow[] {
  const out: LsLogRow[] = [];
  for (const rawLine of csv.split(/\r?\n/)) {
    const row = parseLsLogLine(rawLine);
    if (row) out.push(row);
  }
  return out;
}

/**
 * Convert a Little Snitch ISO-8601 date string to epoch milliseconds. Returns
 * NaN for unparseable input (callers should guard). Exposed so the collector
 * can derive minute buckets without re-implementing date handling.
 */
export function lsDateToMs(date: string): number {
  return Date.parse(date);
}
