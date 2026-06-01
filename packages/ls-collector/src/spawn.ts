/**
 * Child-process seam for the Little Snitch CLI.
 *
 * The daemon never references `child_process` directly: it takes a
 * {@link SpawnLittlesnitch} function so tests can inject a fake that replays a
 * fixture instead of spawning the real (root-only) `littlesnitch` binary. The
 * default implementation ({@link realSpawn}) is the only place that touches
 * `node:child_process`, and it is never exercised in tests.
 */

import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

/** A spawned Little Snitch process exposing just what the daemon consumes. */
export interface LsChild {
  /** The child's stdout, as an async-iterable of raw bytes/strings. */
  stdout: NodeJS.ReadableStream;
  /** The child's stderr (logged at debug for diagnostics). */
  stderr: NodeJS.ReadableStream;
  /** Resolves with the exit code (or signal) once the child terminates. */
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Request termination (SIGTERM). Safe to call multiple times. */
  kill(): void;
}

/**
 * Spawn the Little Snitch CLI with the given arguments. Injected into the daemon
 * so it is fully testable without the binary.
 */
export type SpawnLittlesnitch = (cliPath: string, args: readonly string[]) => LsChild;

/**
 * The production spawn: invoke the real `littlesnitch` binary. NOT used in any
 * test (the binary requires root and must never run in CI / dev). The daemon
 * always receives an injected spawn in tests.
 */
export const realSpawn: SpawnLittlesnitch = (cliPath, args) => {
  const child: ChildProcessByStdio<null, Readable, Readable> = spawn(cliPath, [...args], {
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
