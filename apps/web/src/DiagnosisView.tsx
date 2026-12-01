import { useEffect, useMemo, useRef, useState } from "react";
import type { DiagnoseRequest, DiagnoseResponse, ErrorResponse } from "./protocol";

const SEVERITY_ICON: Record<string, string> = { critical: "⛔", major: "▲", minor: "●", info: "ℹ" };
const ISSUE_LABEL = { error: "エラー", warning: "要確認", info: "情報" } as const;

export interface Diagnosis {
  result: DiagnoseResponse | null;
  error: string | null;
  busy: boolean;
}

/** Diagnose `text` automatically (shortly after it stops changing) in a worker. */
export function useDiagnosis(text: string, regulationId: string): Diagnosis {
  const worker = useMemo(
    () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    [],
  );
  const seq = useRef(0);
  const [state, setState] = useState<Diagnosis>({ result: null, error: null, busy: false });
  useEffect(() => {
    worker.onmessage = (ev: MessageEvent<DiagnoseResponse | ErrorResponse>) => {
      if (ev.data.id !== seq.current) return;
      const d = ev.data;
      setState((s) =>
        d.type === "error"
          ? { ...s, busy: false, error: d.message }
          : { result: d, error: null, busy: false },
      );
    };
    return () => worker.terminate();
  }, [worker]);
  useEffect(() => {
    if (!text.trim()) {
      seq.current += 1;
      setState({ result: null, error: null, busy: false });
      return;
    }
    setState((s) => ({ ...s, busy: true }));
    const t = setTimeout(() => {
      seq.current += 1;
      const req: DiagnoseRequest = { type: "diagnose", id: seq.current, text, regulationId };
      worker.postMessage(req);
    }, 300);
    return () => clearTimeout(t);
  }, [text, regulationId, worker]);
  return state;
}

/** Number of findings worth a look (critical + major), for the tab label. */
export function headline(d: Diagnosis): number {
  return (d.result?.explained ?? []).filter(
    (f) => f.severity === "critical" || f.severity === "major",
  ).length;
}

export function DiagnosisView({ d }: { d: Diagnosis }) {
  const [category, setCategory] = useState("all");
  const { result, error, busy } = d;
  const categories = [...new Set(result?.explained.map((f) => f.category) ?? [])];
  const findings = (result?.explained ?? []).filter(
    (f) => category === "all" || f.category === category,
  );
  if (error)
    return (
      <p role="alert" className="card error">
        エラー: {error}
      </p>
    );
  if (!result)
    return <p className="card muted">{busy ? "診断中…" : "ポケモンを入れると診断します。"}</p>;
  return (
    <>
      {result.issues.length > 0 && (
        <section aria-labelledby="issues-h" className="card">
          <h2 id="issues-h">読み取りの確認（{result.issues.length}件）</h2>
          <ul className="issues">
            {result.issues.map((i, k) => (
              <li key={k} className={`issue ${i.severity}`}>
                <strong>[{ISSUE_LABEL[i.severity]}]</strong>{" "}
                {i.line !== undefined ? `${i.line}行目: ` : ""}
                {i.message}
                {i.candidates && i.candidates.length > 0 && (
                  <span className="muted">
                    （候補: {i.candidates.map((c) => c.label).join(" / ")}）
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {result.report && (
        <section aria-labelledby="findings-h" className="card">
          <h2 id="findings-h">
            診断結果 <span className="score">スコア {result.report.score}</span>
            {busy && <small className="muted"> 更新中…</small>}
          </h2>
          <p className="sub">
            パーティを変えると自動でやり直します。判定はすべて計算で出し、根拠を開いて確認できます。
          </p>
          <div className="chips" role="group" aria-label="カテゴリで絞り込み">
            {["all", ...categories].map((c) => (
              <button
                key={c}
                className={`chip ${category === c ? "on" : ""}`}
                aria-pressed={category === c}
                onClick={() => setCategory(c)}
              >
                {c === "all" ? "すべて" : c}
              </button>
            ))}
          </div>
          {findings.length === 0 && <p className="muted">指摘はありません。</p>}
          <ol className="findings">
            {findings.map((f, k) => (
              <li
                key={k}
                className={`finding sev-${f.severity} basis-${f.basis}`}
                data-testid="finding"
                data-severity={f.severity}
              >
                <div className="finding-head">
                  <span className={`sev sevbadge-${f.severity}`}>
                    <span aria-hidden="true">{SEVERITY_ICON[f.severity]}</span> {f.severityLabel}
                  </span>
                  <span className="tag">{f.category}</span>
                  <span className={`basis ${f.basis}`}>
                    {f.basis === "computed" ? "✓ 計算結果" : "〜 推測を含む"}
                  </span>
                </div>
                <h3>{f.title}</h3>
                <p>{f.body}</p>
                {f.suggestions.map((s, j) => (
                  <p key={j} className="suggestion">
                    💡 <strong>{s.title}</strong>：{s.body}
                  </p>
                ))}
                <details>
                  <summary>根拠（{f.evidence.length}）</summary>
                  {f.evidence.map((e, j) => (
                    <div key={j} className={`evidence ev-${e.kind}`}>
                      <div className="ev-label">
                        [{e.kind === "calc" ? "計算" : e.kind === "data" ? "データ" : "推測"}]{" "}
                        {e.label}
                      </div>
                      <ul>
                        {e.lines.map((l, i) => (
                          <li key={i}>{l}</li>
                        ))}
                      </ul>
                      {e.source && <div className="muted">出典: {e.source}</div>}
                    </div>
                  ))}
                </details>
              </li>
            ))}
          </ol>
          <p className="meta muted">
            レギュレーション {result.report.meta.regulationId}（
            {result.report.meta.regulationChain.join(" → ")}）/ データ{" "}
            {result.report.meta.dataVersion} / {result.report.meta.contentHash} / エンジン{" "}
            {result.report.meta.engineVersion}
            {result.report.meta.usageSnapshot
              ? ` / 使用率 ${result.report.meta.usageSnapshot}`
              : " / 使用率データなし"}{" "}
            / {result.ms}ms
          </p>
        </section>
      )}
    </>
  );
}
