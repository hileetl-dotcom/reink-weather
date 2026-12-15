import { z } from 'zod';

/** 地點模型（台灣 MVP + 未來國際相容） */
export const LocationRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  countryCode: z.string().min(2).default('TW'),
  county: z.string().min(1),
  township: z.string().min(1).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lon: z.number().min(-180).max(180).optional(),
});

export type LocationRef = z.infer<typeof LocationRefSchema>;

/** 預設關注地區模型（對應 SQLite default_locations） */
export const DefaultLocationSchema = z.object({
  id: z.string().min(1),
  location: LocationRefSchema,
  sortOrder: z.number().int().nonnegative(),
  isPrimary: z.boolean(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type DefaultLocation = z.infer<typeof DefaultLocationSchema>;

/** 穩定天氣現象列舉碼（便於 Web / App / 電子紙等終端渲染） */
export const WEATHER_CONDITIONS = [
  'clear',
  'partly_cloudy',
  'cloudy',
  'rain',
  'heavy_rain',
  'thunderstorm',
  'fog',
  'unknown',
] as const;

export const WeatherConditionSchema = z.enum(WEATHER_CONDITIONS);
export type WeatherCondition = z.infer<typeof WeatherConditionSchema>;

/** 綜合評估信心度等級 */
export const CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;
export const ConfidenceLevelSchema = z.enum(CONFIDENCE_LEVELS);
export type ConfidenceLevel = z.infer<typeof ConfidenceLevelSchema>;

/** 標準化預報時段（Tier-1 核心：溫度 + 降雨；Tier-2 預留 extras） */
export const NormalizedForecastSlotSchema = z.object({
  provider: z.string().min(1),
  locationId: z.string().min(1),
  startTime: z.string().min(1),
  endTime: z.string().min(1),
  temperature: z.object({
    minC: z.number(),
    maxC: z.number(),
    apparentC: z.number().optional(),
  }),
  precipitation: z.object({
    probability: z.number().min(0).max(100),
    amountMm: z.number().min(0).optional(),
    /** 若來源模型未提供原生降雨機率（例如 Open-Meteo jma_seamless），設為 false */
    probabilityAvailable: z.boolean().optional(),
  }),
  weatherCode: WeatherConditionSchema,
  weatherText: z.string(),
  extras: z
    .object({
      humidity: z.number().min(0).max(100).optional(),
      windSpeedMs: z.number().min(0).optional(),
      uvIndex: z.number().min(0).optional(),
      aqi: z.number().min(0).optional(),
    })
    .optional(),
  fetchedAt: z.string().min(1),
});

export type NormalizedForecastSlot = z.infer<typeof NormalizedForecastSlotSchema>;

/** 行程來源（預留 Google Calendar 選擇性整合） */
export const EventSourceSchema = z.enum(['manual', 'google_calendar']);
export type EventSource = z.infer<typeof EventSourceSchema>;

/** 日曆行程模型 */
export const ScheduleEventSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  startTime: z.string().min(1),
  endTime: z.string().min(1),
  locationId: z.string().min(1).optional(),
  rawLocationText: z.string().optional(),
  source: EventSourceSchema,
  externalEventId: z.string().min(1).optional(),
  updatedAt: z.string().min(1),
});

export type ScheduleEvent = z.infer<typeof ScheduleEventSchema>;

/** Provider API Key 來源（database 優先於 env，皆無時為 none） */
export const PROVIDER_API_KEY_SOURCES = ['none', 'env', 'database'] as const;
export const ProviderApiKeySourceSchema = z.enum(PROVIDER_API_KEY_SOURCES);
export type ProviderApiKeySource = z.infer<typeof ProviderApiKeySourceSchema>;

/** Provider 執行期設定（對應 SQLite provider_configs，絕不包含明文金鑰） */
export const ProviderConfigSchema = z.object({
  providerId: z.string().min(1),
  enabled: z.boolean(),
  fetchIntervalMinutes: z.number().int().positive(),
  weight: z.number().nonnegative(),
  lastFetchedAt: z.string().optional(),
  lastError: z.string().optional(),
  /** 此來源是否需要 API Key（例如 cwa=true、open-meteo=false） */
  requiresApiKey: z.boolean().optional(),
  /** 目前是否已有可用之 API Key（來源可能為網頁後台資料庫或環境變數） */
  apiKeyConfigured: z.boolean().optional(),
  /** 目前生效之 API Key 來源（database 優先於 env） */
  apiKeySource: ProviderApiKeySourceSchema.optional(),
  /** 僅回傳遮罩提示（例如 CWA-****1234），絕不回傳明文 */
  apiKeyHint: z.string().optional(),
  /** 資料庫中是否已儲存自訂 API Key（用於判斷清除後是否回退至環境變數） */
  hasStoredApiKey: z.boolean().optional(),
  /** 伺服器環境變數／.env 是否已提供 API Key */
  envApiKeyConfigured: z.boolean().optional(),
});

export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

/** 綜合摘要計算模式：smart_day（依作息聚焦今日／21:00 後明日，排除無行程深夜 00–06）或 full_range（全查詢區間） */
export const SUMMARY_MODES = ['smart_day', 'full_range'] as const;
export const SummaryModeSchema = z.enum(SUMMARY_MODES);
export type SummaryMode = z.infer<typeof SummaryModeSchema>;

/** 綜合摘要聚焦日別 */
export const SUMMARY_FOCUS_DAYS = ['today', 'tomorrow', 'custom'] as const;
export const SummaryFocusDaySchema = z.enum(SUMMARY_FOCUS_DAYS);
export type SummaryFocusDay = z.infer<typeof SummaryFocusDaySchema>;

/** 綜合摘要實際聚焦範圍中繼資訊（讓 Web Dashboard / Kindle 明確呈現主摘要涵蓋時段） */
export const SynthesizedForecastSummaryFocusSchema = z.object({
  mode: SummaryModeSchema,
  targetDay: SummaryFocusDaySchema,
  label: z.string().min(1),
  startTime: z.string().min(1),
  endTime: z.string().min(1),
  excludedOvernight: z.boolean(),
  segmentCount: z.number().int().nonnegative(),
});

export type SynthesizedForecastSummaryFocus = z.infer<
  typeof SynthesizedForecastSummaryFocusSchema
>;

/** API-first 綜合預報精簡摘要（專為電子紙 / Widget / 卡片頂部設計） */
export const SynthesizedForecastSummarySchema = z.object({
  headline: z.string(),
  locationLabel: z.string(),
  tempMinC: z.number(),
  tempMaxC: z.number(),
  apparentTempMinC: z.number().optional(),
  apparentTempMaxC: z.number().optional(),
  maxRainProbability: z.number().min(0).max(100),
  primaryCondition: WeatherConditionSchema,
  umbrellaRecommended: z.boolean(),
  advisories: z.array(z.string()),
  /** 整體多來源背書信心度（可選，向後相容） */
  confidence: ConfidenceLevelSchema.optional(),
  /** 是否存在顯著來源分歧或背書來源觸發非對稱備傘提醒（可選，向後相容） */
  hasDivergence: z.boolean().optional(),
  /** 綜合摘要實際聚焦時段資訊（可選，向後相容） */
  focus: SynthesizedForecastSummaryFocusSchema.optional(),
});

export type SynthesizedForecastSummary = z.infer<typeof SynthesizedForecastSummarySchema>;

/** 單一氣象來源在融合時段內的原始明細（供多來源對比與分歧呈現） */
export const SynthesizedForecastSourceDetailSchema = z.object({
  provider: z.string().min(1),
  temperature: z.object({
    minC: z.number(),
    maxC: z.number(),
    apparentC: z.number().optional(),
  }),
  precipitation: z.object({
    probability: z.number().min(0).max(100),
    amountMm: z.number().min(0).optional(),
    probabilityAvailable: z.boolean().optional(),
  }),
  condition: WeatherConditionSchema,
  weatherText: z.string(),
});

export type SynthesizedForecastSourceDetail = z.infer<
  typeof SynthesizedForecastSourceDetailSchema
>;

/** API-first 綜合預報分時段明細 */
export const SynthesizedForecastSegmentSchema = z.object({
  location: LocationRefSchema,
  sourceType: z.enum(['schedule', 'default']),
  matchedEventTitle: z.string().optional(),
  startTime: z.string().min(1),
  endTime: z.string().min(1),
  sources: z.array(z.string().min(1)),
  sourceDetails: z.array(SynthesizedForecastSourceDetailSchema).optional(),
  temperature: z.object({
    minC: z.number(),
    maxC: z.number(),
    apparentC: z.number().optional(),
    spreadMinMaxC: z.tuple([z.number(), z.number()]).optional(),
  }),
  precipitation: z.object({
    probability: z.number().min(0).max(100),
    probabilitySpread: z.tuple([z.number(), z.number()]).optional(),
  }),
  condition: WeatherConditionSchema,
  weatherText: z.string(),
  confidence: ConfidenceLevelSchema,
});

export type SynthesizedForecastSegment = z.infer<typeof SynthesizedForecastSegmentSchema>;

/** API-first 綜合預報完整回應 */
export const SynthesizedForecastResponseSchema = z.object({
  generatedAt: z.string().min(1),
  dateRange: z.object({
    start: z.string().min(1),
    end: z.string().min(1),
  }),
  resolvedBy: z.enum(['schedule', 'default', 'mixed']),
  summary: SynthesizedForecastSummarySchema,
  segments: z.array(SynthesizedForecastSegmentSchema),
});

export type SynthesizedForecastResponse = z.infer<typeof SynthesizedForecastResponseSchema>;

/** 健康檢查 API 回應 */
export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string(),
  timestamp: z.string(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

/** 統一 API 錯誤回應格式 */
export const ApiErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    details: z.unknown().optional(),
  }),
});

export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

/** 列表端點回應封裝 */
export const LocationsListResponseSchema = z.object({
  items: z.array(LocationRefSchema),
});
export type LocationsListResponse = z.infer<typeof LocationsListResponseSchema>;

export const DefaultLocationsListResponseSchema = z.object({
  items: z.array(DefaultLocationSchema),
});
export type DefaultLocationsListResponse = z.infer<typeof DefaultLocationsListResponseSchema>;

export const ScheduleEventsListResponseSchema = z.object({
  items: z.array(ScheduleEventSchema),
});
export type ScheduleEventsListResponse = z.infer<typeof ScheduleEventsListResponseSchema>;

export const ProviderConfigsListResponseSchema = z.object({
  items: z.array(ProviderConfigSchema),
});
export type ProviderConfigsListResponse = z.infer<typeof ProviderConfigsListResponseSchema>;

/** 新增預設地區請求 */
export const CreateDefaultLocationRequestSchema = z
  .object({
    id: z.string().trim().min(1).optional(),
    location: LocationRefSchema.optional(),
    locationId: z.string().trim().min(1).optional(),
    sortOrder: z.number().int().nonnegative().optional(),
    isPrimary: z.boolean().optional(),
  })
  .refine((data) => data.location !== undefined || data.locationId !== undefined, {
    message: 'Either location or locationId must be provided',
  });

export type CreateDefaultLocationRequest = z.infer<typeof CreateDefaultLocationRequestSchema>;

/** 更新預設地區請求 */
export const UpdateDefaultLocationRequestSchema = z
  .object({
    location: LocationRefSchema.optional(),
    locationId: z.string().trim().min(1).optional(),
    sortOrder: z.number().int().nonnegative().optional(),
    isPrimary: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.location !== undefined ||
      data.locationId !== undefined ||
      data.sortOrder !== undefined ||
      data.isPrimary !== undefined,
    {
      message: 'At least one field must be provided for update',
    },
  );

export type UpdateDefaultLocationRequest = z.infer<typeof UpdateDefaultLocationRequestSchema>;

/** 新增日曆行程請求 */
export const CreateScheduleEventRequestSchema = z.object({
  id: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1),
  startTime: z.string().trim().min(1),
  endTime: z.string().trim().min(1),
  locationId: z.string().trim().min(1).optional(),
  rawLocationText: z.string().trim().optional(),
  source: EventSourceSchema.optional(),
  externalEventId: z.string().trim().min(1).optional(),
});

export type CreateScheduleEventRequest = z.infer<typeof CreateScheduleEventRequestSchema>;

/** 更新日曆行程請求 */
export const UpdateScheduleEventRequestSchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    startTime: z.string().trim().min(1).optional(),
    endTime: z.string().trim().min(1).optional(),
    locationId: z.string().trim().min(1).nullable().optional(),
    rawLocationText: z.string().trim().nullable().optional(),
    source: EventSourceSchema.optional(),
    externalEventId: z.string().trim().min(1).nullable().optional(),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.startTime !== undefined ||
      data.endTime !== undefined ||
      data.locationId !== undefined ||
      data.rawLocationText !== undefined ||
      data.source !== undefined ||
      data.externalEventId !== undefined,
    {
      message: 'At least one field must be provided for update',
    },
  );

export type UpdateScheduleEventRequest = z.infer<typeof UpdateScheduleEventRequestSchema>;

/** 更新 Provider 設定請求 */
export const UpdateProviderConfigRequestSchema = z
  .object({
    enabled: z.boolean().optional(),
    fetchIntervalMinutes: z.number().int().positive().optional(),
    weight: z.number().nonnegative().optional(),
    /** 設定或更新 API Key（非空字串儲存至資料庫；null 或空字串清除資料庫內金鑰） */
    apiKey: z.string().nullable().optional(),
  })
  .refine(
    (data) =>
      data.enabled !== undefined ||
      data.fetchIntervalMinutes !== undefined ||
      data.weight !== undefined ||
      data.apiKey !== undefined,
    {
      message: 'At least one field must be provided for update',
    },
  );

export type UpdateProviderConfigRequest = z.infer<typeof UpdateProviderConfigRequestSchema>;

/** Kindle Paperwhite 5 螢幕擺放方向 */
export const KINDLE_ORIENTATIONS = ['landscape-right', 'landscape-left', 'portrait'] as const;
export const KindleOrientationSchema = z.enum(KINDLE_ORIENTATIONS);
export type KindleOrientation = z.infer<typeof KindleOrientationSchema>;

/** Kindle 無線 Pull 模式狀態機 */
export const KINDLE_PULL_STATES = ['idle', 'active', 'stopping'] as const;
export const KindlePullStateSchema = z.enum(KINDLE_PULL_STATES);
export type KindlePullState = z.infer<typeof KindlePullStateSchema>;

/** Server 回應給 Kindle Pull 客戶端的動作指令 */
export const KINDLE_PULL_ACTIONS = ['continue', 'stop'] as const;
export const KindlePullActionSchema = z.enum(KINDLE_PULL_ACTIONS);
export type KindlePullAction = z.infer<typeof KindlePullActionSchema>;

/** 畫面渲染／更新來源模式 */
export const KINDLE_RENDER_MODES = ['pull', 'push', 'preview'] as const;
export const KindleRenderModeSchema = z.enum(KINDLE_RENDER_MODES);
export type KindleRenderMode = z.infer<typeof KindleRenderModeSchema>;

/** Kindle 無線 Pull 心跳與運行遙測（持久化於 SQLite） */
export const KindlePullHeartbeatSchema = z.object({
  lastHeartbeatAt: z.string().min(1).optional(),
  batteryLevel: z.number().int().min(0).max(100).optional(),
  isCharging: z.boolean().optional(),
  usbOnline: z.boolean().optional(),
  mode: KindleRenderModeSchema.optional(),
  cycleCount: z.number().int().nonnegative().optional(),
  wifiReconnectSeconds: z.number().int().nonnegative().optional(),
  expectedNextWakeAt: z.string().min(1).optional(),
  lastAction: KindlePullActionSchema.optional(),
  consecutiveSuccesses: z.number().int().nonnegative().default(0),
  consecutiveFailures: z.number().int().nonnegative().default(0),
  lastError: z.string().min(1).optional(),
  lastStoppedAt: z.string().min(1).optional(),
  lastStopReason: z.string().min(1).optional(),
});

export type KindlePullHeartbeat = z.infer<typeof KindlePullHeartbeatSchema>;

/** Kindle Server URL 驗證（僅允許 http/https 且無空白或 shell 控制字元） */
export const KindleServerUrlSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => {
      if (/[\s'"`$;|&<>\\]/.test(value)) {
        return false;
      }
      try {
        const parsed = new URL(value);
        return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.host);
      } catch {
        return false;
      }
    },
    {
      message: 'Server URL must be a valid http:// or https:// URL without spaces or shell characters',
    },
  );

/** Kindle 顯示與排程持久化設定（對應 SQLite kindle_settings） */
export const KindleSettingsSchema = z.object({
  host: z.string().trim().min(1),
  orientation: KindleOrientationSchema,
  frontlight: z.number().int().min(0).max(24),
  hours: z.number().int().min(1).max(168),
  autoPushEnabled: z.boolean(),
  autoPushIntervalMinutes: z.number().int().min(1).max(1440),
  preventSleepOnPush: z.boolean(),
  lastPushedAt: z.string().min(1).optional(),
  lastPushError: z.string().min(1).optional(),
  pullState: KindlePullStateSchema.default('idle'),
  pullServerUrls: z.array(KindleServerUrlSchema).default([]),
  pullIntervalSeconds: z.number().int().min(15).max(86400).default(1800),
  pullNightSleepEnabled: z.boolean().default(true),
  pullNightStartHour: z.number().int().min(0).max(23).default(23),
  pullNightEndHour: z.number().int().min(0).max(23).default(7),
  pullShowFooterStatus: z.boolean().default(true),
  pullMaxFailures: z.number().int().min(1).max(20).default(5),
  pullStopOnUsbReplug: z.boolean().default(true),
  pullHeartbeat: KindlePullHeartbeatSchema.default({
    consecutiveSuccesses: 0,
    consecutiveFailures: 0,
  }),
  updatedAt: z.string().min(1),
});

export type KindleSettings = z.infer<typeof KindleSettingsSchema>;

/** GET/PATCH /api/kindle/settings 回應（附加白名單、控制開關、建議區網 URL 與逾時判定） */
export const KindleSettingsResponseSchema = KindleSettingsSchema.extend({
  allowedHosts: z.array(z.string().min(1)),
  controlEnabled: z.boolean(),
  suggestedServerUrls: z.array(z.string().min(1)).default([]),
  pullOverdue: z.boolean().default(false),
});

export type KindleSettingsResponse = z.infer<typeof KindleSettingsResponseSchema>;

/** 更新 Kindle 顯示與排程設定請求 */
export const UpdateKindleSettingsRequestSchema = z
  .object({
    host: z.string().trim().min(1).optional(),
    orientation: KindleOrientationSchema.optional(),
    frontlight: z.number().int().min(0).max(24).optional(),
    hours: z.number().int().min(1).max(168).optional(),
    autoPushEnabled: z.boolean().optional(),
    autoPushIntervalMinutes: z.number().int().min(1).max(1440).optional(),
    preventSleepOnPush: z.boolean().optional(),
    pullServerUrls: z.array(KindleServerUrlSchema).max(5).optional(),
    pullIntervalSeconds: z.number().int().min(15).max(86400).optional(),
    pullNightSleepEnabled: z.boolean().optional(),
    pullNightStartHour: z.number().int().min(0).max(23).optional(),
    pullNightEndHour: z.number().int().min(0).max(23).optional(),
    pullShowFooterStatus: z.boolean().optional(),
    pullMaxFailures: z.number().int().min(1).max(20).optional(),
    pullStopOnUsbReplug: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.host !== undefined ||
      data.orientation !== undefined ||
      data.frontlight !== undefined ||
      data.hours !== undefined ||
      data.autoPushEnabled !== undefined ||
      data.autoPushIntervalMinutes !== undefined ||
      data.preventSleepOnPush !== undefined ||
      data.pullServerUrls !== undefined ||
      data.pullIntervalSeconds !== undefined ||
      data.pullNightSleepEnabled !== undefined ||
      data.pullNightStartHour !== undefined ||
      data.pullNightEndHour !== undefined ||
      data.pullShowFooterStatus !== undefined ||
      data.pullMaxFailures !== undefined ||
      data.pullStopOnUsbReplug !== undefined,
    {
      message: 'At least one field must be provided for update',
    },
  );

export type UpdateKindleSettingsRequest = z.infer<typeof UpdateKindleSettingsRequestSchema>;

/** Kindle 裝置即時狀態 */
export const KindleDeviceModeSchema = z.enum(['kiosk', 'normal', 'unknown']);
export type KindleDeviceMode = z.infer<typeof KindleDeviceModeSchema>;

export const KindleDeviceStatusSchema = z.object({
  host: z.string().min(1),
  connected: z.boolean(),
  checkedAt: z.string().min(1),
  firmwareVersion: z.string().optional(),
  powerdState: z.string().optional(),
  batteryLevel: z.number().min(0).max(100).optional(),
  isCharging: z.boolean().optional(),
  preventScreenSaver: z.boolean().optional(),
  disableScreenOff: z.boolean().optional(),
  frontlight: z.number().int().min(0).max(24).optional(),
  lab126GuiRunning: z.boolean().optional(),
  lab126GuiRaw: z.string().optional(),
  mode: KindleDeviceModeSchema,
});

export type KindleDeviceStatus = z.infer<typeof KindleDeviceStatusSchema>;

/** 立即推送畫面至 Kindle 請求 */
export const KindlePushRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
  orientation: KindleOrientationSchema.optional(),
  locationId: z.string().trim().min(1).optional(),
  hours: z.number().int().min(1).max(168).optional(),
  refresh: z.boolean().optional(),
  preventSleep: z.boolean().optional(),
});

export type KindlePushRequest = z.infer<typeof KindlePushRequestSchema>;

/** 推送畫面回應 */
export const KindlePushResponseSchema = z.object({
  ok: z.literal(true),
  host: z.string().min(1),
  orientation: KindleOrientationSchema,
  dimensions: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  forecastGeneratedAt: z.string().min(1),
  wokeFromState: z.string().optional(),
  pushedAt: z.string().min(1),
});

export type KindlePushResponse = z.infer<typeof KindlePushResponseSchema>;

/** 進入純顯示模式（Kiosk）請求 */
export const KindleKioskRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
  light: z.number().int().min(0).max(24).optional(),
  pushAfter: z.boolean().optional(),
  orientation: KindleOrientationSchema.optional(),
  locationId: z.string().trim().min(1).optional(),
  hours: z.number().int().min(1).max(168).optional(),
  refresh: z.boolean().optional(),
});

export type KindleKioskRequest = z.infer<typeof KindleKioskRequestSchema>;

/** 進入純顯示模式回應 */
export const KindleKioskResponseSchema = z.object({
  ok: z.literal(true),
  host: z.string().min(1),
  frontlight: z.number().int().min(0).max(24),
  mode: z.literal('kiosk'),
  pushResult: KindlePushResponseSchema.optional(),
  updatedAt: z.string().min(1),
});

export type KindleKioskResponse = z.infer<typeof KindleKioskResponseSchema>;

/** 恢復正常閱讀模式（Restore）請求 */
export const KindleRestoreRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
});

export type KindleRestoreRequest = z.infer<typeof KindleRestoreRequestSchema>;

/** 恢復正常閱讀模式回應 */
export const KindleRestoreResponseSchema = z.object({
  ok: z.literal(true),
  host: z.string().min(1),
  mode: z.literal('normal'),
  updatedAt: z.string().min(1),
});

export type KindleRestoreResponse = z.infer<typeof KindleRestoreResponseSchema>;

/** 獨立調整裝置前光亮度請求 */
export const KindleFrontlightRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
  light: z.number().int().min(0).max(24),
});

export type KindleFrontlightRequest = z.infer<typeof KindleFrontlightRequestSchema>;

/** 調整裝置前光亮度回應 */
export const KindleFrontlightResponseSchema = z.object({
  ok: z.literal(true),
  host: z.string().min(1),
  frontlight: z.number().int().min(0).max(24),
  updatedAt: z.string().min(1),
});

export type KindleFrontlightResponse = z.infer<typeof KindleFrontlightResponseSchema>;

/** 啟動 Kindle 無線 Pull 模式請求（透過 SSH 部署腳本與設定並背景啟動） */
export const KindlePullStartRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
  serverUrls: z.array(KindleServerUrlSchema).min(1).max(5).optional(),
  intervalSeconds: z.number().int().min(15).max(86400).optional(),
  light: z.number().int().min(0).max(24).optional(),
  maxCycles: z.number().int().min(0).max(1000).optional(),
  testMode: z.boolean().optional(),
  nightSleepEnabled: z.boolean().optional(),
  nightStartHour: z.number().int().min(0).max(23).optional(),
  nightEndHour: z.number().int().min(0).max(23).optional(),
  showFooterStatus: z.boolean().optional(),
  maxFailures: z.number().int().min(1).max(20).optional(),
  stopOnUsbReplug: z.boolean().optional(),
});

export type KindlePullStartRequest = z.infer<typeof KindlePullStartRequestSchema>;

/** 啟動 Kindle 無線 Pull 模式回應 */
export const KindlePullStartResponseSchema = z.object({
  ok: z.literal(true),
  host: z.string().min(1),
  pullState: z.literal('active'),
  serverUrls: z.array(KindleServerUrlSchema).min(1),
  intervalSeconds: z.number().int().min(15).max(86400),
  frontlight: z.number().int().min(0).max(24),
  maxCycles: z.number().int().min(0).max(1000),
  remoteDir: z.string().min(1),
  startedAt: z.string().min(1),
});

export type KindlePullStartResponse = z.infer<typeof KindlePullStartResponseSchema>;

/** 停止 Kindle 無線 Pull 模式請求（預設預約下次喚醒停止；可選立即 SSH 停止） */
export const KindlePullStopRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
  immediateSsh: z.boolean().optional(),
});

export type KindlePullStopRequest = z.infer<typeof KindlePullStopRequestSchema>;

/** 停止 Kindle 無線 Pull 模式回應 */
export const KindlePullStopResponseSchema = z.object({
  ok: z.literal(true),
  pullState: z.enum(['stopping', 'idle']),
  immediateSshExecuted: z.boolean(),
  message: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type KindlePullStopResponse = z.infer<typeof KindlePullStopResponseSchema>;

/** Kindle 端上報 Pull 狀態／停機／錯誤事件請求 */
export const KindlePullReportEventSchema = z.enum(['heartbeat', 'stopped', 'error']);
export type KindlePullReportEvent = z.infer<typeof KindlePullReportEventSchema>;

export const KindlePullReportRequestSchema = z.object({
  event: KindlePullReportEventSchema,
  batteryLevel: z.number().int().min(0).max(100).optional(),
  isCharging: z.boolean().optional(),
  usbOnline: z.boolean().optional(),
  cycleCount: z.number().int().nonnegative().optional(),
  wifiReconnectSeconds: z.number().int().nonnegative().optional(),
  reason: z.string().trim().min(1).max(120).optional(),
  error: z.string().trim().min(1).max(500).optional(),
});

export type KindlePullReportRequest = z.infer<typeof KindlePullReportRequestSchema>;

/** Kindle 端上報事件回應 */
export const KindlePullReportResponseSchema = z.object({
  ok: z.literal(true),
  pullState: KindlePullStateSchema,
  action: KindlePullActionSchema,
  nextRefreshSeconds: z.number().int().min(15).max(86400),
  expectedNextWakeAt: z.string().min(1),
  recordedAt: z.string().min(1),
});

export type KindlePullReportResponse = z.infer<typeof KindlePullReportResponseSchema>;

/** 電子紙螢幕擺放方向（與 KindleOrientation 完全相容） */
export const EINK_ORIENTATIONS = KINDLE_ORIENTATIONS;
export const EinkOrientationSchema = KindleOrientationSchema;
export type EinkOrientation = KindleOrientation;

/** 電子紙裝置品牌分類 */
export const EINK_DEVICE_BRANDS = ['kindle', 'kobo', 'generic'] as const;
export const EinkDeviceBrandSchema = z.enum(EINK_DEVICE_BRANDS);
export type EinkDeviceBrand = z.infer<typeof EinkDeviceBrandSchema>;

/** 內建電子紙裝置解析度規格 ID */
export const EINK_DEVICE_PROFILE_IDS = [
  'kindle-pw5',
  'kobo-clara-2e',
  'kobo-libra-2',
  'eink-6in-300',
  'eink-8in-300',
] as const;
export const EinkDeviceProfileIdSchema = z.enum(EINK_DEVICE_PROFILE_IDS);
export type EinkDeviceProfileId = z.infer<typeof EinkDeviceProfileIdSchema>;

/** 自訂電子紙渲染解析度邊界（避免過小跑版或過大耗盡記憶體） */
export const EINK_CUSTOM_DIMENSION_MIN = 400;
export const EINK_CUSTOM_DIMENSION_MAX = 3000;

/** 單一電子紙裝置解析度規格 */
export const EinkDeviceProfileSchema = z.object({
  id: EinkDeviceProfileIdSchema,
  label: z.string().min(1),
  brand: EinkDeviceBrandSchema,
  portraitWidth: z.number().int().min(EINK_CUSTOM_DIMENSION_MIN).max(EINK_CUSTOM_DIMENSION_MAX),
  portraitHeight: z.number().int().min(EINK_CUSTOM_DIMENSION_MIN).max(EINK_CUSTOM_DIMENSION_MAX),
  ppi: z.number().int().positive(),
  screenInches: z.number().positive(),
  description: z.string().min(1),
});
export type EinkDeviceProfile = z.infer<typeof EinkDeviceProfileSchema>;

/** GET /api/render/profiles 回應格式 */
export const EinkDeviceProfilesListResponseSchema = z.object({
  defaultProfileId: EinkDeviceProfileIdSchema,
  items: z.array(EinkDeviceProfileSchema),
});
export type EinkDeviceProfilesListResponse = z.infer<typeof EinkDeviceProfilesListResponseSchema>;

/** 多品牌電子紙裝置驅動類型（ADR-011） */
export const EINK_DEVICE_DRIVERS = ['kindle', 'kobo', 'generic-pull'] as const;
export const EinkDeviceDriverTypeSchema = z.enum(EINK_DEVICE_DRIVERS);
export type EinkDeviceDriverType = z.infer<typeof EinkDeviceDriverTypeSchema>;

/** 電子紙裝置運作模式（預留 standalone 獨立模式欄位） */
export const EINK_OPERATION_MODES = ['push', 'pull', 'standalone'] as const;
export const EinkOperationModeSchema = z.enum(EINK_OPERATION_MODES);
export type EinkOperationMode = z.infer<typeof EinkOperationModeSchema>;

/** 裝置解析度規格參照（內建規格 ID 或 custom 自訂尺寸） */
export const EinkDeviceProfileRefSchema = z.union([
  EinkDeviceProfileIdSchema,
  z.literal('custom'),
]);
export type EinkDeviceProfileRef = z.infer<typeof EinkDeviceProfileRefSchema>;

/** 電子紙裝置能力旗標（供後端檢查與 MUI 後台動態渲染控制項，ADR-011） */
export const EinkDeviceCapabilitiesSchema = z.object({
  canSshControl: z.boolean(),
  canPush: z.boolean(),
  canPullDeploy: z.boolean(),
  canKiosk: z.boolean(),
  canHotRestore: z.boolean(),
  canFrontlight: z.boolean(),
  frontlightMin: z.number().int().nonnegative(),
  frontlightMax: z.number().int().nonnegative(),
  canWarmth: z.boolean(),
  warmthMin: z.number().int().nonnegative().optional(),
  warmthMax: z.number().int().nonnegative().optional(),
  canQueryStatus: z.boolean(),
  canStandaloneDeploy: z.boolean(),
  canStandaloneAutostart: z.boolean(),
});
export type EinkDeviceCapabilities = z.infer<typeof EinkDeviceCapabilitiesSchema>;

/** 裝置有效渲染尺寸摘要（原生直式寬×高） */
export const EinkDeviceEffectiveDimensionsSchema = z.object({
  portraitWidth: z.number().int().min(EINK_CUSTOM_DIMENSION_MIN).max(EINK_CUSTOM_DIMENSION_MAX),
  portraitHeight: z.number().int().min(EINK_CUSTOM_DIMENSION_MIN).max(EINK_CUSTOM_DIMENSION_MAX),
  label: z.string().min(1),
});
export type EinkDeviceEffectiveDimensions = z.infer<typeof EinkDeviceEffectiveDimensionsSchema>;

const SAFE_DEVICE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const SAFE_EINK_SSH_HOST_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

/** 多品牌電子紙裝置持久化模型（對應 SQLite eink_devices） */
export const EinkDeviceSchema = z.object({
  id: z.string().trim().min(1).regex(SAFE_DEVICE_ID_REGEX, {
    message: 'Device id must start with alphanumeric and contain only a-z, A-Z, 0-9, -, _',
  }),
  name: z.string().trim().min(1).max(80),
  driver: EinkDeviceDriverTypeSchema,
  deviceProfileId: EinkDeviceProfileRefSchema.default('kindle-pw5'),
  customWidth: z.number().int().min(EINK_CUSTOM_DIMENSION_MIN).max(EINK_CUSTOM_DIMENSION_MAX).optional(),
  customHeight: z.number().int().min(EINK_CUSTOM_DIMENSION_MIN).max(EINK_CUSTOM_DIMENSION_MAX).optional(),
  sshHost: z.string().trim().min(1).optional(),
  sshWifiHost: z.string().trim().min(1).optional(),
  sshUsbHost: z.string().trim().min(1).optional(),
  fbinkBin: z.string().trim().min(1).optional(),
  remoteDir: z.string().trim().min(1).optional(),
  orientation: EinkOrientationSchema.default('landscape-right'),
  locationId: z.string().trim().min(1).optional(),
  hours: z.number().int().min(1).max(168).default(36),
  frontlight: z.number().int().min(0).max(100).default(0),
  warmth: z.number().int().min(0).max(10).optional(),
  operationMode: EinkOperationModeSchema.default('push'),
  autoPushEnabled: z.boolean().default(false),
  autoPushIntervalMinutes: z.number().int().min(1).max(1440).default(15),
  preventSleepOnPush: z.boolean().default(false),
  lastPushedAt: z.string().min(1).optional(),
  lastPushError: z.string().min(1).optional(),
  pullState: KindlePullStateSchema.default('idle'),
  pullServerUrls: z.array(KindleServerUrlSchema).default([]),
  pullIntervalSeconds: z.number().int().min(15).max(86400).default(1800),
  pullNightSleepEnabled: z.boolean().default(true),
  pullNightStartHour: z.number().int().min(0).max(23).default(23),
  pullNightEndHour: z.number().int().min(0).max(23).default(7),
  pullShowFooterStatus: z.boolean().default(true),
  pullMaxFailures: z.number().int().min(1).max(20).default(5),
  pullStopOnUsbReplug: z.boolean().default(true),
  pullHeartbeat: KindlePullHeartbeatSchema.default({
    consecutiveSuccesses: 0,
    consecutiveFailures: 0,
  }),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type EinkDevice = z.infer<typeof EinkDeviceSchema>;

/** 單一電子紙裝置 API 回應（附加能力旗標、有效尺寸、逾時判定與專屬拉圖路徑） */
export const EinkDeviceResponseSchema = EinkDeviceSchema.extend({
  capabilities: EinkDeviceCapabilitiesSchema,
  effectiveDimensions: EinkDeviceEffectiveDimensionsSchema,
  pullOverdue: z.boolean().default(false),
  pullUrlPath: z.string().min(1),
});
export type EinkDeviceResponse = z.infer<typeof EinkDeviceResponseSchema>;

/** GET /api/eink/devices 列表回應 */
export const EinkDevicesListResponseSchema = z.object({
  items: z.array(EinkDeviceResponseSchema),
  allowedHosts: z.array(z.string().min(1)),
  suggestedSshHosts: z.array(z.string().min(1)).default([]),
  hostAllowlistRestricted: z.boolean().default(false),
  controlEnabled: z.boolean(),
  suggestedServerUrls: z.array(z.string().min(1)).default([]),
  defaultDeviceId: z.string().min(1),
});
export type EinkDevicesListResponse = z.infer<typeof EinkDevicesListResponseSchema>;

/** POST /api/eink/devices 新增電子紙裝置請求 */
export const CreateEinkDeviceRequestSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .regex(SAFE_DEVICE_ID_REGEX, {
        message: 'Device id must start with alphanumeric and contain only a-z, A-Z, 0-9, -, _',
      })
      .optional(),
    name: z.string().trim().min(1).max(80),
    driver: EinkDeviceDriverTypeSchema,
    deviceProfileId: EinkDeviceProfileRefSchema.optional(),
    customWidth: z.number().int().min(EINK_CUSTOM_DIMENSION_MIN).max(EINK_CUSTOM_DIMENSION_MAX).optional(),
    customHeight: z.number().int().min(EINK_CUSTOM_DIMENSION_MIN).max(EINK_CUSTOM_DIMENSION_MAX).optional(),
    sshHost: z.string().trim().min(1).optional(),
    sshWifiHost: z.string().trim().min(1).optional(),
    sshUsbHost: z.string().trim().min(1).optional(),
    fbinkBin: z.string().trim().min(1).optional(),
    remoteDir: z.string().trim().min(1).optional(),
    orientation: EinkOrientationSchema.optional(),
    locationId: z.string().trim().min(1).optional(),
    hours: z.number().int().min(1).max(168).optional(),
    frontlight: z.number().int().min(0).max(100).optional(),
    warmth: z.number().int().min(0).max(10).optional(),
    operationMode: EinkOperationModeSchema.optional(),
    autoPushEnabled: z.boolean().optional(),
    autoPushIntervalMinutes: z.number().int().min(1).max(1440).optional(),
    preventSleepOnPush: z.boolean().optional(),
    pullServerUrls: z.array(KindleServerUrlSchema).max(5).optional(),
    pullIntervalSeconds: z.number().int().min(15).max(86400).optional(),
    pullNightSleepEnabled: z.boolean().optional(),
    pullNightStartHour: z.number().int().min(0).max(23).optional(),
    pullNightEndHour: z.number().int().min(0).max(23).optional(),
    pullShowFooterStatus: z.boolean().optional(),
    pullMaxFailures: z.number().int().min(1).max(20).optional(),
    pullStopOnUsbReplug: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.deviceProfileId !== 'custom' ||
      (data.customWidth !== undefined && data.customHeight !== undefined),
    {
      message: 'customWidth and customHeight are required when deviceProfileId is "custom"',
    },
  );
export type CreateEinkDeviceRequest = z.infer<typeof CreateEinkDeviceRequestSchema>;

/** PATCH /api/eink/devices/:id 更新電子紙裝置請求 */
export const UpdateEinkDeviceRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    deviceProfileId: EinkDeviceProfileRefSchema.optional(),
    customWidth: z
      .number()
      .int()
      .min(EINK_CUSTOM_DIMENSION_MIN)
      .max(EINK_CUSTOM_DIMENSION_MAX)
      .nullable()
      .optional(),
    customHeight: z
      .number()
      .int()
      .min(EINK_CUSTOM_DIMENSION_MIN)
      .max(EINK_CUSTOM_DIMENSION_MAX)
      .nullable()
      .optional(),
    sshHost: z.string().trim().min(1).nullable().optional(),
    sshWifiHost: z.string().trim().min(1).nullable().optional(),
    sshUsbHost: z.string().trim().min(1).nullable().optional(),
    fbinkBin: z.string().trim().min(1).nullable().optional(),
    remoteDir: z.string().trim().min(1).nullable().optional(),
    orientation: EinkOrientationSchema.optional(),
    locationId: z.string().trim().min(1).nullable().optional(),
    hours: z.number().int().min(1).max(168).optional(),
    frontlight: z.number().int().min(0).max(100).optional(),
    warmth: z.number().int().min(0).max(10).nullable().optional(),
    operationMode: EinkOperationModeSchema.optional(),
    autoPushEnabled: z.boolean().optional(),
    autoPushIntervalMinutes: z.number().int().min(1).max(1440).optional(),
    preventSleepOnPush: z.boolean().optional(),
    pullServerUrls: z.array(KindleServerUrlSchema).max(5).optional(),
    pullIntervalSeconds: z.number().int().min(15).max(86400).optional(),
    pullNightSleepEnabled: z.boolean().optional(),
    pullNightStartHour: z.number().int().min(0).max(23).optional(),
    pullNightEndHour: z.number().int().min(0).max(23).optional(),
    pullShowFooterStatus: z.boolean().optional(),
    pullMaxFailures: z.number().int().min(1).max(20).optional(),
    pullStopOnUsbReplug: z.boolean().optional(),
  })
  .refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    {
      message: 'At least one field must be provided for update',
    },
  );
export type UpdateEinkDeviceRequest = z.infer<typeof UpdateEinkDeviceRequestSchema>;

/** 跨品牌電子紙裝置即時狀態（Kindle / Kobo 共用結構） */
export const EinkDeviceStatusSchema = z.object({
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
  host: z.string().min(1),
  connected: z.boolean(),
  checkedAt: z.string().min(1),
  firmwareVersion: z.string().optional(),
  model: z.string().optional(),
  powerdState: z.string().optional(),
  batteryLevel: z.number().min(0).max(100).optional(),
  isCharging: z.boolean().optional(),
  usbOnline: z.boolean().optional(),
  preventScreenSaver: z.boolean().optional(),
  disableScreenOff: z.boolean().optional(),
  frontlight: z.number().int().min(0).max(100).optional(),
  frontlightMax: z.number().int().nonnegative().optional(),
  warmth: z.number().int().min(0).max(10).optional(),
  warmthMax: z.number().int().nonnegative().optional(),
  nativeUiRunning: z.boolean().optional(),
  nativeUiLabel: z.string().optional(),
  nativeUiRaw: z.string().optional(),
  fbinkAvailable: z.boolean().optional(),
  ntxIoAvailable: z.boolean().optional(),
  wifiModule: z.string().optional(),
  mode: KindleDeviceModeSchema,
});
export type EinkDeviceStatus = z.infer<typeof EinkDeviceStatusSchema>;

/** 多裝置立即推圖請求／回應 */
export const EinkDevicePushRequestSchema = KindlePushRequestSchema;
export type EinkDevicePushRequest = z.infer<typeof EinkDevicePushRequestSchema>;

export const EinkDevicePushResponseSchema = KindlePushResponseSchema.extend({
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
});
export type EinkDevicePushResponse = z.infer<typeof EinkDevicePushResponseSchema>;

/** 多裝置進入 Kiosk 請求／回應 */
export const EinkDeviceKioskRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
  light: z.number().int().min(0).max(100).optional(),
  warmth: z.number().int().min(0).max(10).optional(),
  pushAfter: z.boolean().optional(),
  orientation: EinkOrientationSchema.optional(),
  locationId: z.string().trim().min(1).optional(),
  hours: z.number().int().min(1).max(168).optional(),
  refresh: z.boolean().optional(),
});
export type EinkDeviceKioskRequest = z.infer<typeof EinkDeviceKioskRequestSchema>;

export const EinkDeviceKioskResponseSchema = z.object({
  ok: z.literal(true),
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
  host: z.string().min(1),
  frontlight: z.number().int().min(0).max(100),
  warmth: z.number().int().min(0).max(10).optional(),
  mode: z.literal('kiosk'),
  pushResult: EinkDevicePushResponseSchema.optional(),
  updatedAt: z.string().min(1),
});
export type EinkDeviceKioskResponse = z.infer<typeof EinkDeviceKioskResponseSchema>;

/** 多裝置恢復原生閱讀介面請求／回應 */
export const EinkDeviceRestoreRequestSchema = KindleRestoreRequestSchema;
export type EinkDeviceRestoreRequest = z.infer<typeof EinkDeviceRestoreRequestSchema>;

export const EinkDeviceRestoreResponseSchema = KindleRestoreResponseSchema.extend({
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
  hotRestored: z.boolean().optional(),
  message: z.string().min(1).optional(),
});
export type EinkDeviceRestoreResponse = z.infer<typeof EinkDeviceRestoreResponseSchema>;

/** 多裝置前光與色溫調整請求／回應 */
export const EinkDeviceLightRequestSchema = z
  .object({
    host: z.string().trim().min(1).optional(),
    light: z.number().int().min(0).max(100).optional(),
    warmth: z.number().int().min(0).max(10).optional(),
  })
  .refine((data) => data.light !== undefined || data.warmth !== undefined, {
    message: 'Either light or warmth must be provided',
  });
export type EinkDeviceLightRequest = z.infer<typeof EinkDeviceLightRequestSchema>;

export const EinkDeviceLightResponseSchema = z.object({
  ok: z.literal(true),
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
  host: z.string().min(1),
  frontlight: z.number().int().min(0).max(100),
  warmth: z.number().int().min(0).max(10).optional(),
  updatedAt: z.string().min(1),
});
export type EinkDeviceLightResponse = z.infer<typeof EinkDeviceLightResponseSchema>;

/** 多裝置無線 Pull 啟動／停止／上報請求與回應 */
export const EinkDevicePullStartRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
  serverUrls: z.array(KindleServerUrlSchema).min(1).max(5).optional(),
  intervalSeconds: z.number().int().min(15).max(86400).optional(),
  light: z.number().int().min(0).max(100).optional(),
  warmth: z.number().int().min(0).max(10).optional(),
  maxCycles: z.number().int().min(0).max(1000).optional(),
  testMode: z.boolean().optional(),
  nightSleepEnabled: z.boolean().optional(),
  nightStartHour: z.number().int().min(0).max(23).optional(),
  nightEndHour: z.number().int().min(0).max(23).optional(),
  showFooterStatus: z.boolean().optional(),
  maxFailures: z.number().int().min(1).max(20).optional(),
  stopOnUsbReplug: z.boolean().optional(),
});
export type EinkDevicePullStartRequest = z.infer<typeof EinkDevicePullStartRequestSchema>;

export const EinkDevicePullStartResponseSchema = z.object({
  ok: z.literal(true),
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
  host: z.string().min(1),
  pullState: z.literal('active'),
  serverUrls: z.array(KindleServerUrlSchema).min(1),
  intervalSeconds: z.number().int().min(15).max(86400),
  frontlight: z.number().int().min(0).max(100),
  warmth: z.number().int().min(0).max(10).optional(),
  maxCycles: z.number().int().min(0).max(1000),
  remoteDir: z.string().min(1),
  startedAt: z.string().min(1),
});
export type EinkDevicePullStartResponse = z.infer<typeof EinkDevicePullStartResponseSchema>;

export const EinkDevicePullStopRequestSchema = KindlePullStopRequestSchema;
export type EinkDevicePullStopRequest = z.infer<typeof EinkDevicePullStopRequestSchema>;

export const EinkDevicePullStopResponseSchema = KindlePullStopResponseSchema.extend({
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
});
export type EinkDevicePullStopResponse = z.infer<typeof EinkDevicePullStopResponseSchema>;

export const EinkDevicePullReportRequestSchema = KindlePullReportRequestSchema;
export type EinkDevicePullReportRequest = z.infer<typeof EinkDevicePullReportRequestSchema>;

export const EinkDevicePullReportResponseSchema = KindlePullReportResponseSchema.extend({
  deviceId: z.string().min(1),
});
export type EinkDevicePullReportResponse = z.infer<typeof EinkDevicePullReportResponseSchema>;

// ===== Standalone 無伺服器獨立運作模式契約（ADR-012 / SESSION-020） =====

/** Standalone 佈署模式：trial（防變磚安全試驗模式）| production（正式常駐模式） */
export const STANDALONE_DEPLOY_MODES = ['trial', 'production'] as const;
export const StandaloneDeployModeSchema = z.enum(STANDALONE_DEPLOY_MODES);
export type StandaloneDeployMode = z.infer<typeof StandaloneDeployModeSchema>;

/** 環境檢測單項狀態 */
export const STANDALONE_PREFLIGHT_STATUSES = ['pass', 'warn', 'fail'] as const;
export const StandalonePreflightStatusSchema = z.enum(STANDALONE_PREFLIGHT_STATUSES);
export type StandalonePreflightStatus = z.infer<typeof StandalonePreflightStatusSchema>;

/** 環境檢測檢查範圍 */
export const StandalonePreflightScopeSchema = z.enum(['host', 'device']);
export type StandalonePreflightScope = z.infer<typeof StandalonePreflightScopeSchema>;

/** 單一環境檢測項目 */
export const StandalonePreflightCheckSchema = z.object({
  id: z.string().min(1),
  scope: StandalonePreflightScopeSchema,
  label: z.string().min(1),
  status: StandalonePreflightStatusSchema,
  detail: z.string().min(1),
  remediation: z.string().min(1).optional(),
});
export type StandalonePreflightCheck = z.infer<typeof StandalonePreflightCheckSchema>;

/** 試驗模式執行報告（對應裝置端 trial-result.json） */
export const StandaloneTrialReportSchema = z.object({
  status: z.enum(['running', 'passed', 'failed', 'aborted']),
  passed: z.boolean(),
  startedAt: z.string().min(1),
  finishedAt: z.string().min(1).nullable().optional(),
  cyclesCompleted: z.number().int().nonnegative(),
  cyclesSucceeded: z.number().int().nonnegative(),
  cyclesTarget: z.number().int().positive().nullable().optional(),
  maxDurationSeconds: z.number().int().positive().nullable().optional(),
  rtcMemSleepCount: z.number().int().nonnegative().default(0),
  wifiReconnectSeconds: z.array(z.number().int().nonnegative()).default([]),
  peakRssKb: z.number().int().nonnegative().nullable().optional(),
  exitReason: z.string().min(1),
  lastError: z.string().nullable().optional(),
  restored: z.boolean(),
  profileId: z.string().min(1),
});
export type StandaloneTrialReport = z.infer<typeof StandaloneTrialReportSchema>;

/** POST /api/eink/devices/:id/standalone/preflight 請求 */
export const StandalonePreflightRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
  mode: StandaloneDeployModeSchema.default('production'),
  locationId: z.string().trim().min(1).optional(),
  customLocation: z
    .object({
      name: z.string().trim().min(1).max(80),
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      countryCode: z.string().trim().min(2).max(4).optional(),
    })
    .optional(),
  includeCwaApiKey: z.boolean().default(false),
  cwaApiKey: z.string().trim().optional(),
  installAutostart: z.boolean().optional(),
  touchDevice: z.string().trim().min(1).optional(),
});
export type StandalonePreflightRequest = z.infer<typeof StandalonePreflightRequestSchema>;

/** POST /api/eink/devices/:id/standalone/preflight 回應 */
export const StandalonePreflightResponseSchema = z.object({
  ok: z.literal(true),
  ready: z.boolean(),
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
  host: z.string().min(1),
  mode: StandaloneDeployModeSchema,
  checks: z.array(StandalonePreflightCheckSchema),
  summary: z.object({
    passCount: z.number().int().nonnegative(),
    warnCount: z.number().int().nonnegative(),
    failCount: z.number().int().nonnegative(),
  }),
  hostInfo: z.object({
    binaryPath: z.string().min(1),
    binarySizeBytes: z.number().int().nonnegative().optional(),
    cwaKeyConfiguredOnServer: z.boolean(),
    resolvedLocationName: z.string().optional(),
  }),
  deviceInfo: z.object({
    arch: z.string().optional(),
    fbinkVersion: z.string().optional(),
    fbinkImageSupport: z.boolean().optional(),
    rootfsFreeMb: z.number().nonnegative().optional(),
    onboardFreeMb: z.number().nonnegative().optional(),
    wifiModule: z.string().optional(),
    standaloneRunning: z.boolean().optional(),
    pullRunning: z.boolean().optional(),
    autostartInstalled: z.boolean().optional(),
    trialReport: StandaloneTrialReportSchema.optional(),
  }),
  checkedAt: z.string().min(1),
});
export type StandalonePreflightResponse = z.infer<typeof StandalonePreflightResponseSchema>;

/** GET /api/eink/devices/:id/standalone/status 回應 */
export const StandaloneDeviceStateResponseSchema = z.object({
  ok: z.literal(true),
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
  host: z.string().min(1),
  installed: z.boolean(),
  binaryPath: z.string().min(1),
  running: z.boolean(),
  pid: z.number().int().positive().optional(),
  autostartInstalled: z.boolean(),
  hasConfig: z.boolean(),
  hasCwaApiKey: z.boolean(),
  configuredLocationName: z.string().optional(),
  configuredOrientation: EinkOrientationSchema.optional(),
  cwaKeyConfiguredOnServer: z.boolean(),
  scheduleSynced: z.boolean().default(false),
  scheduleSyncedAt: z.string().min(1).optional(),
  scheduleOverrideLocationName: z.string().min(1).optional(),
  scheduleEventCount: z.number().int().nonnegative().optional(),
  scheduleUpcomingEventCount: z.number().int().nonnegative().optional(),
  trialReport: StandaloneTrialReportSchema.optional(),
  recentLogs: z.array(z.string()).default([]),
  checkedAt: z.string().min(1),
});
export type StandaloneDeviceStateResponse = z.infer<typeof StandaloneDeviceStateResponseSchema>;

/** POST /api/eink/devices/:id/standalone/deploy 請求 */
export const StandaloneDeployRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
  /** 預設為安全常駐模式（production + installAutostart: false，重開即回原廠）；trial 為選用有界自動還原試驗模式 */
  mode: StandaloneDeployModeSchema.default('production'),
  locationId: z.string().trim().min(1).optional(),
  customLocation: z
    .object({
      name: z.string().trim().min(1).max(80),
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      countryCode: z.string().trim().min(2).max(4).optional(),
    })
    .optional(),
  orientation: EinkOrientationSchema.optional(),
  hours: z.number().int().min(1).max(72).optional(),
  refreshIntervalSeconds: z.number().int().min(60).max(86400).optional(),
  nightSleepEnabled: z.boolean().optional(),
  nightStartHour: z.number().int().min(0).max(23).optional(),
  nightEndHour: z.number().int().min(0).max(23).optional(),
  frontlight: z.number().int().min(0).max(100).nullable().optional(),
  warmth: z.number().int().min(0).max(10).nullable().optional(),
  includeCwaApiKey: z.boolean().default(false),
  cwaApiKey: z.string().trim().optional(),
  /** 僅於 Kobo production 模式可選啟用（預設 false＝安全常駐、重開即回原廠）；trial 與 Kindle 硬性強制為 false */
  installAutostart: z.boolean().default(false),
  /** 佈署完成後立即在裝置背景啟動（預設 true） */
  startImmediately: z.boolean().default(true),
  /** 立即啟動時是否先顯示 30 秒防誤觸緩衝頁（預設 false，直接進天氣；trial 預設 false 或可選開啟） */
  showBootGuardOnStart: z.boolean().default(false),
  /** 試驗模式固定輪數上限（預設 2 輪，完成至少一次 RTC 深度休眠喚醒＋冷重連驗證後自動還原） */
  trialMaxCycles: z.number().int().min(1).max(20).default(2),
  /** 試驗模式牆上時間上限（秒，預設 600 秒 = 10 分鐘，含休眠時間，時間到必定自動還原） */
  trialMaxDurationSeconds: z.number().int().min(60).max(3600).default(600),
  /** 試驗模式每輪休眠間隔（秒，預設 30 秒，方便 2 分鐘內完成雙輪 RTC 實測） */
  trialIntervalSeconds: z.number().int().min(15).max(1800).default(30),
  /** 進階選項：略過 preflight 強制佈署（預設 false） */
  skipPreflight: z.boolean().default(false),
  /** 進階選項：冷開機倒數秒數（預設 30 秒） */
  bootGuardCountdownSeconds: z.number().int().min(5).max(120).optional(),
  /** 進階選項：觸控裝置路徑（預設 /dev/input/event1） */
  touchDevice: z.string().trim().min(1).optional(),
  /** 佈署時是否順便同步最新預設地點與未來行程快照（schedule.json，預設 true，ADR-013） */
  syncScheduleOnDeploy: z.boolean().default(true),
  /** 佈署初始同步涵蓋天數（預設 14 天，1–30 天） */
  scheduleHorizonDays: z.number().int().min(1).max(30).default(14),
});
export type StandaloneDeployRequest = z.infer<typeof StandaloneDeployRequestSchema>;

/** 佈署單一步驟摘要 */
export const StandaloneDeployStepSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  status: z.enum(['ok', 'skipped']),
  detail: z.string().min(1),
});
export type StandaloneDeployStep = z.infer<typeof StandaloneDeployStepSchema>;

/** POST /api/eink/devices/:id/standalone/deploy 回應 */
export const StandaloneDeployResponseSchema = z.object({
  ok: z.literal(true),
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
  host: z.string().min(1),
  mode: StandaloneDeployModeSchema,
  locationName: z.string().min(1),
  cwaEnabled: z.boolean(),
  autostartInstalled: z.boolean(),
  started: z.boolean(),
  trialGuard: z
    .object({
      maxCycles: z.number().int().positive(),
      maxDurationSeconds: z.number().int().positive(),
      intervalSeconds: z.number().int().positive(),
      autostartDisabledForSafety: z.literal(true),
      autoRestoreGuaranteed: z.literal(true),
    })
    .optional(),
  steps: z.array(StandaloneDeployStepSchema),
  preflight: StandalonePreflightResponseSchema.optional(),
  message: z.string().min(1),
  deployedAt: z.string().min(1),
});
export type StandaloneDeployResponse = z.infer<typeof StandaloneDeployResponseSchema>;

/** POST /api/eink/devices/:id/standalone/restore 請求 */
export const StandaloneRestoreRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
  /** 是否連同 config.json 整個刪除（false 時仍會抹除 CWA_API_KEY 並移除 udev 自啟） */
  wipeConfig: z.boolean().default(false),
  reason: z.string().trim().min(1).max(64).default('dashboard_restore'),
});
export type StandaloneRestoreRequest = z.infer<typeof StandaloneRestoreRequestSchema>;

/** POST /api/eink/devices/:id/standalone/restore 回應 */
export const StandaloneRestoreResponseSchema = z.object({
  ok: z.literal(true),
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
  host: z.string().min(1),
  autostartRemoved: z.boolean(),
  apiKeyWiped: z.boolean(),
  scheduleRemoved: z.boolean().optional(),
  configDeleted: z.boolean(),
  hotRestored: z.boolean(),
  message: z.string().min(1),
  restoredAt: z.string().min(1),
});
export type StandaloneRestoreResponse = z.infer<typeof StandaloneRestoreResponseSchema>;

// ===== Standalone 離線地點與行程同步契約（ADR-013 / SESSION-024） =====

/** POST /api/eink/devices/:id/standalone/sync-schedule 請求 */
export const StandaloneSyncScheduleRequestSchema = z.object({
  host: z.string().trim().min(1).optional(),
  horizonDays: z.number().int().min(1).max(30).default(14),
  maxEvents: z.number().int().min(1).max(60).default(60),
  overrideLocationId: z.string().trim().min(1).optional(),
  triggerReload: z.boolean().default(true),
});
export type StandaloneSyncScheduleRequest = z.infer<typeof StandaloneSyncScheduleRequestSchema>;

/** 同步過程中因無法解析地點或座標而跳過的行程摘要 */
export const StandaloneSyncScheduleSkippedEventSchema = z.object({
  eventId: z.string().min(1),
  title: z.string().min(1),
  startTime: z.string().min(1),
  endTime: z.string().min(1),
  reason: z.string().min(1),
});
export type StandaloneSyncScheduleSkippedEvent = z.infer<
  typeof StandaloneSyncScheduleSkippedEventSchema
>;

/** POST /api/eink/devices/:id/standalone/sync-schedule 回應 */
export const StandaloneSyncScheduleResponseSchema = z.object({
  ok: z.literal(true),
  deviceId: z.string().min(1),
  driver: EinkDeviceDriverTypeSchema,
  platform: z.enum(['kobo', 'kindle']),
  host: z.string().min(1),
  remoteScheduleFile: z.string().min(1),
  syncedAt: z.string().min(1),
  horizonDays: z.number().int().min(1).max(30),
  overrideLocation: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    county: z.string(),
    township: z.string().optional(),
    countryCode: z.string().min(1),
    lat: z.number(),
    lon: z.number(),
    cwaDataset3Day: z.string().optional(),
  }),
  syncedEventCount: z.number().int().nonnegative(),
  syncedEvents: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string().min(1),
      startTime: z.string().min(1),
      endTime: z.string().min(1),
      locationName: z.string().min(1),
    }),
  ),
  skippedEvents: z.array(StandaloneSyncScheduleSkippedEventSchema),
  daemonRunning: z.boolean(),
  sighupSent: z.boolean(),
  message: z.string().min(1),
});
export type StandaloneSyncScheduleResponse = z.infer<typeof StandaloneSyncScheduleResponseSchema>;
