// Node-only: run battle jobs across worker threads (`@ca/sim/pool`).
import { Worker } from "node:worker_threads";
import type { PokemonSet, TeacherPosition } from "@ca/schema";
import type { BattleJob, Budget, Executor, MatchupAnalysis } from "./analyze.js";
import type { BattleResult } from "./runner.js";
import type { ReplayData } from "./replay.js";
import type { SearchOptions } from "./bestplay.js";

export interface PoolInit {
  regulationId: string;
  mine: PokemonSet[];
  theirs: PokemonSet[];
}

/** Splits jobs into contiguous chunks per worker; results keep job order (deterministic). */
export function workerPoolExecutor(
  init: PoolInit,
  workers: number,
): Executor & { close(): Promise<void> } {
  const pool = Array.from(
    { length: workers },
    () =>
      new Worker(new URL("./worker.ts", import.meta.url), {
        workerData: init,
        execArgv: ["--import", "tsx"],
      }),
  );
  let nextId = 0;
  const pending = new Map<number, (r: BattleResult[]) => void>();
  for (const w of pool) {
    w.on("message", (msg: { id: number; results: BattleResult[] }) => {
      pending.get(msg.id)?.(msg.results);
      pending.delete(msg.id);
    });
  }
  return {
    async run(jobs: BattleJob[]) {
      const size = Math.ceil(jobs.length / pool.length);
      const parts = await Promise.all(
        pool.map((w, i) => {
          const chunk = jobs.slice(i * size, (i + 1) * size);
          if (chunk.length === 0) return Promise.resolve([] as BattleResult[]);
          const id = nextId++;
          return new Promise<BattleResult[]>((resolve) => {
            pending.set(id, resolve);
            w.postMessage({ id, jobs: chunk });
          });
        }),
      );
      return parts.flat();
    },
    async close() {
      await Promise.all(pool.map((w) => w.terminate()));
    },
  };
}

export interface BestPlayTask {
  mine: PokemonSet[];
  theirs: PokemonSet[];
  ca: [number, number, number, number];
  cb: [number, number, number, number];
  seed: number;
  opts: SearchOptions;
}

/** Run best-play battles in parallel (one battle per worker at a time); results keep task order. */
export async function runBestPlayPool(
  regulationId: string,
  tasks: BestPlayTask[],
  workers: number,
  onDone?: (i: number) => void,
): Promise<ReplayData[]> {
  const pool = Array.from(
    { length: Math.max(1, Math.min(workers, tasks.length)) },
    () =>
      new Worker(new URL("./worker.ts", import.meta.url), {
        workerData: { regulationId, mine: [], theirs: [] },
        execArgv: ["--import", "tsx"],
      }),
  );
  const results: ReplayData[] = new Array<ReplayData>(tasks.length);
  let next = 0;
  try {
    await Promise.all(
      pool.map(async (w) => {
        while (next < tasks.length) {
          const i = next++;
          results[i] = await new Promise<ReplayData>((resolve, reject) => {
            const onMsg = (msg: { id: number; results: ReplayData }) => {
              if (msg.id !== i) return;
              w.off("message", onMsg);
              resolve(msg.results);
            };
            w.on("message", onMsg);
            w.once("error", reject);
            w.postMessage({ id: i, best: tasks[i] });
          });
          onDone?.(i);
        }
      }),
    );
  } finally {
    await Promise.all(pool.map((w) => w.terminate()));
  }
  return results;
}

export interface TeacherTask {
  teams: [string, string];
  a: PokemonSet[];
  b: PokemonSet[];
  configs: [[number, number, number, number], [number, number, number, number]];
  seed: number;
  opts: SearchOptions;
  kinds?: ("move" | "switch")[];
}

/** Label positions with the search in parallel (one battle per worker at a time); task order kept. */
export async function runTeacherPool(
  regulationId: string,
  tasks: TeacherTask[],
  workers: number,
  onDone?: (i: number) => void,
): Promise<TeacherPosition[][]> {
  const pool = Array.from(
    { length: Math.max(1, Math.min(workers, tasks.length)) },
    () =>
      new Worker(new URL("./worker.ts", import.meta.url), {
        workerData: { regulationId, mine: [], theirs: [] },
        execArgv: ["--import", "tsx"],
      }),
  );
  const results: TeacherPosition[][] = new Array<TeacherPosition[]>(tasks.length);
  let next = 0;
  try {
    await Promise.all(
      pool.map(async (w) => {
        while (next < tasks.length) {
          const i = next++;
          results[i] = await new Promise<TeacherPosition[]>((resolve, reject) => {
            const onMsg = (msg: { id: number; results: TeacherPosition[] }) => {
              if (msg.id !== i) return;
              w.off("message", onMsg);
              resolve(msg.results);
            };
            w.on("message", onMsg);
            w.once("error", reject);
            w.postMessage({ id: i, teacher: tasks[i] });
          });
          onDone?.(i);
        }
      }),
    );
  } finally {
    await Promise.all(pool.map((w) => w.terminate()));
  }
  return results;
}

export interface MatchupTask {
  mine: PokemonSet[];
  theirs: PokemonSet[];
  budget: Budget;
  seed: number;
}

/**
 * A reusable pool where each worker runs whole matchup analyses (for team search: many teams ×
 * many opponents). Results keep task order; deterministic per task.
 */
export function matchupPool(
  regulationId: string,
  workers: number,
): { run(tasks: MatchupTask[]): Promise<MatchupAnalysis[]>; close(): Promise<void> } {
  const pool = Array.from(
    { length: Math.max(1, workers) },
    () =>
      new Worker(new URL("./worker.ts", import.meta.url), {
        workerData: { regulationId, mine: [], theirs: [] },
        execArgv: ["--import", "tsx"],
      }),
  );
  let nextId = 0;
  return {
    async run(tasks) {
      const results = new Array<MatchupAnalysis>(tasks.length);
      let next = 0;
      await Promise.all(
        pool.map(async (w) => {
          while (next < tasks.length) {
            const i = next++;
            const id = nextId++;
            results[i] = await new Promise<MatchupAnalysis>((resolve, reject) => {
              const onMsg = (msg: { id: number; results: MatchupAnalysis }) => {
                if (msg.id !== id) return;
                w.off("message", onMsg);
                w.off("error", reject);
                resolve(msg.results);
              };
              w.on("message", onMsg);
              w.once("error", reject);
              w.postMessage({ id, matchup: tasks[i] });
            });
          }
        }),
      );
      return results;
    },
    async close() {
      await Promise.all(pool.map((w) => w.terminate()));
    },
  };
}
