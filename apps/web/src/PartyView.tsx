import { useEffect, useMemo, useState } from "react";
import { BattleTab } from "./BattleTab";
import { DiagnosisView, headline, useDiagnosis } from "./DiagnosisView";
import { bringRates, type Run } from "./history";
import { MembersTab } from "./MembersTab";
import type { Pool } from "./pool";
import type { MemberView } from "./protocol";
import { OPPONENT_GROUPS } from "./sim-data";
import type { BuilderLists, CandidateInfo, EditSet, MemberInfo } from "./sim-protocol";
import type { Party } from "./storage";

export type PartyTab = "members" | "diagnose" | "battle";

/** Tournament sets offered as swaps: every bundled opponent team. */
const CANDIDATE_TEAMS = OPPONENT_GROUPS.flatMap((g) => g.teams).map(
  (t) => `${t.label}\u0000${t.text}`,
);

/** One party: its members, its diagnosis and its battles, on three tabs. */
export function PartyView({
  pool,
  lists,
  party,
  runs,
  initialTab,
  startEditing,
  onChange,
  onBack,
  onDuplicate,
  onDelete,
  onRun,
  onClearHistory,
}: {
  pool: Pool;
  lists: BuilderLists | null;
  party: Party;
  /** this party's runs, newest first */
  runs: Run[];
  initialTab: PartyTab;
  /** open the builder for a first member (a new empty party) */
  startEditing: boolean;
  onChange: (
    patch: Partial<Pick<Party, "name" | "text" | "label" | "regulationId">>,
    quiet?: boolean,
  ) => void;
  onBack: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onRun: (r: Run) => void;
  onClearHistory: () => void;
}) {
  const [tab, setTab] = useState<PartyTab>(initialTab);
  const [editing, setEditing] = useState<number | null>(startEditing ? 0 : null);
  const [members, setMembers] = useState<MemberInfo[]>([]);
  const [sets, setSets] = useState<EditSet[]>([]);
  const [cands, setCands] = useState<CandidateInfo[]>([]);
  const [issues, setIssues] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [menu, setMenu] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const { text, regulationId } = party;
  const diag = useDiagnosis(text, regulationId);

  // shown in Japanese from the first open (a pasted English team is converted once)
  useEffect(() => {
    if (!text.trim()) return;
    const original = text;
    void pool.ask({ type: "japanese", regulationId, text: original }).then((r) => {
      if (r.type === "japanese" && r.count > 0 && !r.errors.length && r.text !== original)
        onChange({ text: r.text }, true);
    });
  }, [party.id]);

  // members, editable sets and swap candidates follow the text
  useEffect(() => {
    let off = false;
    void pool.ask({ type: "inspect", regulationId, text, opponents: CANDIDATE_TEAMS }).then((r) => {
      if (off) return;
      if (r.type === "inspect") {
        setMembers(r.members);
        setSets(r.sets);
        setCands(r.candidates);
        setIssues(r.issues);
        const label = r.members.map((m) => m.name).join("・");
        if (label !== party.label) onChange({ label }, true);
      } else if (r.type === "error") setIssues([r.message]);
    });
    return () => {
      off = true;
    };
  }, [text, regulationId]);

  const views = useMemo(
    () => new Map<string, MemberView>((diag.result?.members ?? []).map((m) => [m.species, m])),
    [diag.result],
  );
  const latest = runs[0] && runs[0].text === text ? runs[0] : undefined;
  const rates = bringRates(latest);

  const commit = async (next: EditSet[]) => {
    const r = await pool.ask({ type: "format", sets: next });
    if (r.type === "format") onChange({ text: next.length ? r.text : "" });
    setEditing(null);
  };
  const swap = async (out: string, key: string) => {
    setNote("");
    const r = await pool.ask({
      type: "swap",
      regulationId,
      text,
      out,
      candidate: key,
      opponents: CANDIDATE_TEAMS,
    });
    if (r.type === "swap") onChange({ text: r.text });
    else if (r.type === "error") setNote(r.message);
  };
  const copyShowdown = async () => {
    const r = await pool.ask({ type: "japanese", regulationId, text, lang: "en" });
    if (r.type !== "japanese") return;
    setCopied(r.text);
    try {
      await navigator.clipboard.writeText(r.text);
      setNote(
        "ショーダウン用のテキスト（英語）をコピーしました。チームビルダーの Import に貼り付けられます。",
      );
    } catch {
      setNote("下の欄を長押しして全選択・コピーしてください。");
    }
  };
  const worth = headline(diag);

  return (
    <>
      <div className="partybar">
        <button className="back" onClick={onBack} aria-label="パーティ一覧に戻る">
          ← 一覧
        </button>
        <input
          className="pname"
          aria-label="パーティの名前"
          value={party.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <button
          className="small"
          aria-expanded={menu}
          aria-label="パーティのメニュー"
          onClick={() => {
            setMenu(!menu);
            setConfirmDelete(false);
          }}
        >
          …
        </button>
      </div>
      {menu && (
        <div className="card partymenu" role="group" aria-label="パーティのメニュー">
          <button onClick={() => void copyShowdown()}>ショーダウン用にコピー</button>
          <button onClick={onDuplicate}>複製して改造案を作る</button>
          {confirmDelete ? (
            <>
              <button className="danger" onClick={onDelete}>
                本当に削除する
              </button>
              <button onClick={() => setConfirmDelete(false)}>やめる</button>
            </>
          ) : (
            <button className="danger" onClick={() => setConfirmDelete(true)}>
              このパーティを削除
            </button>
          )}
          <label>
            レギュレーション
            <select
              aria-label="レギュレーション"
              value={regulationId}
              onChange={(e) => onChange({ regulationId: e.target.value })}
            >
              {(diag.result?.regulations ?? [{ id: regulationId, name: regulationId }]).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {note && (
        <p className="card note" role="status">
          {note}
        </p>
      )}
      {copied && (
        <textarea
          aria-label="ショーダウン用のテキスト"
          readOnly
          rows={8}
          value={copied}
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
      <nav className="tabs" role="tablist" aria-label="パーティの画面">
        <button role="tab" aria-selected={tab === "members"} onClick={() => setTab("members")}>
          メンバー
        </button>
        <button role="tab" aria-selected={tab === "diagnose"} onClick={() => setTab("diagnose")}>
          診断{worth > 0 ? <span className="badge">{worth}</span> : null}
        </button>
        <button role="tab" aria-selected={tab === "battle"} onClick={() => setTab("battle")}>
          対戦シミュ
        </button>
      </nav>
      {/* every tab stays mounted: a running simulation or an open editor survives a tab change */}
      <div hidden={tab !== "members"}>
        <MembersTab
          pool={pool}
          lists={lists}
          regulationId={regulationId}
          text={text}
          members={members}
          sets={sets}
          cands={cands}
          views={views}
          rates={rates}
          issues={issues}
          editing={editing}
          setEditing={setEditing}
          onSets={(next) => void commit(next)}
          onSwap={(out, key) => void swap(out, key)}
          onText={(t) => onChange({ text: t })}
        />
      </div>
      <div hidden={tab !== "diagnose"}>
        <DiagnosisView d={diag} />
      </div>
      <div hidden={tab !== "battle"}>
        <BattleTab
          pool={pool}
          partyId={party.id}
          text={text}
          regulationId={regulationId}
          members={members}
          runs={runs}
          onRun={onRun}
          onRestore={(t) => onChange({ text: t })}
          onClearHistory={onClearHistory}
          onSwapMember={(sp) => {
            const i = sets.findIndex((s) => s.species === sp);
            setTab("members");
            if (i >= 0) setEditing(i);
          }}
        />
      </div>
    </>
  );
}
