import { describe, expect, it } from "vitest";

describe("learnsets (base/learnsets.json)", () => {
  it("every move of the tournament and sample teams is learnable by its Pokémon", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { learnset } = await import("@ca/data");
    const { parseShowdown } = await import("../src/index.js");
    const files = [
      ...readdirSync(new URL("../../../opponents/laic-2026-27/", import.meta.url))
        .filter((f) => f.endsWith(".txt"))
        .map((f) => new URL(`../../../opponents/laic-2026-27/${f}`, import.meta.url)),
      ...readdirSync(new URL("../../data/teams/samples/", import.meta.url))
        .filter((f) => f.endsWith(".txt"))
        .map((f) => new URL(`../../data/teams/samples/${f}`, import.meta.url)),
    ];
    const bad: string[] = [];
    for (const f of files)
      for (const m of parseShowdown(readFileSync(f, "utf8")).members) {
        const ls = learnset(m.species);
        for (const mv of m.moves) if (!ls?.includes(mv)) bad.push(`${m.species}: ${mv}`);
      }
    expect(bad).toEqual([]);
    expect(learnset("Charizard")).toContain("heatwave");
    expect(learnset("notapokemon")).toBeUndefined();
  });
});
