import { useMemo, useState } from "react";
import { bringRates, pct, previousOf, signed, type OppResult, type Run } from "./history";
import type { Pool } from "./pool";
import { OPPONENT_GROUPS } from "./sim-data";
import type { MemberInfo, SimLevel } from "./sim-protocol";

const LEVELS: { id: SimLevel; label: string; note: string }[] = [
  { id: "fast", label: "速い", note: "1構築あたり約200戦。入れ替えの当たりを付ける用" },
  { id: "normal", label: "普通", note: "約900戦。差が小さいときの確認" },
  { id: "detail", label: "詳しい", note: "約2,200戦。最終確認（時間がかかる）" },
];
const SEED = 1;

/** 対戦シミュ: expected win rate against the chosen opponents, and this party's history. */
export function BattleTab({
  pool,
  partyId,
  text,
  regulationId,
  members,
  runs,
  onRun,
  onRestore,
  onClearHistory,
  onSwapMember,
}: {
  pool: Pool;
  partyId: string;
  text: string;
  regulationId: string;
  members: MemberInfo[];
  /** this party's runs, newest first */
  runs: Run[];
  onRun: (r: Run) => void;
  onRestore: (text: string) => void;
  onClearHistory: () => void;
  /** open the member tab on this member (to swap or edit it) */
  onSwapMember: (species: string) => void;
}) {
  const [groupId, setGroupId] = useState(OPPONENT_GROUPS[0]?.id ?? "");
  const group = OPPONENT_GROUPS.find((g) => g.id === groupId) ?? OPPONENT_GROUPS[0];
  const [picked, setPicked] = useState<Set<string>>(() => new Set(group?.teams.map((t) => t.id)));
  const [level, setLevel] = useState<SimLevel>("fast");
  const [running, setRunning] = useState<{ done: number; total: number } | null>(null);
  const [live, setLive] = useState<(OppResult | null)[]>([]);
  const [note, setNote] = useState("");
  const opponents = useMemo(
    () => (group?.teams ?? []).filter((t) => picked.has(t.id)),
    [group, picked],
  );

  const run = async () => {
    if (!opponents.length || running) return;
    const prev = runs[0];
    const ran = text;
    setNote("");
    setLive(opponents.map(() => null));
    setRunning({ done: 0, total: opponents.length });
    const results: (OppResult | null)[] = opponents.map(() => null);
    let done = 0;
    let failed = "";
    await pool.runAll(
      opponents.map((o) => ({
        type: "matchup" as const,
        regulationId,
        mine: ran,
        theirs: o.text,
        level,
        seed: SEED,
      })),
      (i, r) => {
        done++;
        if (r.type === "matchup") {
          const o = opponents[i]!;
          results[i] = {
            id: o.id,
            label: o.label,
            value: r.value,
            safest: r.safest,
            bring: r.bring,
            usage: r.usage,
          };
        } else if (r.type === "error") failed = r.message;
        setLive([...results]);
        setRunning({ done, total: opponents.length });
      },
    );
    setRunning(null);
    setLive([]);
    if (failed) {
      setNote(failed);
      return;
    }
    const ok = results.filter((x): x is OppResult => !!x);
    const names = members.map((m) => m.name);
    const out = prev ? prev.members.filter((n) => !names.includes(n)) : [];
    const inn = prev ? names.filter((n) => !prev.members.includes(n)) : [];
    onRun({
      id: `r${Date.now()}`,
      partyId,
      at: new Date().toISOString(),
      change: !prev
        ? "最初"
        : out.length || inn.length
          ? `${out.join("・")} → ${inn.join("・")}`
          : prev.text === ran
            ? "同じパーティ"
            : "型を調整",
      text: ran,
      members: names,
      level,
      group: group?.title ?? "",
      results: ok,
      avg: ok.reduce((a, x) => a + x.value, 0) / Math.max(1, ok.length),
    });
  };

  const latest = runs[0];
  const shown: (OppResult | null)[] = running ? live : (latest?.results ?? []);
  const prev = previousOf(runs, 0);
  const prevFor = (id: string) => prev?.results.find((x) => x.id === id);
  const current = latest && latest.text === text ? latest : undefined;
  const rates = bringRates(current);
  const lowest = Math.min(...members.map((m) => rates[m.species] ?? Infinity));

  return (
    <>
      <section className="card" aria-labelledby="sim-opp-h">
        <h2 id="sim-opp-h">相手（仮想敵）</h2>
        <div className="row">
          <label>
            構築の集まり
            <select
              aria-label="構築の集まり"
              value={groupId}
              onChange={(e) => {
                const g = OPPONENT_GROUPS.find((x) => x.id === e.target.value);
                setGroupId(e.target.value);
                setPicked(new Set(g?.teams.map((t) => t.id)));
              }}
            >
              {OPPONENT_GROUPS.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="optbtns">
          <button
            className="small"
            onClick={() => setPicked(new Set(group?.teams.map((t) => t.id)))}
          >
            全部選ぶ
          </button>
          <button className="small" onClick={() => setPicked(new Set())}>
            全部外す
          </button>
        </div>
        <div className="opps">
          {group?.teams.map((t) => (
            <label key={t.id} className="check">
              <input
                type="checkbox"
                checked={picked.has(t.id)}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(t.id);
                  else next.delete(t.id);
                  setPicked(next);
                }}
              />
              {t.label}
            </label>
          ))}
        </div>
        {group?.source && <p className="sub">{group.source}</p>}
      </section>

      <section className="card" aria-labelledby="sim-run-h">
        <h2 id="sim-run-h">期待勝率を出す</h2>
        <div className="levels" role="radiogroup" aria-label="精度">
          {LEVELS.map((l) => (
            <label key={l.id} className={`level ${level === l.id ? "on" : ""}`}>
              <input
                type="radio"
                name="level"
                checked={level === l.id}
                onChange={() => setLevel(l.id)}
              />
              <b>{l.label}</b>
              <span className="sub">{l.note}</span>
            </label>
          ))}
        </div>
        <button
          className="primary"
          onClick={() => void run()}
          disabled={!!running || !opponents.length || members.length < 4}
        >
          {running
            ? `計算中… ${running.done}/${running.total}`
            : `${opponents.length}構築と対戦させる`}
        </button>
        {members.length < 4 && <p className="warn">4匹以上入れると対戦させられます。</p>}
        {note && (
          <p className="warn" role="alert">
            {note}
          </p>
        )}
        <p className="sub">
          両者とも同じAIで動く対戦を、選出の読み合いまで含めて多数回シミュレーションした推定です（同じパーティなら毎回同じ数字）。この端末の中で計算します。
        </p>
      </section>

      {shown.length > 0 && (
        <section className="card" aria-labelledby="sim-res-h" aria-live="polite">
          <h2 id="sim-res-h">
            結果
            {!running && latest && (
              <span className="avg">
                平均 {pct(latest.avg)}
                {prev && (
                  <small className={latest.avg >= prev.avg ? "plus" : "minus"}>
                    （前回比 {signed(latest.avg - prev.avg)}）
                  </small>
                )}
              </span>
            )}
          </h2>
          {!running && latest && latest.text !== text && (
            <p className="sub">
              パーティを変えたあとの結果ではありません（もう一度対戦させてください）。
            </p>
          )}
          <ul className="results">
            {shown.map((r, i) =>
              r ? (
                <li key={r.id}>
                  <div className="lb">
                    {r.label}
                    {(() => {
                      const p = prevFor(r.id);
                      return p && !running ? (
                        <small className={r.value >= p.value ? "plus" : "minus"}>
                          {" "}
                          {signed(r.value - p.value)}
                        </small>
                      ) : null;
                    })()}
                  </div>
                  <div className="rate">
                    <span className="bar">
                      <i
                        style={{ width: pct(r.value) }}
                        className={r.value >= 0.55 ? "good" : r.value < 0.45 ? "bad" : ""}
                      />
                    </span>
                    <b>{pct(r.value)}</b>
                  </div>
                  <div className="sub">
                    最低 {pct(r.safest)} ／ 選出: {r.bring.slice(0, 2).join("・")}（先発）＋{" "}
                    {r.bring.slice(2).join("・")}
                  </div>
                </li>
              ) : (
                <li key={`p${i}`} className="sub">
                  計算中…
                </li>
              ),
            )}
          </ul>
        </section>
      )}

      {current && !running && (
        <section className="card" aria-labelledby="sim-use-h">
          <h2 id="sim-use-h">メンバーの選出率</h2>
          <p className="sub">
            相手も最善の選出をするとき、そのポケモンを選出に入れる割合（全相手の平均）。低いポケモンほど入れ替えの候補です。
          </p>
          <ul className="uselist">
            {members.map((m) => {
              const v = rates[m.species];
              return (
                <li key={m.species} className={v === lowest ? "low" : ""}>
                  <span className="nm">{m.name}</span>
                  <span className="bar">
                    <i style={{ width: pct(v ?? 0) }} />
                  </span>
                  <b>{v === undefined ? "—" : pct(v)}</b>
                  <button className="small" onClick={() => onSwapMember(m.species)}>
                    入れ替える
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {runs.length > 0 && (
        <section className="card" aria-labelledby="sim-hist-h">
          <h2 id="sim-hist-h">このパーティで試した履歴</h2>
          <ul className="history">
            {runs.map((r, i) => {
              const p = previousOf(runs, i);
              return (
                <li key={r.id}>
                  <div>
                    <b>{pct(r.avg)}</b>
                    {p && (
                      <small className={r.avg >= p.avg ? "plus" : "minus"}>
                        {" "}
                        {signed(r.avg - p.avg)}
                      </small>
                    )}{" "}
                    {r.change}
                    <span className="sub">
                      （{LEVELS.find((l) => l.id === r.level)?.label}・{r.results.length}構築・
                      {new Date(r.at).toLocaleString("ja-JP", {
                        month: "numeric",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                      ）
                    </span>
                  </div>
                  <div className="sub">{r.members.join("・")}</div>
                  {r.text !== text && (
                    <button onClick={() => onRestore(r.text)}>この時のパーティに戻す</button>
                  )}
                </li>
              );
            })}
          </ul>
          <button onClick={onClearHistory}>履歴を消す</button>
        </section>
      )}
    </>
  );
}
