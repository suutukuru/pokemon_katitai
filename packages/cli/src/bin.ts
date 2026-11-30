#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { gameSpec, loadPack, PackValidationError } from "@ca/data";
import { FsPackSource, readTeamDbFiles, readUsageSnapshots } from "@ca/data/node";
import { metaCommand } from "./meta-commands.js";
import { runSimMeta, simCommand, simMetaCommand, type SimEnv } from "./sim-commands.js";
import { simEvalCommand, simTeacherCommand } from "./eval-commands.js";
import { importLimitlessCommand } from "./limitless-commands.js";
import { buildLearnsets } from "./learnset-commands.js";
import { renderMetaReport } from "./report.js";
import { renderBattleReport } from "./battle-report.js";
import {
  renderReplayBook,
  renderReplayPage,
  toArtifactPage,
  type ReplayBookEntry,
} from "./replay-report.js";
import { screenshotPages } from "./screenshot.js";
import { candidatePairs, candidateSet } from "./fill.js";
import { searchTeam, type PoolEntry, type TeamScore } from "./search-commands.js";
import { formatShowdown } from "@ca/ingest";
import type { PokemonSet } from "@ca/schema";
import {
  analyzeMatchup,
  budgetFrom,
  inProcessExecutor,
  mixSeed,
  simContext,
  simulate,
  traceBattle,
  analyzeReplay,
  searchOptionsFrom,
  type Config,
} from "@ca/sim";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, resolve as resolvePath } from "node:path";
import { parseShowdown } from "@ca/ingest";
import { baseDex, dexWithNewSpecies, displayName, estimateTeam, queryTeams } from "@ca/data";
import { matchupPool, runBestPlayPool, runTeacherPool, workerPoolExecutor } from "@ca/sim/pool";
import { cpus } from "node:os";
import { calcCommand, teamCheck, type TeamEnv } from "./team-commands.js";
import { regDiff, regNew, regValidate, type Io } from "./commands.js";
import {
  buildI18n,
  importOfficial,
  importPokedbCommand,
  importSmogonCommand,
} from "./data-commands.js";

process.stdout.on("error", () => process.exit(0)); // e.g. piped into `head`
const io: Io = { out: (l) => console.log(l), err: (l) => console.error(l) };
const [cmd, ...args] = process.argv.slice(2);
const source = new FsPackSource(process.env["CA_REGULATIONS_DIR"]);
/** Default regulation for team commands; override with CA_REGULATION. */
const teamEnv = (): TeamEnv => ({
  pack: loadPack(source, process.env["CA_REGULATION"] ?? "M-C"),
  usage: readUsageSnapshots(process.env["CA_REGULATION"] ?? "M-C")[0],
  spec: gameSpec(),
  readText: (p) => readFileSync(p, "utf8"),
});

/** Team env + worker pool + "pokedb:M-7:4" opponents completed from the latest usage snapshot. */
function simEnv(args: string[]): SimEnv {
  const base = simEnvBase(args);
  // --opponents <dir>: the paste files there replace the pokedb top teams (e.g. opponents/laic-2026-27)
  const oi = args.indexOf("--opponents");
  const dir = oi >= 0 ? args[oi + 1] : undefined;
  if (!dir) return base;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".txt"))
    .sort()
    .map((f) => resolvePath(dir, f));
  const legal = { legal: { species: base.pack.legal.species, items: base.pack.legal.items } };
  const labels = readmeLabels(dir);
  return {
    ...base,
    topTeams: (limit) => files.slice(0, limit),
    resolveTeam: (spec) =>
      files.includes(spec)
        ? {
            members: parseShowdown(readFileSync(spec, "utf8"), legal).members,
            label: labels.get(basename(spec)) ?? basename(spec, ".txt"),
          }
        : base.resolveTeam?.(spec),
  };
}

/** File name → label ("1位 Masahiro Taoka") from the first column of a folder README's table. */
function readmeLabels(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  let readme: string;
  try {
    readme = readFileSync(resolvePath(dir, "README.md"), "utf8");
  } catch {
    return out;
  }
  for (const line of readme.split("\n")) {
    const file = /`([^`]+\.txt)`/.exec(line)?.[1];
    const first = line.split("|")[1]?.trim();
    if (file && first) out.set(file, first);
  }
  return out;
}

/** Heading and source line for a folder of opponent pastes (from its README, if any). */
function opponentsInfo(dir: string): { title: string; source: string } {
  let readme = "";
  try {
    readme = readFileSync(resolvePath(dir, "README.md"), "utf8");
  } catch {
    // no README: fall back to the folder name
  }
  const title = /^#\s+(.+)$/m.exec(readme)?.[1]?.trim() ?? basename(dir);
  const source = /^出典:.*$/m.exec(readme)?.[0];
  const sp = /\*\*(SP[^*]+)\*\*/.exec(readme)?.[1];
  return {
    title,
    source: [source ?? `相手は ${dir} の構築。`, sp ? `${sp}。` : ""].join(" ").trim(),
  };
}

function simEnvBase(args: string[]): SimEnv {
  const env = teamEnv();
  const wi = args.indexOf("--workers");
  const workers = wi >= 0 ? Number(args[wi + 1]) : Math.max(1, cpus().length);
  const files = readTeamDbFiles();
  const usage = readUsageSnapshots(env.pack.id)[0];
  const dex = dexWithNewSpecies(baseDex(), env.pack.overrides.newSpecies);
  const seasons = env.pack.seasons;
  return {
    ...env,
    executor: (mine, theirs) =>
      workerPoolExecutor({ regulationId: env.pack.id, mine, theirs }, workers),
    resolveTeam: (spec) => {
      const m = /^pokedb:(M-\d+):(\d+)$/.exec(spec);
      if (!m || !usage) return undefined;
      const record = queryTeams(files).find(
        (t) => t.season === m[1] && t.rank === Number(m[2]) && t.format === "doubles",
      );
      if (!record) throw new Error(`${spec}: 上位構築データにありません`);
      const est = estimateTeam(record, usage, dex);
      const missing = est.missing.length
        ? `（推定できず: ${est.missing.map((x) => displayName("species", x)).join("・")}）`
        : "";
      return {
        members: est.sets,
        missing: est.missing,
        label: `${record.season} ${record.rank}位${record.rating ? ` レート${record.rating}` : ""}`,
        note: `ポケモンと持ち物は pokedb 公開データ、技・特性・性格・SP は ${usage.source.title} の最多の型で推定${missing}`,
      };
    },
    topTeams: (limit) =>
      queryTeams(files, {
        format: "doubles",
        ...(seasons ? { seasons: [seasons.from, seasons.to ?? 99] as [number, number] } : {}),
        legalSpecies: env.pack.legal.species,
      })
        .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9))
        .slice(0, limit)
        .map((t) => `pokedb:${t.season}:${t.rank}`),
  };
}

try {
  let code: number;
  switch (cmd) {
    case "reg:new":
      code = regNew(args, source, io, new Date().toISOString().slice(0, 10));
      break;
    case "reg:diff":
      code = regDiff(args, source, io);
      break;
    case "reg:validate":
      code = regValidate(args, source, io);
      break;
    case "data:import-official":
      code = importOfficial(args, io);
      break;
    case "data:import-smogon":
      code = importSmogonCommand(args, io);
      break;
    case "data:import-limitless":
      code = importLimitlessCommand(args, io);
      break;
    case "data:import-pokedb":
      code = importPokedbCommand(args, io);
      break;
    case "data:build-learnsets":
      code = buildLearnsets(io);
      break;
    case "data:build-i18n":
      code = buildI18n(args, io);
      break;
    case "team:check":
      code = teamCheck(args, teamEnv(), io);
      break;
    case "sim":
    case "sim:meta": {
      const env = simEnv(args);
      code = cmd === "sim" ? await simCommand(args, env, io) : await simMetaCommand(args, env, io);
      break;
    }
    case "sim:eval": {
      const listRecordFiles = (p: string) =>
        statSync(p).isDirectory()
          ? readdirSync(p)
              .filter((f) => f.endsWith(".json"))
              .sort()
              .map((f) => resolvePath(p, f))
          : [p];
      code = await simEvalCommand(args, { ...simEnv(args), listRecordFiles }, io);
      break;
    }
    case "sim:teacher": {
      const env = simEnv(args);
      const wi = args.indexOf("--workers");
      const workers = wi >= 0 ? Number(args[wi + 1]) : Math.max(1, cpus().length);
      code = await simTeacherCommand(
        args,
        {
          ...env,
          listRecordFiles: (p) => [p],
          runTeacher: (tasks, onDone) => runTeacherPool(env.pack.id, tasks, workers, onDone),
          writeText: (p, t) => {
            mkdirSync(resolvePath(p, ".."), { recursive: true });
            writeFileSync(p, t);
          },
        },
        io,
      );
      break;
    }
    case "report:meta": {
      // `report:meta <自分.txt> [--top 10] [--scale 0.3] [--out reports]` → HTML + PNG (phone width)
      const env = simEnv(args);
      const file = args.find(
        (x, i) =>
          !x.startsWith("--") &&
          !["--top", "--scale", "--seed", "--workers", "--out", "--opponents"].includes(
            args[i - 1] ?? "",
          ),
      );
      if (!file) {
        io.err(
          "usage: pnpm report:meta <自分のパーティ.txt> [--top 10] [--scale 0.3] [--out reports]",
        );
        code = 2;
        break;
      }
      const opt = (k: string, d: string) =>
        args.indexOf(`--${k}`) >= 0 ? args[args.indexOf(`--${k}`) + 1]! : d;
      const mine = parseShowdown(env.readText(file), {
        legal: { species: env.pack.legal.species, items: env.pack.legal.items },
      }).members;
      const rows = await runSimMeta(
        mine,
        env,
        {
          top: Number(opt("top", "10")),
          scale: Number(opt("scale", "0.3")),
          seed: Number(opt("seed", "1")),
        },
        io,
      );
      const name = basename(file).replace(/\.txt$/, "");
      const oppDir = opt("opponents", "") || undefined;
      const html = renderMetaReport({
        teamName: name,
        regulation: env.pack.id,
        mine: mine.map((m) => m.species),
        rows,
        date: new Date().toISOString().slice(0, 10),
        usageSource: env.usage?.source.title ?? "（使用率データなし）",
        ...(oppDir ? { opponents: opponentsInfo(oppDir) } : {}),
      });
      const outDir = resolvePath(opt("out", "reports"));
      mkdirSync(outDir, { recursive: true });
      const htmlPath = resolvePath(outDir, `${name}-meta.html`);
      writeFileSync(htmlPath, html);
      for (const png of await screenshotPages(htmlPath, resolvePath(outDir, `${name}-meta`)))
        io.out(png);
      code = 0;
      break;
    }
    case "report:battle": {
      // `report:battle <自分.txt> <相手.txt|pokedb:M-7:4> [--games 30] [--scale 0.3] [--seed 1] [--out reports]`
      const env = simEnv(args);
      const pos = args.filter(
        (x, i) =>
          !x.startsWith("--") &&
          !["--games", "--scale", "--seed", "--workers", "--out"].includes(args[i - 1] ?? ""),
      );
      const [mineFile, oppSpec] = pos;
      if (!mineFile || !oppSpec) {
        io.err(
          "usage: pnpm report:battle <自分.txt> <相手.txt|pokedb:M-7:4> [--games 30] [--scale 0.3]",
        );
        code = 2;
        break;
      }
      const opt = (k: string, d: string) =>
        args.indexOf(`--${k}`) >= 0 ? args[args.indexOf(`--${k}`) + 1]! : d;
      const legal = { legal: { species: env.pack.legal.species, items: env.pack.legal.items } };
      const mine = parseShowdown(env.readText(mineFile), legal).members;
      const resolved = env.resolveTeam?.(oppSpec);
      const theirs = resolved
        ? resolved.members
        : parseShowdown(env.readText(oppSpec), legal).members;
      const oppDir = resolved ? undefined : resolvePath(oppSpec, "..");
      const oppLabel =
        resolved?.label ??
        (oppDir ? readmeLabels(oppDir).get(basename(oppSpec)) : undefined) ??
        basename(oppSpec).replace(/\.txt$/, "");
      const ctx = simContext(env.pack, env.spec);
      const seed = Number(opt("seed", "1"));
      const exec = env.executor!(mine, theirs);
      const a = await analyzeMatchup(
        ctx,
        mine,
        theirs,
        exec,
        budgetFrom(env.pack.weights.simulation, Number(opt("scale", "0.3"))),
        seed,
        (st) => io.err(`… ${st}`),
      );
      await (exec as { close?: () => Promise<void> }).close?.();
      const toConfig = (team: typeof mine, species: string[]) =>
        species.map((x) => team.findIndex((m) => m.species === x)) as Config;
      const ca = toConfig(
        mine,
        a.matrix.mine[a.equilibrium.mine.indexOf(Math.max(...a.equilibrium.mine))]!,
      );
      const cb = toConfig(
        theirs,
        a.matrix.theirs[a.equilibrium.theirs.indexOf(Math.max(...a.equilibrium.theirs))]!,
      );
      const games = Number(opt("games", "30"));
      const results = Array.from({ length: games }, (_, k) => ({
        k,
        r: simulate(ctx, mine, theirs, ca, cb, mixSeed(seed, 9, k)),
      }));
      const wins = results.filter((x) => x.r.winner === 0).length;
      const summary = `この選出同士で${games}戦: ${wins}勝${games - wins}敗（勝率 ${Math.round((wins / games) * 100)}%）`;
      const outDir = resolvePath(opt("out", "reports"));
      mkdirSync(outDir, { recursive: true });
      const name = basename(mineFile).replace(/\.txt$/, "");
      for (const [kind, pick] of [
        ["win", results.find((x) => x.r.winner === 0)],
        ["lose", results.find((x) => x.r.winner === 1)],
      ] as const) {
        if (!pick) continue;
        const log = traceBattle(ctx, mine, theirs, ca, cb, mixSeed(seed, 9, pick.k));
        const html = renderBattleReport({
          title: `${name} vs ${oppLabel}（${kind === "win" ? "勝ちの例" : "負けの例"}）`,
          log,
          summary,
          params: env.pack.weights.simulation,
        });
        const base = resolvePath(
          outDir,
          `${name}-vs-${oppLabel.replace(/[^\w.-]+/g, "_")}-${kind}`,
        );
        writeFileSync(`${base}.html`, html);
        for (const png of await screenshotPages(`${base}.html`, base)) io.out(png);
      }
      void inProcessExecutor;
      code = 0;
      break;
    }
    case "team:search": {
      // `team:search --opponents <dir> [--start a.txt,b.txt] [--rounds 6] [--pool 34] [--out f.txt]`
      const env = simEnv(args);
      const opt = (k: string, d: string) =>
        args.indexOf(`--${k}`) >= 0 ? args[args.indexOf(`--${k}`) + 1]! : d;
      const dir = opt("opponents", "");
      if (!dir || !env.usage) {
        io.err(
          "usage: pnpm team:search --opponents <構築フォルダ> [--start 自分.txt,...] [--rounds 6] [--pool 34] [--out my-teams/search.txt]",
        );
        code = 2;
        break;
      }
      const legal = { legal: { species: env.pack.legal.species, items: env.pack.legal.items } };
      const read = (f: string) => parseShowdown(readFileSync(f, "utf8"), legal).members;
      const oppFiles = readdirSync(dir)
        .filter((f) => f.endsWith(".txt"))
        .sort()
        .map((f) => resolvePath(dir, f));
      const opponents = oppFiles.map(read);
      const dex = dexWithNewSpecies(baseDex(), env.pack.overrides.newSpecies);
      const usage = env.usage;
      const remake = (sp: string) => (used: ReadonlySet<string>) =>
        candidateSet(sp, usage, dex, used);
      // pool: every set the opponents' players actually used, then the most used species' common sets
      const pool: PoolEntry[] = [];
      opponents.forEach((team, i) =>
        team.forEach((set) => {
          if (!pool.some((p) => p.species === set.species))
            pool.push({
              species: set.species,
              set,
              source: basename(oppFiles[i]!, ".txt"),
              withItems: remake(set.species),
            });
        }),
      );
      const size = Number(opt("pool", "34"));
      for (const e of usage.entries) {
        if (pool.length >= size) break;
        if (
          pool.some((p) => p.species === e.species) ||
          !env.pack.legal.species.includes(e.species)
        )
          continue;
        const set = candidateSet(e.species, usage, dex, new Set());
        if (set)
          pool.push({ species: e.species, set, source: "usage", withItems: remake(e.species) });
      }
      const starts = [
        ...oppFiles.map((f, i) => ({ label: basename(f, ".txt"), team: opponents[i]! })),
        ...opt("start", "")
          .split(",")
          .filter(Boolean)
          .map((f) => ({ label: basename(f, ".txt"), team: read(f) })),
      ];
      const budgets = {
        fast: {
          screenBattles: 1,
          topConfigs: 2,
          matrixBattles: 6,
          turnOptions: 2,
          turnRollouts: 1,
          fictitiousIterations: 1000,
        },
        confirm: budgetFrom(env.pack.weights.simulation, Number(opt("confirm-scale", "0.3"))),
      };
      const wi = args.indexOf("--workers");
      const runner = matchupPool(
        env.pack.id,
        wi >= 0 ? Number(args[wi + 1]) : Math.max(1, cpus().length),
      );
      const cache = new Map<string, TeamScore>();
      const evaluate = async (
        team: PokemonSet[],
        level: "fast" | "confirm",
      ): Promise<TeamScore> => {
        const key = level + JSON.stringify(team);
        const hit = cache.get(key);
        if (hit) return hit;
        const res = await runner.run(
          opponents.map((theirs) => ({ mine: team, theirs, budget: budgets[level], seed: 1 })),
        );
        const usageShare: Record<string, number> = {};
        for (const a of res)
          a.matrix.mine.forEach((sp, i) => {
            for (const s of sp)
              usageShare[s] = (usageShare[s] ?? 0) + a.equilibrium.mine[i]! / res.length;
          });
        const perOpponent = res.map((a) => a.equilibrium.value);
        const score = {
          value: perOpponent.reduce((x, y) => x + y, 0) / perOpponent.length,
          perOpponent,
          usage: usageShare,
        };
        cache.set(key, score);
        return score;
      };
      try {
        io.err(
          `候補 ${pool.length}匹（大会の型 ${pool.filter((p) => p.source !== "usage").length}・使用率の型 ${pool.filter((p) => p.source === "usage").length}）、相手 ${opponents.length}構築`,
        );
        const r = await searchTeam({
          starts,
          pool,
          evaluate,
          rounds: Number(opt("rounds", "6")),
          confirm: Number(opt("confirm", "3")),
          margin: Number(opt("margin", "0.01")),
          // two newcomers at once, ranked by how often players use them together (usage teammates)
          pairs: {
            prior: (a, b) => {
              const base = (id: string) => dex.species(id)?.baseId ?? id;
              const share = (x: string, y: string) =>
                usage.entries
                  .find((e) => e.species === x && e.distributions)
                  ?.distributions!.teammates.filter((t) => base(t.id) === y)
                  .reduce((m, t) => Math.max(m, t.share), 0) ?? 0;
              return (share(a, b) + share(b, a)) / 2;
            },
            width: Number(opt("pair-width", "24")),
            outs: Number(opt("pair-outs", "3")),
          },
          pairsFirst: args.includes("--pairs-first"),
          io,
        });
        const out = opt("out", "my-teams/search.txt");
        writeFileSync(out, formatShowdown(r.team) + "\n");
        const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
        io.out(
          `結果: ${r.team.map((m) => displayName("species", m.species)).join("・")}（平均 ${pct(r.score.value)}）→ ${out}`,
        );
        oppFiles.forEach((f, i) =>
          io.out(`  vs ${basename(f, ".txt")}: ${pct(r.score.perOpponent[i]!)}`),
        );
        for (const h of r.history)
          io.out(
            `  ラウンド${h.round}: ${displayName("species", h.out)} → ${displayName("species", h.in)}（${pct(h.before)} → ${pct(h.after)}）`,
          );
        code = 0;
      } finally {
        await runner.close();
      }
      break;
    }
    case "team:fill": {
      // `team:fill <下書き.txt> --candidates a,b,c [--top 6] [--scale 0.15]` → each pair vs top teams, ranked
      const env = simEnv(args);
      const opt = (k: string, d: string) =>
        args.indexOf(`--${k}`) >= 0 ? args[args.indexOf(`--${k}`) + 1]! : d;
      const file = args[0]!;
      const draft = parseShowdown(env.readText(file), {
        legal: { species: env.pack.legal.species, items: env.pack.legal.items },
      }).members;
      const dex = dexWithNewSpecies(baseDex(), env.pack.overrides.newSpecies);
      const pairs = candidatePairs(
        draft,
        opt("candidates", "").split(",").filter(Boolean),
        env.usage!,
        dex,
      );
      const outDir = resolvePath(
        opt("out", "reports"),
        basename(file).replace(/\.txt$/, "") + "-fill",
      );
      mkdirSync(outDir, { recursive: true });
      const ranking: {
        ids: string[];
        avg: number;
        worst: number;
        worstLabel: string;
        wins: number;
        n: number;
      }[] = [];
      for (const p of pairs) {
        const rows = await runSimMeta(
          p.team,
          env,
          { top: Number(opt("top", "6")), scale: Number(opt("scale", "0.15")), seed: 1 },
          io,
        );
        const avg = rows.reduce((a, r) => a + r.winRate, 0) / Math.max(1, rows.length);
        const worstRow = [...rows].sort((a, b) => a.winRate - b.winRate)[0];
        ranking.push({
          ids: p.ids,
          avg,
          worst: worstRow?.winRate ?? 0,
          worstLabel: worstRow?.label ?? "",
          wins: rows.filter((r) => r.winRate >= 0.5).length,
          n: rows.length,
        });
        writeFileSync(
          resolvePath(outDir, `${p.ids.join("+")}.txt`),
          formatShowdown(p.team, "ja") + "\n",
        );
        io.out(
          `${p.ids.map((x) => displayName("species", x)).join("+")}\t平均 ${Math.round(avg * 100)}%\t勝ち越し ${ranking.at(-1)!.wins}/${rows.length}\t最低 ${Math.round((worstRow?.winRate ?? 0) * 100)}% (${worstRow?.label ?? ""})`,
        );
      }
      writeFileSync(
        resolvePath(outDir, "ranking.json"),
        JSON.stringify(
          ranking.sort((a, b) => b.avg - a.avg),
          null,
          2,
        ),
      );
      code = 0;
      break;
    }
    case "report:book": {
      // `report:book <自分.txt> [--top 10] [--scale 0.3]` → one HTML: best-play battle vs each top team
      const env = simEnv(args);
      const opt = (k: string, d: string) =>
        args.indexOf(`--${k}`) >= 0 ? args[args.indexOf(`--${k}`) + 1]! : d;
      const mineFile = args.find(
        (x, i) =>
          !x.startsWith("--") &&
          !["--top", "--scale", "--seed", "--workers", "--out", "--opponents", "--think"].includes(
            args[i - 1] ?? "",
          ),
      );
      if (!mineFile || !env.topTeams || !env.resolveTeam) {
        io.err("usage: pnpm report:book <自分のパーティ.txt> [--top 10] [--scale 0.3]");
        code = 2;
        break;
      }
      const legal = { legal: { species: env.pack.legal.species, items: env.pack.legal.items } };
      const mine = parseShowdown(env.readText(mineFile), legal).members;
      const ctx = simContext(env.pack, env.spec);
      const seed = Number(opt("seed", "1"));
      const budget = budgetFrom(env.pack.weights.simulation, Number(opt("scale", "1")));
      const prepared: {
        label: string;
        theirs: typeof mine;
        ca: Config;
        cb: Config;
        value: number;
      }[] = [];
      for (const spec of env.topTeams(Number(opt("top", "10")))) {
        const opp = env.resolveTeam(spec);
        if (!opp || opp.members.length < env.pack.rules.bringCount) continue;
        const exec = env.executor!(mine, opp.members);
        const a = await analyzeMatchup(ctx, mine, opp.members, exec, budget, seed);
        await (exec as { close?: () => Promise<void> }).close?.();
        const toConfig = (team: typeof mine, species: string[]) =>
          species.map((x) => team.findIndex((m) => m.species === x)) as Config;
        prepared.push({
          label: opp.label,
          theirs: opp.members,
          ca: toConfig(
            mine,
            a.matrix.mine[a.equilibrium.mine.indexOf(Math.max(...a.equilibrium.mine))]!,
          ),
          cb: toConfig(
            opp.members,
            a.matrix.theirs[a.equilibrium.theirs.indexOf(Math.max(...a.equilibrium.theirs))]!,
          ),
          value: a.equilibrium.value,
        });
        io.err(`… 選出決定: ${opp.label}`);
      }
      // --matrix: both sides choose from the equilibrium of my × their candidates (R-6)
      const search = searchOptionsFrom(
        {
          ...env.pack.weights.simulation,
          ...(args.includes("--matrix") ? { searchMode: 1 } : {}),
        },
        Number(opt("think", "1")),
      );
      const wi = args.indexOf("--workers");
      const datas = await runBestPlayPool(
        env.pack.id,
        prepared.map((x) => ({ mine, theirs: x.theirs, ca: x.ca, cb: x.cb, seed, opts: search })),
        wi >= 0 ? Number(args[wi + 1]) : 4,
        (i) => io.err(`… 最善手の対戦 完了: ${prepared[i]!.label}`),
      );
      const entries: ReplayBookEntry[] = prepared.map((x, i) => ({
        label: x.label,
        subtitle: `選出の読み合い（多数の対戦）での期待勝率 ${Math.round(x.value * 100)}%`,
        opponent: x.theirs.map((m) => m.species),
        data: datas[i]!,
        teams: [mine, x.theirs],
      }));
      const bookOpp = opt("opponents", "") || undefined;
      const bookInfo = bookOpp ? opponentsInfo(bookOpp) : undefined;
      const name = basename(mineFile).replace(/\.txt$/, "");
      const wins = datas.filter((x) => x.result.winner === 0).length;
      const html = renderReplayBook({
        title: `${name} × ${bookInfo?.title ?? `${env.pack.id}上位構築`}（最善手同士の対戦）`,
        subtitle: `${entries.length}構築と、両者が毎ターン勝率最大の行動を選ぶ対戦を1戦ずつ: ${wins}勝${entries.length - wins}敗 ／ 思考: 候補を最大${search.options}個以上から ${search.stages.map((st) => `${st.rollouts}戦`).join("→")} で絞り込み`,
        entries,
        params: env.pack.weights.simulation,
        ...(bookInfo ? { source: bookInfo.source } : {}),
      });
      const outDir = resolvePath(opt("out", "reports"));
      mkdirSync(outDir, { recursive: true });
      const out = resolvePath(outDir, `${name}-book.html`);
      writeFileSync(out, html);
      // Artifact version (no doctype/head/body) for publishing as a browser page
      const artDir = resolvePath(outDir, "artifact");
      mkdirSync(artDir, { recursive: true });
      writeFileSync(
        resolvePath(artDir, `${name}-book.html`),
        toArtifactPage(html, "M-C 対戦ブック"),
      );
      io.out(out);
      code = 0;
      break;
    }
    case "report:replay": {
      // `report:replay <自分.txt> <相手|pokedb:M-7:4> [--pick lose|win] [--games 30] [--options 6] [--rollouts 16]`
      const env = simEnv(args);
      const pos = args.filter(
        (x, i) =>
          !x.startsWith("--") &&
          ![
            "--games",
            "--scale",
            "--seed",
            "--workers",
            "--out",
            "--pick",
            "--options",
            "--rollouts",
          ].includes(args[i - 1] ?? ""),
      );
      const [mineFile, oppSpec] = pos;
      if (!mineFile || !oppSpec) {
        io.err(
          "usage: pnpm report:replay <自分.txt> <相手.txt|pokedb:M-7:4> [--pick lose|win] [--rollouts 16]",
        );
        code = 2;
        break;
      }
      const opt = (k: string, d: string) =>
        args.indexOf(`--${k}`) >= 0 ? args[args.indexOf(`--${k}`) + 1]! : d;
      const legal = { legal: { species: env.pack.legal.species, items: env.pack.legal.items } };
      const mine = parseShowdown(env.readText(mineFile), legal).members;
      const resolved = env.resolveTeam?.(oppSpec);
      const theirs = resolved
        ? resolved.members
        : parseShowdown(env.readText(oppSpec), legal).members;
      const oppDir = resolved ? undefined : resolvePath(oppSpec, "..");
      const oppLabel =
        resolved?.label ??
        (oppDir ? readmeLabels(oppDir).get(basename(oppSpec)) : undefined) ??
        basename(oppSpec).replace(/\.txt$/, "");
      const oppInfo = oppDir ? opponentsInfo(oppDir) : undefined;
      const oppSource = oppInfo && /^出典:/.test(oppInfo.source) ? oppInfo.source : undefined;

      const ctx = simContext(env.pack, env.spec);
      const seed = Number(opt("seed", "1"));
      const exec = env.executor!(mine, theirs);
      const a = await analyzeMatchup(
        ctx,
        mine,
        theirs,
        exec,
        budgetFrom(env.pack.weights.simulation, Number(opt("scale", "0.3"))),
        seed,
        (st) => io.err(`… ${st}`),
      );
      await (exec as { close?: () => Promise<void> }).close?.();
      const toConfig = (team: typeof mine, species: string[]) =>
        species.map((x) => team.findIndex((m) => m.species === x)) as Config;
      const ca = toConfig(
        mine,
        a.matrix.mine[a.equilibrium.mine.indexOf(Math.max(...a.equilibrium.mine))]!,
      );
      const cb = toConfig(
        theirs,
        a.matrix.theirs[a.equilibrium.theirs.indexOf(Math.max(...a.equilibrium.theirs))]!,
      );
      const games = Number(opt("games", "30"));
      const results = Array.from({ length: games }, (_, k) => ({
        k,
        r: simulate(ctx, mine, theirs, ca, cb, mixSeed(seed, 9, k)),
      }));
      const wins = results.filter((x) => x.r.winner === 0).length;
      const want = opt("pick", "lose") === "win" ? 0 : 1;
      const pick = results.find((x) => x.r.winner === want) ?? results[0]!;
      io.err(`… 分析中（${opt("rollouts", "16")}戦 × 選択肢 × ターン）`);
      const data = analyzeReplay(
        ctx,
        mine,
        theirs,
        ca,
        cb,
        mixSeed(seed, 9, pick.k),
        { options: Number(opt("options", "6")), rollouts: Number(opt("rollouts", "16")) },
        (t) => io.err(`… ${t}ターン目`),
      );
      const name = basename(mineFile).replace(/\.txt$/, "");
      const html = renderReplayPage({
        title: `${name} vs ${oppLabel}`,
        subtitle: `この選出同士で${games}戦: ${wins}勝${games - wins}敗（勝率 ${Math.round((wins / games) * 100)}%）の中の1戦 ／ シード ${pick.k}`,
        data,
        params: env.pack.weights.simulation,
        teams: [mine, theirs],
        ...(oppSource ? { source: oppSource } : {}),
      });
      const outDir = resolvePath(opt("out", "reports"));
      mkdirSync(outDir, { recursive: true });
      const out = resolvePath(
        outDir,
        `${name}-vs-${oppLabel.replace(/[^\w.-]+/g, "_")}-replay.html`,
      );
      writeFileSync(out, html);
      io.out(out);
      code = 0;
      break;
    }
    case "meta":
      code = metaCommand(
        args,
        readTeamDbFiles(),
        teamEnv().pack.legal.species,
        io,
        teamEnv().pack.seasons,
      );
      break;
    case "calc":
      code = calcCommand(args, teamEnv(), io);
      break;
    default:
      io.err(
        `unknown command: ${cmd ?? "(none)"}. commands: reg:new, reg:diff, reg:validate, data:import-official, data:build-i18n, team:check, calc`,
      );
      code = 2;
  }
  process.exitCode = code;
} catch (e) {
  io.err(e instanceof PackValidationError || e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
