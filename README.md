# reink-weather

[![License](https://img.shields.io/github/license/thomson1973/reink-weather)](./LICENSE)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-%3E%3D10-F69220?logo=pnpm&logoColor=white)
![E-Ink](https://img.shields.io/badge/E--Ink-Kindle%20Ready-222222)

> Give retired e-readers (Kindle, Kobo, and more) a second life as a schedule-aware weather dashboard — powered by multi-source forecast synthesis and confidence scoring.

**reink-weather** 是一套以「**生活節奏**」與「**除役電子紙裝置再利用**」為核心理念打造的 API-first 氣象綜合預報系統。

它整合多個氣象資料來源、依你的日常作息與行程自動切換關注地點與時段，並將預報渲染為高對比灰階電子紙看板，讓閒置或除役的電子書閱讀器重獲新生，成為低功耗、不刺眼的桌面天氣顯示器。

<p align="center">
  <img src="./docs/assets/kindle-preview.png" alt="reink-weather Kindle 電子紙天氣看板預覽（示範資料）" width="760" />
  <br />
  <sub>電子紙畫面渲染示意（示範資料）：整合行程跨區切換、<code>smart_day</code> 今日聚焦、CWA + Open-Meteo 分歧標記與無線 RTC Pull 狀態頁尾</sub>
</p>

---

## 核心特色

- **生活節奏導向（Smart Day Focus & 行程感知）**
  - 內建 `smart_day` 聚焦邏輯：白天關注今日剩餘活動時段，晚間（預設 `21:00` 起，可於 `.env` 調整）自動切換為「明日預報」；無行程的深夜時段（預設 `00:00–06:00`）不干擾主摘要高低溫與帶傘決策，有行程時則自動納入。
  - **行程優先地區解析**：查詢區間內有行程時自動切換該行程區域預報，無行程時平滑回退至預設地區，支援台灣 22 縣市與 368 鄉鎮市區。
- **多資料源背書融合與信心指數（Multi-Source Corroboration）**
  - 整合 **中央氣象署（CWA Open Data）** 與 **Open-Meteo**（免 API Key），採主錨點搭配背書來源交叉比對策略（ADR-010）。
  - 自動計算各時段與摘要的信心等級（`high` / `medium` / `low`），過濾微弱毛毛雨雜訊，並在多來源跨決策線分歧時觸發非對稱保守備傘提醒與精簡分歧標記。
  - 各資料源獨立快取、獨立啟停、獨立更新頻率與錯誤隔離，任一來源異常時自動優雅降級。
- **除役電子紙裝置再利用（目前支援 Kindle，架構相容 Kobo 等終端）**
  - 純 TypeScript 向量 SVG 搭配 `@resvg/resvg-js` 輸出高對比 8-bit 灰階 PNG，零瀏覽器依賴，支援橫式（左／右）與直式自動旋轉。
  - **USB SSH Push / Kiosk 模式**：透過 CLI 或 Web 後台一鍵喚醒、推圖、調整前光與切換純顯示／恢復正常閱讀。
  - **超省電無線 RTC Pull 模式**：Kindle 拔除 USB 純電池運作，利用硬體 RTC 深度休眠定時喚醒拉圖、夜間長休眠，並具備後台遠端停止（`X-Kindle-Pull-Action: stop`）與多重本機斷網逃生門（USB 重插、`STOP` 旗標檔、連續失敗上限、短週期測試輪次）。
- **API-first 與 MUI 管理後台**
  - 輕量 Hono REST API + Node.js 原生 `node:sqlite`（零原生 C++ 編譯依賴），採 WAL 模式搭配每日低頻自動清理（手動自訂行程結束後預設保留 7 天，可透過 `.env` 調整天數或停用，並同步清理廢棄快取；無過期資料時零寫入且不自動 `VACUUM`），適合樹莓派等單板電腦長期運行。
  - React + MUI 管理後台：包含綜合預報檢視、預設地區管理、行程管理、氣象來源開關與權重設定、以及電子紙顯示器控制與即時所見即所得預覽。

---

## 系統架構與目錄結構

採用 **pnpm Monorepo**，依賴方向由外向內單向收斂（`apps/*` → `packages/core` → `packages/shared`）：

```text
reink-weather/
├── packages/
│   ├── shared/          # (@weather/shared) 共用 TypeScript 型別、Zod Schema、台灣 368 鄉鎮市區對照表
│   └── core/            # (@weather/core) CWA / Open-Meteo Providers、多來源綜合引擎、生活建議、行程解析
├── apps/
│   ├── api/             # (@weather/api) Hono REST API、node:sqlite 儲存與快取、電子紙 PNG 渲染與裝置控制
│   └── web/             # (@weather/web) Vite + React + MUI 後台管理介面
├── scripts/
│   └── kindle.mjs       # Kindle SSH 推圖、定時同步、Kiosk / Restore / Status CLI
├── docs/                # 需求設計基線（ADR）、系統架構與里程碑文件
├── .env.example         # 環境變數設定範本
└── .nvmrc               # Node.js 24
```

更完整的設計決策與架構圖請參閱 [docs/00-discussion-draft.md](./docs/00-discussion-draft.md) 與 [docs/01-architecture-draft.md](./docs/01-architecture-draft.md)。

---

## 快速開始

### 環境需求

- **Node.js `>= 24.0.0`**（本專案使用 Node 24 原生 `node:sqlite`，建議搭配 `nvm use`）
- **pnpm `>= 10.0.0`**

### 安裝與設定

```bash
# 1. 切換至 Node 24 並安裝相依套件
nvm use
pnpm install

# 2. 複製環境變數範本並填入本機設定
cp .env.example .env
```

編輯 `.env`（此檔案已納入 `.gitignore`，切勿提交版控）：

- 若需使用中央氣象署預報，請向 [氣象資料開放平臺](https://opendata.cwa.gov.tw/) 申請授權碼並填入 `CWA_API_KEY`。
- 若暫無 CWA 金鑰，系統仍可透過免金鑰的 **Open-Meteo** 來源運作（可在後台「氣象來源」分頁停用 CWA）。

### 啟動開發伺服器

```bash
# 同時啟動 API (預設 http://localhost:3000) 與 Web 後台 (http://localhost:5173)
pnpm dev
```

亦可分別啟動：

```bash
pnpm dev:api
pnpm dev:web
```

### 常用指令

```bash
pnpm typecheck          # 全專案 TypeScript 型別檢查
pnpm test               # 全專案 Vitest 單元與整合測試（100% 離線可跑）
pnpm build              # 建置所有套件與前端靜態產物
pnpm start              # 以 Production 模式啟動單一整合服務（API + 已建置之 Web 後台）

# 手動實網驗證氣象來源
pnpm verify:cwa 臺北市大安區
pnpm verify:open-meteo 臺北市大安區

# Kindle CLI 控制（需預先配置免密碼 SSH alias）
pnpm kindle:status
pnpm kindle:push
pnpm kindle:watch
pnpm kindle:kiosk --push
pnpm kindle:restore
```

---

## 建置與基本部署（Production）

### 單一服務模式（預設）

執行建置後，透過 `pnpm start` 即可由**單一 Node.js 24 行程**同時提供 `/api/*` REST API 與 `apps/web/dist` 管理後台，無需額外架設 Nginx 或獨立前端伺服器：

```bash
# 1. 建置 shared / core / api 與 web 前端靜態檔
pnpm build

# 2. 啟動 Production 服務（預設監聽 http://0.0.0.0:3000）
pnpm start
```

啟動後直接開啟 `http://localhost:3000`（或區網 IP）即可進入 MUI 管理後台；若希望改由 Nginx / Caddy 等反向代理自行托管前端靜態檔，可於 `.env` 設定 `WEB_DIST_DIR=false` 關閉內建靜態托管。

### Linux／樹莓派基本部署指引

> 註：以下為標準 Node.js 24 單機部署流程；針對樹莓派之完整 `systemd` 與 Docker Compose 範本將於實機驗證後補齊。

1. **方式一：於目標主機直接建置（最單純）**
   ```bash
   git clone <your-repo-url> reink-weather
   cd reink-weather
   pnpm install --frozen-lockfile
   cp .env.example .env   # 依目標環境填入 CWA_API_KEY、DATABASE_PATH 等設定
   pnpm build
   pnpm start
   ```
2. **方式二：本機建置後以 `rsync` 同步至目標主機（適合記憶體有限之單板電腦）**
   - 先於開發機執行 `pnpm build`，再將專案與建置產物（`packages/*/dist`、`apps/*/dist`）同步至目標主機，**務必排除 `node_modules`、`.env` 與 SQLite 資料庫檔**：
     ```bash
     rsync -avz --delete \
       --exclude node_modules \
       --exclude .git \
       --exclude .env \
       --exclude data/ \
       --exclude '*.sqlite*' \
       ./ <user>@<host>:~/reink-weather/
     ```
   - 接著於目標主機安裝正式環境相依套件並啟動：
     ```bash
     cd ~/reink-weather
     pnpm install --prod --frozen-lockfile
     pnpm start
     ```

**跨機與 Linux 部署注意事項**：

- **切勿直接複製 `node_modules`**：`@resvg/resvg-js` 依賴對應作業系統與 CPU 架構（如 macOS arm64 vs Raspberry Pi Linux arm64）之原生 binary，請務必於目標主機執行 `pnpm install`。
- **Linux 中文字型**：Linux / Raspberry Pi OS 預設多不含中文字型，渲染電子紙 PNG 前請先安裝系統中文字型（例如 Debian / Raspberry Pi OS：`sudo apt install fonts-noto-cjk`），或於 `.env` 指定 `KINDLE_FONT_PATH`。
- **資料庫固定路徑**：建議於正式環境 `.env` 將 `DATABASE_PATH` 設為絕對路徑（例如 `/var/lib/reink-weather/weather.sqlite` 或專案目錄外的固定資料夾），避免更新程式或變換啟動目錄時寫入不同資料庫。
- **常駐背景執行**：可搭配 `systemd`、`pm2` 或 `tmux` 常駐執行 `pnpm start`（支援 `SIGINT` / `SIGTERM` 優雅關閉排程與 SQLite 連線）。

---

## 環境變數說明

所有環境、網路、融合門檻與電子紙裝置參數皆可透過 `.env` 設定，完整清單與預設值請見 [`.env.example`](./.env.example)：

| 類別 | 常見變數 | 說明 |
| --- | --- | --- |
| **氣象來源** | `CWA_API_KEY`、`CWA_TOWNSHIP_MODE`、`OPEN_METEO_MODEL`、`OPEN_METEO_DRIZZLE_MAX_MM` | CWA 授權碼與預報模式（`3d`/`7d`/`3d+7d`）、Open-Meteo 模型與毛毛雨過濾門檻 |
| **融合與作息** | `SYNTHESIS_PRIMARY_PROVIDER`、`SYNTHESIS_CONFIDENCE_*`、`SYNTHESIS_TOMORROW_SWITCH_HOUR`、`SYNTHESIS_OVERNIGHT_END_HOUR` | 主錨點、分歧門檻與 `smart_day` 晚間切換／深夜排除時段 |
| **服務與資料庫** | `HOST`、`PORT`、`CORS_ORIGIN`、`DATABASE_PATH`、`WEB_DIST_DIR`、`SCHEDULE_EVENT_RETENTION_DAYS`、`VITE_API_TARGET` | API 監聽位址、CORS、SQLite 路徑、內建 Web 靜態檔目錄（預設自動偵測 `apps/web/dist`，`false` 停用）、手動自訂行程保留天數（預設 `7`，`0` 停用）與前端開發代理 |
| **電子紙控制** | `KINDLE_CONTROL_ENABLED`、`KINDLE_ALLOWED_HOSTS`、`KINDLE_SSH_HOST`、`KINDLE_SSH_TIMEOUT_MS`、`KINDLE_FBINK_BIN`、`KINDLE_PULL_REMOTE_DIR`、`KINDLE_FONT_PATH` | SSH 白名單、開關、裝置路徑與自訂 CJK 字型檔路徑 |

> **安全提醒**：若將 API 部署於非個人區域網路環境，請將 `KINDLE_CONTROL_ENABLED=false` 關閉遠端 SSH 控制端點，並限制 `CORS_ORIGIN`。

---

## 主要 API 端點

| 方法 | 路徑 | 說明 |
| --- | --- | --- |
| `GET` | `/api/health` | 服務健康狀態檢查 |
| `GET` | `/api/locations` | 查詢台灣縣市與鄉鎮市區目錄 |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/default-locations` | 管理預設關注地區與主預設排序 |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/schedule-events` | 管理日曆行程（影響預報地區解析） |
| `GET` / `PATCH` | `/api/providers` | 檢視與調整氣象來源啟停、抓取頻率與權重 |
| `GET` | `/api/forecast` | 取得綜合預報（支援 `locationId`、`startTime`、`endTime`、`summaryMode`、`refresh`） |
| `GET` | `/api/render/kindle.png` | 輸出高對比灰階電子紙 PNG（支援 `orientation`、`preview`、`mode=pull` 遙測與回應標頭） |
| `GET` / `PATCH` | `/api/kindle/settings` | 讀寫電子紙顯示方向、推圖排程與無線 Pull 設定 |
| `GET` | `/api/kindle/status` | 查詢連線裝置電量、電源與 UI 狀態 |
| `POST` | `/api/kindle/{push,kiosk,restore}`、`PATCH /api/kindle/light` | 遠端推圖、切換 Kiosk / Restore 與前光亮度 |
| `POST` | `/api/kindle/pull/{start,stop,report}` | 啟動／停止超省電無線 RTC Pull 模式與裝置心跳上報 |

---

## 資料來源與第三方授權聲明

### 氣象資料來源
- **中央氣象署開放資料（CWA Open Data）**：依「[政府資料開放授權條款－第 1 版](https://data.gov.tw/license)」（OGDL-Taiwan-1.0）使用，資料來源為交通部中央氣象署。
- **Open-Meteo**：Weather data by [Open-Meteo.com](https://open-meteo.com/)（非商業用途依 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授權；若用於商業服務請參閱 Open-Meteo 官方授權條款）。

### 第三方套件與裝置工具
- 本專案原始碼採 **MIT License**，相依之 npm 套件並未打包於此版本庫中，安裝時請依各套件自身授權條款使用（其中 `@resvg/resvg-js` 採用 **MPL-2.0** 檔案層級弱著佐權授權，未經修改直接作為相依套件使用不影響本專案之 MIT 授權）。
- 電子紙繪圖工具（如裝置端之 `FBInk`）與系統中文字型（如 macOS PingFang / Linux Noto Sans CJK）均由使用者執行環境自行提供，不包含於本版本庫內。

---

## License

本專案原始碼以 [MIT License](./LICENSE) 釋出。
