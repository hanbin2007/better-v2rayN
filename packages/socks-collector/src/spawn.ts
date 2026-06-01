/**
 * Child-process seam for the macOS `nettop` CLI.
 *
 * The daemon never references `child_process` directly: it takes a
 * {@link SpawnNettop} function so tests can inject a fake that replays a fixture
 * instead of spawning the real `nettop` binary. The default implementation
 * ({@link realSpawn}) is the only place that touches `node:child_process`, and
 * it is never exercised in tests.
 *
 * `nettop` is a one-shot, bounded command here (`nettop -P -L 1 -x -t {tcp,udp}`):
 * it prints one CSV snapshot of cumulative per-socket counters and exits, exactly
 * like the bounded backfill child in the Little Snitch collector. The daemon
 * collects each child's full stdout to completion, parses it, then spawns again
 * on the next poll.
 */

import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

/** A spawned `nettop` process exposing just what the daemon consumes. */
export interface NettopChild {
  /** The child's stdout, as a readable stream of the CSV snapshot. */
  stdout: NodeJS.ReadableStream;
  /** The child's stderr (logged at debug for diagnostics). */
  stderr: NodeJS.ReadableStream;
  /** Resolves with the exit code (or signal) once the child terminates. */
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Request termination (SIGTERM). Safe to call multiple times. */
  kill(): void;
}

/**
 * Spawn the `nettop` CLI with the given arguments. Injected into the daemon so
 * it is fully testable without the binary.
 */
export type SpawnNettop = (nettopPath: string, args: readonly string[]) => NettopChild;

/**
 * The production spawn: invoke the real `nettop` binary. NOT used in any test
 * (tests inject a fake that replays a fixture). The daemon always receives an
 * injected spawn in tests.
 */
export const realSpawn: SpawnNettop = (nettopPath, args) => {
  const child: ChildProcessByStdio<null, Readable, Readable> = spawn(nettopPath, [...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      let settled = false;
      const settle = (
        code: number | null,
        signal: NodeJS.Signals | null,
      ): void => {
        if (settled) return;
        settled = true;
        resolve({ code, signal });
      };
      child.on("close", (code, signal) => settle(code, signal));
      // `error` (e.g. ENOENT: binary missing) fires without a close on some
      // platforms — treat it as a non-zero exit so the daemon backs off.
      child.on("error", () => settle(-1, null));
    },
  );

  return {
    stdout: child.stdout,
    stderr: child.stderr,
    done,
    kill() {
      try {
        child.kill("SIGTERM");
      } catch {
        // already dead — ignore.
      }
    },
  };
};
