// Runs the battle simulator (pokemon-showdown, bundled for the browser) off the UI thread.
// One matchup analysis per request; the screen runs several workers in parallel.
import {
  baseDex,
  candidateSet,
  dexWithNewSpecies,
  displayName,
  gameSpec,
  learnset,
  loadPack,
  parseUsageSnapshot,
} from "@ca/data";
import { ChampionsCalc } from "@ca/calc";
import {
  NatureSchema,
  PokemonSetSchema,
  STAT_IDS,
  type PokemonSet,
  type UsageSnapshot,
} from "@ca/schema";
import { MECHANIC_IDS } from "@ca/engine";
import { formatShowdown, parseShowdown } from "@ca/ingest";
import {
  analyzeMatchup,
  budgetFrom,
  Dex,
  inProcessExecutor,
  simContext,
  type Budget,
} from "@ca/sim";
import { packSource } from "./bundled";
import type {
  BuilderLists,
  CandidateInfo,
  EditSet,
  SimLevel,
  SimRequest,
  SimResponse,
  SpeciesOptions,
} from "./sim-protocol";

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

const STAT_JA: Record<string, string> = {
  hp: "HP",
  atk: "こうげき",
  def: "ぼうぎょ",
  spa: "とくこう",
  spd: "とくぼう",
  spe: "すばやさ",
};
const jaSort = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "ja");
const toSet = (s: PokemonSet): EditSet => ({
  species: s.species,
  ...(s.item ? { item: s.item } : {}),
  ability: s.ability,
  nature: s.nature,
  sp: { ...s.sp },
  moves: [...s.moves],
});
const fromSet = (s: EditSet): PokemonSet =>
  PokemonSetSchema.parse({
    ...s,
    moves: s.moves.filter(Boolean).length ? s.moves.filter(Boolean) : ["protect"],
  });
interface PsLookup {
  species: { get(id: string): { abilities: Record<string, string> } };
  natures: { get(id: string): { plus?: string; minus?: string } };
}
const psDex = () => (Dex as unknown as { mod(m: string): PsLookup }).mod("champions");

function builderLists(regulationId: string): BuilderLists {
  const pack = packOf(regulationId);
  const spec = gameSpec();
  return {
    species: pack.legal.species
      .map((id) => ({ id, name: displayName("species", id), en: displayName("species", id, "en") }))
      .sort(jaSort),
    items: pack.legal.items.map((id) => ({ id, name: displayName("items", id) })).sort(jaSort),
    natures: NatureSchema.options.map((n) => {
      const x = psDex().natures.get(n);
      return {
        id: n,
        name: displayName("natures", n.toLowerCase()),
        ...(x.plus ? { plus: x.plus } : {}),
        ...(x.minus ? { minus: x.minus } : {}),
      };
    }),
    stats: STAT_IDS.map((id) => ({ id, name: STAT_JA[id] ?? id })),
    sp: { total: spec.statPoints.total.value, perStat: spec.statPoints.perStat.value },
  };
}

async function speciesOptions(
  regulationId: string,
  species: string,
  usedItems: string[],
): Promise<SpeciesOptions> {
  const pack = packOf(regulationId);
  const usage = await usageFor(regulationId);
  const dex = dexWithNewSpecies(baseDex(), pack.overrides.newSpecies);
  const d = usage?.entries.find((e) => e.species === species && e.distributions)?.distributions;
  const share = (xs: { id: string; share: number }[] | undefined, id: string) =>
    xs?.find((x) => x.id === id)?.share ?? 0;
  const banned = new Set(pack.legal.bannedMoves);
  const moves = (learnset(species) ?? [])
    .filter((m) => !banned.has(m))
    .map((id) => ({ id, name: displayName("moves", id), share: share(d?.moves, id) }))
    .sort((a, b) => b.share - a.share || jaSort(a, b));
  const items = pack.legal.items
    .map((id) => ({ id, name: displayName("items", id), share: share(d?.items, id) }))
    .sort((a, b) => b.share - a.share || jaSort(a, b));
  const abilities = [...new Set(Object.values(psDex().species.get(species).abilities))]
    .map((n) => ({ id: n.toLowerCase().replace(/[^a-z0-9]+/g, ""), name: "" }))
    .map((a) => ({ ...a, name: displayName("abilities", a.id) }));
  const usual = usage ? candidateSet(species, usage, dex, new Set(usedItems)) : undefined;
  const common: EditSet = usual
    ? toSet(usual)
    : {
        species,
        ability: abilities[0]?.id ?? "",
        nature: "Hardy",
        sp: Object.fromEntries(STAT_IDS.map((k) => [k, 0])),
        moves: moves.slice(0, 4).map((m) => m.id),
      };
  return {
    species,
    abilities,
    moves,
    items,
    common,
    commonSource: usual ? (usage?.source.title ?? "") : "",
  };
}

self.onmessage = async (ev: MessageEvent<SimRequest>) => {
  const req = ev.data;
  try {
    if (req.type === "builder") {
      post({ type: "builder", id: req.id, lists: builderLists(req.regulationId) });
      return;
    }
    if (req.type === "japanese") {
      // any paste (English or Japanese) → the Japanese paste style; unreadable text is kept
      const r = parse(req.text, req.regulationId);
      const ok = r.members.length > 0 && !r.issues.some((i) => i.severity === "error");
      post({
        type: "japanese",
        id: req.id,
        text: ok ? formatShowdown(r.members, req.lang ?? "ja") + "\n" : req.text,
        label: r.members.map((m) => displayName("species", m.species)).join("・"),
        count: r.members.length,
        errors: r.issues
          .filter((i) => i.severity === "error")
          .map((i) => `${i.line ? `${i.line}行目: ` : ""}${i.message}`),
      });
      return;
    }
    if (req.type === "species") {
      post({
        type: "species",
        id: req.id,
        options: await speciesOptions(req.regulationId, req.species, req.usedItems),
      });
      return;
    }
    if (req.type === "stats") {
      const calc = new ChampionsCalc(packOf(req.regulationId), gameSpec());
      post({ type: "stats", id: req.id, stats: { ...calc.stats({ set: fromSet(req.set) }) } });
      return;
    }
    if (req.type === "format") {
      post({
        type: "format",
        id: req.id,
        text: formatShowdown(req.sets.map(fromSet), "ja") + "\n",
      });
      return;
    }
    if (req.type === "inspect") {
      const r = parse(req.text, req.regulationId);
      const { out } = await candidates(req.regulationId, req.opponents);
      post({
        type: "inspect",
        id: req.id,
        sets: r.members.map(toSet),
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
      post({ type: "swap", id: req.id, text: formatShowdown(next, "ja") + "\n" });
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
