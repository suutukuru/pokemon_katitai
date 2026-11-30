import { describe, expect, it } from "vitest";
import { PokemonSetSchema, type PokemonSet } from "@ca/schema";
import {
  searchTeam,
  swapMember,
  swapPair,
  type PoolEntry,
  type TeamScore,
} from "../src/search-commands.js";

const mon = (species: string, item?: string): PokemonSet =>
  PokemonSetSchema.parse({
    species,
    ...(item ? { item } : {}),
    ability: "pressure",
    nature: "Hardy",
    sp: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    moves: ["protect"],
  });
const entry = (species: string, item?: string, alt?: string): PoolEntry => ({
  species,
  set: mon(species, item),
  source: "test",
  ...(alt ? { withItems: (used) => (used.has(alt) ? undefined : mon(species, alt)) } : {}),
});
const quiet = { out: () => {}, err: () => {} };

describe("team search", () => {
  const team = ["a", "b", "c", "d", "e", "f"].map((s, i) => mon(s, `item${i}`));

  it("swaps respect species and item clauses", () => {
    expect(swapMember(team, "a", entry("b"))).toBeUndefined(); // species already there
    expect(swapMember(team, "a", entry("x", "item1"))).toBeUndefined(); // item taken, no alternative
    expect(swapMember(team, "a", entry("x", "item1", "itemX"))![0]).toMatchObject({
      species: "x",
      item: "itemx",
    });
    expect(swapMember(team, "a", entry("x", "item0"))![0]!.species).toBe("x"); // a's own item is free
  });

  it("replaces the least-brought member when a candidate scores better, otherwise keeps it", async () => {
    // score = number of "good" members; usage: alphabetical order (a least used)
    const good = new Set(["x", "y"]);
    const evaluate = async (t: PokemonSet[]): Promise<TeamScore> => {
      const value = t.filter((m) => good.has(m.species)).length / 10;
      return {
        value,
        perOpponent: [value],
        usage: Object.fromEntries(
          t.map((m, i) => [m.species, m.species.charCodeAt(0) / 100 + i / 1000]),
        ),
      };
    };
    const r = await searchTeam({
      starts: [{ label: "start", team }],
      pool: [entry("x"), entry("z"), entry("y")],
      evaluate,
      rounds: 4,
      confirm: 2,
      margin: 0.01,
      io: quiet,
    });
    expect(r.team.map((m) => m.species).sort()).toEqual(["c", "d", "e", "f", "x", "y"]);
    expect(r.history.map((h) => [h.out, h.in])).toEqual([
      ["a", "x"],
      ["b", "y"],
    ]);
    expect(r.score.value).toBeCloseTo(0.2);
  });

  it("at a local optimum, tries pairs ranked by the usage prior and adopts a pair only together", async () => {
    // only x AND y together help (neither alone): singles cannot find it, the pair stage can
    const evaluate = async (t: PokemonSet[]): Promise<TeamScore> => {
      const has = (s: string) => t.some((m) => m.species === s);
      const value = has("x") && has("y") ? 0.3 : 0.1;
      return {
        value,
        perOpponent: [value],
        usage: Object.fromEntries(t.map((m, i) => [m.species, i / 10])),
      };
    };
    const prior = (a: string, b: string) =>
      [a, b].sort().join() === "x,y" ? 0.9 : a === "z" || b === "z" ? 0.5 : 0;
    const r = await searchTeam({
      starts: [{ label: "start", team }],
      pool: [entry("x"), entry("y"), entry("z")],
      evaluate,
      rounds: 20,
      confirm: 1,
      margin: 0.01,
      pairs: { prior, width: 1, outs: 2 },
      io: quiet,
    });
    expect(r.history).toEqual([{ round: 7, out: "a+b", in: "x+y", before: 0.1, after: 0.3 }]);
    expect(swapPair(team, ["a", "b"], [entry("x"), entry("x")])).toBeUndefined();
  });
});
