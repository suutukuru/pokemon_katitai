import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseLimitlessTeamPage } from "../src/index.js";

describe("Limitless VGC team sheet", () => {
  const html = readFileSync(new URL("./fixtures/limitless-team.html", import.meta.url), "utf8");
  const t = parseLimitlessTeamPage(html);

  it("reads species, item, ability, nature and moves of all six", () => {
    expect(t.title).toBe("4th Place LAIC 2026–27, São Paulo");
    expect(t.members.map((m) => m.species)).toEqual([
      "arcaninehisui",
      "staraptor",
      "milotic",
      "raichu",
      "rillaboom",
      "gholdengo",
    ]);
    expect(t.members[0]).toEqual({
      species: "arcaninehisui",
      item: "focussash",
      ability: "rockhead",
      nature: "Adamant",
      moves: ["flareblitz", "headsmash", "extremespeed", "protect"],
    });
    for (const m of t.members) expect(m.moves).toHaveLength(4);
  });

  it("lists every result the team was used for", () => {
    expect(t.usedBy).toEqual([
      { placement: 4, event: "LAIC 2026–27, São Paulo", player: "Samuel Pereira" },
      { placement: 8, event: "LAIC 2026–27, São Paulo", player: "Adam Cherfaoui" },
    ]);
  });
});
