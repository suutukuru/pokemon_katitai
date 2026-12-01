import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PokemonSetSchema, type ResolvedPack } from "@ca/schema";
import { gameSpec, loadPack } from "@ca/data";
import { FsPackSource } from "@ca/data/node";
import { parseShowdown } from "@ca/ingest";
import { engineTags } from "@ca/data";
import {
  allConfigs,
  analyzeMatchup,
  arena,
  chooseFor,
  jointScore,
  slotOptions,
  startBattle,
  type PsSide,
  type SlotOption,
  Battle,
  budgetFrom,
  dedupeMega,
  inProcessExecutor,
  maximin,
  mixSeed,
  Rng,
  simContext,
  simulate,
  simulateForced,
  solveZeroSum,
  toShowdownSet,
  turnOneOptions,
  wilson,
} from "../src/index.js";
import golden from "../../calc/test/golden/ingame-stats.json" with { type: "json" };

const spec = gameSpec();
const pack = loadPack(new FsPackSource(), "M-C");
const ctx = simContext(pack, spec);
const team = (f: string) =>
  parseShowdown(readFileSync(new URL(`../../data/teams/samples/${f}.txt`, import.meta.url), "utf8"))
    .members;
const mine = team("user-team-1");
const rain = team("sample-rain");

describe("Showdown's Champions mod agrees with the in-game stats", () => {
  it("all 36 golden values (SP, nature, Lv50) match the simulator's stored stats", () => {
    const b = new Battle({ formatid: ctx.format, seed: [1, 2, 3, 4] });
    const sets = golden.members.map((m) => PokemonSetSchema.parse(m.set));
    b.setPlayer("p1", { name: "A", team: sets.map((s) => toShowdownSet(s, 31, 50)) });
    b.sides[0].pokemon.forEach((p, i) => {
      const o = golden.members[i]!.observed;
      const st = (p as unknown as { storedStats: Record<string, number> }).storedStats;
      expect({ hp: p.maxhp, ...st }).toEqual(o);
    });
  });
});

describe("battles", () => {
  it("are deterministic per seed and differ across seeds", () => {
    const a = simulate(ctx, mine, rain, [0, 1, 2, 3], [0, 1, 2, 3], 42);
    expect(simulate(ctx, mine, rain, [0, 1, 2, 3], [0, 1, 2, 3], 42)).toEqual(a);
    const results = new Set(
      [1, 2, 3, 4, 5, 6, 7, 8].map((s) =>
        JSON.stringify(simulate(ctx, mine, rain, [0, 1, 2, 3], [0, 1, 2, 3], s)),
      ),
    );
    expect(results.size).toBeGreaterThan(1);
    expect(a.turns).toBeGreaterThan(0);
  }, 30_000);

  it("the policy never makes an illegal choice", () => {
    const proto = (
      Battle as unknown as { prototype: { choose: (s: string, c: string) => boolean } }
    ).prototype;
    const orig = proto.choose;
    let rejected = 0;
    proto.choose = function (s, c) {
      const ok = orig.call(this, s, c);
      if (!ok) rejected++;
      return ok;
    };
    try {
      for (let s = 0; s < 20; s++)
        simulate(ctx, mine, team("sample-trickroom"), [0, 1, 4, 5], [0, 1, 2, 3], s);
      for (let s = 0; s < 20; s++) simulate(ctx, rain, mine, [1, 2, 0, 3], [2, 3, 4, 5], s);
    } finally {
      proto.choose = orig;
    }
    expect(rejected).toBe(0);
  }, 60_000);

  it("turn-1 options are legal and forced choices are applied", () => {
    const [a, b] = turnOneOptions(ctx, mine, rain, [0, 1, 2, 3], [0, 1, 2, 3], 4);
    expect(a).toHaveLength(4);
    expect(a[0]!.choice).toMatch(/^move \d/);
    expect(a.filter((o) => (o.choice.match(/mega/g) ?? []).length > 1)).toEqual([]);
    const r = simulateForced(
      ctx,
      mine,
      rain,
      [0, 1, 2, 3],
      [0, 1, 2, 3],
      a[0]!.choice,
      b[0]!.choice,
      3,
    );
    expect([0, 1, null]).toContain(r.winner);
  }, 30_000);

  it("requires a configured simulator", () => {
    const p = structuredClone(pack) as ResolvedPack;
    delete p.rules.simulator;
    expect(() => simContext(p, spec)).toThrow(/simulator/);
  });
});

describe("configs and helpers", () => {
  it("enumerates C(6,4) × C(4,2) = 90 distinct brings", () => {
    const c = allConfigs(6);
    expect(c).toHaveLength(90);
    expect(new Set(c.map((x) => `${[x[0], x[1]].sort()}|${[x[2], x[3]].sort()}`)).size).toBe(90);
    expect(allConfigs(4)).toHaveLength(6);
  });
  it("only one Mega per turn", () => {
    expect(dedupeMega(["move 1 mega", "move 2 1 mega"])).toEqual(["move 1 mega", "move 2 1"]);
  });
  it("rng and seeds are deterministic", () => {
    const a = new Rng(5);
    const b = new Rng(5);
    expect([a.next(), a.next()]).toEqual([b.next(), b.next()]);
    expect(mixSeed(1, 2)).not.toBe(mixSeed(2, 1));
    fc.assert(
      fc.property(fc.integer(), (s) => {
        const x = new Rng(s).next();
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThan(1);
      }),
    );
  });
  it("budgets come from weights.json and scale", () => {
    const b = budgetFrom(pack.weights.simulation, 0.5);
    expect(b.screenBattles).toBe(Math.round(pack.weights.simulation["screenBattles"]! * 0.5));
    expect(() => budgetFrom({})).toThrow(/screenBattles/);
  });
});

describe("game theory", () => {
  it("rock-paper-scissors → uniform, value 0.5", () => {
    const s = solveZeroSum(
      [
        [0.5, 0, 1],
        [1, 0.5, 0],
        [0, 1, 0.5],
      ],
      20000,
    );
    for (const x of [...s.row, ...s.col]) expect(x).toBeCloseTo(1 / 3, 1);
    expect(s.value).toBeCloseTo(0.5, 2);
  });
  it("a dominant row is played purely", () => {
    const s = solveZeroSum(
      [
        [0.9, 0.8],
        [0.4, 0.3],
      ],
      2000,
    );
    expect(s.row[0]).toBeGreaterThan(0.99);
    expect(
      maximin([
        [0.9, 0.8],
        [0.4, 0.3],
      ]),
    ).toEqual({ row: 0, value: 0.8 });
    expect(solveZeroSum([], 10)).toEqual({ row: [], col: [], value: 0 });
  });
  it("wilson interval contains the point estimate", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (n, p) => {
          const w = Math.round(n * p);
          const [lo, hi] = wilson(w, n);
          expect(lo).toBeLessThanOrEqual(w / n + 1e-9);
          expect(hi).toBeGreaterThanOrEqual(w / n - 1e-9);
        },
      ),
    );
    expect(wilson(0, 0)).toEqual([0, 1]);
  });
});

describe("analyzeMatchup (tiny budget)", () => {
  const budget = {
    screenBattles: 1,
    topConfigs: 2,
    matrixBattles: 2,
    turnOptions: 2,
    turnRollouts: 1,
    fictitiousIterations: 500,
  };
  it("produces screening, a solved matrix and the turn-1 decision table, deterministically", async () => {
    const run = () =>
      analyzeMatchup(ctx, mine, rain, inProcessExecutor(ctx, mine, rain), budget, 7);
    const a = await run();
    expect(a.battles).toBe(90 + 90 + 2 * 2 * 2 + 2 * 2 * 1);
    expect(a.screening.mine).toHaveLength(90);
    expect(a.matrix.cells).toHaveLength(2);
    expect(a.equilibrium.mine.reduce((x, y) => x + y, 0)).toBeCloseTo(1);
    expect(a.turnOne.myOptions).toHaveLength(2);
    expect(a.turnOne.bestReplies).toHaveLength(2);
    expect(a.turnOne.mine).toHaveLength(4);
    expect(await run()).toEqual(a);
  }, 120_000);
});

describe("battle tracing", () => {
  it("records decisions with probabilities, parses events, and matches the untraced result", async () => {
    const { traceBattle } = await import("../src/index.js");
    const log = traceBattle(ctx, mine, rain, [0, 1, 2, 5], [0, 1, 2, 3], 3);
    expect(log.result).toEqual(simulate(ctx, mine, rain, [0, 1, 2, 5], [0, 1, 2, 3], 3));
    const t1 = log.turns.find((t) => t.turn === 1)!;
    expect(t1.decisions).toHaveLength(4);
    for (const d of t1.decisions) {
      expect(d.options.reduce((a, o) => a + o.prob, 0)).toBeCloseTo(1);
      expect(d.chosen).toBeGreaterThanOrEqual(0);
    }
    const kinds = new Set(log.turns.flatMap((t) => t.events.map((e) => e.t)));
    expect(kinds).toEqual(expect.objectContaining(new Set(["switch", "move", "damage", "faint"])));
    expect([...kinds]).toEqual(
      expect.arrayContaining(["switch", "move", "damage", "faint", "mega", "weather"]),
    );
    const last = log.turns.at(-1)!;
    expect(last.hp.filter((h) => h.side === 1).every((h) => h.hp === 0)).toBe(
      log.result.winner === 0,
    );
    for (const t of log.turns)
      for (const h of t.hp) {
        expect(h.hp).toBeGreaterThanOrEqual(0);
        expect(h.hp).toBeLessThanOrEqual(100);
      }
  }, 30_000);
});

describe("what-if replay analysis", () => {
  it("evaluates alternatives from saved states without changing the battle", async () => {
    const { analyzeReplay } = await import("../src/index.js");
    const r = analyzeReplay(ctx, mine, rain, [0, 1, 2, 5], [0, 1, 2, 3], 3, {
      options: 3,
      rollouts: 2,
    });
    expect(r.result).toEqual(simulate(ctx, mine, rain, [0, 1, 2, 5], [0, 1, 2, 3], 3));
    const analysed = r.turns.filter((t) => t.whatIf);
    expect(analysed.length).toBeGreaterThan(0);
    for (const t of analysed) {
      expect(t.whatIf!.filter((w) => w.chosen)).toHaveLength(1);
      for (const w of t.whatIf!) {
        expect(w.games).toBe(2);
        expect(w.slots.every((s) => s.species !== "")).toBe(true);
      }
    }
    expect(r.members.filter((m) => m.side === 0)).toHaveLength(4);
    expect(
      analyzeReplay(ctx, mine, rain, [0, 1, 2, 5], [0, 1, 2, 3], 3, { options: 3, rollouts: 2 }),
    ).toEqual(r);
  }, 120_000);
});

describe("best-play battles", () => {
  it("both sides pick the highest simulated win rate; deterministic", async () => {
    const { playBestBattle, searchOptionsFrom } = await import("../src/index.js");
    const opts = {
      options: 2,
      stages: [
        { rollouts: 1, keep: 2 },
        { rollouts: 1, keep: 1 },
      ],
    };
    const r = playBestBattle(ctx, mine, rain, [0, 1, 2, 5], [0, 1, 2, 3], 5, opts);
    expect(r.mode).toBe("best");
    const turns = r.turns.filter((t) => t.whatIf);
    expect(turns.length).toBeGreaterThan(0);
    for (const t of turns) {
      for (const list of [t.whatIf!, t.whatIfOpp!]) {
        const chosen = list.filter((w) => w.chosen);
        expect(chosen).toHaveLength(1);
        const finalists = list.filter((w) => w.stage === 2);
        expect(chosen[0]!.winRate).toBe(Math.max(...finalists.map((w) => w.winRate)));
      }
    }
    expect(playBestBattle(ctx, mine, rain, [0, 1, 2, 5], [0, 1, 2, 3], 5, opts)).toEqual(r);
    expect(searchOptionsFrom(pack.weights.simulation).stages.length).toBeGreaterThan(1);
    expect(
      searchOptionsFrom(
        { searchWidth: 4, searchStage1: 10, searchKeep1: 2, searchStage2: 20 },
        0.5,
      ),
    ).toEqual({
      options: 4,
      stages: [
        { rollouts: 5, keep: 2 },
        { rollouts: 10, keep: 1 },
      ],
    });
    expect(() => searchOptionsFrom({})).toThrow(/search/);
  }, 180_000);
});

const sets = (text: string) => parseShowdown(text).members;

describe("policy: coordination and status targeting", () => {
  const params = ctx.params;
  const foe = (hp: number) => ({ hp, maxhp: 100, fainted: false });
  const side = (hps: number[]) => ({ foe: { active: hps.map(foe) } }) as unknown as PsSide;
  const hit = (pos: number, dmg: number, alt?: number): SlotOption => {
    const t = { hp: 100, maxhp: 100 };
    const value = Math.min(dmg, t.hp) / t.maxhp + (dmg >= t.hp ? params["koBonus"]! : 0);
    return {
      choice: `move 1 ${pos + 1}`,
      score: value,
      dmgValue: value,
      act: 1,
      hits: [{ pos, dmg, ...(alt !== undefined ? { alt: { pos: 1 - pos, dmg: alt } } : {}) }],
    };
  };

  it("two hits that KO only together get the KO bonus (focus fire)", () => {
    const x = hit(0, 60);
    const y = hit(0, 60);
    const together = jointScore(side([100, 100]), [x, y], params);
    expect(together).toBeCloseTo(1 + params["koBonus"]!, 6);
    expect(together).toBeGreaterThan(x.score + y.score);
  });

  it("overkill is penalised; the redundant hit partly retargets the other foe", () => {
    const x = hit(0, 150, 40);
    const y = hit(0, 150, 40);
    const both = jointScore(side([100, 100]), [x, y], params);
    expect(both).toBeLessThan(x.score + y.score);
    // vs splitting: one KO + 40% on the other foe is better than both on the same foe
    const split = jointScore(side([100, 100]), [x, hit(1, 40)], params);
    expect(split).toBeGreaterThan(both);
  });

  it("Protect refunds the ally-hit penalty; Fake Out and Tailwind count once per side", () => {
    const eq: SlotOption = { choice: "move 1", moveId: "earthquake", score: 0.4, allyPenalty: 0.3 };
    const protect: SlotOption = { choice: "move 4", moveId: "protect", score: 0.2 };
    expect(jointScore(side([100, 100]), [eq, protect], params)).toBeCloseTo(0.9, 6);
    const fo = (pos: number): SlotOption => ({
      choice: `move 1 ${pos + 1}`,
      moveId: "fakeout",
      score: 0.6,
      fakeOut: { pos, bonus: 0.55 },
    });
    expect(jointScore(side([100, 100]), [fo(0), fo(1)], params)).toBeCloseTo(0.65, 6);
    const tw: SlotOption = { choice: "move 2", moveId: "tailwind", score: 0.5 };
    expect(jointScore(side([100, 100]), [tw, { ...tw }], params)).toBeCloseTo(0.5, 6);
  });

  const sporeTeam = sets(`Amoonguss @ Sitrus Berry
Ability: Regenerator
Relaxed Nature
- Spore
- Rage Powder
- Pollen Puff
- Protect

Milotic @ Leftovers
Ability: Competitive
Modest Nature
- Scald
- Icy Wind
- Hypnosis
- Protect
`).concat(mine.slice(2, 4));

  it("sleep: Grass types are immune to powder, and Grassy/Psychic Terrain do not block sleep", () => {
    const foes = team("sample-rain"); // Rillaboom (Grass, Grassy Surge) is index 3
    const b = startBattle(ctx, sporeTeam, foes, [0, 1, 2, 3], [3, 1, 0, 2], 1);
    const s = b.sides[0];
    expect(b.field.terrain).toBe("grassyterrain");
    const spore = slotOptions(b, s, 0, s.activeRequest!, engineTags(), params).find(
      (o) => o.moveId === "spore",
    )!;
    expect(spore.targetSpecies).toBe("archaludon");
    expect(spore.score).toBeGreaterThan(0);
    const hypnosis = slotOptions(b, s, 1, s.activeRequest!, engineTags(), params).find(
      (o) => o.moveId === "hypnosis",
    )!;
    expect(hypnosis.score).toBeGreaterThan(0);
    expect(hypnosis.targetSpecies).toMatch(/rillaboom|archaludon/);
  });

  it("sleep: Electric Terrain blocks it for grounded foes", () => {
    const pincurchin = sets(`Pincurchin @ Sitrus Berry
Ability: Electric Surge
- Thunderbolt
- Protect
- Spikes
- Recover

Rillaboom @ Assault Vest
Ability: Overgrow
- Wood Hammer
- Fake Out
- U-turn
- High Horsepower
`).concat(rain.slice(0, 2));
    const b = startBattle(ctx, sporeTeam, pincurchin, [0, 1, 2, 3], [0, 1, 2, 3], 1);
    expect(b.field.terrain).toBe("electricterrain");
    const s = b.sides[0];
    const hyp = slotOptions(b, s, 1, s.activeRequest!, engineTags(), params).find(
      (o) => o.moveId === "hypnosis",
    )!;
    expect(hyp.score).toBeLessThan(0);
  });

  it("weights: both sides use the same temperature (otherwise a mirror match is not 50%)", () => {
    expect(params["selfTemperature"] ?? params["temperature"]).toBe(params["temperature"]);
  });

  it("arena: a policy against itself scores exactly 50% (sides and seeds are mirrored)", () => {
    const r = arena(ctx, [mine, rain], chooseFor, chooseFor, 1, 5);
    expect(r.games).toBe(4);
    expect(r.rate).toBe(0.5);
  }, 60_000);
});
