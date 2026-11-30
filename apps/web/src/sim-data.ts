// Opponent folders and my teams bundled at build time (opponents/, my-teams/ in the repository).
const oppTexts = import.meta.glob("../../../opponents/**/*.txt", {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;
const oppReadmes = import.meta.glob("../../../opponents/**/README.md", {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;
const myTexts = import.meta.glob("../../../my-teams/*.txt", {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

export interface OpponentTeam {
  id: string;
  label: string;
  text: string;
}
export interface OpponentGroup {
  id: string;
  title: string;
  /** where the sets come from (README's first source line), if known */
  source: string;
  teams: OpponentTeam[];
}

const dirOf = (p: string) => p.replace(/\/[^/]+$/, "");
const fileOf = (p: string) => p.replace(/^.*\//, "");

function readme(dir: string) {
  const text = oppReadmes[`${dir}/README.md`] ?? "";
  const labels = new Map<string, string>();
  for (const line of text.split("\n")) {
    const file = /`([^`]+\.txt)`/.exec(line)?.[1];
    const first = line.split("|")[1]?.trim();
    if (file && first) labels.set(file, first);
  }
  return {
    title: /^#\s+(.+)$/m.exec(text)?.[1]?.trim(),
    source: /^出典:.*$/m.exec(text)?.[0] ?? "",
    labels,
  };
}

export const OPPONENT_GROUPS: OpponentGroup[] = (() => {
  const byDir = new Map<string, string[]>();
  for (const p of Object.keys(oppTexts).sort()) {
    const d = dirOf(p);
    byDir.set(d, [...(byDir.get(d) ?? []), p]);
  }
  return [...byDir.entries()]
    .map(([dir, files]) => {
      const r = readme(dir);
      const sub = dir.replace(/^.*\/opponents\/?/, "");
      return {
        id: sub || "root",
        title: r.title ?? (sub ? sub : "対策したい構築"),
        source: r.source,
        teams: files.map((p) => ({
          id: `${sub}/${fileOf(p)}`,
          label: r.labels.get(fileOf(p)) ?? fileOf(p).replace(/\.txt$/, ""),
          text: oppTexts[p]!,
        })),
      };
    })
    .sort((a, b) => (a.id === "root" ? 1 : b.id === "root" ? -1 : b.id.localeCompare(a.id)));
})();

export const MY_TEAMS = Object.entries(myTexts)
  .map(([p, text]) => ({ id: fileOf(p).replace(/\.txt$/, ""), text }))
  .sort((a, b) => a.id.localeCompare(b.id));
