# ADR-0016: 対戦シミュレーションをブラウザで動かす（Web「期待勝率」画面）

- 状態: 採用
- 日付: 2026-11-30

## 背景

ユーザーが自分でメンバーを入れ替えて、仮想敵への期待勝率をすぐ確かめたい（スマホで、Claude を介さずに）。ADR-0009 では Web 対応を後回しにしていた。

## 決定

- pokemon-showdown 0.11.11（Node と同じ版）を esbuild でブラウザ向けに束ねる（`apps/web/scripts/bundle-showdown.mjs`、`predev`/`prebuild` で `src/vendor/showdown.js` を生成。コミットしない）。
  - Showdown は実行時に計算したパスでデータを `require` する。束ねるときに、基本データ・形式一覧・`champions` mod のデータを静的に取り込んだ表を作り、その読み込みを表引きに置き換える。mod 一覧は全 mod の名前だけ（形式の検証用。データは読まない）。
  - 対戦に使わないもの（覚える技の表、技・特性の説明文、サーバー用のプロセス管理・SQL・通信・メール）は空のモジュールにする。束ねた結果は約3.6MB。
- Vite で `pokemon-showdown` をこの束に差し替え、`@ca/sim` をそのまま Web Worker（`src/sim-worker.ts`）で動かす。相手1構築につき1件の選出の読み合い（`analyzeMatchup`）を、最大4つの Worker で並列に計算する。
- 画面（`src/SimPanel.tsx`）: 自分のパーティ（`my-teams/` か診断画面の入力）、メンバーごとの入れ替え候補（相手の構築の型＋使用率上位の型。同じ種族・持ち物は不可）、仮想敵（`opponents/` のフォルダ、README の順位・選手名）、精度（速い＝team:search の絞り込みと同じ予算、普通＝0.1倍、詳しい＝0.25倍）、相手ごとの期待勝率・推奨選出・各メンバーの選出率、試した履歴（端末の localStorage）。シードは固定（同じパーティなら同じ数字）。
- ブラウザと Node で結果が完全に一致することを e2e テストで確認する（`apps/web/e2e/sim.spec.ts`）。

## 影響

- 公開ページに `my-teams/` と `opponents/` の内容が入る（ページは非公開が既定）。
- 束を作り直すと Showdown の版を上げられるが、Node 側と同じ版に揃える（結果の一致が前提）。
