/**
 * Test-only fake of the littlesnitch child process. Replays canned stdout (a
 * fixture) through a real Readable stream and resolves `done` once drained, so
 * the daemon's stream/backfill paths run end-to-end WITHOUT ever spawning the
 * real (root-only) binary.
 */

import { Readable } from "node:stream";
import type { LsChild, SpawnLittlesnitch } from "../src/spawn.js";

/** A spawn call recorded by the fake (for assertions on args). */
export interface SpawnCall {
  cliPath: string;
  args: string[];
}

export interface FakeSpawnController {
  spawn: SpawnLittlesnitch;
  /** Every (cliPath, args) the daemon spawned, in order. */
  calls: SpawnCall[];
}

/**
 * Build a fake spawn that, per invocation, returns the next canned output. The
 * `outputs` are matched in order; if more spawns happen than outputs provided,
 * subsequent children emit nothing and exit 0 immediately (the daemon will then
 * back off / be stopped by the test).
 *
 * A child whose `exitImmediately` is false stays "open" until its stream is
 * fully consumed (the readline `for await` ends), then exits 0.
 */
export function makeFakeSpawn(
  outputs: readonly string[],
): FakeSpawnController {
  const calls: SpawnCall[] = [];
  let idx = 0;

  const spawn: SpawnLittlesnitch = (cliPath, args) => {
    calls.push({ cliPath, args: [...args] });
    const body = outputs[idx] ?? "";
    idx += 1;

    const stdout = Readable.from([body]);
    const stderr = Readable.from([]);

    const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        // Resolve once stdout has been fully read (end) — mirrors a child that
        // emits its output then exits. Guard so we resolve even if no reader
        // attaches (Readable.from emits 'end' after the data is consumed).
        let settled = false;
        const settle = (): void => {
          if (settled) return;
          settled = true;
          resolve({ code: 0, signal: null });
        };
        stdout.on("end", settle);
        stdout.on("close", settle);
        // Safety: never hang the test if the stream is empty and produces no end.
        if (body === "") setImmediate(settle);
      },
    );

    const child: LsChild = {
      stdout,
      stderr,
      done,
      kill() {
        stdout.destroy();
      },
    };
    return child;
  };

  return { spawn, calls };
}
