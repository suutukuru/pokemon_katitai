import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPack, loadAllPacks } from "@ca/data";
import { FsPackSource } from "@ca/data/node";
import { Dex } from "@ca/sim";
import type { Learnsets } from "@ca/schema";
import type { Io } from "./commands.js";

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../../data/base/learnsets.json");

interface PsDex {
  data: { Learnsets: Record<string, { learnset?: Record<string, string[]> }> };
  species: {
    get(id: string): { id: string; baseSpecies: string; changesFrom?: string; prevo?: string };
  };
}

/**
 * `data:build-learnsets`: every species legal in any regulation pack → the moves it can learn in
 * Pokémon Champions, from pokemon-showdown's `champions` mod together with its gen 9 data (the
 * champions table misses moves used at official events, e.g. Incineroar's Knock Off): every source (tournament teams use
 * moves Showdown lists only for older generations, e.g. Indeedee-F's Ally Switch), plus the whole
 * pre-evolution chain (egg moves such as Rillaboom's Fake Out live on Grookey). Formes without
 * their own entry (Megas, …) use the species they change from. May include a move the game does not
 * offer; the regulation's bannedMoves still apply.
 */
export function buildLearnsets(io: Io): number {
  const dexes = (["champions", "gen9"] as const).map((m) =>
    (Dex as unknown as { mod(m: string): PsDex }).mod(m),
  );
  const dex = dexes[0]!;
  const source = new FsPackSource();
  const species = new Set<string>();
  for (const p of loadAllPacks(source))
    for (const s of loadPack(source, p.id).legal.species) species.add(s);
  const out: Learnsets = {
    source: {
      title: "pokemon-showdown 0.11.11, data/mods/champions + data (gen 9) learnsets",
      note: "覚え方の世代は問わない＋進化前の技も含む（大会で使われた技がすべて入ることをテストで確認）。メガ等の姿は元の種族の表。実機に無い技が混ざる可能性あり",
    },
    species: {},
  };
  const missing: string[] = [];
  for (const id of [...species].sort()) {
    let sp = dex.species.get(id);
    if (!dex.data.Learnsets[sp.id]?.learnset)
      sp = dex.species.get(sp.changesFrom ?? sp.baseSpecies);
    const moves = new Set<string>();
    for (let s: typeof sp | undefined = sp, guard = 0; s && guard < 5; guard++) {
      for (const d of dexes)
        for (const m of Object.keys(d.data.Learnsets[s.id]?.learnset ?? {})) moves.add(m);
      s = s.prevo ? dex.species.get(s.prevo) : undefined;
    }
    if (!moves.size) {
      missing.push(id);
      continue;
    }
    out.species[id] = [...moves].sort();
  }
  writeFileSync(OUT, JSON.stringify(out) + "\n");
  io.out(
    `${Object.keys(out.species).length}種族の覚える技を書きました（不明: ${missing.join(", ") || "なし"}）`,
  );
  return missing.length ? 1 : 0;
}
