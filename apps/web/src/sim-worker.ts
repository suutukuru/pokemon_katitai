// Runs the battle simulator (pokemon-showdown, bundled for the browser) off the UI thread.
// One matchup analysis per request; the screen runs several workers in parallel.
import {
  baseDex,
  candidateSet,
  dexWithNewSpecies,
  displayName,
  gameSpec,
  loadPack,
  parseUsageSnapshot,
} from "@ca/data";
import type { PokemonSet, UsageSnapshot } from "@ca/schema";
import { MECHANIC_IDS } from "@ca/engine";
import { formatShowdown, parseShowdown } from "@ca/ingest";
import { analyzeMatchup, budgetFrom, inProcessExecutor, simContext, type Budget } from "@ca/sim";
import { packSource } from "./bundled";
import type { CandidateInfo, SimLevel, SimRequest, SimResponse } from "./sim-protocol";

const post = (m: SimResponse) => (self as unknown as Worker).postMessage(m);

const usageFiles = import.meta.glob("../../../packages/data/usage/*/*.json", { import: "default" });
const usageCache = new Map<string, Promise<UsageSnapshot | undefined>>();
function usageFor(regulationId: string): Promise<UsageSnapshot | undefined> {
  let p = usageCache.get(regulationId);
  if (!p) {
    const key = Object.keys(usageFiles)
      .filter((k) => k.includes(`/usage/${regulationId}/`))
      .sort((a, b) => {
        const m = (k: string) => /(\d{4}-\d{2})-\w+-(\d+)\.json$/.exec(k) ?? ["", "", "0"];
        return m(b)[1]!.localeCompare(m(a)[1]!) || Number(m(b)[2]) - Number(m(a)[2]);
      })[0];
    p = key ? usageFiles[key]!().then((j) => parseUsageSnapshot(j)) : Promise.resolve(undefined);
    usageCache.set(regulationId, p);
  }
  return p;
}

const packOf = (id: string) => loadPack(packSource, id, { knownMechanics: MECHANIC_IDS });
const parse = (text: string, regulationId: string) => {
  const pack = packOf(regulationId);
  return parseShowdown(text, { legal: { species: pack.legal.species, items: pack.legal.items } });
};

/** Same quick budget as `team:search` (fast), and two scaled budgets of weights.json. */
function budgetOf(level: SimLevel, params: Record<string, number>): Budget {
  if (level === "fast")
    return {
      screenBattles: 1,
      topConfigs: 2,
      matrixBattles: 6,
      turnOptions: 2,
      turnRollouts: 1,
      fictitiousIterations: 1000,
    };
  return budgetFrom(params, level === "normal" ? 0.1 : 0.25);
}

/** Candidates: every set the opponents use, then the most used species' common sets. */
async function candidates(regulationId: string, opponents: string[]) {
  const pack = packOf(regulationId);
  const out: { info: CandidateInfo; set: PokemonSet }[] = [];
  const seen = new Set<string>();
  opponents.forEach((t) => {
    const [label, text] = t.split("\u0000") as [string, string];
    for (const set of parse(text, regulationId).members) {
      if (seen.has(set.species)) continue;
      seen.add(set.species);
      out.push({ info: info(set, `大会: ${label}`), set });
    }
  });
  const usage = await usageFor(regulationId);
  const dex = dexWithNewSpecies(baseDex(), pack.overrides.newSpecies);
  for (const e of usage?.entries ?? []) {
    if (out.length >= 60) break;
    if (seen.has(e.species) || !pack.legal.species.includes(e.species)) continue;
    const set = usage ? candidateSet(e.species, usage, dex, new Set()) : undefined;
    if (!set) continue;
    seen.add(e.species);
    out.push({ info: info(set, "使用率"), set });
  }
  return { out, usage, dex };
}
const info = (s: PokemonSet, source: string): CandidateInfo => ({
  key: `${source}|${s.species}`,
  species: s.species,
  name: displayName("species", s.species),
  item: s.item ? displayName("items", s.item) : "なし",
  source,
});

self.onmessage = async (ev: MessageEvent<SimRequest>) => {
  const req = ev.data;
  try {
    if (req.type === "inspect") {
      const r = parse(req.text, req.regulationId);
      const { out } = await candidates(req.regulationId, req.opponents);
      post({
        type: "inspect",
        id: req.id,
        members: r.members.map((m) => ({
          species: m.species,
          name: displayName("species", m.species),
          item: m.item ? displayName("items", m.item) : "なし",
        })),
        candidates: out.map((c) => c.info),
        issues: r.issues.filter((i) => i.severity === "error").map((i) => i.message),
      });
      return;
    }
    if (req.type === "swap") {
      const team = parse(req.text, req.regulationId).members;
      const { out, usage, dex } = await candidates(req.regulationId, req.opponents);
      const cand = out.find((c) => c.info.key === req.candidate);
      if (!cand) throw new Error("候補が見つかりません");
      const rest = team.filter((m) => m.species !== req.out);
      if (rest.some((m) => m.species === cand.set.species))
        throw new Error(`${cand.info.name} はすでにパーティにいます`);
      const used = new Set(rest.map((m) => m.item).filter((x): x is string => !!x));
      // item clause: another common item of the same species if this one is taken
      const set =
        !cand.set.item || !used.has(cand.set.item)
          ? cand.set
          : usage
            ? candidateSet(cand.set.species, usage, dex, used)
            : undefined;
      if (!set) throw new Error(`${cand.info.name} の持ち物がほかのポケモンと重なります`);
      const next = team.map((m) => (m.species === req.out ? set : m));
      post({ type: "swap", id: req.id, text: formatShowdown(next) + "\n" });
      return;
    }
    const t0 = performance.now();
    const pack = packOf(req.regulationId);
    const ctx = simContext(pack, gameSpec());
    const mine = parse(req.mine, req.regulationId).members;
    const theirs = parse(req.theirs, req.regulationId).members;
    if (mine.length < pack.rules.bringCount || theirs.length < pack.rules.bringCount)
      throw new Error(`パーティは${pack.rules.bringCount}匹以上必要です`);
    const a = await analyzeMatchup(
      ctx,
      mine,
      theirs,
      inProcessExecutor(ctx, mine, theirs),
      budgetOf(req.level, ctx.params),
      req.seed,
    );
    const best = a.equilibrium.mine.indexOf(Math.max(...a.equilibrium.mine));
    const usage: Record<string, number> = {};
    for (const m of mine) usage[m.species] = 0;
    a.matrix.mine.forEach((sp, i) => {
      for (const s of sp) usage[s] = (usage[s] ?? 0) + a.equilibrium.mine[i]!;
    });
    post({
      type: "matchup",
      id: req.id,
      value: a.equilibrium.value,
      safest: a.safest.worstRate,
      bring: (a.matrix.mine[best] ?? []).map((s) => displayName("species", s)),
      usage,
      battles: a.battles,
      ms: Math.round(performance.now() - t0),
    });
  } catch (e) {
    post({ type: "error", id: req.id, message: e instanceof Error ? e.message : String(e) });
  }
};
