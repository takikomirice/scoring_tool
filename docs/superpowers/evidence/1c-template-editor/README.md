# 工程1C テンプレート編集画面の操作証跡（2026-12-10）

`build-harness.mjs <リポジトリ> <出力先>` で、`Templates.html` に固定応答の `google.script.run` を差し込んだページを作り、Orca内蔵ブラウザ（1400×900）で操作した。固定応答は無改変の `tests/helpers/turret-v2.json` に元行番号（2・3行）を付けたもの。試算・検査・保存の応答は簡易スタブで、点数制限や本来の評価は工程1Aの実装で確認する。

| 画像 | 操作と確認結果 |
|---|---|
| `01-loaded-v2.png` | 起動時に `scoringGetTemplateTable` 1回。v2サンプル「生物基礎・記述」の2行、元行番号、出力別表示・使用を表示 |
| `02-range-selection.png` | 実クリック＋Shift+→、Shift+↓で「2行×2列を選択」 |
| `03-paste-type-undo-redo.png` | 2行×3列のTSV貼付けで3行目を追加、出力2へ実キー入力→Tabで確定、Ctrl+Zで取消し、Ctrl+Shift+Zでやり直し |
| `04-preview-and-save.png` | 未保存の表で試算（3行目の「0点の補足」が出力2に出る）、保存で版 `rev-1` と3行を送信し「シートに保存しました。」 |

送信順は `scoringGetTemplateTable` → `scoringPreviewTemplate` → `scoringSaveTemplateTable`。貼付け・入力・取消しの間はGASへの要求0件だった。
