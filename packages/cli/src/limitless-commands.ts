import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { baseDex, completeSheet, dexWithNewSpecies, displayName, loadPack } from "@ca/data";
import { FsPackSource, readUsageSnapshots } from "@ca/data/node";
import { formatShowdown, parseLimitlessTeamPage, parseShowdown } from "@ca/ingest";
import type { Io } from "./commands.js";

const slug = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/**
 * `data:import-limitless <dir> [--out opponents/<event>] [--date YYYY-MM-DD] [--event 大会名]`
 * Saved Limitless VGC team pages (team-<id>.html) → one paste file per distinct team, with stat
 * points filled from the latest usage snapshot (marked in the folder's README). Run once by hand;
 * nothing is fetched here.
 */
export function importLimitlessCommand(args: string[], io: Io): number {
  const opt = (k: string) => {
    const i = args.indexOf(`--${k}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const dir = args[0];
  if (!dir || dir.startsWith("--")) {
    io.err(
      "usage: pnpm data:import-limitless <保存したチームページのdir> [--out opponents/<大会>] [--date YYYY-MM-DD]",
    );
    return 2;
  }
  const pack = loadPack(new FsPackSource(), process.env["CA_REGULATION"] ?? "M-C");
  const usage = readUsageSnapshots(pack.id)[0];
  if (!usage) {
    io.err(`${pack.id}: 使用率データがありません（SP を補えない）`);
    return 1;
  }
  const dex = dexWithNewSpecies(baseDex(), pack.overrides.newSpecies);
  const legal = { legal: { species: pack.legal.species, items: pack.legal.items } };
  const teams = readdirSync(dir)
    .filter((f) => f.endsWith(".html"))
    .sort()
    .map((f) => ({ file: f, page: parseLimitlessTeamPage(readFileSync(join(dir, f), "utf8")) }))
    .filter((t) => t.page.members.length > 0 && t.page.usedBy.length > 0);
  if (teams.length === 0) {
    io.err("チームページが見つかりません");
    return 1;
  }
  // the event: --event, else the one most of the saved pages list (a team page also lists the
  // other events the same team was used at, and its title names the first of them)
  const counts = new Map<string, number>();
  for (const t of teams)
    for (const e of new Set(t.page.usedBy.map((u) => u.event)))
      counts.set(e, (counts.get(e) ?? 0) + 1);
  const event = opt("event") ?? [...counts].sort((a, b) => b[1] - a[1])[0]![0];
  const own = (t: (typeof teams)[number]) => {
    const at = t.page.usedBy.filter((u) => u.event === event);
    return { event, results: at.length ? at : t.page.usedBy };
  };
  const out = opt("out") ?? join("opponents", slug(event));
  mkdirSync(out, { recursive: true });
  const rows: string[] = [];
  let failed = 0;
  const seen = new Set<string>();
  for (const t of teams.sort(
    (a, b) => own(a).results[0]!.placement - own(b).results[0]!.placement,
  )) {
    const { file, page } = t;
    const results = own(t).results;
    const key = JSON.stringify(page.members);
    if (seen.has(key)) continue;
    seen.add(key);
    const est = completeSheet(page.members, usage, dex);
    if (est.missing.length) {
      io.err(`[${file}] SP を補えない: ${est.missing.join(", ")}`);
      failed++;
      continue;
    }
    const best = results[0]!;
    const name = `${String(best.placement).padStart(2, "0")}-${slug(best.player)}.txt`;
    const text = formatShowdown(est.sets) + "\n";
    const check = parseShowdown(text, legal);
    for (const x of check.issues.filter((y) => y.severity === "error"))
      io.err(`[${name}] ${x.line ?? ""}行目: ${x.message}`);
    writeFileSync(join(out, name), text);
    const id = /(\d+)/.exec(basename(file))?.[1];
    rows.push(
      `| ${results.map((u) => `${u.placement}位 ${u.player}`).join(" / ")} | ${est.sets
        .map((s) => displayName("species", s.species))
        .join("・")} | \`${name}\` | ${id ? `https://limitlessvgc.com/teams/${id}` : file} |`,
    );
  }
  const date = opt("date") ?? new Date().toISOString().slice(0, 10);
  writeFileSync(
    join(out, "README.md"),
    `# ${event} 上位構築

出典: Limitless VGC の公開チームシート（${date} に手動で一度だけ取得、\`pnpm data:import-limitless\` で変換）。
ポケモン・持ち物・特性・性格・技はシートのとおり。**SP（能力ポイント）はシートに無いため、${usage.source.title} で同じ性格の最多の配分を当てはめた推定**（各ポケモンの \`assumed: sp\`）。

| 順位・選手 | ポケモン | ファイル | 出典 |
| --- | --- | --- | --- |
${rows.join("\n")}
`,
  );
  io.out(`${rows.length}構築を ${out} に書きました${failed ? `（${failed}件は失敗）` : ""}`);
  return failed ? 1 : 0;
}
