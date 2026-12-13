# 系統架構與資料流設計

> 狀態：`v1.0（依 Phase 0 決議定案）`  
> 最後更新：2026-12-11

---

## 1. 高階系統架構圖

```mermaid
flowchart TB
    subgraph Sources["氣象資料來源 (Providers)"]
        CWA["中央氣象署 CWA Open Data\n(Phase 1 MVP - 台灣)"]
        Other["其他氣象 API\n(Future: Open-Meteo 等)"]
    end

    subgraph Core["@weather/core (純邏輯核心套件)"]
        Adapters["Provider Adapters\n(抓取 + Zod 驗證 + 正規化)"]
        Fusion["綜合評估引擎\n(核心: 降雨 + 溫度；可擴充 extras)"]
        Lifestyle["生活建議規則\n(帶傘 / 溫差 / 基本穿搭)"]
        Resolver["地區與行程解析器\n(行程優先 → 回退預設地區)"]
    end

    subgraph Data["SQLite 儲存層 (apps/api)"]
        SQLite[("SQLite DB\n預設地區 / 行程 / 快取快照")]
        GCal["Google Calendar 同步器\n(Optional Future)"]
    end

    subgraph API["@weather/api (Node.js v24 + TS)"]
        REST["REST JSON API\n(含精簡 summary + 分時 slots)"]
        Sched["背景排程 / 快取更新"]
    end

    subgraph Clients["多元終端 (API-first)"]
        Web["@weather/web\n(Vite + React → MUI 後台)"]
        EInk["樹莓派電子紙螢幕\n(Future Consumer)"]
        App["Mobile App\n(Future Consumer)"]
    end

    CWA --> Adapters
    Other --> Adapters
    Adapters --> Fusion
    Fusion --> Lifestyle
    GCal -.->|選擇性寫入| SQLite
    SQLite <--> Resolver
    Resolver --> REST
    Lifestyle --> REST
    Sched --> Adapters
    Sched --> SQLite
    REST --> Web
    REST -.-> EInk
    REST -.-> App
```

---

## 2. Monorepo 目錄結構（定案）

採用 **pnpm workspaces**，嚴格區分套件依賴方向（`apps/*` → `packages/core` → `packages/shared`），確保核心邏輯與框架解耦、易於測試：

```text
reink-weather/
├── docs/                          # 設計文件、ADR 與階段路線圖
│   ├── 00-discussion-draft.md
│   ├── 01-architecture-draft.md
│   └── 02-roadmap-and-sessions.md
├── packages/
│   ├── shared/                    # (@weather/shared) 共用 TypeScript 型別、Zod Schema、台灣行政區對照表、常數
│   └── core/                      # (@weather/core) 氣象 Provider Adapters、綜合評估引擎、生活建議、行程解析純函式
├── apps/
│   ├── api/                       # (@weather/api) Node.js v24 REST API、SQLite 儲存與快取層、排程
│   └── web/                       # (@weather/web) Vite + React + MUI 後台管理介面
├── scripts/                       # 電子紙推圖與控制 CLI 工具
├── .nvmrc                         # 鎖定 Node 24
├── .env.example                   # 環境變數範本
├── .gitignore
├── LICENSE                        # MIT 授權條款
├── README.md
├── package.json                   # 根目錄統一腳本 (dev / build / test / typecheck)
├── pnpm-workspace.yaml
└── tsconfig.base.json
```

---

## 3. 核心資料模型設計（以降雨與溫度為核心）

### 3.1 地點模型（台灣 MVP + 未來國際相容）

```ts
export interface LocationRef {
  id: string;              // 內部穩定識別碼，如 'tw-taipei-daan' 或 'tw-taipei'
  name: string;            // 顯示名稱，如 '臺北市大安區' 或 '臺北市'
  countryCode: string;     // MVP 預設 'TW'
  county: string;          // 縣市，如 '臺北市'（對接 CWA 必備）
  township?: string;       // 鄉鎮市區，如 '大安區'（選填，進階細粒度用）
  lat?: number;            // 保留給未來國際來源 / 座標查詢
  lon?: number;
}
```

### 3.2 標準化預報時段（Tier-1 核心 + 可擴充 Extras）

```ts
export type WeatherCondition =
  | 'clear'
  | 'partly_cloudy'
  | 'cloudy'
  | 'rain'
  | 'heavy_rain'
  | 'thunderstorm'
  | 'fog'
  | 'unknown';

export interface NormalizedForecastSlot {
  provider: string;          // 'cwa' | 未來其他來源
  locationId: string;
  startTime: string;         // ISO 8601 (+08:00)
  endTime: string;
  /** Tier-1 核心：溫度 */
  temperature: {
    minC: number;
    maxC: number;
    apparentC?: number;
  };
  /** Tier-1 核心：降雨 */
  precipitation: {
    probability: number;     // 0-100 (%)
    amountMm?: number;
  };
  weatherCode: WeatherCondition;
  weatherText: string;       // 原始中文描述，如「多雲短暫陣雨」
  /** Tier-2 預留擴充（後續決定是否納入評估與呈現） */
  extras?: {
    humidity?: number;
    windSpeedMs?: number;
    uvIndex?: number;
    aqi?: number;
  };
  fetchedAt: string;
}
```

### 3.3 行程模型（預留 Google Calendar 選擇性同步）

```ts
export type EventSource = 'manual' | 'google_calendar';

export interface ScheduleEvent {
  id: string;
  title: string;
  startTime: string;         // ISO 8601
  endTime: string;           // ISO 8601
  locationId?: string;       // 對應至標準 LocationRef
  rawLocationText?: string;  // 原始地址或地點文字（未來給 Google Calendar 解析用）
  source: EventSource;
  externalEventId?: string;  // 外部日曆 ID，避免重複匯入
  updatedAt: string;
}
```

### 3.4 API-first 綜合預報回應結構（兼顧 Web / App / 電子紙）

```ts
export interface SynthesizedForecastResponse {
  generatedAt: string;
  dateRange: { start: string; end: string };
  resolvedBy: 'schedule' | 'default' | 'mixed';
  /** 精簡摘要：專為電子紙、Widget、推播與卡片頂部設計 */
  summary: {
    headline: string;             // 例如：「臺北市｜18–24°C｜降雨機率 70%，建議攜帶雨具」
    locationLabel: string;
    tempMinC: number;
    tempMaxC: number;
    maxRainProbability: number;
    primaryCondition: WeatherCondition;
    umbrellaRecommended: boolean;
    advisories: string[];         // 簡短生活提示
  };
  /** 分時段明細：供 Web / MUI 後台 / App 詳細檢視 */
  segments: Array<{
    location: LocationRef;
    sourceType: 'schedule' | 'default';
    matchedEventTitle?: string;
    startTime: string;
    endTime: string;
    sources: string[];            // 參與評估的資料源
    temperature: {
      minC: number;
      maxC: number;
      spreadMinMaxC?: [number, number]; // 多來源分歧時顯示
    };
    precipitation: {
      probability: number;
      probabilitySpread?: [number, number];
    };
    condition: WeatherCondition;
    weatherText: string;
    confidence: 'high' | 'medium' | 'low';
  }>;
}
```

### 3.5 Provider 靜態整合介面與設定（ADR-007）

預期氣象來源僅 2–3 個，因此**不建置動態外掛（Plugin/Hook）機制**，直接於系統啟動時以靜態陣列組裝各 Provider，並透過統一介面與執行期設定管理啟用開關與更新頻率：

```ts
/** 每個氣象來源實作的統一介面 */
export interface WeatherProvider {
  readonly id: string;                       // 例如 'cwa', 'open-meteo'
  readonly name: string;                     // 例如 '中央氣象署 CWA'
  readonly defaultFetchIntervalMinutes: number;
  supportsLocation(location: LocationRef): boolean;
  fetchForecast(location: LocationRef, signal?: AbortSignal): Promise<NormalizedForecastSlot[]>;
}

/** 執行期設定（存於 SQLite，供未來 MUI 後台控制開關／頻率／狀態檢視） */
export interface ProviderConfig {
  providerId: string;
  enabled: boolean;              // 可因應授權過期或 API 不穩快速停用
  fetchIntervalMinutes: number;  // 各來源獨立更新頻率
  weight: number;                // 多來源綜合評估權重（預設 1.0）
  lastFetchedAt?: string;
  lastError?: string;
}
```

- **MVP 階段 Fetch 頻率實作**：查詢時針對每個 `enabled === true` 的 Provider 檢查其快取是否超過 `fetchIntervalMinutes`，過期才重抓（不急著做複雜排程器）。
- **故障隔離**：多來源並行抓取採 `Promise.allSettled`，單一來源授權失效或逾時僅記錄 `lastError` 並優雅降級，不中斷整體預報輸出。

---

## 4. 中央氣象署（CWA Open Data）MVP 串接策略

端點基底：`https://opendata.cwa.gov.tw/api/v1/rest/datastore/{dataid}`

### MVP 漸進策略
1. **第一步（快速端到端驗證）**：串接 `F-C0032-001`（一般天氣預報—今明 36 小時，全台 22 縣市），直接包含「最低溫 MinT、最高溫 MaxT、降雨機率 PoP、天氣現象 Wx、舒適度 CI」，結構簡潔，非常適合快速打通整個管線與測試。
2. **第二步（精細化擴充）**：同一 `CwaProvider` 內擴充支援鄉鎮市區 3 天（逐 3 小時，`F-D0047-089`）與 1 週預報（`F-D0047-091`），對齊日曆多日行程規劃需求。

### 安全與快取原則
- API Key 僅透過環境變數 `CWA_API_KEY` 載入，不寫入程式碼、測試 Fixture 或文件。
- 於 `apps/api` SQLite 內建快取表（`forecast_cache`），以 `(provider, dataset, location_key)` 設 TTL（預設 30–60 分鐘），確保 Web / App / 電子紙高頻輪詢也不會觸發 CWA 限流。

---

## 5. SQLite 資料表規劃（MVP 草案）

- `default_locations`：預設關注地區清單（含排序與主要預設標記）。
- `schedule_events`：日曆行程（含 `source` 與 `external_event_id`，相容未來 Google Calendar 整合）。
- `forecast_cache`：外部氣象資料快取（原始／正規化 JSON + `fetched_at` + `expires_at`，依各 Provider 的 `fetch_interval_minutes` 計算有效時間）。
- `provider_configs`：各氣象來源的執行期設定與狀態（`provider_id`, `enabled`, `fetch_interval_minutes`, `weight`, `last_fetched_at`, `last_error`）。

> 資料庫檔路徑透過 `DATABASE_PATH` 環境變數設定（例如本地 `./data/weather.sqlite`，Docker 掛載 `/data/weather.sqlite`）。
