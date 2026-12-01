import type { PokemonSet } from "@ca/schema";
import { wilson } from "./game.js";
import { mixSeed, Rng } from "./rng.js";
import { allConfigs, playOut, startBattle, type Chooser, type SimContext } from "./runner.js";

export interface ArenaResult {
  /** policy A's score (wins + draws/2) */
  wins: number;
  games: number;
  rate: number;
  ci: [number, number];
  /** per team pair (indices into `teams`): A's rate as either side */
  pairs: { a: number; b: number; rate: number; games: number }[];
}

/**
 * Head-to-head between two policies. For every ordered team pair and game, the same seed and
 * brings are played twice with the policies swapped, so team strength, side and luck cancel out
 * and only policy strength remains. Both sides use the same temperature.
 */
export function arena(
  ctxIn: SimContext,
  teams: readonly (readonly PokemonSet[])[],
  policyA: Chooser,
  policyB: Chooser,
  gamesPerPair: number,
  seed: number,
): ArenaResult {
  const T = ctxIn.params["selfTemperature"] ?? ctxIn.params["temperature"];
  const ctx: SimContext = {
    ...ctxIn,
    params: {
      ...ctxIn.params,
      ...(T !== undefined ? { temperature: T, selfTemperature: T } : {}),
    },
  };
  const bring = ctx.pack.rules.bringCount;
  let wins = 0;
  let games = 0;
  const pairs: ArenaResult["pairs"] = [];
  teams.forEach((x, i) =>
    teams.forEach((y, j) => {
      if (i === j) return;
      const cx = allConfigs(x.length, Math.min(bring, x.length));
      const cy = allConfigs(y.length, Math.min(bring, y.length));
      let w = 0;
      for (let k = 0; k < gamesPerPair; k++) {
        const s = mixSeed(seed, i, j, k);
        const pick = new Rng(s);
        const ca = cx[Math.floor(pick.next() * cx.length)]!;
        const cb = cy[Math.floor(pick.next() * cy.length)]!;
        // A plays team x (p1), then A plays team y (p2) with the same seed and brings.
        const r1 = playOut(ctx, startBattle(ctx, x, y, ca, cb, s), s, undefined, [
          policyA,
          policyB,
        ]);
        const r2 = playOut(ctx, startBattle(ctx, x, y, ca, cb, s), s, undefined, [
          policyB,
          policyA,
        ]);
        w += r1.winner === 0 ? 1 : r1.winner === null ? 0.5 : 0;
        w += r2.winner === 1 ? 1 : r2.winner === null ? 0.5 : 0;
      }
      pairs.push({ a: i, b: j, rate: w / (2 * gamesPerPair), games: 2 * gamesPerPair });
      wins += w;
      games += 2 * gamesPerPair;
    }),
  );
  return { wins, games, rate: games ? wins / games : 0, ci: wilson(wins, games), pairs };
}
