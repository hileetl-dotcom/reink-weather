# Standalone 離線地點與行程同步機制規格書（ADR-013）

> 狀態：`Accepted（已正式定案為 ADR-013，交辦至 SESSION-024 實作）`  
> 建立日期：2026-12-15  
> 相關文件：[需求定案與 ADR](./00-discussion-draft.md)｜[系統架構設計](./01-architecture-draft.md)｜[里程碑與規劃](./02-roadmap-and-sessions.md)｜[Standalone 模式提案](./03-standalone-mode-proposal.md)｜[SESSION-021 Handoff](./handoff/SESSION-021-standalone-kindle-rust-platform.md)｜[SESSION-022 Handoff](./handoff/SESSION-022-standalone-kindle-deploy-and-safe-resident.md)

---

## 1. 背景與問題定義

在 `SESSION-017` 至 `SESSION-022` 完成後，Kobo 與 Kindle 已具備完整的 **Standalone 無伺服器獨立運作模式**（統一 `3.1 MB` ARMv7 靜態執行檔、雙平台預設「安全常駐」模型、純電池 RTC `mem` 深度休眠、一鍵佈署與安全還原）。

然而目前 Standalone 的地點仍綁定於佈署時寫入 `config.json` 的單一靜態 `location`：
1. 若使用者想**更換日常預設地區**（例如返鄉、搬家或出差期間），必須重新執行一次完整 Deploy 或手動編輯含 `CWA_API_KEY` 的 `config.json`。
2. 若使用者在後台已維護**未來幾天跨區行程**（例如「上午臺北市大安區 → 下午新竹市東區會議」），Standalone 端目前無法呈現行程區段預報與行程徽章，功能落差於 Server-backed（Pull / Push）模式。

同時，考量 Standalone 的核心產品價值：
- **零 24/7 常駐伺服器**（有常駐伺服器的使用者直接走 Pull 模式最省事）。
- **平時純電池 RTC 深度休眠（Wi-Fi 斷電）**，僅在定時喚醒刷天氣或插上 USB 充電／接電腦時保持連線。
- **Rust 端維持精簡與零查表原則（ADR-012）**：不把台灣 368 鄉鎮對照表、模糊地址比對或完整 iCal `RRULE` 解析器塞進電子紙執行檔。

---

## 2. 同步通道方案評估與決策結論

| 方案 | 運作機制 | 優點 | 限制 / 風險 | 決議 |
| --- | --- | --- | --- | --- |
| **方案 A：USB / 區網 SSH 一鍵推送 `schedule.json`** | 插上 USB（裝置自動喚醒連 Wi-Fi，Kindle 亦可走 `kindle-usb`）或裝置醒著時同區網 → 後台 / CLI 一鍵從 SQLite 匯出最新預設地區與未來 14 天預解析行程 → SSH 原子寫入 `schedule.json` 並送 `SIGHUP` → 裝置 2 秒內熱重載重刷確認 → 拔線恢復純電池 RTC 休眠。 | 100% 零常駐伺服器、零雲端帳號、複用既有 MUI 行程管理與 368 鄉鎮座標解析、`config.json` 金鑰隔離、拔線前可即時視覺確認。 | 變更行程需接線（或等醒著時同區網）同步一次；出差在外無法遠端即時推送。 | **✅ 採納為主線（`SESSION-024` 實作）** |
| **方案 B：裝置喚醒時拉取遠端 HTTPS `schedule.json`** | `config.json` 選填 `sync.scheduleUrl`（如 GitHub Private Gist / Cloudflare Worker / R2）；裝置每次 RTC 喚醒抓天氣前順帶以 `ETag` / `If-Modified-Since` 條件拉取並快取。 | 免插線、跨網路（出差飯店 Wi-Fi 也能同步）、與方案 A 共用同一份 `schedule.json` 契約與 Rust 解析器。 | 需外部靜態託管與唯讀 Token 管理（Restore 時須一併抹除）；變更需等下一次喚醒週期生效；有自架 Server 者直接走 Pull 更單純。 | **📌 列為未來選配擴充（見 §8）** |
| **方案 C：裝置直讀私有 `.ics`（iCal）URL** | 裝置每次喚醒直接下載並解析 Google / Apple Calendar `.ics`。 | 直接對接外部日曆。 | 須在 Rust 實作 `RRULE` / `VTIMEZONE` 與台灣 368 鄉鎮模糊查表（違背 ADR-012）；私有 `.ics` URL 暴露完整行事曆隱私。 | **❌ 不建議放裝置端**（未來應由電腦端／後端轉譯為 `schedule.json`） |
| **方案 D：USB 隨身碟拖放檔案** | 透過作業系統檔案總管複製 `schedule.json` 至閱讀器。 | 免 SSH。 | Standalone 運行中已停用 `nickel` / `lab126_gui`，插 USB **不會掛載為隨身碟（UMS）**，需先還原原廠介面才能複製，體驗不如方案 A。 | **❌ 不採納** |

---

## 3. 系統流程與資料契約

### 3.1 端到端操作流程（方案 A）

```mermaid
flowchart LR
    User["使用者於 MUI 後台更新<br/>預設地區 / 未來行程"] --> Plug["將 Kobo / Kindle 接上 USB<br/>(自動喚醒連回 Wi-Fi，停留待機)"]
    Plug --> Sync["點選「同步最新地點與行程」<br/>或執行 pnpm standalone:sync-schedule"]
    Sync --> Build["後端從 SQLite 查詢主要預設地點<br/>+ 未來 14 天行程並預解析座標 / CWA Dataset"]
    Build --> Push["SSH stdin 原子寫入 schedule.json<br/>(.tmp -> mv，不碰 config.json)"]
    Push --> Hup["若 daemon 執行中，發送 kill -HUP"]
    Hup --> Reload["Rust 2 秒內熱重載 schedule.json<br/>跨區抓預報 -> 多目標融合 -> FBInk 重刷"]
    Reload --> Unplug["使用者確認畫面後拔線<br/>自動斷網恢復純電池 RTC 深度休眠"]
```

### 3.2 遠端檔案路徑與隱私隔離

行程標題與地點屬於個人隱私資料，比照 `config.json` 放置於受保護／非隨身碟根目錄路徑：

| 平台 | `config.json`（含選填 `CWA_API_KEY`） | `schedule.json`（獨立地點與行程快照） | `restore` 安全還原行為 |
| --- | --- | --- | --- |
| **Kobo** | `/mnt/onboard/.adds/reink-weather/config.json` | `/mnt/onboard/.adds/reink-weather/schedule.json` | 抹除 `CWA_API_KEY` **並刪除 `schedule.json`** |
| **Kindle** | `/var/local/reink-weather/config.json` | `/var/local/reink-weather/schedule.json` | 抹除 `CWA_API_KEY` **並刪除 `schedule.json`** |

> **向後相容設計**：在 Rust 端，當 `config.json` 的 `sync.scheduleFile` 為 `null` 或省略時，自動回退為該平台預設路徑（`default_paths_for_platform(platform).schedule_file`）；若檔案不存在則靜默視為「無同步快照」並使用 `config.json` 靜態地點。如此既能確保新佈署顯式寫入 `sync.scheduleFile`，也讓既有已佈署裝置不需重寫 `config.json` 即可直接同步。

### 3.3 `schedule.json` 資料契約（`ScheduleSyncSnapshot` v1）

延續 `SESSION-021` 於 [config.rs](../../devices/eink-standalone/src/config.rs) 預留之結構，補上選填 `horizonDays` 與事件層級 `updatedAt`（確保重疊行程優先序與 TS 端 100% 一致）：

```json
{
  "schemaVersion": 1,
  "syncedAt": "2026-12-15T09:55:00+08:00",
  "horizonDays": 14,
  "overrideLocation": {
    "id": "tw-taipei-daan",
    "name": "臺北市大安區",
    "countryCode": "TW",
    "county": "臺北市",
    "township": "大安區",
    "lat": 25.0264,
    "lon": 121.5435,
    "cwaDataset3Day": "F-D0047-061"
  },
  "events": [
    {
      "id": "evt-20261215-hsinchu",
      "title": "新竹客戶會議",
      "startTime": "2026-12-15T13:00:00+08:00",
      "endTime": "2026-12-15T18:00:00+08:00",
      "updatedAt": "2026-12-15T09:30:00+08:00",
      "location": {
        "id": "tw-hsinchu-east",
        "name": "新竹市東區",
        "countryCode": "TW",
        "county": "新竹市",
        "township": "東區",
        "lat": 24.8039,
        "lon": 120.9968,
        "cwaDataset3Day": "F-D0047-053"
      }
    }
  ]
}
```

#### 欄位約束
- `schemaVersion`：固定為 `1`（若版本不符或 JSON 損毀，Rust 記錄 `WARNING` 並安全回退至 `config.json` 靜態地點，絕不中斷看板運作）。
- `syncedAt`：RFC 3339 時間戳（`+08:00`）。
- `horizonDays`（選填，預設 `14`）：記錄本次同步涵蓋天數，供狀態查詢與除錯用。
- `overrideLocation`（選填，向下相容別名 `defaultLocation`）：SQLite 目前主要預設地區（排序第一位之 `default_locations`），完整預解析 `lat`、`lon`、`cwaDataset3Day`。
- `events`：依 `startTime` 排序之未來有效行程（含當前進行中事件），上限 **60 筆**，每筆皆含預解析 `location` 與選填 `updatedAt`。

---

## 4. Rust 裝置端規格（`devices/eink-standalone`）

### 4.1 三層地點優先序與離線解析器（`src/schedule_resolver.rs`）

建立純函式模組 `src/schedule_resolver.rs`，邏輯完全對齊 [packages/core/src/schedule/schedule-location-resolver.ts](../../packages/core/src/schedule/schedule-location-resolver.ts)：

1. **三層優先序**：
   - **第 1 層**：查詢時窗 `[window_start_ms, window_end_ms]` 內與之重疊的 `schedule.json` `events`（`source_type = Schedule`，帶 `matched_event_title`）。
   - **第 2 層**：無行程涵蓋之區段，使用 `schedule.json` 的 `overrideLocation`（若存在且通過座標檢核，`source_type = Default`）。
   - **第 3 層**：若 `schedule.json` 不存在、損毀或無 `overrideLocation`，回退至 `config.json` 的靜態 `location`（`source_type = Default`）。
2. **時間區間切分與重疊優先序**：
   - 忽略時間無效（`start >= end` 或無法解析 RFC 3339）、座標無效、或完全在查詢時窗外（已過期／超過視窗）之事件。
   - 以所有有效事件的起迄點（裁切至 `[window_start_ms, window_end_ms]`）作為邊界切分基本區間。
   - 同一基本區間若有多筆行程重疊，勝出規則與 TS 端完全一致：
     1. 原始時長較短者優先（`original_duration_ms` 升冪，例如 2 小時台中會議優先於全天台北行程）
     2. `updatedAt` 較新者優先（`updated_at_ms` 降冪，缺值視為 `0`）
     3. 原始開始時間較晚者優先（`original_start_ms` 降冪）
     4. `event.id` 字典序升冪（確保 100% 決定性）
   - 相鄰區段若 `source_type`、`location.id`、`matched_event_id`、`matched_event_title` 皆相同且時間相接，自動合併。
3. **單輪省電護欄（最大不重複地點數上限）**：
   - 定義常數 `MAX_UNIQUE_LOCATIONS_PER_CYCLE = 4`（含有效預設地點在內，最多抓取 4 個不重複 `location.id`）。
   - 若單一 24–36h 預報視窗內出現超過 4 個不重複地點：
     - 優先保留「有效預設地點（若有出現於該時窗）」及「依時間先後最早出現之行程地點」，直至達到上限 `4`；
     - 超出上限之較晚行程區段自動降級回退至有效預設地點（並於日誌記錄 `SCHEDULE_CAP` 警告），避免極端零碎行程耗盡電池或拖長喚醒時間。

### 4.2 多地點氣象抓取與同縣市 CWA 快取（`src/providers/mod.rs` & `src/providers/cwa.rs`）

- 新增 `fetch_providers_for_locations(config, locations, http, now) -> HashMap<String, Vec<ProviderFetchOutcome>>`：
  - 依 `location.id` 去重，每個不重複地點僅抓一次。
  - **同縣市 CWA Dataset 單輪記憶體快取**：新增 `CwaDatasetCache`（`HashMap<String, serde_json::Value>`），若同一輪需抓取「臺北市大安區」與「臺北市北投區」（皆對應 `F-D0047-061`）或「臺北市」與「新北市」（皆走 `F-C0032-001` 備援），同一 `dataset_id` 僅發送一次 HTTPS 請求，其餘鄉鎮直接從記憶體 JSON 解析，顯著節省網路時間與電量。
  - **海外地點相容**：若某段行程為海外（`country_code != "TW"` 或 `county` 為空），自動略過 CWA、僅抓取 Open-Meteo（免 Key）。
  - 維持既有單地點 `fetch_all_providers()` 作為薄包裝以保持向後相容。

### 4.3 多目標綜合評估引擎（`src/synthesis/mod.rs` & `src/synthesis/fusion.rs`）

- `align_and_fuse_outcomes()` 與 `fuse_weighted_slots()` 補傳 `matched_event_title: Option<&str>` 並寫入 `SynthesizedForecastSegment.matched_event_title`。
- 新增 `SynthesisTarget<'a>` 與 `synthesize_targets(input, options)`（既有 `synthesize_forecast()` 改為轉呼叫單一 target 之 `synthesize_targets()`）：
  - 逐區段依 `(location, outcomes, source_type, matched_event_title, window)` 呼叫 `align_and_fuse_outcomes()` 並彙整 `all_segments`。
  - 動態計算 `resolved_by`：全部 `Schedule` → `"schedule"`；同時含 `Schedule` 與 `Default` → `"mixed"`；全部 `Default` → `"default"`。
  - `summary.location_label` 既已使用 `unique_names.join(" → ")`，自動對齊一般模式（例如 `臺北市大安區 → 新竹市東區`）。
  - `weather_svg.rs` 已支援 `resolved_by` 徽章、`is_schedule` 反白樣式與 `matched_event_title` 副標，無須重設計版面；僅須補齊整合渲染測試驗證跨區多段與長標題截斷效果。

### 4.4 Daemon、CLI 與熱重載生命週期（`src/daemon.rs`、`src/platform.rs`、`src/main.rs`）

- `PlatformPaths` 新增 `schedule_file: &'static str`（Kobo `/mnt/onboard/.adds/reink-weather/schedule.json`；Kindle `/var/local/reink-weather/schedule.json`）。
- `StandaloneConfig::effective_schedule_file(&self) -> PathBuf`：優先採用 `sync.schedule_file`，未設定時回退至平台預設路徑。
- `ConfigReloadWatcher` 一律監看 `config_path` 與 `effective_schedule_file()`：
  - 無論是收到 `SIGHUP`、`config.json` 異動，或是 `schedule.json` 新增／修改／刪除，都會立即中斷 USB 喚醒休眠並重新載入執行新一輪刷新。
  - `reload_config_in_place()` 同步驗證可選 `schedule.json` 並於日誌印出明確摘要（例如 `SCHEDULE_RELOADED override="臺北市大安區" events=3 upcoming=2`）。
- `--once`、`--dry-run` 與 `--daemon` 全部統一走 `fetch_and_synthesize_forecast()`（自動載入 `schedule.json`），且 `--check-config --json` 回報 `scheduleFile` 路徑、是否存在、解析狀態、`syncedAt` 與有效行程數。
- `perform_platform_safe_restore()` 同步刪除 `effective_schedule_file()`（並於 `PlatformRestoreReport` 記錄 `schedule_removed: bool`）。

### 4.5 TS / Rust 共用行程解析測試 Fixture

比照 `SESSION-017` 的 `adr010-synthesis-cases.json` 模式，新增共享測試 Fixture：
- `packages/core/tests/fixtures/schedule-resolution-cases.json`
- 涵蓋至少 6 組情境：
  1. 無行程（回退預設地區 / `overrideLocation`）
  2. 單日跨區分段（`default` → `schedule` → `default`，`resolvedBy = "mixed"`）
  3. 完整涵蓋單一行程（`resolvedBy = "schedule"`）
  4. 重疊行程（短時長勝出長時長；同時長比 `updatedAt` 較新；再比開始時間與 `id`）
  5. 過期與未來視窗外行程自動忽略
  6. 相鄰同地點同事件區段自動合併
- 由 `@weather/core` Vitest 與 `devices/eink-standalone` `cargo test` 共同驗證，確保兩端行為零漂移。

---

## 5. 共用型別、後端 API、CLI 與 MUI 規格

### 5.1 `@weather/shared`（`packages/shared/src/schemas.ts`）

- 擴充 `StandaloneDeployRequestSchema`：
  - 新增 `syncScheduleOnDeploy: z.boolean().default(true)`（一鍵佈署時順便同步初始 `schedule.json`）。
  - 新增 `scheduleHorizonDays: z.number().int().min(1).max(30).default(14)`。
- 新增同步請求／回應 Schema：
  - `StandaloneSyncScheduleRequestSchema`：
    - `horizonDays: z.number().int().min(1).max(30).default(14)`
    - `maxEvents: z.number().int().min(1).max(60).default(60)`
    - `overrideLocationId?: string`（選填；省略時自動採用 SQLite 主要預設地區）
    - `triggerReload: z.boolean().default(true)`（寫檔後若 daemon 執行中自動送 `SIGHUP`）
  - `StandaloneSyncScheduleSkippedEventSchema`：`{ eventId, title, startTime, endTime, reason }`
  - `StandaloneSyncScheduleResponseSchema`：
    - `deviceId`, `platform`, `host`, `remoteScheduleFile`, `syncedAt`, `horizonDays`
    - `overrideLocation`: `{ id, name, county, township?, countryCode, lat, lon, cwaDataset3Day? }`
    - `syncedEventCount: number`, `syncedEvents: Array<{ id, title, startTime, endTime, locationName }>`
    - `skippedEvents: StandaloneSyncScheduleSkippedEvent[]`
    - `daemonRunning: boolean`, `sighupSent: boolean`, `message: string`
- 擴充 `StandaloneDeviceStateResponseSchema`：
  - 新增可選欄位 `scheduleSynced: boolean`、`scheduleSyncedAt?: string`、`scheduleOverrideLocationName?: string`、`scheduleEventCount?: number`、`scheduleUpcomingEventCount?: number`。
- 擴充 `StandaloneRestoreResponseSchema`：
  - 新增可選 `scheduleRemoved?: boolean`。

### 5.2 後端服務與 REST API（`apps/api`）

- **`StandaloneRemotePaths`**（[standalone-service.ts](../../apps/api/src/services/eink/standalone-service.ts)）：
  - 新增 `scheduleFile`（Kobo `/mnt/onboard/.adds/reink-weather/schedule.json`；Kindle `/var/local/reink-weather/schedule.json`）。
  - `buildStandaloneConfigPayload()` 顯式寫入 `sync: { reloadOnConfigChange: true, scheduleFile: paths.scheduleFile }`。
- **新增 `StandaloneDeployService.syncSchedule(ctx, request)`**：
  1. 檢查驅動是否支援 Standalone（`kobo` / `kindle`，拒絕 `generic-pull`）。
  2. 解析 `overrideLocation`（優先 `request.overrideLocationId`，否則 SQLite 主要預設地區），並補齊座標與 `cwaDataset3Day`。
  3. 從 SQLite 查詢 `[now, now + horizonDays]` 區間內之 `schedule_events`，使用 `@weather/core` 之 `buildLocationCatalog` + `resolveEventLocation` 逐筆解析地點：
     - 可解析且具備有效經緯度者轉換為 `ScheduleEventSnapshot`（附 `updatedAt` 與 `cwaDataset3Day`），上限 `maxEvents`（預設 60）。
     - 無法解析者歸入 `skippedEvents`（明確告知原因，不中斷整體同步）。
  4. 透過既有 SSH stdin 通道先寫入 `${paths.scheduleFile}.tmp`，驗證成功後 `mv -f` 原子替換 `paths.scheduleFile`（自動確保上層目錄存在）。
  5. 檢查遠端 PID 檔 `/tmp/reink-standalone.pid`：若行程存活且 `triggerReload !== false`，送出 `kill -HUP <pid>`；若未運行則誠實回報 `daemonRunning: false, sighupSent: false`（檔案仍已寫妥，下次啟動或喚醒即生效）。
- **整合既有端點**：
  - `deploy()`：當 `syncScheduleOnDeploy !== false` 時，於上傳 `config.json` 之後、啟動 daemon 之前順帶寫入初始 `schedule.json`（記錄於 `steps`）。
  - `getDeviceState()`：單次 SSH 探測一併讀取 `schedule.json` 的 `syncedAt`、`overrideLocation.name`、總筆數與尚未過期筆數。
  - `restore()`：同步刪除 `schedule.json`（即便執行檔遺失走 shell fallback 也一併清除）。
- **新增 REST API 端點（`apps/api/src/app.ts`）**：
  - `POST /api/eink/devices/:id/standalone/sync-schedule`（受既有 `EINK_CONTROL_ENABLED` 與 SSH Host 白名單保護）。

### 5.3 CLI（`scripts/standalone.mjs` & `package.json`）

- 新增子指令 `sync-schedule` 與 root script `pnpm standalone:sync-schedule`：
  - 支援 `--driver kobo|kindle`、`--host <ssh-host>`、`--device-id <id>`、`--days <1-30>`（預設 14）、`--location <id>`（選填覆寫預設地點）、`--no-reload`、`--json`。
  - 透過本機 SQLite（`WEATHER_DB_PATH`）直接讀取主要預設地區與未來 14 天行程，無須額外啟動 API Server 也能一鍵同步。

### 5.4 MUI 後台整合（`apps/web/src/components/EinkStandalonePanel.tsx`）

- 在 `EinkStandalonePanel` 新增獨立「**同步地點與行程（Schedule Sync）**」操作區：
  - 顯示目前裝置上一次同步摘要（最後同步時間、同步之預設地區、未來有效行程數；若尚未同步顯示提示）。
  - 提供同步天數選單（預設 14 天，可選 7 / 14 / 30 天）與「**同步最新地點與行程**」按鈕。
  - 同步完成後顯示清楚回饋（例如：「已同步：預設地區『臺北市大安區』＋未來 14 天 3 筆行程，並已通知裝置即時重刷」；若有無法解析之行程則以 Warning Alert 列出清單；若裝置目前未啟動 Standalone 則提示「已寫入裝置，下次啟動後自動生效」）。
  - 操作提示文案提醒使用者：「純電池休眠時請先插上 USB 等待約 10 秒自動連回 Wi-Fi，再按下同步；確認畫面更新後拔線即可恢復省電休眠」。

---

## 6. 邊界情況與容錯設計

| 邊界情境 | 預期行為 |
| --- | --- |
| `schedule.json` 不存在或為空 | Rust 靜默退回 `config.json` 靜態地點，完全等同既有行為。 |
| `schedule.json` JSON 損毀或 `schemaVersion` 不符 | Rust 記錄 `WARNING` 日誌並保留／退回 `config.json` 靜態地點，絕不崩潰或白屏。 |
| 同步後所有行程皆已過期（例如超過 14 天未同步） | 過期事件自動忽略，無縫回退 `overrideLocation`（若無則 `config.json` 靜態地點）。 |
| 使用者未設定任何行程，僅於後台更換主要預設地區 | `events: []`、`overrideLocation` 為新地區，按下同步即可即時切換看板地區，完全不動 `CWA_API_KEY`。 |
| 行程地點為海外（僅有經緯度、無台灣縣市） | Rust 自動略過 CWA、以 Open-Meteo 抓取該區段預報並與國內區段合併顯示。 |
| 單輪視窗內行程地點超過 4 個 | 依規則保留前 4 個不重複地點，其餘降級回退預設地點並記錄 `SCHEDULE_CAP` 警告。 |
| 裝置處於純電池深度休眠時誤按同步 | SSH 連線逾時後回傳清楚錯誤提示（「裝置目前可能處於深度休眠，請插上 USB 等待約 10 秒喚醒連網後重試」）。 |
| 使用者刪除後台所有行程並重新同步 | 寫入 `events: []` 並發 `SIGHUP`，裝置立即清除舊行程徽章回到預設地區。 |

---

## 7. 驗收指標（Definition of Done for `SESSION-024`）

1. **自動化測試全綠**：
   - TS 全倉 `pnpm typecheck`、`pnpm test`、`pnpm build` 全部通過（含 Shared Schema、TS/Rust 共用行程 Fixture、`StandaloneDeployService.syncSchedule` API 整合測試、MUI `EinkStandalonePanel` 互動測試）。
   - Rust `cargo test --offline` 全部通過（含共用 Fixture、4 地點上限、同縣市 CWA 快取、跨區多目標合成與渲染、`SIGHUP`/`schedule.json` 熱重載、`restore` 清除 `schedule.json`）。
   - macOS 零警告重新交叉編譯 `armv7-unknown-linux-musleabihf` 靜態執行檔（體積維持 ~3.1–3.3 MB）。
2. **實體機端到端驗收（Kobo Clara 2E 或 Kindle PW5）**：
   - 純電池運作中插上 USB 自動喚醒連網 → 執行一鍵同步（含預設地點切換＋跨區行程）→ 裝置 2–5 秒內熱重載並刷出跨區標題（如 `臺北市大安區 → 新竹市東區`）與反白行程徽章 → 拔線自動恢復純電池 RTC 深度休眠 → 執行 `restore` 確認 `CWA_API_KEY` 與 `schedule.json` 一併清除。

---

## 8. 未來選配擴充評估：方案 B（遠端 HTTPS `schedule.json` 定時拉取）

> 本節記錄已評估之延伸架構，**不納入 `SESSION-024` 範圍**，列為 Roadmap 未來選配（`SESSION-025+`）。

### 適用情境
- 針對「沒有 24/7 自架伺服器（無法用 Pull 模式），但常出差、希望在手機／外部電腦改完地點與行程後，電子紙免插線自動同步」之進階使用者。

### 擴充設計備忘（100% 共用方案 A 契約）
1. 在 `config.json` 的 `sync` 擴充選填欄位：
   - `scheduleUrl?: string`（HTTPS 靜態 `ScheduleSyncSnapshot` JSON 網址，如 GitHub Private Gist / Cloudflare Worker / R2）
   - `scheduleAuthHeader?: string`（選填唯讀 Bearer / Token，於 `restore` 時比照 `CWA_API_KEY` 原子抹除）
   - `scheduleSyncTimeoutSeconds?: number`（嚴格短逾時，預設 `4` 秒）
2. 每次 RTC 喚醒連上 Wi-Fi 後、抓天氣前，順帶發送帶 `If-None-Match`（`ETag`）或 `If-Modified-Since` 的條件 GET 請求：
   - `304 Not Modified`：直接沿用本機 `schedule.json` 快取（零額外解析）。
   - `200 OK`：驗證符合 `ScheduleSyncSnapshot` v1 後原子寫入本機 `schedule.json` 並更新 ETag 記錄。
   - 任何網路逾時／HTTP 錯誤／JSON 無效：記錄 `WARNING` 並靜默沿用本機既有 `schedule.json`，絕不阻斷天氣更新。
3. 未來亦可於 `apps/api` 提供一鍵匯出 `schedule.json` 或唯讀快照端點，讓方案 A、方案 B 與外部日曆轉譯腳本全部共用同一資料標準。
