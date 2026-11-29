import type { PokemonSet } from "@ca/schema";
import type { Io } from "./commands.js";

/** A candidate member: its set, where it came from, and a re-make for other teammates' items. */
export interface PoolEntry {
  species: string;
  set: PokemonSet;
  source: string;
  /** same species with an item not in `used` (item clause), if possible */
  withItems?: (used: ReadonlySet<string>) => PokemonSet | undefined;
}

export interface TeamScore {
  /** mean equilibrium win rate over the opponents */
  value: number;
  perOpponent: number[];
  /** how often each member is brought at the equilibrium, averaged over opponents */
  usage: Record<string, number>;
}

export type Evaluate = (team: PokemonSet[], level: "fast" | "confirm") => Promise<TeamScore>;

export interface SearchResult {
  team: PokemonSet[];
  score: TeamScore;
  history: { round: number; out: string; in: string; before: number; after: number }[];
}

const items = (team: readonly PokemonSet[]) =>
  new Set(team.map((m) => m.item).filter((x): x is string => !!x));

/** Swap `out` for `cand`, respecting species and item clauses; undefined if impossible. */
export function swapMember(
  team: readonly PokemonSet[],
  out: string,
  cand: PoolEntry,
): PokemonSet[] | undefined {
  const rest = team.filter((m) => m.species !== out);
  if (rest.length !== team.length - 1 || rest.some((m) => m.species === cand.species))
    return undefined;
  const used = items(rest);
  const set =
    !cand.set.item || !used.has(cand.set.item) ? cand.set : (cand.withItems?.(used) ?? undefined);
  if (!set) return undefined;
  const at = team.findIndex((m) => m.species === out);
  const next = [...team];
  next[at] = set;
  return next;
}

/**
 * Hill climbing over members: score the starting teams, then repeatedly replace the member the
 * equilibrium brings least with every pool candidate (cheap "fast" evaluation), re-check the best
 * few with the "confirm" budget, and keep a swap only if it beats the current team's confirmed
 * score by `margin`. Members that could not be improved are not retried. Deterministic for a
 * deterministic `evaluate`.
 */
export async function searchTeam(opts: {
  starts: { label: string; team: PokemonSet[] }[];
  pool: PoolEntry[];
  evaluate: Evaluate;
  rounds: number;
  confirm: number;
  margin: number;
  io: Io;
}): Promise<SearchResult> {
  const { io } = opts;
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  let best: { label: string; team: PokemonSet[]; fast: TeamScore } | undefined;
  for (const s of opts.starts) {
    const fast = await opts.evaluate(s.team, "fast");
    io.err(`  出発点 ${s.label}: ${pct(fast.value)}`);
    if (!best || fast.value > best.fast.value) best = { ...s, fast };
  }
  if (!best) throw new Error("no starting team");
  let team = best.team;
  let score = await opts.evaluate(team, "confirm");
  io.err(`出発点: ${best.label}（確認 ${pct(score.value)}）`);
  const history: SearchResult["history"] = [];
  const settled = new Set<string>();
  for (let round = 1; round <= opts.rounds; round++) {
    const order = team
      .map((m) => m.species)
      .filter((s) => !settled.has(s))
      .sort((a, b) => (score.usage[a] ?? 0) - (score.usage[b] ?? 0) || a.localeCompare(b));
    const out = order[0];
    if (!out) break;
    const trials: { cand: PoolEntry; team: PokemonSet[]; fast: TeamScore }[] = [];
    for (const cand of opts.pool) {
      const next = swapMember(team, out, cand);
      if (!next) continue;
      trials.push({ cand, team: next, fast: await opts.evaluate(next, "fast") });
    }
    trials.sort(
      (a, b) => b.fast.value - a.fast.value || a.cand.species.localeCompare(b.cand.species),
    );
    io.err(
      `ラウンド${round}: ${out}（選出率 ${pct(score.usage[out] ?? 0)}）の代わり ${trials.length}候補、上位: ${trials
        .slice(0, opts.confirm)
        .map((t) => `${t.cand.species} ${pct(t.fast.value)}`)
        .join(" / ")}`,
    );
    let accepted = false;
    for (const t of trials.slice(0, opts.confirm)) {
      const c = await opts.evaluate(t.team, "confirm");
      if (c.value > score.value + opts.margin) {
        history.push({ round, out, in: t.cand.species, before: score.value, after: c.value });
        io.err(`  → 採用 ${out} → ${t.cand.species}: ${pct(score.value)} → ${pct(c.value)}`);
        team = t.team;
        score = c;
        accepted = true;
        break;
      }
    }
    if (!accepted) {
      settled.add(out);
      io.err(`  → ${out} は据え置き`);
    }
  }
  return { team, score, history };
}
