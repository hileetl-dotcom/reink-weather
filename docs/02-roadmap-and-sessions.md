# 階段里程碑與多 Session 分工規劃

> 狀態：`v1.6`  
> 最後更新：2026-12-14

---

## 1. 整體階段規劃（Roadmap）

| Phase | 目標 | 主要產出 | 預計 Session 數 |
| --- | --- | --- | --- |
| **Phase 0** | 需求討論、技術定案、架構與 Handoff 規範建立 | `docs/` 定案文件、ADR-001~007、Handoff 規範（✅ 完成） | 1 |
| **Phase 1** | pnpm Monorepo 初始化 + CWA MVP 串接（台灣） | Node 24 Monorepo 骨架、Shared 型別、CWA Adapter（降雨＋溫度）、測試 | 2 |
| **Phase 2** | 綜合評估引擎 v1 + API-first 回應格式 | 多來源融合介面、降雨/溫度生活建議、摘要＋明細輸出模型 | 1 |
| **Phase 3** | SQLite 資料層 + 行程解析 + REST API + Web 驗證頁 | SQLite Schema、預設地區與行程解析器、REST API、初期 Vite Web 驗證頁 | 2 |
| **Phase 4** | MUI 後台管理介面 | MUI Layout、預設地區設定頁、日曆行程管理頁、綜合預報檢視頁 | 2 |
| **Phase 5** | 多氣象來源擴充 + 進階功能（可選） | 第 2~3 個氣象源（如 Open-Meteo）、Docker 打包、Google Calendar 選擇性整合、樹莓派電子紙最佳化端點 | 2+ |

---

## 2. Session 切分藍圖

> 每個 Session 遵循「**目標單一、範圍收斂、可獨立驗收、結束必留 Handoff**」原則。

### Session 001（已完成）：需求探索與架構定案
- **產出**：`docs/` 全套設計基線、ADR-001~007、`docs/handoff/` 規範與範本。

### Session 002（下一步）：pnpm Monorepo 專案骨架初始化
- **目標**：建立基於 Node.js v24（`.nvmrc`）、pnpm workspaces、TypeScript strict、Vite & Vitest 的 Monorepo 骨架：
  - `packages/shared`（共用型別、台灣 22 縣市基礎對照、Zod Schema 骨架）
  - `packages/core`（Provider 介面與空殼測試）
  - `apps/api`（Node 24 API 服務最小 `/health` 端點）
  - `apps/web`（Vite + React 最小啟動畫面，能打 `/health`）
- **完成條件**：`nvm use 24` 下 `pnpm install`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全部通過；初始化 Git 與 `.gitignore`、`.env.example`。

### Session 003：CWA Open Data Adapter MVP（台灣）
- **目標**：在 `packages/core` 實作 `CwaProvider`，先串接 `F-C0032-001`（台灣各縣市今明 36 小時預報，擷取溫度與降雨機率為主），含 Zod 執行期驗證、天氣代碼正規化、單元測試 Fixture，以及可透過本地 `.env` 執行的驗證腳本。
- **完成條件**：離線單元測試 100% 通過；搭配本地 `CWA_API_KEY` 可成功拉回並正規化指定台灣縣市預報。

### Session 004：綜合評估引擎 v1（降雨與溫度核心）
- **目標**：在 `packages/core` 建立 `SynthesisEngine`：
  - 定義多來源融合介面（單來源直通 + 多來源模擬測試：溫度區間、降雨機率加權與分歧範圍、信心度）。
  - 實作降雨與溫度生活建議規則（帶傘門檻、日夜溫差提醒、基本穿著建議）。
  - 產出符合 API-first 的 `summary`（精簡摘要，利於未來電子紙/Widget）與 `segments`（詳細時段）。
- **完成條件**：涵蓋單來源、多來源共識、多來源分歧、大雨／大溫差等完整單元測試通過。

### Session 005：SQLite 資料層與行程地區解析器
- **目標**：
  - 在 `packages/core` 實作「行程優先 → 回退預設地區」的純函式解析器（支援單日單區、跨區分段、無行程回退）。
  - 在 `apps/api` 建立 SQLite 儲存層（`default_locations`, `schedule_events`, `forecast_cache`），預留 `source` / `external_event_id` 供未來 Google Calendar 整合。
- **完成條件**：DB migration/init 可在全新檔案自動建立；解析器與快取測試全部通過。

### Session 006：REST API 端點與初期 Web 驗證頁
- **目標**：
  - 在 `apps/api` 實作完整 MVP API（預設地區 CRUD、行程 CRUD、綜合預報查詢 `GET /api/forecast`）。
  - 在 `apps/web`（Vite + React）製作輕量驗證頁，實際操作地區／行程設定並檢視 API 回傳的 `summary` 與 `segments`。
- **完成條件**：透過 Web 驗證頁可端到端新增預設地區與行程、即時看到對應區域的 CWA 綜合預報結果。

### Session 007：CWA 鄉鎮市區預報精細度升級（`F-D0047` 3 天逐 3 小時／1 週）
- **目標**：
  - 在 `packages/shared` 建立台灣 368 鄉鎮市區對照表與各縣市對應 CWA `F-D0047` 資料集 ID 映射（保留 22 縣市向後相容）。
  - 在 `packages/core` 擴充 `CwaProvider` 支援鄉鎮市區 3 天逐 3 小時（及 1 週）預報解析與脫敏 Fixture 測試，並強化 `ScheduleLocationResolver` 支援鄉鎮層級文字比對。
  - 在 `apps/api` 與 `apps/web` 支援「縣市 → 鄉鎮市區（選填）」查詢、快取與兩層連動選單，解決同縣市不同區的天氣差異問題。
- **完成條件**：離線單元／整合測試與真實 CWA 鄉鎮 API 驗證通過，可於 Web 驗證頁對比同縣市不同行政區（如臺北市大安區 vs 北投區）的綜合預報。

### Session 008（已完成）：MUI 後台管理介面升級
- **產出**：以 MUI v9 全面重構 `apps/web`（響應式側邊欄、綜合預報時間軸／表格雙模式、預設地區排序、行程編輯 Dialog、氣象來源設定）。

### Session 009（已完成）：Kindle 電子紙 PNG 渲染端點與 USB SSH 推圖管線
- **產出**：
  - `apps/api` 新增 `@resvg/resvg-js` 高對比灰階 SVG→PNG 渲染模組與 `GET /api/render/kindle.png`（預設橫式 `1648×1236` USB 在右，自動旋轉 `1236×1648`，另支援 `landscape-left`、`portrait`、`preview`）。
  - 新增 `scripts/kindle.mjs` 與 `pnpm kindle:{push,watch,kiosk,restore,status}`，支援自動喚醒螢幕保護、`fbink` 零磁碟寫入全刷與一鍵切換純顯示／恢復模式，已完成 Kindle Paperwhite 5 實機驗證。

### Session 010（已完成）：Kindle 遠端控制 API 與 MUI 後台管理分頁
- **產出**：
  - `packages/shared` 新增 Kindle 顯示方向、設定、裝置狀態與控制指令 Zod Schema 與型別。
  - `apps/api` 新增 SQLite `002_kindle_settings` Migration 與 `KindleSettingsRepository`，實作具備 SSH Host 白名單與 `KINDLE_CONTROL_ENABLED` 安全護欄的 `KindleController`（含背景定時自動推圖排程），新增 `GET/PATCH /api/kindle/settings`、`GET /api/kindle/status`、`POST /api/kindle/{push,kiosk,restore}`、`PATCH /api/kindle/light`，並讓 `GET /api/render/kindle.png` 與推圖預設自動套用 SQLite 持久化之顯示方向與預報時數。
  - `apps/web` 新增「Kindle 顯示器」MUI v9 管理分頁（連線切換、即時狀態卡片、顯示方向設定與連動預覽、立即推圖、Kiosk／Restore 切換、前光亮度滑桿與自動排程表單）及完整前後端自動化測試。

### Session 011（已完成）：Kindle 超省電無線 Pull 模式（RTC 深度休眠、逃生門與狀態可視化）
- **產出**：
  - 實機探測並驗證 PW5（5.19.2）硬體 RTC 深度休眠機制（UTC epoch 寫入 `/sys/class/rtc/rtc0/wakealarm` + `echo mem > /sys/power/state`，避開 BusyBox `rtcwake` UTC+8 時區偏移；Wi-Fi 關閉釋放 `WLAN timeout` wakelock、喚醒 3–6 秒內重連）。
  - 擴充 `@weather/shared`、SQLite `003_kindle_pull_mode` Migration 與 `KindleController`：實作 Pull 狀態機（`idle → active → stopping → idle`）、夜間長休眠動態間隔計算（`computeNextPullRefreshSeconds`）、逾時心跳偵測、`GET /api/render/kindle.png` 裝置遙測與 `X-Kindle-Pull-Action`／`X-Next-Refresh-Seconds`／`X-Kindle-Next-Wake-At` 標頭、`POST /api/kindle/pull/{start,stop,report}` 端點、SSH stdin 串流部署 POSIX `/bin/sh` 腳本與動態 `config.sh`，並補強 `restore()` 立即電子紙恢復回饋。
  - 擴充 `apps/api/src/render/kindle-svg.ts` 頁尾運作模式／電量／下次喚醒時間渲染，並於 MUI 後台「Kindle 顯示器」新增「超省電無線 Pull 模式」控制與心跳監控卡片（含建議區網 URL、短週期測試、預約遠端停止與逾時警示）。
  - 補齊自動化測試（110/110 通過）並完成實機純電池 RTC 休眠喚醒、Dashboard 遠端停止與逃生門驗證。

### Session 012（已完成）：第二氣象來源選型實測與 A+B 背書融合設計定案（ADR-010）
- **產出**：
  - 評估第二氣象來源候選方案（Open-Meteo、MET Norway、Apple WeatherKit 與商業聚合 API），並執行台灣 6 行政區（168 個 3 小時時段）CWA vs Open-Meteo（`best_match`、`ecmwf_ifs025`、`jma_seamless`）實網對比驗證。
  - 確立第二來源定位為「**資料背書（Corroboration）**」，拍板 **ADR-010**：採用 Open-Meteo（預設 `best_match`，逐 3 小時聚合）、**A+B 融合策略（CWA 主錨點 + 背書分歧判定 + 非對稱保守備傘）**、實測補強規則（`amountMm ≥ 0.3mm` 有效降雨校驗、同側共識免降級）與選填 `.env` 門檻外抽設計。
  - 更新 `docs/00-discussion-draft.md`（ADR-010）與 `docs/02-roadmap-and-sessions.md`。

### Session 013（已完成）：第二氣象來源 Open-Meteo 整合與 A+B 背書融合實作（ADR-010）
- **產出**：
  - `@weather/shared`：新增 `ConfidenceLevelSchema`、`SynthesizedForecastSourceDetailSchema`、`NormalizedForecastSlot.precipitation.probabilityAvailable`、`segment.sourceDetails` 與 `summary.{confidence, hasDivergence}`（完全向後相容）。
  - `@weather/core`：實作免 API Key 之 `OpenMeteoProvider`（支援 `OPEN_METEO_MODEL`、`OPEN_METEO_DRIZZLE_MAX_MM`、WMO 代碼映射、逐時聚合對齊 3 小時區段、毛毛雨雜訊過濾、無原生 PoP 模型如 `jma_seamless` 優雅降級），補齊脫敏 Fixture 單元測試與手動實網驗證腳本 `pnpm verify:open-meteo`。
  - `@weather/core` 綜合引擎：升級為 ADR-010 **A+B 背書融合**（`primaryProviderId` 主錨點不稀釋 + 無錨點自動回退、`amountMm >= 0.3mm` 有效降雨校驗、同側共識免降級、跨決策線分歧判定、非對稱保守備傘建議與完整 `sourceDetails` 輸出）。
  - `apps/api`：新增集中式環境變數解析模組 `apps/api/src/config.ts`（`SYNTHESIS_*`、`OPEN_METEO_*` 全選填附安全預設值）並更新 `.env.example`；於啟動流程註冊 `OpenMeteoProvider`（自動初始化 SQLite `provider_configs` 支援後台開關／調頻）。
  - 雙終端呈現：`apps/web` 時間軸卡片與表格顯示多來源逐項對比（如 `CWA 20% · Open-Meteo 65% (1.4mm)`）與摘要分歧徽章；Kindle 電子紙（`apps/api/src/render/kindle-svg.ts`）高／中信心維持乾淨版面，僅於 `low` 分歧時顯示精簡 `⚠ 分歧 20–65%` 提醒。
  - 全倉 130/130 自動化測試、型別檢查與建置全數通過，並完成 CWA + Open-Meteo（含 `jma_seamless`）實網雙來源端對端驗證。

### Session 014（已完成）：多解析度電子紙向量渲染層與裝置規格目錄（分支 `feat/eink-multi-resolution`）
- **產出**：
  - `@weather/shared`：新增 `packages/shared/src/eink-profiles.ts` 與電子紙裝置規格 Schema（內建 `kindle-pw5` `1236×1648`、`kobo-clara-2e` `1072×1448`、`kobo-libra-2` `1264×1680`、`eink-6in-300`、`eink-8in-300`，並定義自訂尺寸安全邊界 `400..3000`）。
  - `@weather/api`：升級 `apps/api/src/render/` 為向量等比置中多解析度渲染管線（保留 PW5 零額外包層 100% 向後相容，支援多裝置直式／橫式旋轉與正向預覽、動態裝置頁尾），新增 `GET /api/render/profiles` 與 `GET /api/render/eink.png`（並確保非 Kindle 裝置拉圖與 `kindle_settings` Pull 心跳完全隔離）。
  - 全倉 155/155 自動化測試、型別檢查與建置全數通過，並完成 `docs/handoff/SESSION-014-eink-multi-resolution.md`。

### Session 015+（後續規劃）：Kobo 實機探測、多裝置電子紙管理與部署最佳化
- Kobo Clara 2E 實機硬體探測（SSH、`FBInk`、`nickel`/`sickel` 接管與通用恢復機制、RTC 深度休眠與 Wi-Fi 重連）
- 多品牌「電子紙裝置」管理架構（`eink_devices`、`EinkDeviceDriver` 能力旗標、`Kindle` / `Kobo` / 通用純網址裝置、MUI 分頁升級為支援「新增裝置」之「電子紙裝置」）
- Docker Compose 打包（API + SQLite Volume + Web）與輕量中文字型最佳化
- 選擇性擴充（Google Calendar 整合、離線快取強化）
