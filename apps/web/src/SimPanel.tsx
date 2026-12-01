import { useEffect, useMemo, useRef, useState } from "react";
import { MY_TEAMS, OPPONENT_GROUPS } from "./sim-data";
import { MemberEditor } from "./MemberEditor";
import { loadSaved, saveAll, type SavedTeam } from "./storage";
import type {
  BuilderLists,
  CandidateInfo,
  EditSet,
  MemberInfo,
  SimLevel,
  SimRequest,
  SimRequestBody,
  SimResponse,
} from "./sim-protocol";

const LEVELS: { id: SimLevel; label: string; note: string }[] = [
  { id: "fast", label: "速い", note: "1構築あたり約200戦。入れ替えの当たりを付ける用" },
  { id: "normal", label: "普通", note: "約900戦。差が小さいときの確認" },
  { id: "detail", label: "詳しい", note: "約2,200戦。最終確認（時間がかかる）" },
];
const SEED = 1;
const HISTORY_KEY = "ca.sim.history.v1";

interface OppResult {
  id: string;
  label: string;
  value: number;
  safest: number;
  bring: string[];
  usage?: Record<string, number>;
}
interface Run {
  id: string;
  at: string;
  /** what changed from the previous run ("ライチュウ→ブリジュラス") */
  change: string;
  text: string;
  members: string[];
  level: SimLevel;
  group: string;
  results: OppResult[];
  avg: number;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const signed = (x: number) => `${x >= 0 ? "+" : ""}${Math.round(x * 100)}`;

function loadHistory(): Run[] {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]") as Run[];
  } catch {
    return [];
  }
}
function saveHistory(runs: Run[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(runs.slice(0, 30)));
  } catch {
    /* storage unavailable: history lasts for this visit only */
  }
}

/** A small promise-based pool of simulation workers (created on first use). */
function usePool() {
  const pool = useRef<Worker[]>([]);
  const helper = useRef<Worker | null>(null);
  const seq = useRef(0);
  const make = () => new Worker(new URL("./sim-worker.ts", import.meta.url), { type: "module" });
  const call = (w: Worker, req: SimRequestBody) =>
    new Promise<SimResponse>((resolve) => {
      const id = ++seq.current;
      const on = (ev: MessageEvent<SimResponse>) => {
        if (ev.data.id !== id) return;
        w.removeEventListener("message", on);
        resolve(ev.data);
      };
      w.addEventListener("message", on);
      w.postMessage({ ...req, id } as SimRequest);
    });
  useEffect(
    () => () => {
      for (const w of pool.current) w.terminate();
      helper.current?.terminate();
    },
    [],
  );
  // stable across renders (the editor's live stats depend on `ask`)
  return useMemo(
    () => ({
      ask: (req: SimRequestBody) => call((helper.current ??= make()), req),
      /** run every request across workers; onDone as each finishes */
      runAll: async (reqs: SimRequestBody[], onDone: (i: number, r: SimResponse) => void) => {
        const n = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2, reqs.length));
        while (pool.current.length < n) pool.current.push(make());
        let next = 0;
        await Promise.all(
          pool.current.slice(0, n).map(async (w) => {
            while (next < reqs.length) {
              const i = next++;
              onDone(i, await call(w, reqs[i]!));
            }
          }),
        );
      },
    }),
    [],
  );
}

export function SimPanel({ initialText }: { initialText: string }) {
  const pool = usePool();
  const [regulationId] = useState("M-C");
  const [text, setText] = useState(
    MY_TEAMS.find((t) => t.id === "search-laic")?.text ?? MY_TEAMS[0]?.text ?? initialText,
  );
  const [groupId, setGroupId] = useState(OPPONENT_GROUPS[0]?.id ?? "");
  const group = OPPONENT_GROUPS.find((g) => g.id === groupId) ?? OPPONENT_GROUPS[0];
  const [picked, setPicked] = useState<Set<string>>(() => new Set(group?.teams.map((t) => t.id)));
  const [level, setLevel] = useState<SimLevel>("fast");
  const [members, setMembers] = useState<MemberInfo[]>([]);
  const [cands, setCands] = useState<CandidateInfo[]>([]);
  const [issues, setIssues] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [running, setRunning] = useState<{ done: number; total: number } | null>(null);
  const [live, setLive] = useState<(OppResult | null)[]>([]);
  const [runs, setRuns] = useState<Run[]>(() => loadHistory());
  const [sets, setSets] = useState<EditSet[]>([]);
  const [lists, setLists] = useState<BuilderLists | null>(null);
  /** member being edited: an index, or sets.length for a new member */
  const [editing, setEditing] = useState<number | null>(null);
  const [saved, setSaved] = useState<SavedTeam[]>(() => loadSaved());
  const [saveName, setSaveName] = useState("");
  const [myLabels, setMyLabels] = useState<Record<string, string>>({});
  const [paste, setPaste] = useState("");
  const [pasteNote, setPasteNote] = useState<{ ok: boolean; text: string } | null>(null);
  /** a Showdown export (or any paste) → the team, shown in Japanese */
  const importPaste = async () => {
    const r = await pool.ask({ type: "japanese", regulationId, text: paste });
    if (r.type !== "japanese") return;
    if (r.errors.length || r.count === 0) {
      setPasteNote({
        ok: false,
        text: [r.count === 0 ? "ポケモンを読み取れませんでした。" : "", ...r.errors]
          .filter(Boolean)
          .join(" ／ "),
      });
      return;
    }
    setEditing(null);
    setText(r.text);
    setPaste("");
    setPasteNote({ ok: true, text: `${r.count}匹を読み込みました: ${r.label}` });
  };
  /** load a team (any paste) shown in the Japanese paste style */
  const load = async (t: string) => {
    setText(t);
    const r = await pool.ask({ type: "japanese", regulationId, text: t });
    if (r.type === "japanese") setText((cur) => (cur === t ? r.text : cur));
  };
  const opponents = useMemo(
    () => (group?.teams ?? []).filter((t) => picked.has(t.id)),
    [group, picked],
  );
  const oppPayload = useMemo(
    () => (group?.teams ?? []).map((t) => `${t.label}\u0000${t.text}`),
    [group],
  );

  // members and swap candidates follow the team text and the opponent folder
  useEffect(() => {
    let cancelled = false;
    void pool.ask({ type: "inspect", regulationId, text, opponents: oppPayload }).then((r) => {
      if (cancelled) return;
      if (r.type === "inspect") {
        setMembers(r.members);
        setSets(r.sets);
        setCands(r.candidates);
        setIssues(r.issues);
      } else if (r.type === "error") setIssues([r.message]);
    });
    return () => {
      cancelled = true;
    };
  }, [text, oppPayload, regulationId]);

  useEffect(() => {
    // my-teams in Japanese: the shown text and the list labels (member names)
    const original = text;
    void pool.ask({ type: "japanese", regulationId, text: original }).then((r) => {
      // only if nothing else was loaded or edited meanwhile
      if (r.type === "japanese") setText((cur) => (cur === original ? r.text : cur));
    });
    void Promise.all(
      MY_TEAMS.map((t) => pool.ask({ type: "japanese", regulationId, text: t.text })),
    ).then((rs) =>
      setMyLabels(
        Object.fromEntries(
          rs.map((r, i) => [MY_TEAMS[i]!.id, r.type === "japanese" ? r.label : MY_TEAMS[i]!.id]),
        ),
      ),
    );
    void pool.ask({ type: "builder", regulationId }).then((r) => {
      if (r.type === "builder") setLists(r.lists);
    });
  }, [regulationId]);

  /** write the edited members back as team text */
  const commit = async (next: EditSet[]) => {
    const r = await pool.ask({ type: "format", sets: next });
    if (r.type === "format") setText(next.length ? r.text : "");
    setEditing(null);
  };
  const saveTeam = () => {
    const name =
      saveName.trim() ||
      members
        .map((m) => m.name)
        .slice(0, 3)
        .join("・") ||
      "パーティ";
    const next = [
      ...saved.filter((t) => t.name !== name),
      { id: `t${Date.now()}`, name, text, regulationId, savedAt: new Date().toISOString() },
    ];
    setSaved(next);
    saveAll(next);
    setSaveName("");
    setNote(`「${name}」を保存しました（診断画面の保存一覧と共通）`);
  };

  const swap = async (out: string, key: string) => {
    if (!key) return;
    setNote("");
    const r = await pool.ask({
      type: "swap",
      regulationId,
      text,
      out,
      candidate: key,
      opponents: oppPayload,
    });
    if (r.type === "swap") setText(r.text);
    else if (r.type === "error") setNote(r.message);
  };

  const run = async () => {
    if (!opponents.length || running) return;
    const prev = runs[0];
    setLive(opponents.map(() => null));
    setRunning({ done: 0, total: opponents.length });
    const results: (OppResult | null)[] = opponents.map(() => null);
    let done = 0;
    let failed = "";
    await pool.runAll(
      opponents.map((o) => ({
        type: "matchup" as const,
        regulationId,
        mine: text,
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
    if (failed) {
      setNote(failed);
      return;
    }
    const ok = results.filter((x): x is OppResult => !!x);
    const names = members.map((m) => m.name);
    const out = prev ? prev.members.filter((n) => !names.includes(n)) : [];
    const inn = prev ? names.filter((n) => !prev.members.includes(n)) : [];
    const runRec: Run = {
      id: `r${Date.now()}`,
      at: new Date().toISOString(),
      change: !prev
        ? "最初"
        : out.length || inn.length
          ? `${out.join("・")} → ${inn.join("・")}`
          : "同じ6匹",
      text,
      members: names,
      level,
      group: group?.title ?? "",
      results: ok,
      avg: ok.reduce((a, x) => a + x.value, 0) / Math.max(1, ok.length),
    };
    const next = [runRec, ...runs];
    setRuns(next);
    saveHistory(next);
  };

  const shown = live.some((x) => x) ? live : (runs[0]?.results ?? []);
  /** the previous run measured the same way (same precision and opponents), for differences */
  const prevOf = (i: number): Run | undefined => {
    const r = runs[i];
    if (!r) return undefined;
    const ids = (x: Run) =>
      x.results
        .map((y) => y.id)
        .sort()
        .join();
    return runs
      .slice(i + 1)
      .find((x) => x.level === r.level && x.group === r.group && ids(x) === ids(r));
  };
  const prevFor = (id: string) => prevOf(0)?.results.find((x) => x.id === id);
  const team = new Set(members.map((m) => m.species));
  // bring rate of each member in the latest run of exactly this team (averaged over opponents)
  const latest = runs[0] && runs[0].text === text && !running ? runs[0] : undefined;
  const use = (sp: string) => {
    const xs = (latest?.results ?? []).map((r) => r.usage?.[sp]).filter((x) => x !== undefined);
    return xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : undefined;
  };
  const lowest = Math.min(...members.map((m) => use(m.species) ?? Infinity));

  return (
    <>
      <section className="card" aria-labelledby="sim-team-h">
        <h2 id="sim-team-h">自分のパーティ</h2>
        <div className="row">
          <label>
            読み込む
            <select
              aria-label="パーティを読み込む"
              value=""
              onChange={(e) => {
                const v = e.target.value;
                setEditing(null);
                const t = MY_TEAMS.find((x) => x.id === v);
                const s = saved.find((x) => x.id === v);
                if (t) void load(t.text);
                else if (s) void load(s.text);
                else if (v === "__diag") void load(initialText);
                else if (v === "__new") {
                  setText("");
                  setEditing(0);
                }
              }}
            >
              <option value="">選ぶ…</option>
              <option value="__new">新しく作る（空から）</option>
              <option value="__diag">診断画面の入力</option>
              {saved.length > 0 && (
                <optgroup label="保存したパーティ">
                  {saved.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="リポジトリのパーティ（my-teams）">
                {MY_TEAMS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {myLabels[t.id] ? `${myLabels[t.id]}（${t.id}）` : t.id}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
        </div>
        <details className="pastebox">
          <summary>ショーダウンから貼り付け</summary>
          <p className="sub">
            Pokémon Showdown
            のチームビルダーの「Export」で出したテキストを、そのまま貼り付けて読み込めます（日本語のポケペーストも可。Level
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
              setPasteNote(null);
            }}
          />
          <button className="primary" disabled={!paste.trim()} onClick={() => void importPaste()}>
            読み込む
          </button>
          {pasteNote && (
            <p className={pasteNote.ok ? "plus" : "warn"} role="status">
              {pasteNote.text}
            </p>
          )}
        </details>
        <ul className="swaplist">
          {members.map((m) => (
            <li key={m.species}>
              <div className="who">
                <b>{m.name}</b> <span className="sub">@ {m.item}</span>
                {use(m.species) !== undefined && (
                  <div className={`use ${use(m.species) === lowest ? "low" : ""}`}>
                    選出 {pct(use(m.species)!)}
                    {use(m.species) === lowest ? "（一番出番が少ない）" : ""}
                  </div>
                )}
              </div>
              <button
                className="small"
                aria-label={`${m.name} を編集`}
                onClick={() => setEditing(members.indexOf(m))}
              >
                編集
              </button>
              <select
                aria-label={`${m.name} を入れ替える`}
                value=""
                onChange={(e) => void swap(m.species, e.target.value)}
              >
                <option value="">入れ替え…</option>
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
            </li>
          ))}
        </ul>
        {editing !== null && lists && (
          <MemberEditor
            key={`${editing}:${sets[editing]?.species ?? "new"}`}
            ask={pool.ask}
            lists={lists}
            regulationId={regulationId}
            initial={sets[editing] ?? null}
            usedItems={sets
              .filter((_, i) => i !== editing)
              .map((s) => s.item)
              .filter((x): x is string => !!x)}
            teamSpecies={sets.filter((_, i) => i !== editing).map((s) => s.species)}
            onCancel={() => setEditing(null)}
            onSave={(s) => {
              const next = [...sets];
              next[editing] = s;
              void commit(next);
            }}
            {...(editing < sets.length
              ? { onRemove: () => void commit(sets.filter((_, i) => i !== editing)) }
              : {})}
          />
        )}
        {editing === null && sets.length < 6 && (
          <button className="primary" onClick={() => setEditing(sets.length)}>
            ＋ ポケモンを追加（{sets.length}/6）
          </button>
        )}
        {sets.length > 0 && (
          <div className="saverow">
            <input
              id="save-name"
              aria-label="保存する名前"
              placeholder="名前（例: 晴れパ案1）"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
            />
            <button onClick={saveTeam}>このパーティを保存</button>
          </div>
        )}
        {issues.length > 0 && <p className="warn">{issues.join(" ／ ")}</p>}
        {note && (
          <p className="warn" role="alert">
            {note}
          </p>
        )}
        <details>
          <summary>テキストで編集</summary>
          <textarea
            aria-label="パーティのテキスト"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={12}
          />
        </details>
      </section>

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
        <p className="sub">
          各メンバーの「選出」は、相手も最善の選出をするときに、そのポケモンを選出に入れる割合（全相手の平均）。低いポケモンほど入れ替えの候補です。
          両者とも同じAIで動く対戦を、選出の読み合いまで含めて多数回シミュレーションした推定（同じパーティなら毎回同じ数字）。
          この端末の中で計算します。
        </p>
      </section>

      {shown.length > 0 && (
        <section className="card" aria-labelledby="sim-res-h" aria-live="polite">
          <h2 id="sim-res-h">
            結果
            {!running && runs[0] && (
              <span className="avg">
                平均 {pct(runs[0].avg)}
                {prevOf(0) && (
                  <small className={runs[0].avg >= prevOf(0)!.avg ? "plus" : "minus"}>
                    （前回比 {signed(runs[0].avg - prevOf(0)!.avg)}）
                  </small>
                )}
              </span>
            )}
          </h2>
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

      {runs.length > 0 && (
        <section className="card" aria-labelledby="sim-hist-h">
          <h2 id="sim-hist-h">試した履歴</h2>
          <ul className="history">
            {runs.map((r, i) => (
              <li key={r.id}>
                <div>
                  <b>{pct(r.avg)}</b>
                  {prevOf(i) && (
                    <small className={r.avg >= prevOf(i)!.avg ? "plus" : "minus"}>
                      {" "}
                      {signed(r.avg - prevOf(i)!.avg)}
                    </small>
                  )}{" "}
                  {r.change}
                  <span className="sub">
                    （{LEVELS.find((l) => l.id === r.level)?.label}・{r.results.length}構築）
                  </span>
                </div>
                <div className="sub">{r.members.join("・")}</div>
                <button onClick={() => setText(r.text)}>このパーティに戻す</button>
              </li>
            ))}
          </ul>
          <button
            onClick={() => {
              setRuns([]);
              saveHistory([]);
            }}
          >
            履歴を消す
          </button>
        </section>
      )}
    </>
  );
}
