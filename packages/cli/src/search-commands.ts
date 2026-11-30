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

/** Usage-data prior for trying two newcomers together (e.g. how often they share a team). */
export type PairPrior = (a: string, b: string) => number;

/** Swap two members at once (`outs`) for two candidates, with species and item clauses. */
export function swapPair(
  team: readonly PokemonSet[],
  outs: [string, string],
  cands: [PoolEntry, PoolEntry],
): PokemonSet[] | undefined {
  if (cands[0].species === cands[1].species) return undefined;
  const first = swapMember(team, outs[0], cands[0]);
  return first ? swapMember(first, outs[1], cands[1]) : undefined;
}

/**
 * Hill climbing over members. Score the starting teams; then each round replaces the member the
 * equilibrium brings least with every pool candidate ("fast" evaluation), re-checks the best few
 * with the "confirm" budget and keeps a swap only if it beats the current team by `margin`.
 * When no single swap helps any member (a local optimum), and `pairs` is given, two members are
 * replaced at once: out-pairs from the `pairs.outs` least brought members, in-pairs ranked by the
 * usage prior (players' combinations) and the best `pairs.width` evaluated. After any accepted
 * change every member is open again. Deterministic for a deterministic `evaluate`.
 */
export async function searchTeam(opts: {
  starts: { label: string; team: PokemonSet[] }[];
  pool: PoolEntry[];
  evaluate: Evaluate;
  rounds: number;
  confirm: number;
  margin: number;
  pairs?: { prior: PairPrior; width: number; outs: number };
  /** treat every starting member as already tried alone (start with the pair stage) */
  pairsFirst?: boolean;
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
  const settled = new Set<string>(opts.pairsFirst ? team.map((m) => m.species) : []);
  let pairsDone = false;
  /** confirm the best `confirm` trials; adopt the first that beats the current team */
  const tryAdopt = async (
    round: number,
    trials: { label: string; outLabel: string; team: PokemonSet[]; fast: TeamScore }[],
  ) => {
    trials.sort((a, b) => b.fast.value - a.fast.value || a.label.localeCompare(b.label));
    for (const t of trials.slice(0, opts.confirm)) {
      const c = await opts.evaluate(t.team, "confirm");
      if (c.value > score.value + opts.margin) {
        history.push({ round, out: t.outLabel, in: t.label, before: score.value, after: c.value });
        io.err(`  → 採用 ${t.outLabel} → ${t.label}: ${pct(score.value)} → ${pct(c.value)}`);
        team = t.team;
        score = c;
        settled.clear();
        pairsDone = false;
        return true;
      }
    }
    return false;
  };
  const byUsage = (a: string, b: string) =>
    (score.usage[a] ?? 0) - (score.usage[b] ?? 0) || a.localeCompare(b);
  for (let round = 1; round <= opts.rounds; round++) {
    const out = team
      .map((m) => m.species)
      .filter((s) => !settled.has(s))
      .sort(byUsage)[0];
    if (out) {
      const trials = [];
      for (const cand of opts.pool) {
        const next = swapMember(team, out, cand);
        if (!next) continue;
        trials.push({
          label: cand.species,
          outLabel: out,
          team: next,
          fast: await opts.evaluate(next, "fast"),
        });
      }
      trials.sort((a, b) => b.fast.value - a.fast.value || a.label.localeCompare(b.label));
      io.err(
        `ラウンド${round}: ${out}（選出率 ${pct(score.usage[out] ?? 0)}）の代わり ${trials.length}候補、上位: ${trials
          .slice(0, opts.confirm)
          .map((t) => `${t.label} ${pct(t.fast.value)}`)
          .join(" / ")}`,
      );
      if (!(await tryAdopt(round, trials))) {
        settled.add(out);
        io.err(`  → ${out} は据え置き`);
      }
      continue;
    }
    // every member settled: two at a time, guided by the usage prior
    if (!opts.pairs || pairsDone) break;
    pairsDone = true;
    const low = team
      .map((m) => m.species)
      .sort(byUsage)
      .slice(0, opts.pairs.outs);
    const outPairs: [string, string][] = [];
    for (let i = 0; i < low.length; i++)
      for (let j = i + 1; j < low.length; j++) outPairs.push([low[i]!, low[j]!]);
    const candidates: { outs: [string, string]; ins: [PoolEntry, PoolEntry]; prior: number }[] = [];
    for (const outs of outPairs)
      for (let i = 0; i < opts.pool.length; i++)
        for (let j = i + 1; j < opts.pool.length; j++) {
          const ins: [PoolEntry, PoolEntry] = [opts.pool[i]!, opts.pool[j]!];
          if (!swapPair(team, outs, ins)) continue;
          candidates.push({ outs, ins, prior: opts.pairs.prior(ins[0].species, ins[1].species) });
        }
    candidates.sort(
      (a, b) =>
        b.prior - a.prior ||
        `${a.outs}${a.ins[0].species}${a.ins[1].species}`.localeCompare(
          `${b.outs}${b.ins[0].species}${b.ins[1].species}`,
        ),
    );
    const picked = candidates.filter((c) => c.prior > 0).slice(0, opts.pairs.width);
    const trials = [];
    for (const c of picked)
      trials.push({
        label: `${c.ins[0].species}+${c.ins[1].species}`,
        outLabel: `${c.outs[0]}+${c.outs[1]}`,
        team: swapPair(team, c.outs, c.ins)!,
        fast: await opts.evaluate(swapPair(team, c.outs, c.ins)!, "fast"),
      });
    trials.sort((a, b) => b.fast.value - a.fast.value || a.label.localeCompare(b.label));
    io.err(
      `ラウンド${round}（2匹同時）: ${low.join("・")} から2匹、相方データ上位 ${picked.length}組、上位: ${trials
        .slice(0, opts.confirm)
        .map((t) => `${t.outLabel}→${t.label} ${pct(t.fast.value)}`)
        .join(" / ")}`,
    );
    if (!(await tryAdopt(round, trials))) {
      io.err("  → 2匹同時でも改善なし（終了）");
      break;
    }
  }
  return { team, score, history };
}
