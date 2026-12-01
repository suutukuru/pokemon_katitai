import { useEffect, useMemo, useRef } from "react";
import type { SimRequest, SimRequestBody, SimResponse } from "./sim-protocol";

export type Ask = (req: SimRequestBody) => Promise<SimResponse>;
export interface Pool {
  /** one request on the helper worker (lists, formatting, stats …) */
  ask: Ask;
  /** run every request across up to 4 workers; onDone as each finishes */
  runAll: (reqs: SimRequestBody[], onDone: (i: number, r: SimResponse) => void) => Promise<void>;
}

/** A small promise-based pool of simulation workers (created on first use). */
export function usePool(): Pool {
  const pool = useRef<Worker[]>([]);
  const helper = useRef<Worker | null>(null);
  const seq = useRef(0);
  useEffect(
    () => () => {
      for (const w of pool.current) w.terminate();
      pool.current = [];
      helper.current?.terminate();
      helper.current = null;
    },
    [],
  );
  // stable across renders (the editor's live stats depend on `ask`)
  return useMemo(() => {
    const make = () => new Worker(new URL("./sim-worker.ts", import.meta.url), { type: "module" });
    const call = (w: Worker, req: SimRequestBody) =>
      new Promise<SimResponse>((resolve) => {
        const id = ++seq.current;
        const on = (ev: MessageEvent<SimResponse>) => {
          if (ev.data.id !== id) return;
          w.removeEventListener("message", on);
          resolve(ev.data);
        };
        w.addEventListener("message", on);
        w.postMessage({ ...req, id } as SimRequest);
      });
    return {
      ask: (req) => call((helper.current ??= make()), req),
      runAll: async (reqs, onDone) => {
        const n = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2, reqs.length));
        while (pool.current.length < n) pool.current.push(make());
        let next = 0;
        await Promise.all(
          pool.current.slice(0, n).map(async (w) => {
            while (next < reqs.length) {
              const i = next++;
              onDone(i, await call(w, reqs[i]!));
            }
          }),
        );
      },
    };
  }, []);
}
