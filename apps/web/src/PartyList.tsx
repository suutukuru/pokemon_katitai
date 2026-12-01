import { useState } from "react";
import type { Pool } from "./pool";
import { SAMPLE_TEAMS } from "./samples";
import { MY_TEAMS, OPPONENT_GROUPS } from "./sim-data";
import { exportText, importText, type Party } from "./storage";

/** Teams to start from: the repository's my-teams, samples and tournament teams. */
const TEMPLATES: { group: string; items: { id: string; name: string; text: string }[] }[] = [
  {
    group: "リポジトリのパーティ（my-teams）",
    items: MY_TEAMS.map((t) => ({ id: `my:${t.id}`, name: t.id, text: t.text })),
  },
  ...OPPONENT_GROUPS.map((g) => ({
    group: g.title,
    items: g.teams.map((t) => ({ id: `op:${t.id}`, name: t.label, text: t.text })),
  })),
  {
    group: "サンプル",
    items: SAMPLE_TEAMS.map((t) => ({ id: `sm:${t.id}`, name: t.name, text: t.text })),
  },
];

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString("ja-JP", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
};

/** The first screen: every party on this device, and ways to make a new one. */
export function PartyList({
  pool,
  parties,
  bestOf,
  onOpen,
  onCreate,
  onDuplicate,
  onImport,
}: {
  pool: Pool;
  parties: Party[];
  /** latest average win rate of a party, if it was run */
  bestOf: (id: string) => number | undefined;
  onOpen: (id: string) => void;
  onCreate: (name: string, text: string) => void;
  onDuplicate: (id: string) => void;
  onImport: (ps: Party[]) => void;
}) {
  const [mode, setMode] = useState<"" | "paste" | "template">("");
  const [paste, setPaste] = useState("");
  const [pasteNote, setPasteNote] = useState("");
  const [backup, setBackup] = useState<string | null>(null);
  const [restore, setRestore] = useState("");
  const [backupNote, setBackupNote] = useState("");
  const sorted = [...parties].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const fromPaste = async () => {
    const r = await pool.ask({ type: "japanese", regulationId: "M-C", text: paste });
    if (r.type !== "japanese") return;
    if (r.errors.length || r.count === 0) {
      setPasteNote(
        [r.count === 0 ? "ポケモンを読み取れませんでした。" : "", ...r.errors]
          .filter(Boolean)
          .join(" ／ "),
      );
      return;
    }
    setPaste("");
    setMode("");
    onCreate(r.label.split("・").slice(0, 3).join("・") || "貼り付けたパーティ", r.text);
  };

  return (
    <>
      <section className="card" aria-labelledby="new-h">
        <h2 id="new-h">新しいパーティ</h2>
        <div className="newbtns">
          <button className="primary" onClick={() => onCreate("新しいパーティ", "")}>
            空から作る
          </button>
          <button
            aria-pressed={mode === "paste"}
            onClick={() => setMode(mode === "paste" ? "" : "paste")}
          >
            貼り付けて作る
          </button>
          <button
            aria-pressed={mode === "template"}
            onClick={() => setMode(mode === "template" ? "" : "template")}
          >
            見本・大会の構築から
          </button>
        </div>
        {mode === "paste" && (
          <div className="pastebox">
            <p className="sub">
              Pokémon Showdown
              のチームビルダーの「Export」で出したテキストを、そのまま貼り付けられます（日本語のポケペーストも可。Level
              の行は無視、EVs の行は SP として読みます）。
            </p>
            <textarea
              id="paste-team"
              aria-label="貼り付けるテキスト"
              rows={8}
              value={paste}
              placeholder={
                "Excadrill @ Excadrite\nAbility: Mold Breaker\nEVs: 32 Atk / 2 SpD / 32 Spe\nJolly Nature\n- Earthquake\n…"
              }
              onChange={(e) => {
                setPaste(e.target.value);
                setPasteNote("");
              }}
            />
            <button className="primary" disabled={!paste.trim()} onClick={() => void fromPaste()}>
              読み込んでパーティを作る
            </button>
            {pasteNote && (
              <p className="warn" role="status">
                {pasteNote}
              </p>
            )}
          </div>
        )}
        {mode === "template" && (
          <label className="block">
            元にする構築（コピーが作られます）
            <select
              aria-label="元にする構築"
              value=""
              onChange={(e) => {
                const t = TEMPLATES.flatMap((g) => g.items).find((x) => x.id === e.target.value);
                if (!t) return;
                setMode("");
                onCreate(t.name, t.text);
              }}
            >
              <option value="">選ぶ…</option>
              {TEMPLATES.map((g) => (
                <optgroup key={g.group} label={g.group}>
                  {g.items.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        )}
      </section>

      <section className="card" aria-labelledby="list-h">
        <h2 id="list-h">パーティ（{parties.length}）</h2>
        {parties.length === 0 && <p className="muted">まだありません。上から作ってください。</p>}
        <ul className="plist">
          {sorted.map((p) => {
            const avg = bestOf(p.id);
            return (
              <li key={p.id}>
                <button
                  className="popen"
                  onClick={() => onOpen(p.id)}
                  aria-label={`${p.name} を開く`}
                >
                  <span className="pn">{p.name}</span>
                  <span className="pm">{p.label || (p.text.trim() ? "…" : "（空）")}</span>
                  <span className="pt">
                    {when(p.updatedAt)}
                    {avg !== undefined ? ` ・ 前回の期待勝率 ${Math.round(avg * 100)}%` : ""}
                  </span>
                </button>
                <button
                  className="small"
                  aria-label={`${p.name} を複製`}
                  onClick={() => onDuplicate(p.id)}
                >
                  複製
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <details className="card backup">
        <summary>バックアップ（書き出し・読み込み）</summary>
        <p className="sub">
          パーティはこの端末のブラウザにだけ保存されます。別の端末へ移すときや念のための控えに。
        </p>
        <div className="row">
          <button
            onClick={async () => {
              const json = exportText(parties);
              setBackup(json);
              try {
                await navigator.clipboard.writeText(json);
                setBackupNote("コピーしました");
              } catch {
                setBackupNote("下の欄を長押しして全選択・コピーしてください");
              }
            }}
          >
            書き出し（JSONをコピー）
          </button>
        </div>
        {backup && (
          <textarea
            aria-label="書き出したJSON"
            readOnly
            rows={6}
            value={backup}
            onFocus={(e) => e.currentTarget.select()}
          />
        )}
        <textarea
          aria-label="読み込むJSON"
          rows={4}
          placeholder="書き出したJSONを貼り付け"
          value={restore}
          onChange={(e) => {
            setRestore(e.target.value);
            setBackupNote("");
          }}
        />
        <button
          disabled={!restore.trim()}
          onClick={() => {
            try {
              const ps = importText(restore);
              onImport(ps);
              setRestore("");
              setBackupNote(`${ps.length}件のパーティを追加しました`);
            } catch (e) {
              setBackupNote((e as Error).message);
            }
          }}
        >
          読み込んで追加
        </button>
        {backupNote && (
          <p className="muted" role="status">
            {backupNote}
          </p>
        )}
      </details>
    </>
  );
}
