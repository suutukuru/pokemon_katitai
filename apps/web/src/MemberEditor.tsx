import { useEffect, useState } from "react";
import type {
  BuilderLists,
  EditSet,
  SimRequestBody,
  SimResponse,
  SpeciesOptions,
} from "./sim-protocol";

type Ask = (req: SimRequestBody) => Promise<SimResponse>;

const SP_LABEL: Record<string, string> = {
  hp: "H",
  atk: "A",
  def: "B",
  spa: "C",
  spd: "D",
  spe: "S",
};

/**
 * Edit one member without typing a paste: pick the Pokémon by name (its most common set is
 * filled in), then item, ability, nature, moves and stat points from lists of what is legal.
 */
export function MemberEditor({
  ask,
  lists,
  regulationId,
  initial,
  usedItems,
  teamSpecies,
  onSave,
  onCancel,
  onRemove,
}: {
  ask: Ask;
  lists: BuilderLists;
  regulationId: string;
  initial: EditSet | null;
  /** items held by the other members (item clause) */
  usedItems: string[];
  /** species of the other members (species clause) */
  teamSpecies: string[];
  onSave: (s: EditSet) => void;
  onCancel: () => void;
  onRemove?: () => void;
}) {
  const [set, setSet] = useState<EditSet | null>(initial);
  const [opts, setOpts] = useState<SpeciesOptions | null>(null);
  const [query, setQuery] = useState("");
  const [stats, setStats] = useState<Record<string, number> | null>(null);

  const loadSpecies = async (species: string, fill: boolean) => {
    const r = await ask({ type: "species", regulationId, species, usedItems });
    if (r.type !== "species") return;
    setOpts(r.options);
    if (fill) setSet(r.options.common);
  };
  useEffect(() => {
    if (initial) void loadSpecies(initial.species, false);
  }, []);
  useEffect(() => {
    if (!set) return;
    let off = false;
    void ask({ type: "stats", regulationId, set }).then((r) => {
      if (!off && r.type === "stats") setStats(r.stats);
    });
    return () => {
      off = true;
    };
  }, [set, ask, regulationId]);

  const q = query.trim().toLowerCase();
  const matches = q
    ? lists.species
        .filter((s) => !teamSpecies.includes(s.id))
        .filter(
          (s) =>
            s.name.includes(query.trim()) || s.en.toLowerCase().includes(q) || s.id.includes(q),
        )
        .slice(0, 12)
    : [];
  const total = set ? Object.values(set.sp).reduce((a, x) => a + x, 0) : 0;
  const left = lists.sp.total - total;
  const name = (xs: { id: string; name: string }[], id?: string) =>
    xs.find((x) => x.id === id)?.name ?? id ?? "";
  const nat = lists.natures.find((n) => n.id === set?.nature);
  const statName = (id?: string) => lists.stats.find((s) => s.id === id)?.name ?? "";
  const itemTaken = !!set?.item && usedItems.includes(set.item);

  return (
    <div className="editor" role="group" aria-label="ポケモンを編集">
      <label>
        ポケモン（名前で検索）
        <input
          id="ed-species"
          value={query}
          placeholder={set ? name(lists.species, set.species) : "例: ガオガエン"}
          onChange={(e) => setQuery(e.target.value)}
          autoComplete="off"
        />
      </label>
      {matches.length > 0 && (
        <ul className="picks" role="listbox" aria-label="候補">
          {matches.map((s) => (
            <li key={s.id}>
              <button
                role="option"
                aria-selected={false}
                onClick={() => {
                  setQuery("");
                  void loadSpecies(s.id, true);
                }}
              >
                {s.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {set && opts && (
        <>
          <p className="sub">
            {name(lists.species, set.species)}
            {opts.commonSource ? "：よく使われる型で埋めました（変更できます）" : ""}
          </p>
          <div className="edgrid">
            <label>
              持ち物
              <select
                id="ed-item"
                value={set.item ?? ""}
                onChange={(e) => {
                  const { item: _drop, ...rest } = set;
                  setSet(e.target.value ? { ...rest, item: e.target.value } : rest);
                }}
              >
                <option value="">なし</option>
                {opts.items.map((i) => (
                  <option key={i.id} value={i.id} disabled={usedItems.includes(i.id)}>
                    {i.name}
                    {i.share >= 0.05 ? `（${Math.round(i.share * 100)}%）` : ""}
                    {usedItems.includes(i.id) ? "（ほかのポケモンが持っている）" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              特性
              <select
                id="ed-ability"
                value={set.ability}
                onChange={(e) => setSet({ ...set, ability: e.target.value })}
              >
                {opts.abilities.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              性格
              <select
                id="ed-nature"
                value={set.nature}
                onChange={(e) => setSet({ ...set, nature: e.target.value })}
              >
                {lists.natures.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                    {n.plus ? `（${statName(n.plus)}↑ ${statName(n.minus)}↓）` : "（補正なし）"}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {itemTaken && (
            <p className="warn">この持ち物はほかのポケモンが持っています（同じ持ち物は1つまで）</p>
          )}
          <fieldset className="edmoves">
            <legend>技（よく使われる順）</legend>
            {[0, 1, 2, 3].map((k) => (
              <select
                key={k}
                id={`ed-move-${k}`}
                aria-label={`技${k + 1}`}
                value={set.moves[k] ?? ""}
                onChange={(e) => {
                  const moves = [...set.moves];
                  moves[k] = e.target.value;
                  setSet({ ...set, moves });
                }}
              >
                <option value="">—</option>
                {opts.moves.map((m) => (
                  <option
                    key={m.id}
                    value={m.id}
                    disabled={set.moves.includes(m.id) && set.moves[k] !== m.id}
                  >
                    {m.name}
                    {m.share >= 0.05 ? `（${Math.round(m.share * 100)}%）` : ""}
                  </option>
                ))}
              </select>
            ))}
          </fieldset>
          <fieldset className="edsp">
            <legend>
              SP（能力ポイント） 残り <b className={left < 0 ? "warn" : ""}>{left}</b> /{" "}
              {lists.sp.total}
            </legend>
            {lists.stats.map((s) => (
              <label key={s.id} className="sprow">
                <span>
                  {s.name}
                  {nat?.plus === s.id ? " ↑" : nat?.minus === s.id ? " ↓" : ""}
                </span>
                <input
                  id={`ed-sp-${s.id}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={lists.sp.perStat}
                  value={set.sp[s.id] ?? 0}
                  onChange={(e) => {
                    const v = Math.max(
                      0,
                      Math.min(lists.sp.perStat, Math.floor(Number(e.target.value) || 0)),
                    );
                    setSet({ ...set, sp: { ...set.sp, [s.id]: v } });
                  }}
                />
                <button
                  className="small"
                  aria-label={`${s.name}を最大に`}
                  onClick={() =>
                    setSet({
                      ...set,
                      sp: {
                        ...set.sp,
                        [s.id]: Math.min(lists.sp.perStat, (set.sp[s.id] ?? 0) + Math.max(0, left)),
                      },
                    })
                  }
                >
                  最大
                </button>
                <span className="stat">{stats?.[s.id] ?? ""}</span>
              </label>
            ))}
          </fieldset>
          <p className="sub">
            右の数字は実数値（Lv50）。{SP_LABEL.hp}〜{SP_LABEL.spe} は1つにつき最大
            {lists.sp.perStat}、合計{lists.sp.total}まで。
          </p>
        </>
      )}
      <div className="edbtns">
        <button
          className="primary"
          disabled={!set || left < 0 || !set.moves.some(Boolean) || itemTaken}
          onClick={() => set && onSave({ ...set, moves: set.moves.filter(Boolean) })}
        >
          決定
        </button>
        <button onClick={onCancel}>やめる</button>
        {onRemove && (
          <button className="danger" onClick={onRemove}>
            パーティから外す
          </button>
        )}
      </div>
    </div>
  );
}
