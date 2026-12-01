import type { SimLevel } from "./sim-protocol";

export interface OppResult {
  id: string;
  label: string;
  value: number;
  safest: number;
  bring: string[];
  usage?: Record<string, number>;
}

/** One "対戦させる" of a party: its text then, and the result against each opponent. */
export interface Run {
  id: string;
  /** the party it belongs to (runs from before parties existed have none and are not shown) */
  partyId?: string;
  at: string;
  /** what changed from the party's previous run ("ライチュウ → ブリジュラス") */
  change: string;
  text: string;
  members: string[];
  level: SimLevel;
  group: string;
  results: OppResult[];
  avg: number;
}

const KEY = "ca.sim.history.v1";
/** kept per party */
const PER_PARTY = 30;

export function loadRuns(): Run[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as Run[];
  } catch {
    return [];
  }
}

export function saveRuns(runs: Run[]): void {
  const count = new Map<string, number>();
  const kept = runs.filter((r) => {
    if (!r.partyId) return false;
    const n = (count.get(r.partyId) ?? 0) + 1;
    count.set(r.partyId, n);
    return n <= PER_PARTY;
  });
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    /* storage unavailable: history lasts for this visit only */
  }
}

/** The previous run measured the same way (same precision and opponents), for differences. */
export function previousOf(runs: Run[], i: number): Run | undefined {
  const r = runs[i];
  if (!r) return undefined;
  const ids = (x: Run) =>
    x.results
      .map((y) => y.id)
      .sort()
      .join();
  return runs
    .slice(i + 1)
    .find((x) => x.level === r.level && x.group === r.group && ids(x) === ids(r));
}

/** How often each member is brought in `run` (averaged over its opponents). */
export function bringRates(run: Run | undefined): Record<string, number> {
  const sum: Record<string, number> = {};
  const n: Record<string, number> = {};
  for (const r of run?.results ?? [])
    for (const [sp, v] of Object.entries(r.usage ?? {})) {
      sum[sp] = (sum[sp] ?? 0) + v;
      n[sp] = (n[sp] ?? 0) + 1;
    }
  return Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, v / n[k]!]));
}

export const pct = (x: number) => `${Math.round(x * 100)}%`;
export const signed = (x: number) => `${x >= 0 ? "+" : ""}${Math.round(x * 100)}`;
