// Messages between the "期待勝率" screen and its simulation workers (src/sim-worker.ts).

export type SimLevel = "fast" | "normal" | "detail";

export interface MemberInfo {
  species: string;
  name: string;
  item: string;
}

export interface CandidateInfo {
  /** key: "<source>|<species>" */
  key: string;
  species: string;
  name: string;
  item: string;
  /** "大会: 1位 …" or "使用率" */
  source: string;
}

export type SimRequest =
  | { type: "inspect"; id: number; regulationId: string; text: string; opponents: string[] }
  | {
      type: "swap";
      id: number;
      regulationId: string;
      text: string;
      out: string;
      candidate: string;
      opponents: string[];
    }
  | {
      type: "matchup";
      id: number;
      regulationId: string;
      mine: string;
      theirs: string;
      level: SimLevel;
      seed: number;
    };

export type SimResponse =
  | {
      type: "inspect";
      id: number;
      members: MemberInfo[];
      candidates: CandidateInfo[];
      issues: string[];
    }
  | { type: "swap"; id: number; text: string }
  | {
      type: "matchup";
      id: number;
      /** expected win rate when both sides mix brings optimally */
      value: number;
      /** best worst-case win rate of a single bring */
      safest: number;
      /** most played bring: [lead, lead, back, back] display names */
      bring: string[];
      /** how often each member (species ID) is brought at the equilibrium (0..1) */
      usage: Record<string, number>;
      battles: number;
      ms: number;
    }
  | { type: "error"; id: number; message: string };

/** A request without its id (the pool assigns ids). */
export type SimRequestBody = SimRequest extends infer R
  ? R extends SimRequest
    ? Omit<R, "id">
    : never
  : never;
