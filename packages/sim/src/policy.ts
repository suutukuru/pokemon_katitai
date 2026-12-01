import type { EngineTags } from "@ca/schema";
import type { PsBattle, PsMove, PsPokemon, PsRequest, PsRequestMove, PsSide } from "./showdown.js";
import type { Rng } from "./rng.js";

/** Policy parameters (weights.json `simulation`). */
export type PolicyParams = Record<string, number>;

/** Expected damage of a damaging option to one foe (position 0/1 on the foe side). */
export interface Hit {
  pos: number;
  dmg: number;
  /** single-target move: damage to the other foe if this target faints first (retarget) */
  alt?: { pos: number; dmg: number };
}

export interface SlotOption {
  /** Showdown choice fragment, e.g. "move 1 2 mega" or "switch 3". */
  choice: string;
  /** Human-readable: move ID + target species ID. */
  moveId?: string;
  targetSpecies?: string;
  switchTo?: string;
  score: number;
  /** damage to foes (for joint evaluation: focus fire, overkill, retargeting) */
  hits?: Hit[];
  /** the part of `score` that came from `hits` (before the action-order factor) */
  dmgValue?: number;
  /** action-order factor applied to the option (1 = acts safely, <1 = may be KO'd first) */
  act?: number;
  /** penalty already in `score` for hitting the ally (refunded if the ally protects) */
  allyPenalty?: number;
  /** Fake Out bonus already in `score` (counted once per target and side) */
  fakeOut?: { pos: number; bonus: number };
}

export interface JointOption {
  choice: string;
  slots: SlotOption[];
  score: number;
}

const PROTECT = new Set([
  "protect",
  "detect",
  "spikyshield",
  "kingsshield",
  "banefulbunker",
  "silktrap",
  "burningbulwark",
  "obstruct",
]);
const SPREAD_TARGETS = new Set(["allAdjacentFoes", "allAdjacent"]);
const NEEDS_TARGET = new Set(["normal", "any", "adjacentFoe"]);
/** Field/side effects one Pokémon is enough for: a second one in the same turn is wasted. */
const ONCE_PER_SIDE = new Set([
  "tailwind",
  "trickroom",
  "reflect",
  "lightscreen",
  "auroraveil",
  "sunnyday",
  "raindance",
  "sandstorm",
  "snowscape",
  "electricterrain",
  "grassyterrain",
  "psychicterrain",
  "mistyterrain",
  "wideguard",
  "quickguard",
]);
const SLEEP_ABILITIES = new Set([
  "insomnia",
  "vitalspirit",
  "sweetveil",
  "comatose",
  "purifyingsalt",
]);
const STATUS_ABILITIES: Record<string, string[]> = {
  par: ["limber", "comatose", "purifyingsalt"],
  brn: ["waterveil", "waterbubble", "thermalexchange", "comatose", "purifyingsalt"],
  psn: ["immunity", "pastelveil", "comatose", "purifyingsalt"],
  tox: ["immunity", "pastelveil", "comatose", "purifyingsalt"],
};
const STATUS_TYPES: Record<string, string[]> = {
  par: ["Electric"],
  brn: ["Fire"],
  psn: ["Poison", "Steel"],
  tox: ["Poison", "Steel"],
};
const TERRAIN_BOOST: Record<string, string> = {
  electricterrain: "Electric",
  grassyterrain: "Grass",
  psychicterrain: "Psychic",
};

function p(params: PolicyParams, key: string): number {
  const v = params[key];
  if (v === undefined) throw new Error(`weights.simulation.${key} is missing`);
  return v;
}

const moveSlotsOf = (m: PsPokemon) =>
  (m as unknown as { moveSlots?: { id: string }[] }).moveSlots ?? [];

/**
 * Rough expected damage (HP points) of `move` from `atk` to `def` in the current battle state.
 * Used only to rank choices; the simulator itself resolves the real outcome.
 */
export function estimateDamage(
  b: PsBattle,
  atk: PsPokemon,
  def: PsPokemon,
  move: PsMove,
  tags: EngineTags,
  params: PolicyParams,
  spreadTargets: number,
): number {
  if (move.category === "Status") return 0;
  let type = move.type;
  const ate = tags.abilities.typeChange[atk.ability];
  const ateBoost = !!ate && type === ate.from;
  if (ate && ateBoost) type = ate.to;
  const defTypes = typesOf(def);
  if (!b.dex.getImmunity(type, defTypes)) return 0;
  if (tags.abilities.typeImmunity[def.ability] === type) return 0;
  const eff = 2 ** b.dex.getEffectiveness(type, defTypes);
  const physical = move.category === "Physical";
  let A = atk.getStat(physical ? "atk" : "spa", false, true);
  let D = def.getStat(physical ? "def" : "spd", false, true);
  if (physical && ["hugepower", "purepower"].includes(atk.ability)) A *= 2;
  if (!physical && def.item === "assaultvest") D *= 1.5;
  if (def.item === "eviolite" && (def.species as { nfe?: boolean }).nfe) D *= 1.5;
  let bp = move.basePower || p(params, "variablePowerFallback");
  if (atk.ability === "technician" && bp <= 60) bp *= 1.5;
  if (move.multihit) bp *= Array.isArray(move.multihit) ? 3 : move.multihit;
  let dmg = Math.floor(Math.floor((22 * bp * A) / Math.max(1, D)) / 50) + 2;
  if (spreadTargets > 1) dmg *= 0.75;
  const w = b.field.weather;
  if ((w === "sunnyday" || w === "desolateland") && type === "Fire") dmg *= 1.5;
  if ((w === "sunnyday" || w === "desolateland") && type === "Water") dmg *= 0.5;
  if ((w === "raindance" || w === "primordialsea") && type === "Water") dmg *= 1.5;
  if ((w === "raindance" || w === "primordialsea") && type === "Fire") dmg *= 0.5;
  const terrain = b.field.terrain;
  if (TERRAIN_BOOST[terrain] === type && grounded(atk)) dmg *= 1.3;
  if (terrain === "mistyterrain" && type === "Dragon" && grounded(def)) dmg *= 0.5;
  if (move.willCrit) dmg *= 1.5;
  dmg *= 0.925; // mean random roll
  const stab = hasType(atk, type) || ["protean", "libero"].includes(atk.ability);
  if (stab) dmg *= atk.ability === "adaptability" ? 2 : 1.5;
  dmg *= eff;
  if (ateBoost) dmg *= 1.2;
  if (atk.status === "brn" && physical && atk.ability !== "guts") dmg *= 0.5;
  if (atk.status && atk.ability === "guts" && physical) dmg *= 1.5;
  if (atk.ability === "toughclaws" && move.flags["contact"]) dmg *= 1.3;
  if (atk.ability === "sheerforce" && move.secondary) dmg *= 1.3;
  if (atk.item === "choiceband" && physical) dmg *= 1.5;
  if (atk.item === "choicespecs" && !physical) dmg *= 1.5;
  if (atk.item === "lifeorb") dmg *= 1.3;
  if (atk.item === "expertbelt" && eff > 1) dmg *= 1.2;
  // defender: screens (doubles: ×2732/4096), damage-halving abilities
  const sc = def.side.sideConditions;
  if (!move.willCrit && atk.ability !== "infiltrator") {
    if (sc["auroraveil"] || (physical ? sc["reflect"] : sc["lightscreen"])) dmg *= 2732 / 4096;
  }
  if (["multiscale", "shadowshield"].includes(def.ability) && def.hp === def.maxhp) dmg *= 0.5;
  if (def.ability === "thickfat" && (type === "Fire" || type === "Ice")) dmg *= 0.5;
  if (def.ability === "furcoat" && physical) dmg *= 0.5;
  if (def.ability === "icescales" && !physical) dmg *= 0.5;
  if (["filter", "solidrock", "prismarmor"].includes(def.ability) && eff > 1) dmg *= 0.75;
  const acc = move.accuracy === true ? 1 : move.accuracy / 100;
  return dmg * acc;
}

function grounded(m: PsPokemon): boolean {
  try {
    return (m as unknown as { isGrounded(): boolean }).isGrounded();
  } catch {
    return !hasType(m, "Flying") && m.ability !== "levitate";
  }
}

/** Two-turn move that fires this turn (sun/rain, Power Herb). */
function chargesInstantly(b: PsBattle, atk: PsPokemon, mv: PsMove): boolean {
  if (atk.item === "powerherb") return true;
  const w = b.field.weather;
  if (
    (mv.id === "solarbeam" || mv.id === "solarblade") &&
    (w === "sunnyday" || w === "desolateland")
  )
    return true;
  if (mv.id === "electroshot" && (w === "raindance" || w === "primordialsea")) return true;
  return false;
}

const speedCache = new WeakMap<PsPokemon, [number, number]>();
const typeCache = new WeakMap<PsPokemon, [number, string[]]>();
const logLen = (m: PsPokemon) => (m as unknown as { battle: PsBattle }).battle.log.length;
/** Current types (runs Showdown's Type event), cached like `speedOf`. */
function typesOf(m: PsPokemon): string[] {
  const at = logLen(m);
  const hit = typeCache.get(m);
  if (hit && hit[0] === at) return hit[1];
  const v = m.getTypes();
  typeCache.set(m, [at, v]);
  return v;
}
const hasType = (m: PsPokemon, t: string) => typesOf(m).includes(t);
/**
 * Effective action speed (Showdown's own: Tailwind, paralysis, Scarf, Trick Room…). Running the
 * speed event is costly, so it is cached per Pokémon until the battle log grows (any event).
 */
function speedOf(m: PsPokemon): number {
  const at = logLen(m);
  const hit = speedCache.get(m);
  if (hit && hit[0] === at) return hit[1];
  const v = (m as unknown as { getActionSpeed(): number }).getActionSpeed();
  speedCache.set(m, [at, v]);
  return v;
}

/** Probability that `a` acts before `d` when using moves of the given priorities. */
function firstProb(a: PsPokemon, aPrio: number, d: PsPokemon, dPrio: number): number {
  if (aPrio !== dPrio) return aPrio > dPrio ? 1 : 0;
  const sa = speedOf(a);
  const sd = speedOf(d);
  return sa === sd ? 0.5 : sa > sd ? 1 : 0;
}

function prioOf(b: PsBattle, atk: PsPokemon, mv: PsMove): number {
  let prio = mv.priority;
  if (atk.ability === "prankster" && mv.category === "Status") prio += 1;
  if (atk.ability === "galewings" && mv.type === "Flying" && atk.hp === atk.maxhp) prio += 1;
  if (b.field.terrain === "grassyterrain" && mv.id === "grassyglide" && grounded(atk)) prio += 1;
  return prio;
}

interface Threat {
  foe: PsPokemon;
  /** fraction of the target's current HP */
  frac: number;
  prio: number;
  spread: boolean;
}

/** Each foe's strongest move against `mon` (fraction of its current HP). */
function threatsTo(
  b: PsBattle,
  mon: PsPokemon,
  foes: PsPokemon[],
  tags: EngineTags,
  params: PolicyParams,
  targets: number,
): Threat[] {
  const out: Threat[] = [];
  for (const f of foes) {
    let best: Threat = { foe: f, frac: 0, prio: 0, spread: false };
    for (const ms of moveSlotsOf(f)) {
      const mv = b.dex.moves.get(ms.id);
      const spread = SPREAD_TARGETS.has(mv.target);
      const d = estimateDamage(b, f, mon, mv, tags, params, spread ? targets : 1);
      const frac = d / Math.max(1, mon.hp);
      // prefer a KO that comes first, then the larger fraction
      const better = frac >= 1 && best.frac >= 1 ? prioOf(b, f, mv) > best.prio : frac > best.frac;
      if (better) best = { foe: f, frac, prio: prioOf(b, f, mv), spread };
    }
    out.push(best);
  }
  return out;
}

/** Largest fraction of `mon`'s current HP any foe could take with one move (threat level). */
function threatTo(
  b: PsBattle,
  mon: PsPokemon,
  foes: PsPokemon[],
  tags: EngineTags,
  params: PolicyParams,
  targets = 1,
): number {
  return threatsTo(b, mon, foes, tags, params, targets).reduce((a, t) => Math.max(a, t.frac), 0);
}

/**
 * Probability that `me` is knocked out before acting with a move of priority `prio`: some foe
 * that can KO it acts first and targets it (a single-target attacker picks between two targets).
 */
function koFirstRisk(b: PsBattle, me: PsPokemon, threats: Threat[], prio: number, targets: number) {
  let survive = 1;
  for (const t of threats) {
    if (t.frac < 1) continue;
    const aim = t.spread || targets <= 1 ? 1 : 0.5;
    survive *= 1 - aim * firstProb(t.foe, t.prio, me, prio);
  }
  return 1 - survive;
}

const alive = (xs: (PsPokemon | null)[]) =>
  xs.filter((x): x is PsPokemon => !!x && !x.fainted && x.hp > 0);

/**
 * How well `mon` does against the foes on the field: its best damage (fraction of a foe's HP,
 * capped at 1) minus the worst damage it takes (fraction of its own HP, capped at 1).
 */
export function matchup(
  b: PsBattle,
  mon: PsPokemon,
  foes: PsPokemon[],
  tags: EngineTags,
  params: PolicyParams,
): number {
  if (foes.length === 0) return 0;
  let offense = 0;
  for (const ms of moveSlotsOf(mon)) {
    const mv = b.dex.moves.get(ms.id);
    for (const f of foes)
      offense = Math.max(
        offense,
        Math.min(1, estimateDamage(b, mon, f, mv, tags, params, 1) / Math.max(1, f.hp)),
      );
  }
  const defense = Math.min(1, threatTo(b, mon, foes, tags, params));
  return offense - defense;
}

/** Can `t` be put to sleep / given `status` by `mv` right now (as far as we can tell)? */
function canStatus(b: PsBattle, t: PsPokemon, mv: PsMove, status: string): boolean {
  if (t.status) return false;
  if (t.side.sideConditions["safeguard"]) return false;
  const terrain = b.field.terrain;
  if (terrain === "mistyterrain" && grounded(t)) return false;
  if (mv.flags["powder"] && (hasType(t, "Grass") || t.ability === "overcoat")) return false;
  if (mv.flags["powder"] && t.item === "safetygoggles") return false;
  if (!mv.ignoreImmunity && !b.dex.getImmunity(mv.type, typesOf(t))) return false;
  if (status === "slp") {
    if (terrain === "electricterrain" && grounded(t)) return false;
    if (SLEEP_ABILITIES.has(t.ability)) return false;
    if (t.volatiles["yawn"]) return false;
    return true;
  }
  if ((STATUS_ABILITIES[status] ?? []).includes(t.ability)) return false;
  if ((STATUS_TYPES[status] ?? []).some((ty) => hasType(t, ty))) return false;
  if (status === "par" && mv.id === "thunderwave" && hasType(t, "Ground")) return false;
  return true;
}

/** Score every legal option for one active slot. */
export function slotOptions(
  b: PsBattle,
  side: PsSide,
  slot: number,
  req: PsRequest,
  tags: EngineTags,
  params: PolicyParams,
): SlotOption[] {
  const me = side.active[slot];
  const active = req.active?.[slot];
  if (!me || !active || me.fainted) return [{ choice: "pass", score: 0 }];
  const foes = side.foe.active;
  const liveFoes = alive(foes);
  const ally = side.active[1 - slot] ?? null;
  const liveAlly = ally && !ally.fainted && ally.hp > 0 ? ally : null;
  const mine = liveAlly ? 2 : 1;
  const mega = active.canMegaEvo ? " mega" : "";
  const out: SlotOption[] = [];
  const threats = threatsTo(b, me, liveFoes, tags, params, mine);
  const myThreat = threats.reduce((a, t) => Math.max(a, t.frac), 0);
  const outsped = params["outspedKoRisk"] ?? 0;
  /** multiplier for an action of priority `prio`: the chance it actually happens */
  const actFactor = (prio: number) => 1 - outsped * koFirstRisk(b, me, threats, prio, mine);
  /** Most threatening foe to my side (default target for disruptive status moves). */
  const myLive = alive(side.active);
  const danger = new Map(
    liveFoes.map((f) => [
      f,
      myLive.reduce((a, m) => Math.max(a, threatTo(b, m, [f], tags, params, mine)), 0),
    ]),
  );
  const byDanger = [...liveFoes].sort((x, y) => danger.get(y)! - danger.get(x)!);
  const posOf = (t: PsPokemon) => foes.indexOf(t);
  // Lightning Rod / Storm Drain on the foe side absorb single-target moves of that type.
  const absorbed = (type: string) =>
    liveFoes.some((f) => tags.abilities.redirection[f.ability] === type);

  active.moves.forEach((rm: PsRequestMove, i) => {
    if (rm.disabled) return;
    const dexMove = b.dex.moves.get(rm.id);
    // Locked moves (charging turn 2, Outrage…) come without `target` and must not be targeted.
    const mv: PsMove = { ...dexMove, target: rm.target ?? "self" };
    const n = i + 1;
    const prio = prioOf(b, me, mv);
    let act = actFactor(prio);
    if (mv.category !== "Status") {
      // a charging turn (Solar Beam without sun…) delays the damage and can be punished
      if (mv.flags["charge"] && rm.target !== undefined && !chargesInstantly(b, me, mv))
        act *= params["chargeMoveFactor"] ?? 1;
      const dmgTo = (t: PsPokemon, k: number) => estimateDamage(b, me, t, mv, tags, params, k);
      const value = (t: PsPokemon, d: number) =>
        Math.min(d, t.hp) / t.maxhp + (d >= t.hp ? p(params, "koBonus") : 0);
      const fake = (pos: number) =>
        mv.id === "fakeout"
          ? me.activeMoveActions === 0
            ? { pos, bonus: p(params, "fakeOutValue") }
            : { pos, bonus: -5 }
          : undefined;
      if (SPREAD_TARGETS.has(mv.target)) {
        const targets =
          mv.target === "allAdjacent" ? [...liveFoes, ...(liveAlly ? [liveAlly] : [])] : liveFoes;
        const hits = liveFoes.map((t) => ({ pos: posOf(t), dmg: dmgTo(t, targets.length) }));
        const dmgValue = hits.reduce((a, h) => a + value(foes[h.pos]!, h.dmg), 0);
        let extra = 0;
        let allyPenalty = 0;
        if (mv.target === "allAdjacent" && liveAlly) {
          allyPenalty =
            p(params, "allyHitPenalty") * value(liveAlly, dmgTo(liveAlly, targets.length));
          extra -= allyPenalty;
        }
        if (tags.moves.speedControl[mv.id]) extra += p(params, "speedDropBonus") * liveFoes.length;
        out.push({
          choice: `move ${n}${mega}`,
          moveId: mv.id,
          score: act * (dmgValue + extra),
          hits,
          dmgValue,
          act,
          ...(allyPenalty ? { allyPenalty: act * allyPenalty } : {}),
        });
      } else if (NEEDS_TARGET.has(mv.target)) {
        foes.forEach((t, ti) => {
          if (!t || t.fainted) return;
          const other = liveFoes.find((f) => f !== t);
          const dmg = absorbed(mv.type) ? 0 : dmgTo(t, 1);
          const hit: Hit = {
            pos: ti,
            dmg,
            ...(other ? { alt: { pos: posOf(other), dmg: dmgTo(other, 1) } } : {}),
          };
          const dmgValue = value(t, dmg);
          const fo = fake(ti);
          let extra = fo?.bonus ?? 0;
          if (tags.moves.speedControl[mv.id]) extra += p(params, "speedDropBonus");
          out.push({
            choice: `move ${n} ${ti + 1}${mega}`,
            moveId: mv.id,
            targetSpecies: t.species.id,
            score: act * (dmgValue + extra),
            hits: [hit],
            dmgValue,
            act,
            ...(fo ? { fakeOut: { pos: ti, bonus: act * fo.bonus } } : {}),
          });
        });
      } else if (liveFoes.length) {
        // random target (Outrage…) or scripted: average over the foes
        const avg = liveFoes.reduce((a, t) => a + value(t, dmgTo(t, 1)), 0) / liveFoes.length;
        out.push({ choice: `move ${n}${mega}`, moveId: mv.id, score: act * avg });
      }
      return;
    }
    // status moves
    let score = p(params, "statusMoveValue");
    let target = "";
    let scaled = true; // the action-order factor applies (not to Protect)
    const status = mv.status ?? (tags.moves.sleep.includes(mv.id) ? "slp" : undefined);
    if (PROTECT.has(mv.id)) {
      scaled = false;
      score =
        p(params, "protectBase") +
        (myThreat >= 1
          ? p(params, "protectThreatBonus")
          : myThreat * p(params, "protectThreatBonus") * 0.5);
      if (me.volatiles["stall"]) score -= p(params, "protectRepeatPenalty");
    } else if (mv.id === "tailwind") {
      if (side.sideConditions["tailwind"]) score = -1;
      else if (b.field.pseudoWeather["trickroom"]) score = 0.1 * p(params, "tailwindValue");
      else {
        // worth more the more foe/mine pairs the foe currently outspeeds
        let faster = 0;
        let pairs = 0;
        for (const m of myLive)
          for (const f of liveFoes) {
            pairs++;
            if (speedOf(f) >= speedOf(m)) faster++;
          }
        score = p(params, "tailwindValue") * (0.25 + (0.75 * faster) / Math.max(1, pairs));
      }
    } else if (mv.id === "trickroom") {
      const mySpe = myLive.reduce((a, x) => a + x.getStat("spe", false, true), 0);
      const foeSpe = liveFoes.reduce((a, x) => a + x.getStat("spe", false, true), 0);
      score = b.field.pseudoWeather["trickroom"]
        ? -1
        : mySpe < foeSpe
          ? p(params, "trickRoomValue")
          : -0.3;
    } else if (tags.moves.redirection.includes(mv.id)) {
      score = liveAlly ? p(params, "redirectionValue") : -1;
    } else if (tags.moves.screens.includes(mv.id)) {
      score = side.sideConditions[mv.id] ? -1 : p(params, "screenValue");
    } else if (status && NEEDS_TARGET.has(mv.target)) {
      // sleep / paralysis / burn / poison: the most dangerous foe that can still get it
      const acc = mv.accuracy === true ? 1 : mv.accuracy / 100;
      const t = byDanger.find((f) => canStatus(b, f, mv, status));
      if (!t) score = -1;
      else {
        target = ` ${posOf(t) + 1}`;
        if (status === "slp") score = p(params, "sleepValue") * acc;
        else {
          const base = params["statusInflictValue"] ?? p(params, "statusMoveValue");
          let k = 1;
          if (status === "brn") {
            const phys = moveSlotsOf(t).some(
              (ms) => b.dex.moves.get(ms.id).category === "Physical",
            );
            k = phys ? 1 : 0.3;
          } else if (status === "par") {
            k = myLive.some((m) => speedOf(t) > speedOf(m)) ? 1 : 0.4;
          }
          score = base * k * acc;
        }
      }
    } else if (mv.boosts && mv.target === "self") {
      score = p(params, "setupValue");
    } else if (mv.heal) {
      score = me.hp / me.maxhp < 0.5 ? p(params, "setupValue") * 2 : -0.5;
    }
    if (!target && NEEDS_TARGET.has(mv.target)) {
      const t = byDanger[0];
      if (!t) return;
      target = ` ${posOf(t) + 1}`;
    }
    const statusTarget = NEEDS_TARGET.has(mv.target) ? foes[Number(target) - 1] : undefined;
    if (mv.target === "adjacentAlly") {
      if (!liveAlly) return;
      target = ` -${2 - slot}`;
    }
    out.push({
      choice: `move ${n}${target}${mega}`,
      moveId: mv.id,
      ...(statusTarget ? { targetSpecies: statusTarget.species.id } : {}),
      score: scaled && score > 0 ? act * score : score,
      ...(scaled ? { act } : {}),
    });
  });
  // Voluntary switches: low base value, more attractive when this Pokémon is likely to be KO'd
  // and when the incoming Pokémon matches up better against the foes on the field.
  if (!active.trapped && params["switchBase"] !== undefined) {
    const mw = params["switchMatchupWeight"] ?? 0;
    const here = mw ? matchup(b, me, liveFoes, tags, params) : 0;
    req.side.pokemon.forEach((pk, i) => {
      if (pk.active || pk.condition.endsWith(" fnt")) return;
      const mon = side.pokemon[i];
      if (!mon) return;
      const gain = mw ? mw * (matchup(b, mon, liveFoes, tags, params) - here) : 0;
      const score =
        p(params, "switchBase") + (myThreat >= 1 ? p(params, "switchThreatBonus") : 0) + gain;
      out.push({ choice: `switch ${i + 1}`, switchTo: mon.species.id, score });
    });
  }
  if (out.length === 0) out.push({ choice: "move 1", score: 0 });
  return out.sort((a, b2) => b2.score - a.score || a.choice.localeCompare(b2.choice));
}

/** Two slots cannot switch to the same Pokémon. */
function conflicts(slots: SlotOption[]): boolean {
  const sw = slots.filter((s) => s.choice.startsWith("switch")).map((s) => s.choice);
  return new Set(sw).size !== sw.length;
}

/**
 * Score of a joint action: the sum of the slot scores, corrected for interactions —
 * damage on the same foe is pooled (two hits that KO together get the KO bonus; overkill is lost
 * except that a redundant single-target hit retargets the other foe), a spread move that hits a
 * protecting ally costs nothing, and Fake Out / side-wide effects count once.
 */
export function jointScore(side: PsSide, slots: SlotOption[], params: PolicyParams) {
  let score = slots.reduce((a, s) => a + s.score, 0);
  if (slots.length < 2) return score;
  const [x, y] = slots as [SlotOption, SlotOption];
  if (x.hits && y.hits) {
    const foes = side.foe.active;
    const koBonus = p(params, "koBonus");
    const value = (t: PsPokemon, d: number) =>
      Math.min(d, t.hp) / t.maxhp + (d >= t.hp ? koBonus : 0);
    const total = new Map<number, number>();
    const add = (pos: number, d: number) => total.set(pos, (total.get(pos) ?? 0) + d);
    for (const h of [...x.hits, ...y.hits]) add(h.pos, h.dmg);
    // a single-target hit that is not needed for the KO goes to the other foe instead when it
    // moves second (assume half the time); one retarget per foe
    const retargeted = new Set<number>();
    for (const h of [...x.hits, ...y.hits]) {
      const t = foes[h.pos];
      if (!h.alt || !t || retargeted.has(h.pos)) continue;
      const tot = total.get(h.pos)!;
      if (tot > h.dmg && tot - h.dmg >= t.hp) {
        retargeted.add(h.pos);
        total.set(h.pos, tot - 0.5 * h.dmg);
        add(h.alt.pos, 0.5 * h.alt.dmg);
      }
    }
    let combined = 0;
    for (const [pos, d] of total) {
      const t = foes[pos];
      if (t && !t.fainted) combined += value(t, d);
    }
    const separate = (x.dmgValue ?? 0) + (y.dmgValue ?? 0);
    score += Math.min(x.act ?? 1, y.act ?? 1) * (combined - separate);
  }
  for (const [s, o] of [
    [x, y],
    [y, x],
  ] as const) {
    if (s.allyPenalty && o.moveId && PROTECT.has(o.moveId)) score += s.allyPenalty;
  }
  if (x.fakeOut && y.fakeOut && x.fakeOut.bonus > 0 && y.fakeOut.bonus > 0)
    score -= Math.min(x.fakeOut.bonus, y.fakeOut.bonus);
  if (x.moveId && x.moveId === y.moveId && ONCE_PER_SIDE.has(x.moveId))
    score -= Math.max(0, Math.min(x.score, y.score));
  return score;
}

/** All joint actions of a side, scored with interactions (see `jointScore`). */
function allJoint(
  b: PsBattle,
  side: PsSide,
  perSlot: SlotOption[][],
  params: PolicyParams,
): JointOption[] {
  let joint: SlotOption[][] = [[]];
  for (const opts of perSlot) joint = joint.flatMap((j) => opts.map((o) => [...j, o]));
  return joint
    .filter((slots) => !conflicts(slots))
    .map((slots) => ({
      slots,
      score: jointScore(side, slots, params),
      choice: dedupeMega(slots.map((s) => s.choice)).join(", "),
    }))
    .sort((a, c) => c.score - a.score || a.choice.localeCompare(c.choice));
}

/** Selection probabilities: softmax of the scores at the given temperature. */
export function softmaxProbs(opts: { score: number }[], temperature: number): number[] {
  const max = Math.max(...opts.map((o) => o.score));
  const w = opts.map((o) => Math.exp((o.score - max) / Math.max(1e-6, temperature)));
  const total = w.reduce((a, x) => a + x, 0);
  return w.map((x) => x / total);
}

function sample(probs: number[], rng: Rng): number {
  let r = rng.next();
  for (let i = 0; i < probs.length; i++) {
    r -= probs[i]!;
    if (r <= 0) return i;
  }
  return probs.length - 1;
}

/** One recorded decision (for battle reports). */
export interface DecisionTrace {
  turn: number;
  side: 0 | 1;
  species: string;
  hpPct: number;
  options: { option: SlotOption; prob: number }[];
  chosen: number;
}

/**
 * Choice for a forced switch request: for each slot to fill, the benched Pokémon with the best
 * matchup against the foes on the field (or, if none is on the field, the foes left).
 */
function switchChoice(
  b: PsBattle,
  side: PsSide,
  req: PsRequest,
  tags: EngineTags,
  params: PolicyParams,
): string {
  const used = new Set<number>();
  let foes = alive(side.foe.active);
  if (foes.length === 0) foes = side.foe.pokemon.filter((m) => !m.fainted && m.hp > 0);
  return (req.forceSwitch ?? [])
    .map((must) => {
      if (!must) return "pass";
      let best = -1;
      let bestScore = -Infinity;
      req.side.pokemon.forEach((pk, i) => {
        if (pk.active || used.has(i) || pk.condition.endsWith(" fnt")) return;
        const mon = side.pokemon[i];
        const sc = mon ? matchup(b, mon, foes, tags, params) + 0.25 * (mon.hp / mon.maxhp) : 0;
        if (sc > bestScore) {
          bestScore = sc;
          best = i;
        }
      });
      if (best < 0) return "pass";
      used.add(best);
      return `switch ${best + 1}`;
    })
    .join(", ");
}

/**
 * Sample this turn's choice for a side: softmax over joint actions (both slots together), so the
 * two Pokémon coordinate (focus fire, no overkill, Protect + spread move…). Without interactions
 * this equals sampling each slot independently.
 */
export function chooseFor(
  b: PsBattle,
  side: PsSide,
  tags: EngineTags,
  params: PolicyParams,
  rng: Rng,
  trace?: DecisionTrace[],
): string {
  const req = side.activeRequest;
  if (!req || req.wait) return "";
  if (req.forceSwitch) return switchChoice(b, side, req, tags, params);
  // `selfTemperature` (p1) defaults to the same value as `temperature`: a lower one makes my side
  // play better than the opponent and inflates every win rate (mirror match ≈ 70% at 0.12 vs 0.35).
  const T =
    side.id === "p1" && params["selfTemperature"] !== undefined
      ? params["selfTemperature"]
      : p(params, "temperature");
  const perSlot = (req.active ?? []).map((_, slot) =>
    slotOptions(b, side, slot, req, tags, params),
  );
  const joint = allJoint(b, side, perSlot, params);
  if (joint.length === 0) return "default";
  const probs = softmaxProbs(joint, T);
  const k = sample(probs, rng);
  const pick = joint[k]!;
  if (trace) {
    perSlot.forEach((opts, slot) => {
      const mon = side.active[slot];
      if (!mon || mon.fainted) return;
      const marginal = opts.map((o) =>
        joint.reduce((a, j, ji) => a + (j.slots[slot] === o ? probs[ji]! : 0), 0),
      );
      trace.push({
        turn: b.turn,
        side: side.id === "p1" ? 0 : 1,
        species: mon.species.id,
        hpPct: Math.round((mon.hp / mon.maxhp) * 100),
        options: opts.map((option, i) => ({ option, prob: marginal[i]! })),
        chosen: opts.indexOf(pick.slots[slot]!),
      });
    });
  }
  return pick.choice;
}

/** Only one Mega Evolution per turn/side. */
export function dedupeMega(choices: string[]): string[] {
  let used = false;
  return choices.map((c) => {
    if (!c.endsWith(" mega")) return c;
    if (used) return c.slice(0, -5);
    used = true;
    return c;
  });
}

/** Top joint options for a side (for the turn-1 decision matrix). */
export function jointOptions(
  b: PsBattle,
  side: PsSide,
  tags: EngineTags,
  params: PolicyParams,
  limit: number,
): JointOption[] {
  const req = side.activeRequest;
  if (!req?.active) return [];
  const perSlot = req.active.map((_, slot) => slotOptions(b, side, slot, req, tags, params));
  return allJoint(b, side, perSlot, params).slice(0, limit);
}

/**
 * Broad candidate set for search: the `width` best joint actions by heuristic score, plus, for
 * every single-slot option (incl. Protect and switches), its best joint completion — so no option
 * is excluded just because the heuristic ranks it low.
 */
export function searchCandidates(
  b: PsBattle,
  side: PsSide,
  tags: EngineTags,
  params: PolicyParams,
  width: number,
): JointOption[] {
  const req = side.activeRequest;
  if (!req?.active) return [];
  const perSlot = req.active.map((_, slot) => slotOptions(b, side, slot, req, tags, params));
  const all = allJoint(b, side, perSlot, params);
  const picked = new Map<string, JointOption>();
  for (const j of all.slice(0, width)) picked.set(j.choice, j);
  perSlot.forEach((opts, slot) => {
    for (const o of opts) {
      const best = all.find((j) => j.slots[slot]?.choice === o.choice);
      if (best) picked.set(best.choice, best);
    }
  });
  return [...picked.values()].sort((a, c) => c.score - a.score || a.choice.localeCompare(c.choice));
}
