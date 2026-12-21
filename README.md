# reink-weather

[![npm](https://img.shields.io/npm/v/reink-weather)](https://www.npmjs.com/package/reink-weather)
[![License](https://img.shields.io/github/license/thomson1973/reink-weather)](./LICENSE)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-ARMv7%20Standalone-DEA584?logo=rust&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-%3E%3D10-F69220?logo=pnpm&logoColor=white)
![E-Ink](https://img.shields.io/badge/E--Ink-Kindle%20%26%20Kobo-222222)

> Give retired e-readers (Kindle, Kobo, and more) a second life as a schedule-aware weather dashboard — powered by multi-source forecast synthesis and confidence scoring.

**reink-weather** 是一套以「**生活節奏**」與「**除役電子紙裝置再利用**」為核心理念打造的 API-first 氣象綜合預報系統。

它整合多個氣象資料來源、依你的日常作息與行程自動切換關注地點與時段，並將預報渲染為高對比灰階電子紙看板——既可由家用主機／樹莓派集中控管多台 Kindle 與 Kobo，也支援 **Kobo & Kindle Standalone 無伺服器獨立運作模式**，讓閒置閱讀器零負擔重獲新生。

<p align="center">
  <img src="./docs/assets/kindle-preview.png" alt="reink-weather 電子紙天氣看板預覽（示範資料）" width="760" />
  <br />
  <sub>電子紙畫面渲染示意（示範資料）：整合行程跨區切換、<code>smart_day</code> 今日聚焦、CWA + Open-Meteo 分歧標記與無線 RTC 狀態頁尾</sub>
</p>

---

## 核心特色

- **生活節奏導向（Smart Day Focus & 行程感知）**
  - 內建 `smart_day` 聚焦邏輯：白天關注今日剩餘時段，晚間（預設 `21:00` 起）自動切換「明日預報」；無行程的深夜時段（預設 `00:00–06:00`）不干擾高低溫與帶傘決策。
  - **行程優先地區解析**：有行程時自動切換行程區域預報，無行程平滑回退至預設地區，涵蓋台灣 22 縣市與 368 鄉鎮市區。
- **多資料源背書融合與信心指數（ADR-010）**
  - 整合 **中央氣象署（CWA Open Data）** 與 **Open-Meteo**（免 API Key，支援全球經緯度），採主錨點搭配背書來源交叉比對。
  - 自動計算信心等級（`high` / `medium` / `low`）、過濾毛毛雨雜訊，並在跨決策線分歧時觸發非對稱保守備傘提醒與分歧標記；單一來源異常時自動降級。
- **多品牌電子紙與三種運作模式（ADR-011 & ADR-012）**
  - **多解析度向量渲染**：純向量 SVG 搭配 `@resvg/resvg-js`（或裝置端純 Rust `resvg`）輸出高對比 8-bit 灰階 PNG，內建 `kindle-pw5`、`kobo-clara-2e`、`kobo-libra-2`、通用 6"/8" 規格與自訂尺寸（`400–3000 px`），自動支援橫／直式旋轉。
  - **實機驗證多品牌支援**：支援 **Kindle**（Paperwhite 5 實機驗證）、**Kobo**（Clara 2E 實機驗證，含前光＋ComfortLight 色溫與 **6 秒無重開機熱恢復**）及**通用純網址裝置**（`generic-pull`）。
  - **Kobo & Kindle Standalone 無伺服器模式（ADR-012 & ADR-013）**：雙品牌共用單一 `~3.2 MB` 靜態 Rust ARMv7 執行檔（免 Docker 交叉編譯），不需常駐伺服器、僅連 Wi-Fi 即可獨立抓預報、本機渲染與純電池 RTC 深度休眠；支援 **USB 喚醒離線地點與未來 14 天行程同步（`schedule.json` + `SIGHUP` 即時熱重載、單輪 4 地點上限與同縣市 CWA 快取）**、預設**安全常駐模式（不安裝開機自啟、重開機即可回到原廠介面，不改動 Kindle 唯讀系統）**、雙端環境檢測、可選安全試驗模式與一鍵還原抹除金鑰／行程隱私。
- **API-first 與 MUI 管理後台**
  - Hono REST API + Node.js 原生 `node:sqlite`（WAL 模式、SD 卡友善低頻維護，零 C++ 編譯依賴），單一行程即可同時托管 API 與 React + MUI 後台。

---

## 電子紙運作模式一覽

| 運作模式 | 需要常駐伺服器 | 適用裝置 | 典型情境與特色 | 詳細文件 |
| --- | :---: | --- | --- | --- |
| **USB / SSH Push** | 是 | Kindle / Kobo | 固定插電桌邊機、開發除錯；支援即時推圖、前光／色溫與行程切換 | [電子紙裝置指南](./docs/guides/eink-devices.md) |
| **Server-backed 無線 RTC Pull** | 是 | Kindle / Kobo / 通用網址 | 家有 NAS／樹莓派；純電池深度休眠定時拉圖、夜間長休眠、後台行程即時生效 | [電子紙裝置指南](./docs/guides/eink-devices.md) |
| **Standalone 無伺服器模式** | **否（僅需 Wi-Fi）** | Kobo / Kindle（ARMv7） | **零常駐主機**；雙品牌共用 Rust 單檔、預設安全常駐（重開即回原廠）、免 Key 即可跑、內建雙端檢測與安全試驗 | [Standalone 指南](./docs/guides/standalone-kobo.md) |

> 想加入其他解析度或新品牌電子紙？支援「免改程式自訂尺寸／純網址」、「2 檔新增內建 Profile」與「實作 `EinkDeviceDriver`」三種擴充層級，步驟見 [電子紙裝置使用與擴充指南](./docs/guides/eink-devices.md#3-如何自行新增裝置描述由淺入深三層級)。

---

## 系統架構與目錄結構

採用 **pnpm Monorepo**（`apps/*` → `packages/core` → `packages/shared`），並於 `devices/` 獨立維護裝置端無伺服器 Rust 代理：

```text
reink-weather/
├── packages/
│   ├── shared/              # (@weather/shared) 共用型別、Zod Schema、台灣 368 鄉鎮對照、電子紙裝置規格
│   ├── core/                # (@weather/core) CWA / Open-Meteo Providers、ADR-010 融合引擎、行程解析
│   └── cli/                 # (reink-weather) 單一 npm / npx 套件封裝、統一 CLI 與內建預編譯 Standalone 資產
├── apps/
│   ├── api/                 # (@weather/api) Hono REST API、node:sqlite、多解析度 PNG 渲染與多品牌裝置控制
│   └── web/                 # (@weather/web) Vite + React + MUI 後台（預報、地區、行程、來源、電子紙裝置）
├── devices/
│   └── eink-standalone/     # (reink-standalone) Kobo / Kindle 共用無伺服器 Rust ARMv7 執行檔、繁體字型子集與 udev
├── scripts/
│   ├── kindle.mjs           # Kindle SSH 推圖、定時同步、Kiosk / Restore / Status CLI
│   └── standalone.mjs       # Kobo / Kindle Standalone 雙端環境檢測、安全常駐／試驗佈署與還原 CLI
├── docs/                    # 使用指南（docs/guides/）、架構與 ADR 設計文件
├── .github/workflows/       # CI 驗證與 npm / GitHub Releases 自動交叉編譯發版
├── .env.example             # 環境變數設定範本
└── .nvmrc                   # Node.js 24
```

---

## 快速開始

### 方式一：直接啟動（最簡單・免下載原始碼、免安裝 Rust）

1. 安裝 **Node.js 24**（`>= 24.0.0`，可至 [nodejs.org](https://nodejs.org/) 下載）。
2. 在終端機**擇一**方式啟動：

- **免安裝直接執行（一次性快速體驗）**：
  ```bash
  npx reink-weather
  ```
- **安裝到本機（常使用推薦，啟動較快）**：
  ```bash
  # 首次安裝（只需執行一次）
  npm install -g reink-weather
  ```
  ```bash
  # 之後每次啟動執行
  reink-weather
  ```
  ```bash
  # 更新至最新版（有更新版時才需執行）
  npm install -g reink-weather@latest
  ```

3. 打開瀏覽器前往 **`http://localhost:3000`**，即可透過網頁介面設定地區、行程、預覽預報並一鍵佈署 Kindle／Kobo！

> **氣象來源與台灣中央氣象署授權碼**：預設免金鑰即可直接使用 **Open-Meteo**。若要整合台灣中央氣象署官方預報（雙來源背書融合），**無需修改任何設定檔或重啟**——直接在網頁後台前往「**氣象來源**」，點選連結免費取得 [氣象資料開放平臺](https://opendata.cwa.gov.tw/) 授權碼並貼上儲存即可立即生效（Standalone 佈署也會自動沿用）。進階使用者亦可於 `~/.reink-weather/.env`（或目前目錄 `.env`）設定 `CWA_API_KEY`。設定與資料庫均保存在本機 `~/.reink-weather`。

<details>
<summary><strong>進階用法：CLI 選項、Standalone 與 Kindle 命令列指令（選用）</strong></summary>

```bash
# 自訂埠號或資料目錄
npx reink-weather --port 3000 --data-dir ~/.reink-weather

# Standalone 無伺服器模式一鍵檢測、佈署、同步行程與安全還原（免安裝 Rust）
npx reink-weather standalone preflight --driver kindle --host kindle-usb
npx reink-weather standalone deploy --driver kindle --host kindle-usb --location tw-taipei-daan
npx reink-weather standalone sync-schedule --driver kindle --host kindle-usb
npx reink-weather standalone status --driver kindle --host kindle-usb
npx reink-weather standalone restore --driver kindle --host kindle-usb

# Kindle USB/SSH 推圖與控制
npx reink-weather kindle status --host kindle-usb
npx reink-weather kindle push --host kindle-usb

# 檢視完整選項說明
npx reink-weather --help
```

</details>

### 方式二：從原始碼開發與建置

#### 環境需求

- **Node.js `>= 24.0.0`**（建議搭配 `nvm use`）與 **pnpm `>= 10.0.0`**
- *（選配，僅自行交叉編譯 Standalone ARMv7 執行檔時需要）* **Rust 工具鏈**搭配 `rustup target add armv7-unknown-linux-musleabihf`（使用 `rust-lld`，免 Docker）

#### 安裝與啟動

```bash
# 1. 切換 Node 24、安裝依賴並建立本機設定
nvm use
pnpm install
cp .env.example .env

# 2. 開發模式（同時啟動 API http://localhost:3000 與 Web 後台 http://localhost:5173）
pnpm dev

# 3. 正式環境單一服務模式（建置後於 http://localhost:3000 同時提供 API 與後台）
pnpm build
pnpm start
```

> 編輯 `.env` 填入 `CWA_API_KEY`；若暫無金鑰，系統亦可直接透過免金鑰的 **Open-Meteo** 運作。

### 常用指令

```bash
pnpm typecheck                  # 全專案 TypeScript 型別檢查
pnpm test                       # 全專案 Vitest 測試（100% 離線可跑）
pnpm verify:cwa 臺北市大安區     # 手動實網驗證 CWA 預報
pnpm verify:open-meteo 臺北市大安區

# Kindle CLI（需設定免密碼 SSH alias）
pnpm kindle:status
pnpm kindle:push
pnpm kindle:kiosk --push
pnpm kindle:restore

# Kobo / Kindle Standalone CLI（預設採安全常駐模式，重開即回原廠，詳見 Standalone 指南）
pnpm standalone:build
pnpm standalone:preflight -- --host kobo
pnpm standalone:preflight -- --driver kindle --host kindle-usb
pnpm standalone:deploy -- --driver kindle --host kindle-usb --location tw-taipei-daan
pnpm standalone:sync-schedule -- --driver kindle --host kindle-usb
pnpm standalone:status -- --driver kindle --host kindle-usb
pnpm standalone:restore -- --driver kindle --host kindle-usb
```

---

## 完整文件索引

為保持 README 精簡，各主題之完整操作步驟與參考對照請查閱以下文件：

- **[電子紙裝置使用與擴充指南](./docs/guides/eink-devices.md)**：內建解析度目錄、Kindle / Kobo SSH 與 `FBInk` 事前準備、以及**如何自行新增自訂尺寸／內建 Profile／新品牌驅動**。
- **[Kobo / Kindle Standalone 無伺服器獨立運作指南](./docs/guides/standalone-kobo.md)**：免 Docker ARMv7 交叉編譯、雙端環境檢測、安全常駐模式、可選安全試驗與安全還原／逃生門完整流程。
- **[部署指引、環境變數與 API 端點參考](./docs/guides/deployment-and-reference.md)**：單一服務／樹莓派 `rsync` 部署注意事項、完整 `.env` 變數表與全套 REST API 端點清單。
- **架構與設計紀錄**：[需求定案與 ADR（ADR-001~013）](./docs/00-discussion-draft.md)｜[系統架構設計](./docs/01-architecture-draft.md)｜[Standalone 設計提案](./docs/03-standalone-mode-proposal.md)｜[Standalone 行程同步規格](./docs/04-standalone-schedule-sync-spec.md)｜[開發里程碑](./docs/02-roadmap-and-sessions.md)。

---

## 未來規劃（Roadmap・選配延伸）

- **Standalone 遠端 HTTPS 行程同步（方案 B，選配）**：延續 ADR-013 `schedule.json` 契約，支援透過遠端 HTTPS（ETag/304）免插線同步出差行程（見規格書 §8）。
- **Docker 範本與 Compose（低優先）**：提供參考 `Dockerfile`／`docker-compose.yml`，方便 NAS 與樹莓派 24/7 常駐部署。
- **更多裝置延伸**：6 吋機選配大字版型、社群回報之其他電子紙機型 Profile（詳見 [開發里程碑](./docs/02-roadmap-and-sessions.md)）。

---

## 資料來源與第三方授權聲明

### 氣象資料來源
- **中央氣象署開放資料（CWA Open Data）**：依「[政府資料開放授權條款－第 1 版](https://data.gov.tw/license)」（OGDL-Taiwan-1.0）使用，資料來源為交通部中央氣象署。
- **Open-Meteo**：Weather data by [Open-Meteo.com](https://open-meteo.com/)（非商業用途依 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授權；商業用途請參閱 Open-Meteo 官方條款）。

### 第三方套件、字型與裝置工具
- 本專案原始碼採 **MIT License**。相依套件於安裝／編譯時依各自授權條款使用（其中 Node 端 `@resvg/resvg-js` 與 Rust 端 `resvg` 皆採 **MPL-2.0** 檔案層級弱著佐權授權，未經修改直接作為相依套件使用不影響本專案之 MIT 授權）。
- `devices/eink-standalone/assets/fonts/` 隨附之精簡繁體中文字型子集衍生自 **Google Noto Sans CJK TC**，依 **[SIL Open Font License 1.1](./devices/eink-standalone/assets/fonts/OFL-1.1.txt)** 授權（重製方式與自訂字型說明見 [字型說明](./devices/eink-standalone/assets/fonts/README.md)）。
- 裝置端繪圖工具（如 `FBInk`）與伺服器端系統中文字型（如 macOS PingFang / Linux Noto Sans CJK）由使用者執行環境自行提供，不包含於本版本庫內。

---

## 適用範圍與免責聲明

本專案為個人與社群導向之開源工具，僅於有限之實體裝置與韌體環境（如 Kindle Paperwhite 5、Kobo Clara 2E）完成測試，無法保證適用於所有機型、系統版本或網路環境。部分功能涉及裝置 SSH、系統權限或電源管理操作，使用前請先了解操作內容、做好必要備份並自行評估適用性；另本專案呈現之氣象資訊源自第三方公開資料並經演算法彙整，僅供日常參考。本軟體依 [MIT License](./LICENSE) 以「現況（AS IS）」提供，不附帶任何明示或默示保證。

---

## License

本專案原始碼以 [MIT License](./LICENSE) 釋出。

### Local Backup Rotation (`Invoke-BackupRotation`)

Serverless local-only rotation for `reink-pw5-ops.ps1` (direct SSH/SCP to Kindle, no backend server). Keeps the newest `$KeepBackups` local archives by `LastWriteTime` (`0` skips rotation); remote Kindle backup pruning stays separate.

~~~powershell
# Preview first (no files deleted)
Invoke-BackupRotation -BackupDir "<backups-dir>" -Filter "<archive-pattern>" -KeepBackups 5 -DryRun -Verbose

# Use inside sync-config after confirming dry-run output
if ($KeepBackups -gt 0) {
    Invoke-BackupRotation -BackupDir "<backups-dir>" -Filter "<archive-pattern>" -KeepBackups $KeepBackups -DryRun:$DryRun
}
~~~

- **Hygiene**: Keep `.env`, `config.json`, `config.baseline.json`, `*.log`, and backup archives out of Git via `.gitignore`; save scripts as UTF-8 without BOM.
