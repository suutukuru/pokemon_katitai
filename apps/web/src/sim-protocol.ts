// Messages between the party screens and its simulation workers (src/sim-worker.ts).

export type SimLevel = "fast" | "normal" | "detail";

/** One member as the party builder edits it (IDs; names are looked up for display). */
export interface EditSet {
  species: string;
  item?: string;
  ability: string;
  nature: string;
  sp: Record<string, number>;
  moves: string[];
}

export interface Named {
  id: string;
  name: string;
}

/** Lists the builder needs once per regulation. */
export interface BuilderLists {
  species: (Named & { en: string })[];
  items: Named[];
  natures: (Named & { plus?: string; minus?: string })[];
  stats: Named[];
  sp: { total: number; perStat: number };
}

/** Choices for one species, most used first (usage data), and its most common set. */
export interface SpeciesOptions {
  species: string;
  abilities: Named[];
  moves: (Named & { share: number })[];
  items: (Named & { share: number })[];
  common: EditSet;
  /** where `common` comes from */
  commonSource: string;
}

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
  | { type: "builder"; id: number; regulationId: string }
  | { type: "species"; id: number; regulationId: string; species: string; usedItems: string[] }
  | { type: "stats"; id: number; regulationId: string; set: EditSet }
  | { type: "format"; id: number; sets: EditSet[] }
  | {
      type: "japanese";
      id: number;
      regulationId: string;
      text: string;
      /** "en": English Showdown text (to paste into Showdown); default Japanese */
      lang?: "ja" | "en";
    }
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
      /** the members as editable sets */
      sets: EditSet[];
      candidates: CandidateInfo[];
      issues: string[];
    }
  | { type: "builder"; id: number; lists: BuilderLists }
  | { type: "species"; id: number; options: SpeciesOptions }
  | { type: "stats"; id: number; stats: Record<string, number> }
  | { type: "format"; id: number; text: string }
  | {
      type: "japanese";
      id: number;
      text: string;
      label: string;
      /** Pokémon read */
      count: number;
      /** lines that could not be read ("3行目: 「…」が見つかりません") */
      errors: string[];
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
