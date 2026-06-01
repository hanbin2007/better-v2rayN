/**
 * Test-only fake of the `nettop` child process. Replays canned stdout (a CSV
 * snapshot) through a real Readable stream and resolves `done` once drained, so
 * the daemon's poll path runs end-to-end WITHOUT ever spawning the real binary.
 *
 * Each poll spawns TWO children (tcp then udp), so the canned `outputs` are
 * consumed two-at-a-time in order: outputs[0]=poll1 tcp, outputs[1]=poll1 udp,
 * outputs[2]=poll2 tcp, outputs[3]=poll2 udp, ... If more spawns happen than
 * outputs provided, subsequent children emit nothing and exit 0 immediately.
 */

import { Readable } from "node:stream";
import type { NettopChild, SpawnNettop } from "../src/spawn.js";

/** A spawn call recorded by the fake (for assertions on args). */
export interface SpawnCall {
  nettopPath: string;
  args: string[];
}

export interface FakeSpawnController {
  spawn: SpawnNettop;
  /** Every (nettopPath, args) the daemon spawned, in order. */
  calls: SpawnCall[];
}

/**
 * Build a fake spawn that, per invocation, returns the next canned output. The
 * `outputs` are matched in order. A child stays "open" until its stream is fully
 * consumed (the daemon reads stdout to 'end'), then exits 0.
 */
export function makeFakeSpawn(outputs: readonly string[]): FakeSpawnController {
  const calls: SpawnCall[] = [];
  let idx = 0;

  const spawn: SpawnNettop = (nettopPath, args) => {
    calls.push({ nettopPath, args: [...args] });
    const body = outputs[idx] ?? "";
    idx += 1;

    const stdout = Readable.from([body]);
    const stderr = Readable.from([]);

    const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        // Resolve once stdout has been fully read (end) — mirrors a child that
        // emits its snapshot then exits. Guard so we resolve even if no reader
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

    const child: NettopChild = {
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

/**
 * A failing fake spawn: every child immediately errors (exit -1, empty stdout),
 * mimicking a missing / unauthorized `nettop` binary so the gap + backoff path
 * can be exercised.
 */
export function makeFailingSpawn(): FakeSpawnController {
  const calls: SpawnCall[] = [];

  const spawn: SpawnNettop = (nettopPath, args) => {
    calls.push({ nettopPath, args: [...args] });
    const stdout = Readable.from([""]);
    const stderr = Readable.from(["nettop: command not found\n"]);
    const done = Promise.resolve({ code: -1 as number | null, signal: null });
    return {
      stdout,
      stderr,
      done,
      kill() {
        stdout.destroy();
      },
    };
  };

  return { spawn, calls };
}
