import { PokemonSetSchema, type PokemonSet, type TeamRecord, type UsageSnapshot } from "@ca/schema";
import type { Dex } from "./dex.js";
import { mostCommonSet } from "./smogon.js";

export interface EstimatedTeam {
  sets: PokemonSet[];
  /** Species with no usage data (could not be completed). */
  missing: string[];
  source: string;
}

/**
 * Complete a recorded team (species + items from open data) with the most common
 * moves/ability/nature/SP from a usage snapshot. Every filled field is listed in `assumed`.
 */
export function estimateTeam(record: TeamRecord, usage: UsageSnapshot, dex: Dex): EstimatedTeam {
  const sets: PokemonSet[] = [];
  const missing: string[] = [];
  for (const m of record.members) {
    const isStone = (item?: string) =>
      !!item &&
      (dex
        .megaStones()
        .get(item)
        ?.some((e) => e.baseId === m.species) ??
        false);
    const wantMega = isStone(m.item);
    const candidates = usage.entries.filter((e) => e.species === m.species && e.distributions);
    const entry = candidates.find((e) => (e.sets[0]?.mega ?? false) === wantMega) ?? candidates[0];
    const d = entry?.distributions;
    const common = d ? mostCommonSet(d, m.item) : undefined;
    if (!entry || !common) {
      missing.push(m.species);
      continue;
    }
    const ability = entry.sets[0]?.ability ?? common.ability;
    const assumed = ["moves", "ability", "nature", "sp", ...(m.item ? [] : ["item"])];
    const moveShare = Object.fromEntries((d?.moves ?? []).map((x) => [x.id, x.share]));
    const confidence: Record<string, number> = {
      nature: d?.spreads[0]?.share ?? 0,
      sp: d?.spreads[0]?.share ?? 0,
    };
    common.moves.forEach((mv, i) => (confidence[`moves.${i}`] = moveShare[mv] ?? 0));
    sets.push(
      PokemonSetSchema.parse({
        species: m.species,
        ...((m.item ?? common.item) ? { item: m.item ?? common.item } : {}),
        ability,
        nature: common.nature,
        sp: common.sp,
        moves: common.moves,
        confidence,
        assumed,
      }),
    );
  }
  return { sets, missing, source: usage.source.title };
}

/** An open team sheet member: everything but stat points (sheets do not show them). */
export interface SheetSet {
  species: string;
  item?: string;
  ability: string;
  nature?: string;
  moves: string[];
}

/**
 * Complete open team sheets with stat points from a usage snapshot: the most common spread with
 * the sheet's nature (or the most common spread, keeping the sheet's nature, if none matches).
 * Only `sp` (and `nature` if the sheet lacks it) is filled; both are listed in `assumed`.
 */
export function completeSheet(
  sheet: readonly SheetSet[],
  usage: UsageSnapshot,
  dex: Dex,
): EstimatedTeam {
  const sets: PokemonSet[] = [];
  const missing: string[] = [];
  for (const m of sheet) {
    const stoneFor = (item?: string) =>
      !!item &&
      (dex
        .megaStones()
        .get(item)
        ?.some((e) => e.baseId === m.species) ??
        false);
    const wantMega = stoneFor(m.item);
    const candidates = usage.entries.filter((e) => e.species === m.species && e.distributions);
    const entry = candidates.find((e) => (e.sets[0]?.mega ?? false) === wantMega) ?? candidates[0];
    const spreads = entry?.distributions?.spreads ?? [];
    const spread =
      (m.nature ? spreads.find((x) => x.nature === m.nature) : undefined) ?? spreads[0];
    if (!spread) {
      missing.push(m.species);
      continue;
    }
    const assumed = ["sp", ...(m.nature ? [] : ["nature"])];
    sets.push(
      PokemonSetSchema.parse({
        species: m.species,
        ...(m.item ? { item: m.item } : {}),
        ability: m.ability,
        nature: m.nature ?? spread.nature,
        sp: spread.sp,
        moves: m.moves,
        confidence: { sp: spread.share },
        assumed,
      }),
    );
  }
  return { sets, missing, source: usage.source.title };
}

/**
 * Build a candidate member from usage data. `id` may be a Mega forme ID (e.g. "tyranitarmega"):
 * then the base species with its Mega Stone is used. Items already on the team are avoided
 * (item clause) by taking the next most common item.
 */
export function candidateSet(
  id: string,
  usage: UsageSnapshot,
  dex: Dex,
  usedItems: ReadonlySet<string>,
): PokemonSet | undefined {
  const base = dex.species(id)?.isMega
    ? [...dex.megaStones().values()].flat().find((e) => e.megaId === id)?.baseId
    : id;
  if (!base) return undefined;
  const wantMega = base !== id;
  const entries = usage.entries.filter((e) => e.species === base && e.distributions);
  const entry = entries.find((e) => (e.sets[0]?.mega ?? false) === wantMega) ?? entries[0];
  const d = entry?.distributions;
  if (!entry || !d) return undefined;
  const item = wantMega ? entry.sets[0]?.item : d.items.find((i) => !usedItems.has(i.id))?.id;
  if (item && usedItems.has(item)) return undefined;
  const s = mostCommonSet(d, item);
  if (!s) return undefined;
  return PokemonSetSchema.parse({
    species: base,
    ...(item ? { item } : {}),
    ability: entry.sets[0]?.ability ?? s.ability,
    nature: s.nature,
    sp: s.sp,
    moves: s.moves,
    assumed: ["moves", "ability", "nature", "sp", "item"],
  });
}
