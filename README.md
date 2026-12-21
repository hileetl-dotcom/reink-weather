# reink-weather（Standalone 模式）

本專案採純本機／裝置端 **Standalone** 架構，由 Kindle 直接向公開氣象 API 取得資料、渲染電子墨水畫面並排程喚醒，**不需要自建伺服器、中介 API 或雲端排程器**。

## 運作流程

1. **排程喚醒**：透過 `lipc` 設定 RTC 定時喚醒 Kindle，到點後觸發更新腳本。
2. **直接抓取資料**：裝置端連網直接請求 `open-meteo` 預報資料（可搭配本機快取檔避免短時間重複請求）。
3. **本機渲染顯示**：使用 `fbink` 將氣象圖表與文字直接繪製到電子墨水螢幕，完成後恢復休眠以節省電量。

## 目錄與本機守門

* `kual-extension-backup/`：KUAL 擴充與裝置端腳本備份。
* `scripts/check-encoding.ps1`：本機編碼與換行檢查（UTF-8 無 BOM、`LF`）。
* `.githooks/pre-commit`：本機提交前守門（搭配 `git config --local core.hooksPath .githooks`）。

## 本機驗證

~~~~powershell
git status -sb
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\check-encoding.ps1
~~~~

## Standalone 指南與 Runbook

* [Kindle PW4 Standalone Runbook](./docs/kindle-pw4-standalone-runbook.md) — Kindle Paperwhite 4 單機操作與排程實務。
* [Standalone Mode Proposal](./docs/03-standalone-mode-proposal.md) — 無伺服器獨立運作架構提案。
* [Standalone Schedule Sync Spec](./docs/04-standalone-schedule-sync-spec.md) — 喚醒排程與同步規格。
* [Standalone Kobo Guide](./docs/guides/standalone-kobo.md) — Kobo 單機路線說明。
* [E-Ink Devices Guide](./docs/guides/eink-devices.md) — 電子紙裝置相容性與背景補充。
* [Deployment and Reference](./docs/guides/deployment-and-reference.md) — 裝置端參考與部署紀錄（留意部分舊章節仍含歷史伺服器脈絡）。
