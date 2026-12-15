# 階段里程碑與多 Session 分工規劃

> 狀態：`v1.17`  
> 最後更新：2026-12-15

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

### Session 015（已完成）：Kobo Clara 2E 實機硬體探測、多品牌電子紙架構 ADR-011 與 Standalone 可行性實證
- **產出**：
  - 完成 Kobo Clara 2E（`N506` / `goldfinch` / Mark 10、韌體 `4.38.23852`）全項實機硬體探測：
    - **SSH 特性**：發現原生 `.kobo/ssh-enabled` 之 `ForceCommand /etc/ssh/initial_ssh_setup.sh` 忽略 `$SSH_ORIGINAL_COMMAND`，補上轉發後打通 `BatchMode=yes` 免密碼自動化通道。
    - **`FBInk` 實機刷屏**：確認 KFMon 內建 `fbink` 為 `Image=No` 精簡版，改裝完整版 `FBInk v1.25.0`（`/usr/bin/fbink`）後成功 1:1 刷上 `1072×1448`（`32bpp`、`GC16`）橫式天氣圖，確認 `landscape-right`（USB-C 在右）方向完全正確且 6 吋清晰可讀。
    - **GUI 停用與 6 秒無重開機熱恢復**：實證先停看門狗 `sickel` 再停 `nickel`/`hindenburg`/`fontickel`/`strickel` 不觸發重開機；先擷取 `/proc/<pid>/environ` 後可於 6 秒內熱重啟恢復完整閱讀介面（兼顧正常閱讀用途之 Kobo 使用者）。
    - **硬體 RTC 深度休眠與 NXP 88W8987 Wi-Fi 斷電**：發現僅 `ifconfig mlan0 down` 會被 SDIO `mmc1:0001:1` 擋下（`-38`）；改為 `rmmod moal` + `rmmod mlan` + `/dev/ntx_io` `ioctl(208, 0)` 斷電後，純電池 15 秒 `bd71828-rtc` + `mem` 休眠**誤差 0 秒精準喚醒**（`RC=0`、`DELTA=15s`、喚醒瞬間電流 `~5 mA`），冷上電重連 Wi-Fi 僅需 **7 秒**。
    - **幽靈觸控與前光**：確認 `fts_ts`（`event1`）靜置 10 秒 `0 bytes` 且休眠期間 IRQ `519 → 519`（不會喚醒 `mem` 休眠），確認純電池 RTC 模式可行；前光確認為 `/sys/class/backlight/mxc_msp430.0/brightness`（`0–100`）＋暖白混光 `/sys/class/leds/aw99703-bl_FL1/color`（`0–10` 反向）。
    - **Standalone 硬體前置 4/4 全數驗證**：於 macOS 以 `rustc` + `rust-lld` 免 Docker 交叉編譯 `345 KB` 靜態 `armv7-unknown-linux-musleabihf` Rust 執行檔（`ntx-io`）並於 Clara 2E（`glibc 2.11.1`）原生跑通；確認系統內建字型皆為 `QTE` 混淆格式（須打包開源 `.ttf`）；確認 `udev` 非侵入式開機自啟與冷開機／RTC 喚醒區分機制。
  - 定案 **ADR-011**（多品牌電子紙裝置管理架構：`eink_devices` + `EinkDeviceDriver` 能力旗標 + `kindle`/`kobo`/`generic-pull` 驅動模型），更新 `docs/00-discussion-draft.md`、`docs/03-standalone-mode-proposal.md`、`docs/02-roadmap-and-sessions.md` 並完成 `docs/handoff/SESSION-015-kobo-hardware-probe-and-adr.md`。

### Session 016（已完成）：多品牌「電子紙裝置」後端架構、KoboDriver 與 MUI 管理分頁（ADR-011）
- **產出**：
  - `@weather/shared`：新增多品牌裝置模型（`EinkDeviceDriverType`：`kindle | kobo | generic-pull`、`EinkOperationMode`、`EinkDeviceCapabilities`、`EinkDeviceSchema`、`EinkDeviceResponseSchema`、CRUD／控制請求與回應 Schema），並於 `eink-profiles.ts` 提供 `getEinkDriverCapabilities`、`getDefaultProfileForDriver`、`resolveEinkDeviceDimensions`。
  - `apps/api` 資料庫與驅動層：
    - 新增 `004_eink_devices` SQLite Migration（自動無痛將既有 `kindle_settings` 遷移為 `kindle-default`）與 `EinkDeviceRepository`。
    - 建立 `apps/api/src/services/eink/` 驅動抽象與三類驅動：`KindleDriver`、`KoboDriver`（含 BusyBox `wget -S` + `GET /pull/report` 免 `curl`、NXP `moal`/`ntx-io` 與舊款 `sdio_wifi_pwr.ko` 跨晶片 Wi-Fi 斷電、`sickel`-first 停用與 6 秒無重開機熱恢復）及 `GenericPullDriver`。
    - 建立 `EinkDeviceController`（每台裝置獨立自動推圖排程與 Pull 心跳狀態機，支援 `EINK_ALLOWED_HOSTS` 向下相容合併 `KINDLE_ALLOWED_HOSTS`）。
  - `apps/api` REST API：新增 `/api/eink/devices/*`（CRUD、`status`、`push`、`kiosk`、`restore`、`light`、`pull/start`、`pull/stop`、`pull/report`）與 `/api/render/eink.png?deviceId=` 多裝置獨立渲染與心跳追蹤，同時 100% 保留既有 `/api/kindle/*` 與 `/api/render/kindle.png` 向後相容。
  - `apps/web` MUI 後台：升級側欄「Kindle 顯示器」為「電子紙裝置」多裝置管理分頁（`EinkDevicesView`、`AddEinkDeviceDialog`、`EinkPullPanel`），支援新增 Kindle / Kobo / 通用純網址裝置，並依 `device.capabilities` 動態呈現控制項（Kobo 顯示 0–100 前光＋ComfortLight 0–10 色溫＋6 秒熱恢復與 `FBInk`/`ntx-io` 狀態；通用純網址裝置隱藏 SSH 按鈕改呈現專屬拉圖 URL 複製卡）。
  - 驗證：全倉 **164/164** 自動化測試、型別檢查與建置通過，並於實體 **Kobo Clara 2E（FW 4.38.23852）**完成端到端實機驗收（即時狀態、前光＋色溫控制、Kiosk＋`1072×1448` 推圖、免重開機熱恢復，以及純電池 2 輪無線 RTC `mem` 深度休眠 Pull：`RTC_WAKE rc=0 slept=15s` 誤差 0 秒、冷重連 12s、`wget -S` 一次拉圖成功並自動熱恢復原廠介面），詳見 `docs/handoff/SESSION-016-multi-device-eink-and-kobo-driver.md`。

### Session 017（已完成）：Standalone 模式 ADR-012 定案與 Rust 核心引擎（Slice 1）
- **產出**：
  - 正式將 [03-standalone-mode-proposal.md](./03-standalone-mode-proposal.md) 升格為 **ADR-012**（寫入 `docs/00-discussion-draft.md`），定案「佈署時寫入預解析地區設定 `config.json` + 純 Rust 靜態編譯 + 外部 `fontPaths` 搭配精簡繁體開源字型子集 + SVG 轉 `resvg` PNG」與 4 切片路線圖（`SESSION-017`～`020`）。
  - 抽出 TS / Rust 共用 ADR-010 背書融合測試 Fixture（`packages/core/tests/fixtures/adr010-synthesis-cases.json`，8 組涵蓋零 Key 海外、CWA 主錨點防稀釋、`amountMm < 0.3mm` 濾除假分歧、非對稱保守備傘、同側高雨共識、高溫差低信心、無原生 PoP 模型降級與 21:00 切換明日智慧摘要）並補齊 `@weather/core` Vitest 驗證。
  - 建立 `devices/eink-standalone/` Rust Crate（`reink-standalone`）：
    - 採 100% 純 Rust 相依鏈（`ureq 3` + `rustls` + `rustls-rustcrypto` + `webpki-roots` 內嵌 Mozilla 根憑證 + `chrono` + `serde`），於 macOS 以 `rust-lld` 零 Docker、零 C 交叉編譯器靜態編譯出 **`1.6 MB`** `armv7-unknown-linux-musleabihf`（stripped）執行檔。
    - 完整實作 `config.json` 契約與金鑰遮蔽、Open-Meteo（免 Key、WMO 代碼、逐時轉 3 小時聚合與毛毛雨雜訊濾除）、CWA（`F-D0047` 3 天逐 3 小時鄉鎮與 `F-C0032-001` 36 小時縣市、`Authorization` Header）、ADR-010 融合引擎、智慧主摘要聚焦、夜間長休眠間隔計算，以及 `--check-config` / `--dry-run` / `--json` CLI。
  - 驗證：全倉 TS 測試 **175/175**、型別檢查與建置全過；Rust 測試 **9/9**（含 8 組 TS/Rust 共用 ADR-010 檢核與 3 份共享 Provider Fixture）全過；完成實網 Open-Meteo 零 Key 與 CWA (`F-D0047-061`) + Open-Meteo 雙來源 `--dry-run` 驗證，並詳記於 `docs/handoff/SESSION-017-standalone-adr012-and-rust-core.md`。

### Session 018（已完成）：Standalone 本機 SVG→PNG 渲染、開源繁體字型子集與 Kobo 實機單發刷屏（Slice 2）
- **產出**：
  - **開源繁體中文字型子集（SIL OFL 1.1）**：建立可重現子集產生腳本 `devices/eink-standalone/scripts/build-font-subset.py`，自 Google Noto Sans CJK TC 抽出 5,553 字元（ASCII + 氣象/電子紙標點符號 + Big5 第一字面 5,401 常用繁體字 + 台灣 22 縣市與 368 鄉鎮全部字元 + 預報與緩衝頁字元），產出 `NotoSansCJKtc-Subset-Medium.otf`（1.34 MB，weight 500）與 `NotoSansCJKtc-Subset-Bold.otf`（1.35 MB，weight 700），置於 `devices/eink-standalone/assets/fonts/` 並附 `OFL-1.1.txt` 與 `README.md`；支援透過 `config.json` `device.fontPaths` 外部載入並自動偵測自訂側載字型家族名稱。
  - **純 Rust `resvg` 本機渲染管線**：於 `devices/eink-standalone` 加入 `resvg 0.45`（`default-features = false, features = ["text"]`，零 C 相依、無 `fontconfig`/`memmap2`）與 `src/render/`（`icons.rs`、`weather_svg.rs`、`boot_guard_svg.rs`、`mod.rs`）：
    - 天氣儀表板完整對齊 `apps/api/src/render/kindle-svg.ts`（`1648×1236` 橫式與 `1236×1648` 直式標準畫布、等比置中縮放、`landscape-right`/`landscape-left`/`portrait` 旋轉與 `--preview`、深夜 00:00–06:00 合併、智慧主摘要聚焦、分歧警告 `⚠ 分歧`、中文行首避頭尾防孤立 `%`、頁尾 Standalone 模式／電量／下次喚醒時間）。
    - 30 秒冷開機安全緩衝頁（`boot_guard_svg.rs`）：含每 5 秒步進倒數卡片與進度條、「長按 3 秒退出並還原」與「立即進入天氣模式」雙大面積抗誤觸按鈕、長按進度回饋、`.kobo/reink-restore` 逃生門提示，並匯出精確物理 Framebuffer 座標碰撞箱 `compute_boot_guard_hitboxes` 供 Slice 3 `evdev` 觸控直接複用。
  - **FBInk 串接與單發刷屏 CLI**：新增 `src/fbink.rs`（讀取 Kobo `/sys/class/power_supply/battery` 電量與充電狀態、選填前光/色溫、`FBInk` 全刷/局刷呼叫、讀取 Linux `/proc/self/status` `VmHWM` 峰值記憶體），擴充 CLI 支援 `--once`、`--render-weather`、`--render-boot-guard`、`--from-forecast`、`--preview`、`--orientation`、`--font`、`--no-fbink`、`--save-svg`。
  - **驗證與實機量測**：全倉 TS 測試 **175/175**、型別檢查與建置通過；Rust 測試 **14/14** 通過（含渲染與碰撞箱整合測試）；macOS 零 Docker 交叉編譯產出 **`3.0 MB`** 靜態 ARMv7 執行檔（stripped）；完成本機 PNG 視覺檢視與實體 **Kobo Clara 2E（FW 4.38.23852）** 零 Key（Open-Meteo）與雙來源（CWA `F-D0047-061` + Open-Meteo）實機 `--once` 刷屏驗證（字型載入 **8–11 ms**、本機 `1072×1448` 算圖 **0.95–0.96 s**、`FBInk` 全刷 **0.15 s**、總耗時 **2.4–2.5 s**、峰值記憶體 **19.4–19.5 MiB**），詳見 `docs/handoff/SESSION-018-standalone-local-render-and-kobo-once.md`。

### Session 019（已完成）：Standalone 完整裝置生命週期（RTC 循環、30 秒長按緩衝、`udev` 自啟與逃生門）（Slice 3）
- **產出**：
  - **Linux `evdev` 觸控解碼與抗幽靈觸控狀態機（`devices/eink-standalone/src/evdev.rs`）**：
    - 精準對接 32-bit ARM Linux 4.1.15 核心 16-byte `struct input_event` ABI（避開 musl 1.2 64-bit `time_t` 24-byte 錯位）與 `EVIOCGABS`（實測 Clara 2E `fts_ts` 回報 `0..1448 × 0..1072`），並整合 `FBInk -e` 機型偵測與 `config.json` 覆寫旗標，直接複用 Slice 2 `compute_boot_guard_hitboxes`。
    - 實作 MT Protocol B（含 Protocol A 與單點觸控回退）抗幽靈觸控狀態機：退出鈕須同一 `(slot, tracking_id)` 於框內持續按住滿 3 秒（短脈衝／飄移／多點雜訊皆重設，長按中自動暫停倒數歸零）；「立即進入」鈕內建 150ms 短脈衝濾波。
  - **Kobo 硬體生命週期與安全還原（`devices/eink-standalone/src/kobo.rs`、`src/daemon.rs`）**：
    - 實作 `sickel`-first 停用（同步停用冷開機 `on-animator.sh`/`update-animator.sh`/`pickel`/`sickel-launcher.sh`，避免開機動畫覆蓋緩衝畫面）、原生 Rust `/dev/ntx_io` `ioctl(208, 0/1)` Wi-Fi 斷電／冷重連（附 `ntx-io` 執行檔與舊款 `sdio_wifi_pwr.ko` 備援，並強制注入完整 `/sbin` `PATH` 解決 `udevd` 缺路徑問題）、`bd71828-rtc` `mem` 深度休眠循環，以及密鑰自動遮蔽之 200 KiB 輪轉日誌。
    - 修復實機發現之「熱恢復後 Wi-Fi 遭 `nickel` 關斷」問題：於熱恢復啟動 `hindenburg` + `nickel` 前乾淨卸載既有 `wpa_supplicant`/`dhcpcd`/`dhcpcd-dbus`/`moal`/`mlan` 與電源（同步回填至 `KoboDriver` 與 `kobo-pull-script.ts`），恢復後 `nickel` 自動連回 Wi-Fi 免手動開啟。
    - 實作完整逃生門與安全還原（`--restore`、3 秒長按退出、`.kobo/reink-restore`）：自動移除 `udev` 規則、原子性抹除 `config.json` 內之 `CWA_API_KEY`、清除旗標並 6 秒熱恢復原廠介面。
  - **非侵入式 `udev` 冷開機自啟（`devices/eink-standalone/udev/`）**：新增 `99-reink-standalone.rules`（`KERNEL=="loop0", ACTION=="add", ENV{STARTUP}!="1"`，零修改 `/etc/init.d/rcS`）與 `reink-standalone-boot.sh`（原子鎖防重入、背景 fork、優先檢查 `.kobo/reink-restore`），並擴充 CLI 支援 `--daemon`、`--cold-boot`、`--boot-guard-only`、`--probe-touch`、`--restore`、`--install-autostart`、`--uninstall-autostart`。
  - **驗證與 Clara 2E 實機全項驗收**：全倉 TS 測試 **175/175**、Rust 測試 **25/25** 通過，ARMv7 靜態執行檔 **`3.1 MB`**（零警告）；於實體 **Kobo Clara 2E（FW 4.38.23852）**全數通過：`.kobo/reink-restore` 逃生門＋金鑰抹除、純電池 2 輪端到端 RTC 深度休眠（`RTC_WAKE rc=0 slept=20s` 誤差 0 秒、冷重連 8s、峰值記憶體 `19.6 MiB`）、30 秒緩衝實體觸控「立即進入」與「長按 3 秒還原」＋熱恢復後 Wi-Fi 自動重連，以及真實 `reboot` 冷開機 `udev` 自動接管與安全退出，詳見 `docs/handoff/SESSION-019-standalone-kobo-rtc-evdev-udev.md`。

### Session 020（已完成）：Standalone 一鍵佈署閉環（雙端環境檢測 + 防變磚安全試驗模式 + CLI + MUI 後台整合）（Slice 4）
- **產出**：
  - **Rust 防變磚安全試驗模式（`devices/eink-standalone`）**：
    - 新增 `--trial`、`--max-duration <secs>`（採 `Utc::now()` 牆上時間上限，將 RTC `mem` 深度休眠納入計時並自動截斷剩餘休眠秒數）、`--max-failures <n>` 與 `--trial-report <path>`（產出結構化 `trial-result.json`）。
    - 試驗模式下強制確認無 `udev` 自啟規則、強制結束時熱恢復原廠介面（忽略 `--no-restore-on-exit`），並在頁尾顯示 `Trial` 識別字，確保未知 Kobo 機型測試零變磚風險。
  - **共享契約與能力旗標（`@weather/shared`）**：開啟 `KoboDriver` 之 `canStandaloneDeploy: true`，新增 `StandaloneDeployMode`（`trial | production`）、`StandalonePreflightResponse`、`StandaloneTrialReport`、`StandaloneDeviceStateResponse`、`StandaloneDeployResponse` 與 `StandaloneRestoreResponse` 等完整 Zod Schema。
  - **後端一鍵佈署服務與 REST API（`apps/api`）**：
    - 新增 `StandaloneDeployService` 與四個端點：`POST /api/eink/devices/:id/standalone/preflight`、`GET /api/eink/devices/:id/standalone/status`、`POST /api/eink/devices/:id/standalone/deploy`、`POST /api/eink/devices/:id/standalone/restore`。
    - 實作雙端唯讀環境檢測（Host：32-bit ARMv7 ELF 標頭驗證、繁體字型子集、`udev` 範本、地區座標／CWA Dataset 解析、金鑰檢核；Device：SSH 免密碼與 `initial_ssh_setup.sh` 指令轉發偵測、root、`uname -m`、`FBInk -v` `Image=Yes`、`/usr/local` 與 `/mnt/onboard` 可寫性與剩餘空間、RTC `wakealarm`/`mem`、`/dev/ntx_io` 與 `wpa_supplicant.conf`、`/dev/input/event1`、`udev` 目錄與衝突程序）。
    - 一鍵佈署支援 SHA256 去重免重傳、推送後遠端實機 `--check-config` 自檢（失敗即中止，絕不先寫 `udev`）、`trial` 模式硬性禁止安裝 `udev` 並啟動有限輪數＋牆上時間自動還原循環；`restore` 同步移除 `udev`、抹除 `CWA_API_KEY` 並熱恢復原廠介面與 Wi-Fi。
  - **CLI 一鍵佈署工具（`scripts/standalone.mjs`）**：新增 `pnpm standalone:{build,preflight,deploy,status,restore}`，共用 `StandaloneDeployService`，預設 `--mode trial`，支援 `--build` 自動交叉編譯 ARMv7、`--location`／`--lat --lon`、`--include-cwa-key` 與 `--json`。
  - **MUI 後台整合（`apps/web`）**：新增 `EinkStandalonePanel` 嵌入 `EinkDevicesView`（依 `canStandaloneDeploy` 動態呈現），提供雙端環境檢測報告卡片、防變磚試驗模式／正式常駐模式切換（未通過試驗切換正式模式時顯示警告並需明確確認）、裝置試驗報告橫幅、地區／排程／金鑰設定、一鍵佈署步驟摘要與安全還原確認對話框。
  - **驗證與 Clara 2E 實機閉環驗收**：全倉 TS 測試 **184/184**、Rust 測試 **27/27**、型別檢查、建置與 ARMv7 靜態交叉編譯全數通過；完成實體 **Kobo Clara 2E（純電池）**端到端閉環（雙端環境檢測 13/13 & 14/14 全綠含 `FBInk v1.25.0 Image=Yes` → 2 輪安全試驗模式 `RTC_WAKE rc=0 slept=20s` / `wifi=8s` / `rss=19.7 MiB` 自動熱恢復並寫入 `trial-result.json` → 正式模式 SHA256 去重佈署＋`udev` 安裝 → 安全還原抹除金鑰與 `udev`），並修正無觸控備援提示（明確說明 `nickel` 停用時插 USB 不會掛載磁碟機，改以插電喚醒／Wi-Fi 後台或 SSH 還原），詳見 `docs/handoff/SESSION-020-standalone-deploy-cli-and-mui.md`。

### Session 021（已完成）：Standalone 跨平台 Rust 硬體抽象（Kobo + Kindle 共用執行檔）與 USB 喚醒熱重載預留
- **產出**：
  - 完成 **Kindle Paperwhite 5（FW 5.19.2，via `kindle-usb`）實機唯讀探測**：實證既有 Kobo `armv7-unknown-linux-musleabihf` 靜態執行檔可零修改直跑（`1236×1648` 實網抓取＋算圖 `2.43s`、峰值記憶體 `23.4 MiB`），確認 `/var/local` 剩餘 `869.1 MB`（`ext3` 可寫可執行）、內建 `/usr/bin/sha256sum`、`FBInk 1.25.0 [Image=Yes]`、電源 sysfs `bd71827_ac`/`bd71827_bat` 與 `powerd` 暖光 `currentAmberLevel`。
  - 確立 **「安全常駐（重開即回原廠，零修改 rootfs）」** 跨平台產品定位（Kindle 明確不做開機自啟；Kobo 將 `udev` 冷開機自啟轉為進階選配）。
  - 重構 `devices/eink-standalone`：抽出 `PlatformBackend` 抽象層（`src/platform.rs`、`src/kindle.rs`），讓 Kobo 與 Kindle 共用同一支 `3.1 MB` 靜態 ARMv7 執行檔，補齊 Kindle `lipc` Wi-Fi／電量／前光暖光、`initctl` `lab126_gui` 啟停、FBInk `-a -W GC16` 且避開 `fbink -e` Segfault；同時新增 `SIGHUP` 非終止熱重載與 `ConfigReloadWatcher`（預留未來「插 USB 喚醒 → 後台同步預設地點與行程 `schedule.json` → 拔線回休眠」架構鉤子）。
  - 驗證：Rust 測試 **37/37** 通過、零警告交叉編譯統一 ARMv7 `3.1 MB` 執行檔、`pnpm typecheck` 通過，並於實體 PW5 完成 5 項實機驗證（`--check-config`、`--install-autostart` 拒絕、`--once` 電量與算圖、`--daemon` USB 喚醒 `SIGHUP` 換區熱重載與 `--restore` 抹除金鑰），詳見 `docs/handoff/SESSION-021-standalone-kindle-rust-platform.md`。

### Session 022（已完成）：Kindle Standalone 一鍵佈署整合、安全常駐預設模型與 PW5 實機驗收
- **產出**：
  - **`@weather/shared` 能力旗標與安全預設模型**：在 `EinkDeviceCapabilitiesSchema` 新增 `canStandaloneAutostart`（`kobo: true`、`kindle: false`、`generic-pull: false`），正式開啟 `kindle` 驅動 `canStandaloneDeploy: true`；將 `StandaloneDeployRequestSchema` 與 `StandalonePreflightRequestSchema` 預設升級為**安全常駐模式（`mode: 'production', installAutostart: false`，重開即 100% 回原廠介面）**。
  - **雙平台 `StandaloneDeployService`（`apps/api`）**：抽出 `getStandaloneRemotePaths(driver)`（Kobo `/usr/local/reink-weather` + `/mnt/onboard/.adds/reink-weather`；Kindle `/var/local/reink-weather` + `/mnt/us/reink-weather`）；實作 Kindle 專屬雙端 Preflight（`fbink --help` 確認 `Image=Yes` 且**嚴禁 `fbink -e`**、`/var/local` 與 `/mnt/us` 空間、`lipc-get-prop`/`initctl` 與衝突行程，略過 Kobo 專屬檢核與 `udev` 範本；修復 BusyBox `ash` `$((` 語法相容與 `FBInk 1.25.0` 版本行解析）；`config.json` 顯式寫入 `device.platform` 與 `sync.reloadOnConfigChange: true`；後端硬性強制 Kindle 不安裝開機自啟；補齊 Kindle 整合測試與雙平台 `restore`。
  - **CLI（`scripts/standalone.mjs`）與 MUI 後台（`apps/web`）**：CLI 新增 `--driver kobo|kindle`（含 `--profile`/`--host` 自動推斷）與 `--autostart`（僅 Kobo 進階選項，對 Kindle 明確拒絕）；MUI `EinkStandalonePanel` 全面支援 Kindle 與 Kobo，預設安全常駐（Kindle 隱藏 Kobo 專屬 `udev`／30 秒緩衝設定並顯示安全常駐說明；Kobo 僅於勾選進階 `udev` 且未通過試驗時顯示二次確認警語），保留可選「安全試驗模式」。
  - **驗證與實體 PW5 全閉環驗收**：全倉 TS 測試 **188/188**、Rust 測試 **37/37**、`pnpm typecheck`、`pnpm build` 全部通過；實體 **Kindle Paperwhite 5（FW 5.19.2 via `kindle-usb`）** 完整端到端驗收通過：雙端 Preflight **11/11 全綠** → 一鍵佈署至 `/var/local/reink-weather` ＋遠端 `--check-config` 通過 → 第 1 輪 `FBInk -a -W GC16` 全刷 `179ms`（峰值記憶體 `23.4 MiB`） → **拔線純電池 RTC `mem` 深度休眠 `RTC_WAKE rc=0 slept=60s remaining=0s usb=false`（誤差 0 秒）、`lipc wirelessEnable` 冷重連 `7s`、`FBInk` 全刷 `153ms`** → **插回 USB 立即喚醒（`usb=true`、Wi-Fi `7s` 恢復）** → SHA256 去重免重傳驗證 → `standalone:restore` 原子抹除金鑰並恢復 `lab126_gui`，詳見 `docs/handoff/SESSION-022-standalone-kindle-deploy-and-safe-resident.md`。

### Session 023（已完成）：Standalone 離線地點與行程同步機制評估與規格定案（ADR-013）
- **產出**：
  - 完成四種 Standalone 地點與行程同步通道評估（方案 A：USB/區網 SSH 原子推送；方案 B：遠端 HTTPS `schedule.json` 條件拉取；方案 C：裝置直讀 `.ics`；方案 D：USB 隨身碟拖放），拍板 **ADR-013**：以**方案 A 為主線**（零常駐伺服器、複用 `SESSION-021` USB 喚醒與 `SIGHUP`/`ConfigReloadWatcher`、預設同步未來 **14 天**／上限 60 筆，貼近一般模式跨區分段預報與行程徽章），並訂定省電護欄（單輪上限 4 個不重複地點＋同縣市 CWA `F-D0047` 單輪快取）、隱私清理（`restore` 同步刪除 `schedule.json`）與 TS/Rust 共用行程 Fixture 契約；將**方案 B** 收錄為未來選配擴充評估案。
  - 新增完整規格文件 `docs/04-standalone-schedule-sync-spec.md`，更新 `docs/00-discussion-draft.md`（ADR-013）、`docs/02-roadmap-and-sessions.md`（`v1.15`）並完成 `docs/handoff/SESSION-023-standalone-schedule-sync-spec.md` 交辦實作。

### Session 024（已完成）：Standalone 離線地點與行程同步實作（方案 A / ADR-013）
- **產出**：
  - **TS / Rust 共用行程解析測試 Fixture**：新增 `packages/core/tests/fixtures/schedule-resolution-cases.json`（涵蓋 6+ 組場景：無行程回退 `overrideLocation`、單日跨區 `mixed`、跨日完整覆蓋 `schedule`、重疊優先序含短時長／`updatedAt`／較晚開始／`id` 字典序、過期／視窗外／無效區間忽略、相鄰同目標自動合併），由 `@weather/core` Vitest 與 `devices/eink-standalone` `cargo test` 共同驗證 100% 行為零漂移。
  - **Rust 裝置端離線行程解析、省電快取與多目標合成（`devices/eink-standalone`）**：
    - 擴充 `src/config.rs`（`ScheduleSyncSnapshot.horizon_days`、`ScheduleEventSnapshot.updated_at`、`StandaloneConfig::effective_schedule_file()` 平台預設回退、`ScheduleSyncSnapshot::load_from_path()` 靜默缺檔／損毀報警與 `count_upcoming()`）。
    - 新增 `src/schedule_resolver.rs`：完整對齊 TS 三層優先序、基本區間切分、重疊優先序、相鄰合併與 `MAX_UNIQUE_LOCATIONS_PER_CYCLE = 4` 省電護欄（超限時優先保留有效預設地點與最早出現行程地點，並記錄 `SCHEDULE_CAP` 警告）。
    - 擴充 `src/http.rs`（`JsonFetcher` trait）、`src/providers/cwa.rs`（`CwaDatasetCache` 同縣市 `F-D0047-*` 與 `F-C0032-001` 單輪記憶體快取）與 `src/providers/mod.rs`（`fetch_providers_for_locations()` 去重＋海外自動略過 CWA）。
    - 擴充 `src/synthesis/fusion.rs` 與 `src/synthesis/mod.rs`：補傳 `matched_event_title`、新增 `SynthesisTarget` 與 `synthesize_targets()` 並動態計算 `resolved_by`（`default` / `schedule` / `mixed`）。
    - 整合 `src/kindle.rs`、`src/platform.rs`、`src/daemon.rs`、`src/main.rs`：`PlatformPaths.schedule_file`、`ConfigReloadWatcher` 預設監看 `effective_schedule_file()`、`reload_config_in_place()` 記錄 `SCHEDULE_RELOADED`、`--check-config --json` 回報行程快照摘要、`perform_platform_safe_restore()` 同步刪除 `schedule.json` 並回報 `scheduleRemoved`。
  - **共享契約、後端服務與 REST API（`@weather/shared` & `apps/api`）**：
    - 擴充 `packages/shared/src/schemas.ts` 新增 `StandaloneSyncSchedule{Request,SkippedEvent,Response}Schema`，擴充 `StandaloneDeployRequestSchema`（`syncScheduleOnDeploy`、`scheduleHorizonDays`）、`StandaloneDeviceStateResponseSchema`（`scheduleSynced*`）與 `StandaloneRestoreResponseSchema`（`scheduleRemoved`）。
    - 擴充 `apps/api/src/services/eink/standalone-service.ts`、`eink-device-controller.ts` 與 `app.ts`：新增 `buildScheduleSyncSnapshot()`、`StandaloneDeployService.syncSchedule()` 與 `POST /api/eink/devices/:id/standalone/sync-schedule`（SQLite 主要預設地區＋未來 N 天行程預解析 → SSH stdin `.tmp` + `mv` 原子寫入不碰 `config.json` → PID 存活時送 `kill -HUP` → 深度休眠逾時提示）；整合 `deploy()` 初始同步、`getDeviceStandaloneState()` 同步摘要與 `restore()` 清理 `schedule.json`。
  - **CLI 與 MUI 後台（`scripts/standalone.mjs`、`apps/web`）**：
    - 新增 `pnpm standalone:sync-schedule`（直讀本機 SQLite 預設地區、未來行程與選填 `--device-id`，支援 `--days`、`--location`、`--no-reload`、`--json`）。
    - `EinkStandalonePanel.tsx` 新增「同步地點與行程（Schedule Sync · ADR-013）」操作區（上次同步狀態、7/14/30 天切換、一鍵同步按鈕、跳過行程 Warning Alert、USB 喚醒操作提示）。
  - **驗證與 Kindle 實機驗收**：全倉 `pnpm typecheck`、`pnpm build`、TS 測試 **199/199**（`shared` 14 + `core` 90 + `api` 78 + `web` 17）、Rust `cargo test --offline` **42/42** 與 ARMv7 靜態交叉編譯（`3.2 MB`，零警告）全數通過；實體 **Kindle Paperwhite 5** 完成全閉環實測（啟動 Standalone → 拔除 USB 進純電池休眠 → MUI 後台修改預設地點並新增今日行程 → 插回 USB 喚醒 → 一鍵同步 `schedule.json` + `SIGHUP` → 裝置即時熱重載正常顯示更新後地區與今日行程），詳見 `docs/handoff/SESSION-024-standalone-schedule-sync-impl.md`。

### Session 025（已完成）：`npx reink-weather` 單一套件封裝、統一 CLI 與 GitHub Actions 自動發版
- **產出**：
  - **可重用伺服器入口與中文字型回退（`apps/api`）**：抽出 `apps/api/src/server.ts`（`startApiServer`、`loadEnvFilesIfPresent`、`parseCorsOrigin`），保留 `apps/api/src/index.ts` 原有 monorepo 行為 100% 不變；於 `kindle-svg.ts` 補上 `'Noto Sans CJK TC'` 家族名稱，並於 `kindle-png.ts` 新增 `REINK_FALLBACK_FONT_FILES` 低優先回退（無系統中文字型之 Linux／樹莓派亦可直接渲染繁中 PNG）；同步修正 `scripts/standalone.mjs` 開啟 SQLite 參數鍵名（`{ path: dbPath }`）。
  - **單一公開 npm 套件 `packages/cli`（`reink-weather`）**：
    - 零 `workspace:*` 依賴污染，runtime 僅外部相依 `@resvg/resvg-js`；其餘 API／Core／Shared／Hono／Zod 以 `esbuild` 打包為單一 `~900 KiB` ESM bundle（`dist/cli.js`）。
    - `bin/reink-weather.js` 內建 Node `>= 24.0.0` 友善版本檢查；統一 CLI 支援 `reink-weather [start]`、`standalone <preflight|deploy|sync-schedule|status|restore>`、`kindle <push|watch|kiosk|restore|status>`、`--version` 與 `--help`。
    - 預設將 SQLite 與 `.env` 持久化於 `~/.reink-weather/`（支援 `--data-dir` / `--db` / `--env-file` / `REINK_DATA_DIR` / `DATABASE_PATH` 覆寫），避免 `npx` 快取清理遺失設定。
    - `packages/cli/scripts/build.mjs` 自動打包並複製 `apps/web/dist`、繁體字型子集、`udev` 範本、預編譯 ARMv7 靜態 `reink-standalone`（驗證 32-bit ARM LE ELF 標頭，`--require-standalone-binary` 於發版建置強制檢查）與 npmjs.com 絕對連結版 `README.md` + `LICENSE`（總打包體積僅 **`4.7 MB`**／17 個檔案）。
  - **零 Secret 資安加固之 GitHub Actions（`.github/workflows/`）與本機 2FA 發版流程**：
    - 全部 Action 鎖定 40 碼 Commit SHA、停用 `persist-credentials`；`ci.yml` 明確宣告 `permissions: contents: read`。
    - `release.yml` 僅於 `v*` tag 時以 runner 內建 `gh release create` 產出附帶 `reink-standalone-armv7-musleabihf` + `.sha256` 之 GitHub Release，**不在雲端存放 `NPM_TOKEN`**；npm 發佈改由本機 2FA 執行 `pnpm release:check` → `npm publish ./packages/cli --access public`。
  - **驗證**：`pnpm typecheck`、`pnpm build:cli`、全倉 Vitest **209/209**（`shared` 14 + `core` 90 + `api` 78 + `web` 17 + `cli` 10）全過；以 `npm pack` 打包 `reink-weather-0.2.0.tgz`（`4.7 MB`）並於隔離 `/tmp` 目錄以 `npm install`（僅裝 3 個套件、耗時 `763ms`）端到端實測啟動伺服器、`/api/health`、`/api/render/profiles`、MUI 後台 `/`、SQLite 持久化與內建 ARMv7 執行檔自動就緒。

### Session 026+（長期選配擴充）
- **Standalone 遠端 HTTPS 行程同步（方案 B，選配）**：延續 ADR-013 `ScheduleSyncSnapshot`（`schedule.json`）契約，擴充 `sync.scheduleUrl` + `ETag`/`If-Modified-Since` 304 條件拉取與短逾時回退（詳見 `docs/04-standalone-schedule-sync-spec.md` §8）。
- **Docker 範本與 Compose（低優先）**：提供參考 `Dockerfile`／`docker-compose.yml`（Node 24 + Volume 掛載），服務 NAS／樹莓派 24/7 常駐部署。
- **選擇性功能擴充與清理**：6 吋機選配大字模式、Google Calendar 整合（維持低優先 opt-in）、清理舊版 `KindleDisplayView.tsx`。
