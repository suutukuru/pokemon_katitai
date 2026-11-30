import type { PokemonSet } from "@ca/schema";
import { engineTags } from "@ca/data";
import { chooseFor, forcedSwitchOptions, jointOptions, type DecisionTrace } from "./policy.js";
import { mixSeed, Rng } from "./rng.js";
import {
  markLogSent,
  playOut,
  startBattle,
  type BattleResult,
  type Config,
  type SimContext,
} from "./runner.js";
import { Battle, type PsBattle } from "./showdown.js";
import { parseLog, type BattleEvent } from "./trace.js";
import { wilson } from "./game.js";

/**
 * Saved battle state as a JSON string. Showdown's toJSON() shares arrays (e.g. the log) with the
 * live battle, so the snapshot is serialized immediately and every restore parses a fresh copy.
 */
export type Snapshot = string;
export const snap = (b: PsBattle): Snapshot =>
  JSON.stringify((b as unknown as { toJSON(): unknown }).toJSON());
export const restore = (s: Snapshot): PsBattle => {
  const b = (Battle as unknown as { fromJSON(x: unknown): PsBattle }).fromJSON(JSON.parse(s));
  markLogSent(b);
  return b;
};
export const reseed = (b: PsBattle, seed: number) =>
  (b as unknown as { resetRNG(s: [number, number, number, number]): void }).resetRNG([
    seed & 0xffff,
    (seed >>> 16) & 0xffff,
    0x2468,
    0x1357,
  ]);

export interface WhatIfOption {
  choice: string;
  slots: {
    species: string;
    moveId?: string;
    targetSpecies?: string;
    switchTo?: string;
    mega: boolean;
  }[];
  winRate: number;
  games: number;
  ci: [number, number];
  chosen: boolean;
  /** search stage reached (successive halving), best-play mode only */
  stage?: number;
  /** probability of this option in the turn's equilibrium (matrix mode only) */
  eqProb?: number;
}

export interface ReplayTurn {
  turn: number;
  events: BattleEvent[];
  decisions: DecisionTrace[];
  /** My side's alternatives at this turn, evaluated by rollouts from the exact state. */
  whatIf?: WhatIfOption[];
  /** The opponent's alternatives (win rate from the opponent's point of view), in best-play mode. */
  whatIfOpp?: WhatIfOption[];
  /** Who to send in after a faint (or U-turn …) during this turn: each legal answer by rollouts. */
  switchIf?: WhatIfOption[];
  /** The same for the opponent (its point of view), in best-play mode. */
  switchIfOpp?: WhatIfOption[];
}

/**
 * The turn the log is currently in (the last "|turn|N" line). After a faint Showdown has already
 * advanced `battle.turn` when it asks for the replacement, but the switch is logged with turn N.
 */
export function logTurn(battle: PsBattle): number {
  for (let i = battle.log.length - 1; i >= 0; i--) {
    const m = /^\|turn\|(\d+)/.exec(battle.log[i]!);
    if (m) return Number(m[1]);
  }
  return 0;
}

/**
 * Evaluate every legal answer to `side`'s forced switch request by `rollouts` playouts from the
 * saved state (the other side and later turns follow the heuristic). Win rate from `side`'s view.
 */
export function evaluateSwitches(
  ctx: SimContext,
  battle: PsBattle,
  side: 0 | 1,
  rollouts: number,
  seed: number,
): WhatIfOption[] {
  const sd = battle.sides[side];
  const req = sd.activeRequest;
  if (!req?.forceSwitch) return [];
  const choices = forcedSwitchOptions(sd, req);
  if (choices.length < 2) return [];
  const state = snap(battle);
  const id = side === 0 ? "p1" : "p2";
  return choices.map((choice, i) => {
    let wins = 0;
    for (let k = 0; k < rollouts; k++) {
      const clone = restore(state);
      const rs = mixSeed(seed, 0x5e, side, i, k);
      reseed(clone, rs);
      if (!clone.choose(id, choice)) clone.choose(id, "default");
      const r = playOut(ctx, clone, rs);
      wins += r.winner === side ? 1 : r.winner === null ? 0.5 : 0;
    }
    return {
      choice,
      slots: [...choice.matchAll(/switch (\d+)/g)].map((m) => ({
        species: "",
        switchTo: sd.pokemon[Number(m[1]) - 1]!.species.id,
        mega: false,
      })),
      winRate: wins / rollouts,
      games: rollouts,
      ci: wilson(wins, rollouts),
      chosen: false,
    };
  });
}

export interface ReplayData {
  seed: number;
  result: BattleResult;
  brought: [string[], string[]];
  /** max HP and display info per brought Pokémon (side, species) */
  members: { side: 0 | 1; species: string; maxhp: number; item?: string }[];
  turns: ReplayTurn[];
  rollouts: number;
  /** "sampled": AI policy game with what-if analysis; "best": both sides pick their highest win-rate action. */
  mode?: "sampled" | "best" | "matrix";
}

/**
 * Play one battle and, at each of my turns, evaluate the top alternatives (plus the move actually
 * taken) by `rollouts` simulations from that exact state — a shogi-style "what if" analysis.
 */
export function analyzeReplay(
  ctx: SimContext,
  a: readonly PokemonSet[],
  b: readonly PokemonSet[],
  ca: Config,
  cb: Config,
  seed: number,
  opts: { options: number; rollouts: number },
  onProgress?: (turn: number) => void,
): ReplayData {
  const tags = engineTags();
  const battle = startBattle(ctx, a, b, ca, cb, seed);
  const rng = new Rng(mixSeed(seed, 0xbeef));
  const decisions: DecisionTrace[] = [];
  const whatIf = new Map<number, WhatIfOption[]>();
  const switchIf = new Map<number, WhatIfOption[]>();
  let guard = 0;
  while (!battle.ended && battle.turn <= ctx.maxTurns && guard++ < ctx.maxTurns * 4) {
    markLogSent(battle);
    const p1 = battle.sides[0];
    const req = p1.activeRequest;
    let state: Snapshot | undefined;
    let candidates: ReturnType<typeof jointOptions> = [];
    let active: string[] = [];
    if (req && !req.wait && !req.forceSwitch && !p1.isChoiceDone() && req.active) {
      state = snap(battle);
      active = p1.active.map((m) => (m && !m.fainted ? m.species.id : ""));
      candidates = jointOptions(battle, p1, tags, ctx.params, opts.options);
    }
    // after a faint: every switch-in of mine, by rollouts (analysis only; the AI still chooses)
    const swTurn = logTurn(battle);
    const sw =
      req?.forceSwitch && !p1.isChoiceDone()
        ? evaluateSwitches(ctx, battle, 0, opts.rollouts, mixSeed(seed, swTurn, guard))
        : [];
    let myChoice = "";
    for (const side of battle.sides) {
      if (battle.ended || side.isChoiceDone() || !side.activeRequest || side.activeRequest.wait)
        continue;
      const choice = chooseFor(battle, side, tags, ctx.params, rng, decisions);
      if (side.id === "p1") myChoice = choice;
      if (!choice || !battle.choose(side.id, choice)) battle.choose(side.id, "default");
    }
    if (sw.length) {
      for (const w of sw) w.chosen = w.choice === myChoice;
      switchIf.set(swTurn, sw);
    }
    if (state !== undefined && myChoice) {
      const turn = decisions.filter((d) => d.side === 0).at(-1)?.turn ?? battle.turn - 1;
      onProgress?.(turn);
      const list = candidates.map((c) => ({ choice: c.choice, slots: c.slots }));
      if (!list.some((c) => c.choice === myChoice)) {
        list.push({ choice: myChoice, slots: [] });
      }
      whatIf.set(
        turn,
        list.map((c, i) => {
          let wins = 0;
          for (let k = 0; k < opts.rollouts; k++) {
            const clone = restore(state);
            const rs = mixSeed(seed, 0x77, turn, i, k);
            reseed(clone, rs);
            if (!clone.choose("p1", c.choice)) clone.choose("p1", "default");
            const r = playOut(ctx, clone, rs);
            wins += r.winner === 0 ? 1 : r.winner === null ? 0.5 : 0;
          }
          return {
            choice: c.choice,
            slots: c.slots.length
              ? c.slots.map((s, si) => ({
                  species: active[si] ?? "",
                  ...(s.moveId ? { moveId: s.moveId } : {}),
                  ...(s.targetSpecies ? { targetSpecies: s.targetSpecies } : {}),
                  ...(s.switchTo ? { switchTo: s.switchTo } : {}),
                  mega: s.choice.endsWith(" mega"),
                }))
              : decisions
                  .filter((d) => d.side === 0 && d.turn === turn)
                  .map((d) => {
                    const o = d.options[d.chosen]!.option;
                    return {
                      species: d.species,
                      ...(o.moveId ? { moveId: o.moveId } : {}),
                      ...(o.targetSpecies ? { targetSpecies: o.targetSpecies } : {}),
                      ...(o.switchTo ? { switchTo: o.switchTo } : {}),
                      mega: o.choice.endsWith(" mega"),
                    };
                  }),
            winRate: wins / opts.rollouts,
            games: opts.rollouts,
            ci: wilson(wins, opts.rollouts),
            chosen: c.choice === myChoice,
          };
        }),
      );
    }
  }
  const left = (i: 0 | 1) => battle.sides[i].pokemon.filter((x) => !x.fainted && x.hp > 0).length;
  const result: BattleResult = {
    winner: !battle.ended ? null : battle.winner === "A" ? 0 : battle.winner === "B" ? 1 : null,
    turns: battle.turn,
    remaining: [left(0), left(1)],
  };
  const events = parseLog(battle);
  const maxTurn = Math.max(battle.turn, ...events.keys());
  const turns: ReplayTurn[] = [];
  for (let t = 0; t <= maxTurn; t++) {
    const ev = events.get(t) ?? [];
    const d = decisions.filter((x) => x.turn === t);
    const w = whatIf.get(t);
    const sw = switchIf.get(t);
    if (ev.length || d.length)
      turns.push({
        turn: t,
        events: ev,
        decisions: d,
        ...(w ? { whatIf: w } : {}),
        ...(sw ? { switchIf: sw } : {}),
      });
  }
  const members = ([0, 1] as const).flatMap((side) =>
    (side === 0 ? ca : cb).map((i) => {
      const set = (side === 0 ? a : b)[i]!;
      const mon = battle.sides[side].pokemon.find(
        (p) => (p as unknown as { set: { species: string } }).set.species === set.species,
      );
      return {
        side,
        species: set.species,
        maxhp: mon?.maxhp ?? 0,
        ...(set.item ? { item: set.item } : {}),
      };
    }),
  );
  return {
    seed,
    result,
    brought: [ca.map((i) => a[i]!.species), cb.map((i) => b[i]!.species)],
    members,
    turns,
    rollouts: opts.rollouts,
  };
}
