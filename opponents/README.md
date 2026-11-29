# 相手のパーティ

対策したい構築を、構築記事などから技構成込みでポケペースト形式で置いてください（1ファイル1構築）。
上位構築の公開データには技が無いため、シミュレーションには技構成が必要です。

大会の上位構築は `opponents/<大会>/` に（例: `laic-2026-27/`、Limitless の公開チームシートから `pnpm data:import-limitless` で変換。SP は推定）。
フォルダごと仮想敵にする: `pnpm sim:meta my-teams/team2.txt --opponents opponents/laic-2026-27`（画像は `report:meta` に同じ引数）。
