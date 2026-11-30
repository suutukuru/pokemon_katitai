import type { PokemonSet, UsageSnapshot } from "@ca/schema";
import { candidateSet, type Dex } from "@ca/data";

export { candidateSet };

/** All pairs of candidates that respect species/item clauses with the draft. */
export function candidatePairs(
  draft: PokemonSet[],
  candidates: string[],
  usage: UsageSnapshot,
  dex: Dex,
): { ids: [string, string]; team: PokemonSet[] }[] {
  const out: { ids: [string, string]; team: PokemonSet[] }[] = [];
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const used = new Set(draft.map((m) => m.item).filter((x): x is string => !!x));
      const a = candidateSet(candidates[i]!, usage, dex, used);
      if (!a) continue;
      if (a.item) used.add(a.item);
      const b = candidateSet(candidates[j]!, usage, dex, used);
      if (!b) continue;
      const species = new Set([...draft, a, b].map((m) => m.species));
      if (species.size !== draft.length + 2) continue;
      out.push({ ids: [candidates[i]!, candidates[j]!], team: [...draft, a, b] });
    }
  }
  return out;
}
