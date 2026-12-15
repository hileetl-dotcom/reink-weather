# 天氣綜合預報系統 — 需求定案與設計基線（Phase 0）

> 狀態：`Phase 0 定案（v1.0）`  
> 最後更新：2026-12-15  
> 相關文件：[系統架構設計](./01-architecture-draft.md)｜[里程碑與規劃](./02-roadmap-and-sessions.md)｜[Standalone 提案](./03-standalone-mode-proposal.md)｜[Standalone 行程同步規格](./04-standalone-schedule-sync-spec.md)

---

## 1. 專案願景與核心目標

建立一套 **API-first（無頭服務優先）**、以日常生活實用性為核心的天氣預報整合系統：

1. **多來源氣象資料整合**：從多個氣象資料來源取得預報，轉換為標準模型後進行綜合評估，降低單一來源失準的風險。
2. **以「降雨」與「溫度」為核心的生活化預報**：
   - MVP 階段聚焦於最影響日常決策的兩大核心指標：**降雨（機率／降雨描述／帶傘建議）**與**溫度（高低溫／溫差／基本穿搭提醒）**。
   - 其他進階指標（紫外線、空氣品質、風速、濕度等）以可選擴充欄位保留，後續再依需求決定納入與呈現方式。
3. **行程優先的個人化地區解析**：
   - 支援設定**預設地區**。
   - 支援**日曆行程**：當查詢時段有安排行程地區時，優先輸出該行程區域的預報；無行程時回退至預設地區。
   - 行程來源初期以系統內建管理為主，並於資料模型預留 **Google Calendar（選擇性擴充）** 的外部同步欄位。
4. **多終端消費能力（API-first）**：
   - 核心服務以標準 JSON API 對外輸出。
   - 初期先透過 **Web 頁面（Vite + React，後續演進為 MUI 後台）** 驗證資料與操作流程。
   - API 回應結構同時兼顧詳細檢視與精簡摘要，方便未來延伸至 **Mobile App** 或 **樹莓派電子紙螢幕（Raspberry Pi E-ink Display）** 等低功耗顯示終端。

---

## 2. 技術基線（已定案）

| 面向 | 定案設定 | 備註 |
| --- | --- | --- |
| Runtime | Node.js v24 | 專案根目錄放置 `.nvmrc` (`24`) 搭配 `nvm use`；亦支援 Docker 部署 |
| 套件管理 | `pnpm` (Workspaces) | 需 `pnpm >= 10` |
| 專案形態 | **Monorepo（從頭建置）** | `packages/shared`, `packages/core`, `apps/api`, `apps/web` |
| 語言 | TypeScript (`strict: true`) | 全專案共用型別與驗證 Schema |
| 建置／測試生態 | Vite + Vitest | `apps/web` 使用 Vite + React (+ MUI)；全倉使用 Vitest 進行單元與整合測試 |
| 資料庫 | **SQLite** | 單檔輕量、便於本機開發與 Docker Volume 掛載 |
| 初期資料來源 | 中央氣象署（CWA Open Data） | MVP 先以**台灣地區**為主，API Key 放本地 `.env`（不入版控） |

---

## 3. 決策紀錄（ADR）

| 編號 | 決策項目 | 結論 | 理由與設計影響 | 日期 |
| --- | --- | --- | --- | --- |
| **ADR-001** | 專案結構 | 從頭建立 **pnpm Monorepo** | 清楚隔離核心氣象引擎（`packages/core`）、共用型別（`packages/shared`）、API 服務（`apps/api`）與 Web 驗證／MUI 後台（`apps/web`），利於多 Session 分工不互相干擾。 | 2026-12-11 |
| **ADR-002** | 輸出定位與終端策略 | **API-first**；初期用 Web 驗證，未來相容 App 與樹莓派電子紙 | API 須同時提供「精簡摘要（summary）」與「分時明細（slots）」，且天氣狀態使用穩定列舉碼（enum），方便電子紙等不同終端各自渲染圖示與版面。 | 2026-12-11 |
| **ADR-003** | MVP 地理範圍與初期資料源 | **台灣為主**；初期先串接 **CWA Open Data** | 先用台灣行政區（縣市／鄉鎮）快速完成端到端 MVP；`LocationRef` 同時保留可選 `lat`/`lon` 與 `countryCode`，未來擴充海外行程不需破壞性重構。 | 2026-12-11 |
| **ADR-004** | 綜合評估優先指標 | **降雨與溫度**為第一優先（Tier-1） | 確保 MVP 核心價值聚焦且容易驗證準確度；其他指標（UV、空品、風速、濕度等）放在可選擴充欄位 `extras`，待後續討論呈現方式。 | 2026-12-11 |
| **ADR-005** | 資料儲存與行程整合 | **SQLite**；行程先自建，**Google Calendar 列為選擇性擴充** | SQLite 零外部維運成本、與 Docker 契合；行程資料表預留 `source`（`manual` / `google_calendar`）與 `externalEventId`，保留未來單向／雙向同步彈性。 | 2026-12-11 |
| **ADR-006** | 開發環境與容器化 | `pnpm` + `.nvmrc`（Node 24，`nvm use`）+ 預留 Docker 支援 | 鎖定 Node 24 環境一致性，並讓資料庫路徑、埠號、API Key 全面環境變數化，方便後續容器化部署。 | 2026-12-11 |
| **ADR-007** | Provider 整合方式 | **靜態整合 + 統一介面 + 獨立開關與抓取頻率**（不做動態外掛／Hook 系統） | 預期氣象來源僅約 2–3 個，直接在程式內明確組裝最單純好維護；同時保留 `enabled`、`fetchIntervalMinutes`、`weight` 設定與錯誤隔離，方便因應授權失效或 API 不穩時快速停用與調頻。 | 2026-12-11 |
| **ADR-008** | `apps/api` Web 框架選型 | **Hono** 搭配 `@hono/node-server` | 輕量、遵循 Web Standards（`Request`/`Response`）、TypeScript 支援極佳且原生相容 Node 24；內建 `app.request()` 方便離線整合測試，並可平順搭配 Zod 進行請求驗證與 OpenAPI 擴充。 | 2026-12-11 |
| **ADR-009** | `apps/api` SQLite 存取層選型 | **Node 24 原生 `node:sqlite`（`DatabaseSync`）**搭配版本化 SQL Migration 與強型別 Repository 層 | 專案已鎖定 Node 24（ADR-006），原生 `node:sqlite` 零外部套件與零原生 C++ 編譯依賴（避免 `better-sqlite3` 在 Docker／ARM64／樹莓派跨平台編譯風險），並由 `@types/node` 提供完整型別；搭配 `@weather/shared` Zod 驗證與薄 Repository 封裝即可滿足 4 張 MVP 資料表需求，且保留未來替換為 ORM 的抽換邊界。 | 2026-12-11 |
| **ADR-010** | 第二氣象來源與多來源融合策略 | 採用 **Open-Meteo（預設 `best_match`，逐 3 小時聚合）**作為資料背書來源，融合採 **A+B 策略（CWA 主錨點 + 背書分歧判定 + 非對稱保守備傘）**，所有門檻支援 `.env` 覆寫 | 經台灣 6 行政區（168 時段）實測，Open-Meteo 免 Key 且溫度與 CWA 高度一致（平均最大溫差約 1.46°C），適合與 CWA 形成獨立體系交叉背書；同時實測發現兩大關鍵規則須納入：(1) Open-Meteo 偶發粗網格系集 PoP 高但主模式降水量為 `0mm`，須以 `amountMm >= 0.3mm` 過濾有效看雨信號；(2) 兩來源同側共識（皆 `< 30%` 或皆 `≥ 50%`）不應降級為 `low`。主顯示在台灣以 CWA 為錨點避免平均稀釋，分歧大時保留 `sourceDetails` 供比對並觸發非對稱備傘提醒；門檻抽為選填 `.env`（`SYNTHESIS_*`、`OPEN_METEO_*`）注入純函式核心，兼顧調校彈性與未來升級 DB/UI 設定邊界。 | 2026-12-13 |
| **ADR-011** | 多品牌「電子紙裝置」管理架構與驅動抽象 | 以 **`eink_devices` 多裝置資料表**（自 `kindle_settings` 無痛遷移）搭配 **`EinkDeviceDriver` 能力旗標模型**（內建 `kindle`、`kobo`、`generic-pull` 三類驅動，預留 `standalone` 模式位），MUI 後台「Kindle 顯示器」升級為支援「新增裝置」之「電子紙裝置」分頁，既有 `/api/kindle/*` 與 `/api/render/kindle.png` 維持 100% 向後相容 | 經 Kindle PW5（SESSION-011）與 Kobo Clara 2E（SESSION-015）雙平台實機探測，兩者共性極高（皆用 `FBInk` 刷屏、皆採 `bd71828` PMIC RTC `wakealarm` + `mem` 深度休眠、橫式 `landscape-right` 方向一致），但在控制細節差異顯著：Kindle 走 `lipc` + `lab126_gui` + `curl` + 前光 `0–24`；Kobo 走先殺看門狗 `sickel` 再停 `nickel`（保留環境變數可 6 秒無重開機熱恢復）、`wget`（無 `curl`）、前光 `0–100`（`mxc_msp430.0` + 選配色溫混光 `0–10`）、以及 `moal` Wi-Fi 須搭配 `rmmod` + `/dev/ntx_io` `ioctl(208, 0/1)` 斷電方能進入 `mem` 休眠。採能力旗標（`canPush`、`canPull`、`canHotRestore`、`frontlightMax`、`hasWarmth` 等）可讓 UI 動態渲染控制項，同時兼顧無 SSH 的「純網址被動拉圖」通用裝置與正常閱讀用途 Kobo 使用者之安全還原需求。 | 2026-12-14 |
| **ADR-012** | Standalone 無伺服器獨立運作模式（Rust ARMv7 靜態代理程式） | 建立 `devices/eink-standalone/` Rust Crate，以 `armv7-unknown-linux-musleabihf`（`rust-lld` 靜態連結）產出零相依單一執行檔；採「**佈署時寫入已解析地區設定（`config.json`）** + **Open-Meteo 免 Key／選填 CWA 雙來源 ADR-010 融合** + **本機 SVG 轉 `resvg` PNG（外部可配置 `.ttf`/`.otf` 字型，預設隨附精簡開源繁體字型子集）** + **`FBInk` 刷屏** + **RTC 深度休眠循環** + **冷開機 30 秒抗幽靈觸控長按 3 秒緩衝與 `.kobo/reink-restore` 逃生門**」 | 解決自架使用者「必須 24 小時常駐伺服器」門檻。Standalone 定位為純 Serverless（接受無法即時同步行程之取捨，未來再評估心跳拉設定），故由佈署端預先解析地區座標與 CWA 資料集寫入 `config.json`，免於 Rust 端重複維護 368 鄉鎮表並天然支援全球經緯度。因 Kobo 舊版 `glibc 2.11.1` 與過舊 CA 憑證，採用 Rust `musl` 靜態執行檔＋`ureq`/`rustls`/`webpki-roots` 內嵌根憑證免疫系統相依；因 Kobo 內建中文字型為 `QTE`/`QTD` 專有混淆格式無法直接載入，採外部 `fontPaths` 設定搭配隨附開源繁體字型子集，兼顧畫質一致性、零授權風險與自訂側載字型彈性；透過 TS/Rust 共用 ADR-010 Fixture 確保雙端融合邏輯一致。 | 2026-12-14 |
| **ADR-013** | Standalone 離線地點與行程同步機制（Schedule Sync） | 採**方案 A 為主線（USB / 區網 SSH 原子推送獨立 `schedule.json` + `SIGHUP` 即時熱重載）**，Rust 端實作對齊一般模式之三層離線分段解析器（`匹配行程 → overrideLocation → config.json 靜態地點`）、跨區多目標合成與省電護欄（單輪上限 4 個不重複地點＋同縣市 CWA `F-D0047` 單輪快取），預設同步未來 **14 天**（上限 60 筆）；**方案 B（遠端 HTTPS `schedule.json` 條件拉取）**列為未來選配擴充，不直讀 `.ics` 亦不做 USB 隨身碟拖放（詳見 [04-standalone-schedule-sync-spec.md](./04-standalone-schedule-sync-spec.md)） | 兼顧 Standalone「零常駐伺服器」核心定位（有常駐 Server 者直接走 Pull 更省事）與日常換地點／跨區出差預報價值。因後端預解析所有行程座標與 `cwaDataset3Day` 寫入獨立 `schedule.json`，Rust 端零查表、零額外 Crate 即可貼近一般模式呈現跨區分段預報與行程徽章，同時隔離含 `CWA_API_KEY` 之 `config.json`；`schedule.json` 置於受保護目錄並於 `restore` 時一併刪除以保護隱私，並透過 TS/Rust 共用行程 Fixture 確保兩端重疊優先序一致。 | 2026-12-15 |

---

## 4. 後續階段待細化討論事項（不阻塞 Phase 1 啟動）

以下項目可在核心骨架與 CWA MVP 跑起來後，依實際看到的資料再行定案：

1. **進階氣象指標與呈現方式**：除降雨與溫度外，後續要納入哪些項目（如紫外線、PM2.5/AQI、濕度、體感溫度、強風）？
2. **電子紙／App 專用精簡格式**：待決定硬體規格（如螢幕解析度、黑白／三色、更新頻率）後，可於 API 新增對應的精簡 View 或直接複用 `summary` 區塊。
3. **Google Calendar 整合方式**：選擇 OAuth 串接 Google Calendar API，或透過私有 iCal (`.ics`) URL 唯讀同步（後者無須維護 OAuth 憑證，實作更輕量）。
