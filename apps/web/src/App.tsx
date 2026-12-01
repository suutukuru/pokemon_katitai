import { useEffect, useState } from "react";
import { loadRuns, saveRuns, type Run } from "./history";
import { PartyList } from "./PartyList";
import { PartyView, type PartyTab } from "./PartyView";
import { usePool } from "./pool";
import { MY_TEAMS } from "./sim-data";
import type { BuilderLists } from "./sim-protocol";
import { loadParties, newParty, saveParties, takeFirstVisit, type Party } from "./storage";

/** The open party lives in the URL hash (#/p/<id>), so the phone's back gesture returns to the list. */
const hashId = () => /^#\/p\/(.+)$/.exec(location.hash)?.[1] ?? null;

function initialParties(): Party[] {
  const ps = loadParties();
  // first visit: start with the repository's teams (the search result first)
  if (takeFirstVisit() && ps.length === 0)
    // newest first in the list: the search result last here (it gets the latest time)
    return [...MY_TEAMS]
      .sort((a, b) => Number(a.id === "search-laic") - Number(b.id === "search-laic"))
      .map((t, i) => {
        const p = newParty(t.id, t.text);
        const at = new Date(Date.now() - (MY_TEAMS.length - i) * 1000).toISOString();
        return { ...p, id: `${p.id}${i}`, createdAt: at, updatedAt: at };
      });
  return ps;
}

export function App() {
  const pool = usePool();
  const [parties, setParties] = useState<Party[]>(initialParties);
  const [runs, setRuns] = useState<Run[]>(loadRuns);
  const [openId, setOpenId] = useState<string | null>(hashId);
  const [lists, setLists] = useState<BuilderLists | null>(null);
  /** how the next opened party starts (a new empty party opens the builder) */
  const [start, setStart] = useState<{ tab: PartyTab; edit: boolean }>({
    tab: "members",
    edit: false,
  });

  useEffect(() => saveParties(parties), [parties]);
  useEffect(() => saveRuns(runs), [runs]);
  useEffect(() => {
    const on = () => setOpenId(hashId());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  useEffect(() => {
    void pool.ask({ type: "builder", regulationId: "M-C" }).then((r) => {
      if (r.type === "builder") setLists(r.lists);
    });
  }, [pool]);

  const open = (id: string | null, how: { tab?: PartyTab; edit?: boolean } = {}) => {
    setStart({ tab: how.tab ?? "members", edit: how.edit ?? false });
    setOpenId(id);
    const h = id ? `#/p/${id}` : "#/";
    if (location.hash !== h) location.hash = h;
    window.scrollTo(0, 0);
  };
  /** `quiet`: housekeeping (member label, Japanese conversion) that is not an edit */
  const update = (id: string, patch: Partial<Party>, quiet = false) =>
    setParties((ps) =>
      ps.map((p) =>
        p.id === id
          ? { ...p, ...patch, ...(quiet ? {} : { updatedAt: new Date().toISOString() }) }
          : p,
      ),
    );
  // member names for parties never opened yet (the list shows them)
  const unlabeled = parties
    .filter((p) => !p.label && p.text.trim())
    .map((p) => p.id)
    .join();
  useEffect(() => {
    for (const p of parties.filter((x) => !x.label && x.text.trim()))
      void pool.ask({ type: "japanese", regulationId: p.regulationId, text: p.text }).then((r) => {
        if (r.type === "japanese" && r.label) update(p.id, { label: r.label }, true);
      });
  }, [unlabeled, pool]);

  const duplicate = (id: string, then: "open" | "stay") => {
    const src = parties.find((p) => p.id === id);
    if (!src) return;
    const copy = {
      ...newParty(`${src.name} のコピー`, src.text, src.regulationId),
      ...(src.label ? { label: src.label } : {}),
    };
    setParties((ps) => [...ps, copy]);
    if (then === "open") open(copy.id);
  };
  const party = parties.find((p) => p.id === openId);

  return (
    <div className="app">
      <header>
        <h1>Champions Analyzer（仮）</h1>
        {!party && (
          <p className="sub">
            ダブルバトルのパーティを作って、診断と対戦シミュレーション（仮想敵への期待勝率）で改良するツール。判定はすべて計算で出し、根拠を表示します。
          </p>
        )}
      </header>
      {party ? (
        <PartyView
          key={party.id}
          pool={pool}
          lists={lists}
          party={party}
          runs={runs.filter((r) => r.partyId === party.id)}
          initialTab={start.tab}
          startEditing={start.edit}
          onChange={(patch, quiet) => update(party.id, patch, quiet)}
          onBack={() => open(null)}
          onDuplicate={() => duplicate(party.id, "open")}
          onDelete={() => {
            setParties((ps) => ps.filter((p) => p.id !== party.id));
            setRuns((rs) => rs.filter((r) => r.partyId !== party.id));
            open(null);
          }}
          onRun={(r) => setRuns((rs) => [r, ...rs])}
          onClearHistory={() => setRuns((rs) => rs.filter((r) => r.partyId !== party.id))}
        />
      ) : (
        <PartyList
          pool={pool}
          parties={parties}
          bestOf={(id) => runs.find((r) => r.partyId === id)?.avg}
          onOpen={(id) => open(id)}
          onCreate={(name, text) => {
            const p = newParty(name, text);
            setParties((ps) => [...ps, p]);
            open(p.id, { edit: !text.trim() });
          }}
          onDuplicate={(id) => duplicate(id, "stay")}
          onImport={(ps) => setParties((cur) => [...cur, ...ps])}
        />
      )}
      <footer className="muted">
        非公式のファン作成ツールです。ゲーム内の画像・ロゴは使用していません。データの出典は
        docs/DATA_SOURCES.md を参照。
      </footer>
    </div>
  );
}
