import { MemberEditor } from "./MemberEditor";
import { pct } from "./history";
import type { Pool } from "./pool";
import type { MemberView } from "./protocol";
import type { BuilderLists, CandidateInfo, EditSet, MemberInfo } from "./sim-protocol";

const STAT_LABEL: Record<string, string> = {
  hp: "H",
  atk: "A",
  def: "B",
  spa: "C",
  spd: "D",
  spe: "S",
};

/**
 * メンバー: the six as cards (set, stats, bring rate), each editable in place or swapped for a
 * tournament / usage set; members are added with the builder. Every change is saved at once.
 */
export function MembersTab({
  pool,
  lists,
  regulationId,
  text,
  members,
  sets,
  cands,
  views,
  rates,
  issues,
  editing,
  setEditing,
  onSets,
  onSwap,
  onText,
}: {
  pool: Pool;
  lists: BuilderLists | null;
  regulationId: string;
  text: string;
  members: MemberInfo[];
  sets: EditSet[];
  cands: CandidateInfo[];
  /** the diagnosis's member views (stats, Japanese names), by species */
  views: Map<string, MemberView>;
  /** bring rate from the latest battle run of exactly this party */
  rates: Record<string, number>;
  issues: string[];
  /** member being edited: an index, or sets.length for a new member */
  editing: number | null;
  setEditing: (i: number | null) => void;
  onSets: (next: EditSet[]) => void;
  onSwap: (out: string, key: string) => void;
  onText: (t: string) => void;
}) {
  const team = new Set(members.map((m) => m.species));
  const known = members.filter((m) => rates[m.species] !== undefined);
  const lowest = known.length ? Math.min(...known.map((m) => rates[m.species]!)) : undefined;
  const editor = (i: number) =>
    lists ? (
      <MemberEditor
        key={`${i}:${sets[i]?.species ?? "new"}`}
        ask={pool.ask}
        lists={lists}
        regulationId={regulationId}
        initial={sets[i] ?? null}
        usedItems={sets
          .filter((_, k) => k !== i)
          .map((s) => s.item)
          .filter((x): x is string => !!x)}
        teamSpecies={sets.filter((_, k) => k !== i).map((s) => s.species)}
        onCancel={() => setEditing(null)}
        onSave={(s) => {
          const next = [...sets];
          next[i] = s;
          onSets(next);
        }}
        {...(i < sets.length ? { onRemove: () => onSets(sets.filter((_, k) => k !== i)) } : {})}
      />
    ) : (
      <p className="muted">読み込み中…</p>
    );

  return (
    <section className="card" aria-labelledby="mem-h">
      <h2 id="mem-h">メンバー（{members.length}/6）</h2>
      <ul className="mlist">
        {members.map((m, i) =>
          editing === i ? (
            <li key={m.species} className="editing">
              {editor(i)}
            </li>
          ) : (
            <li key={m.species} className="mcard" data-testid="member">
              <div className="mhead">
                <b>{views.get(m.species)?.formeName ?? m.name}</b>
                <span className="sub">@ {m.item}</span>
                {rates[m.species] !== undefined && (
                  <span className={`use ${rates[m.species] === lowest ? "low" : ""}`}>
                    選出 {pct(rates[m.species]!)}
                    {rates[m.species] === lowest ? "（一番出番が少ない）" : ""}
                  </span>
                )}
              </div>
              {views.get(m.species) && <MemberDetail v={views.get(m.species)!} />}
              <div className="mbtns">
                <button
                  className="small"
                  aria-label={`${m.name} を編集`}
                  onClick={() => setEditing(i)}
                >
                  編集
                </button>
                <select
                  aria-label={`${m.name} を入れ替える`}
                  value=""
                  onChange={(e) => e.target.value && onSwap(m.species, e.target.value)}
                >
                  <option value="">別のポケモンに入れ替え…</option>
                  {[
                    ...new Set(
                      cands.map((c) => (c.source.startsWith("大会") ? "大会の型" : "使用率の型")),
                    ),
                  ].map((g) => (
                    <optgroup key={g} label={g}>
                      {cands
                        .filter((c) => (g === "大会の型") === c.source.startsWith("大会"))
                        .filter((c) => !team.has(c.species) || c.species === m.species)
                        .map((c) => (
                          <option key={c.key} value={c.key}>
                            {c.name} @ {c.item}
                            {c.source.startsWith("大会") ? `（${c.source.slice(4)}）` : ""}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              </div>
            </li>
          ),
        )}
        {editing !== null && editing >= members.length && (
          <li className="editing">{editor(sets.length)}</li>
        )}
      </ul>
      {editing === null && members.length < 6 && (
        <button className="primary" onClick={() => setEditing(sets.length)}>
          ＋ ポケモンを追加（{members.length}/6）
        </button>
      )}
      {issues.length > 0 && <p className="warn">{issues.join(" ／ ")}</p>}
      <p className="sub">変更はこの端末に自動で保存されます。</p>
      <details className="textedit">
        <summary>テキストで編集（ポケペースト／ショーダウン形式）</summary>
        <textarea
          aria-label="パーティのテキスト"
          value={text}
          onChange={(e) => onText(e.target.value)}
          rows={14}
          spellCheck={false}
        />
      </details>
    </section>
  );
}

function MemberDetail({ v }: { v: MemberView }) {
  return (
    <>
      <div className="sub">
        {v.ability} / {v.nature}
        {v.mega && <span className="tag">メガシンカ後の実数値</span>}
      </div>
      <div className="mmoves">{v.moves.join("・")}</div>
      <div className="stats">
        {Object.entries(v.stats).map(([s, x]) => (
          <span key={s} className="stat">
            <abbr title={s}>{STAT_LABEL[s]}</abbr> {x}
            <small>({v.sp[s]})</small>
          </span>
        ))}
      </div>
      {(v.assumed.length > 0 || v.lowConfidence.length > 0) && (
        <div className="estimated-note">
          ⚠ 推測を含む:{" "}
          {[
            ...v.assumed.map((a) => `${a}（仮の値）`),
            ...v.lowConfidence.map((a) => `${a}（読み替え）`),
          ].join("、")}
        </div>
      )}
    </>
  );
}
