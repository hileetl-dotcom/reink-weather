> **歷史歸檔說明**：本文件保留部分舊版 Node.js 伺服器／SSH 控管紀錄供對照；目前 `reink-weather` 以 Kindle 端 Standalone（`lipc` + `open-meteo` + `fbink`）為主，不需自建後端。

# 部署指引、環境變數與 API 端點參考

本文件彙整 `reink-weather` 的正式環境部署方式、完整 `.env` 環境變數說明，以及 REST API 端點一覽。

---

## 1. 建置與部署（Production）

### `npx reink-weather` 單一套件模式（推薦・免 clone／免編譯）

只需安裝 **Node.js `>= 24.0.0`**，無需 `git clone`、無需 `pnpm`，也無需安裝 Rust 交叉編譯工具鏈：

```bash
# 直接啟動（或透過 npm install -g reink-weather 全域安裝）
npx reink-weather

# 指定連接埠與持久化目錄（預設為 ~/.reink-weather）
npx reink-weather --port 3000 --data-dir ~/.reink-weather
```

- **資料持久化**：預設將 SQLite 寫入 `~/.reink-weather/weather.sqlite`，不會因 `npx` 清除暫存而遺失地區、行程或裝置設定；可透過 `--data-dir`、`--db`、`REINK_DATA_DIR` 或 `DATABASE_PATH` 覆寫。
- **`.env` 載入順序**：系統依序載入 `--env-file`（若有）→ 當前目錄 `.env` → `~/.reink-weather/.env`（不覆蓋已存在之 Shell 環境變數）。
- **內建資產**：套件已隨附建置完成之 MUI 管理後台、預編譯 Kobo/Kindle 共用 ARMv7 靜態 `reink-standalone` 執行檔、`udev` 範本與精簡繁體字型子集（Linux 若無系統中文字型，伺服器端 PNG 渲染亦會自動回退使用內建字型子集）。
- **統一 CLI 子指令**：`npx reink-weather standalone <preflight|deploy|sync-schedule|status|restore>` 與 `npx reink-weather kindle <push|watch|kiosk|restore|status>`。
- **維護者本機發佈至 npm（2FA，免於 CI 存放 `NPM_TOKEN`）**：
  ```bash
  # 1. 一次執行 ARMv7 交叉編譯、型別檢查、CLI 封裝、全套 TS/Rust 測試與 tarball 內容檢視
  pnpm release:check

  # 2. 確認 packages/cli/package.json 版號無誤後，由本機 2FA 發佈至 npm
  npm publish ./packages/cli --access public
  ```

### 單一服務模式（從原始碼建置）

執行建置後，透過 `pnpm start` 即可由**單一 Node.js 24 行程**同時提供 `/api/*` REST API 與 `apps/web/dist` MUI 管理後台，無需額外架設 Nginx 或獨立前端伺服器：

```bash
# 1. 建置 shared / core / api 與 web 前端靜態檔
pnpm build

# 2. 啟動 Production 服務（預設監聽 http://0.0.0.0:3000）
pnpm start
```

啟動後直接開啟 `http://localhost:3000`（或區網 IP）即可進入管理後台；若希望改由 Nginx / Caddy 等反向代理自行托管前端靜態檔，可於 `.env` 設定 `WEB_DIST_DIR=false` 關閉內建靜態托管。

### Linux／樹莓派部署指引

> 註：以下為標準 Node.js 24 單機部署流程；針對樹莓派之 `systemd` 與 Docker Compose 範本預計於後續版本補齊。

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
       --exclude devices/eink-standalone/target \
       ./ <user>@<host>:~/reink-weather/
     ```
   - 接著於目標主機安裝正式環境相依套件並啟動：
     ```bash
     cd ~/reink-weather
     pnpm install --prod --frozen-lockfile
     pnpm start
     ```

### 跨機與 Linux 部署注意事項

- **切勿直接複製 `node_modules`**：`@resvg/resvg-js` 依賴對應作業系統與 CPU 架構（如 macOS arm64 vs Raspberry Pi Linux arm64）之原生 binary，請務必於目標主機執行 `pnpm install`。
- **Linux 中文字型**：Linux / Raspberry Pi OS 預設多不含中文字型，伺服器端渲染電子紙 PNG 前請先安裝系統中文字型（例如 Debian / Raspberry Pi OS：`sudo apt install fonts-noto-cjk`），或於 `.env` 指定 `KINDLE_FONT_PATH`。
- **資料庫固定路徑**：建議於正式環境 `.env` 將 `DATABASE_PATH` 設為絕對路徑（例如 `/var/lib/reink-weather/weather.sqlite`），避免更新程式或變換啟動目錄時寫入不同資料庫。
- **常駐背景執行**：可搭配 `systemd`、`pm2` 或 `tmux` 常駐執行 `pnpm start`（支援 `SIGINT` / `SIGTERM` 優雅關閉排程與 SQLite 連線）。

---

## 2. 環境變數說明

所有設定皆可透過 `.env` 調整，完整清單與預設值請見 [`.env.example`](../../.env.example)：

| 類別 | 常見變數 | 說明 |
| --- | --- | --- |
| **氣象來源** | `CWA_API_KEY`、`CWA_TOWNSHIP_MODE`、`OPEN_METEO_MODEL`、`OPEN_METEO_DRIZZLE_MAX_MM` | CWA 授權碼與預報模式（`3d`/`7d`/`3d+7d`）、Open-Meteo 模型與毛毛雨過濾門檻 |
| **融合與作息** | `SYNTHESIS_PRIMARY_PROVIDER`、`SYNTHESIS_CONFIDENCE_*`、`SYNTHESIS_TOMORROW_SWITCH_HOUR`、`SYNTHESIS_OVERNIGHT_END_HOUR` | 主錨點、分歧門檻與 `smart_day` 晚間切換（預設 `21`）／深夜排除結束時段（預設 `6`） |
| **服務與資料庫** | `HOST`、`PORT`、`CORS_ORIGIN`、`DATABASE_PATH`、`WEB_DIST_DIR`、`SCHEDULE_EVENT_RETENTION_DAYS`、`VITE_API_TARGET` | API 監聽位址、CORS、SQLite 路徑、內建 Web 靜態檔目錄（預設自動偵測 `apps/web/dist`，`false` 停用）、手動自訂行程保留天數（預設 `7`，`0` 停用）與前端開發代理 |
| **多品牌電子紙控制** | `EINK_CONTROL_ENABLED`、`EINK_ALLOWED_HOSTS`、`EINK_SSH_CONFIG_PATH`、`EINK_SSH_TIMEOUT_MS` | 全域 SSH 控制開關、選填主機白名單（未設或 `*` 時允許自由輸入並讀取 `~/.ssh/config` 建議）、SSH 逾時 |
| **Kindle 專用／向下相容** | `KINDLE_CONTROL_ENABLED`、`KINDLE_ALLOWED_HOSTS`、`KINDLE_SSH_HOST`、`KINDLE_FBINK_BIN`、`KINDLE_PULL_REMOTE_DIR`、`KINDLE_FONT_PATH` 等 | 既有 Kindle 環境變數與自訂伺服器端 CJK 字型檔路徑（與 `EINK_*` 100% 向下相容） |
| **Standalone 佈署（Kobo）** | `KOBO_SSH_HOST`、`STANDALONE_BINARY_PATH`、`STANDALONE_FONTS_DIR`、`STANDALONE_UDEV_DIR` | 預設 Kobo SSH 別名與 ARMv7 靜態執行檔／字型子集／`udev` 範本路徑覆寫 |

> **安全提醒**：若將 API 部署於非個人區域網路環境，請將 `EINK_CONTROL_ENABLED=false`（與 `KINDLE_CONTROL_ENABLED=false`）關閉遠端 SSH 控制端點，並限制 `CORS_ORIGIN`。

---

## 3. 主要 REST API 端點

### 基礎、預報與行程管理

| 方法 | 路徑 | 說明 |
| --- | --- | --- |
| `GET` | `/api/health` | 服務健康狀態檢查 |
| `GET` | `/api/locations`、`/api/locations/:countyId/townships` | 查詢台灣 22 縣市與 368 鄉鎮市區目錄 |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/default-locations` | 管理預設關注地區與主預設排序 |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/schedule-events` | 管理日曆行程（影響預報地區解析） |
| `GET` / `PATCH` | `/api/providers` | 檢視與調整氣象來源啟停、抓取頻率與權重 |
| `GET` | `/api/forecast` | 取得綜合預報（支援 `locationId`、`startTime`、`endTime`、`summaryMode`、`refresh`） |

### 多解析度電子紙渲染

| 方法 | 路徑 | 說明 |
| --- | --- | --- |
| `GET` | `/api/render/profiles` | 取得系統內建電子紙解析度規格清單 |
| `GET` | `/api/render/eink.png` | 輸出高對比灰階電子紙 PNG（支援 `deviceId`、`device`、`width`、`height`、`orientation`、`preview`、`hours`、`locationId`、`mode=pull` 遙測與回應標頭） |
| `GET` | `/api/render/kindle.png` | Kindle Paperwhite 5 專用渲染端點（保留 100% 向下相容） |

### 多品牌電子紙裝置控制（ADR-011）與 Standalone 佈署／行程同步（ADR-012 & ADR-013）

| 方法 | 路徑 | 說明 |
| --- | --- | --- |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/eink/devices`、`/api/eink/devices/:id` | 多品牌電子紙裝置 CRUD（Kindle / Kobo / 通用純網址） |
| `GET` / `POST` | `/api/eink/devices/:id/status` | 查詢裝置即時電量、電源、前光、UI 與 `FBInk` 狀態 |
| `POST` | `/api/eink/devices/:id/{push,kiosk,restore}` | 遠端推圖、切換純顯示 Kiosk 與恢復原生閱讀介面（Kobo 支援熱恢復） |
| `PATCH` | `/api/eink/devices/:id/light` | 調整前光亮度（與 Kobo ComfortLight 色溫） |
| `POST` / `GET` | `/api/eink/devices/:id/pull/{start,stop,report}` | 啟動／停止無線 RTC Pull 模式與裝置心跳上報 |
| `POST` | `/api/eink/devices/:id/standalone/preflight` | 執行 Standalone 本機端＋裝置端唯讀環境檢測（Kobo / Kindle） |
| `GET` | `/api/eink/devices/:id/standalone/status` | 查詢裝置端 Standalone 安裝、運行、自啟、行程同步摘要、試驗報告與日誌 |
| `POST` | `/api/eink/devices/:id/standalone/deploy` | 一鍵佈署 Standalone（預設安全常駐模式，支援 `trial` 試驗模式與初始 `schedule.json` 同步） |
| `POST` | `/api/eink/devices/:id/standalone/sync-schedule` | 將最新預設地區與未來 N 天預解析行程原子推送至 `schedule.json` 並發 `SIGHUP` 即時熱重載（ADR-013） |
| `POST` | `/api/eink/devices/:id/standalone/restore` | 安全還原原廠介面（移除自啟、抹除 `CWA_API_KEY`、刪除 `schedule.json` 並恢復原生介面） |

> 註：既有 `/api/kindle/{settings,status,push,kiosk,restore,light}` 與 `/api/kindle/pull/{start,stop,report}` 端點皆完整保留並自動對應至預設 Kindle 裝置，確保既有腳本與裝置零破壞升級。
