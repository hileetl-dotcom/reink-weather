import { existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import {
  ScheduleLocationResolver,
  SynthesisEngine,
  createDefaultProviderConfig,
  type WeatherProvider,
} from '@weather/core';
import {
  CreateDefaultLocationRequestSchema,
  CreateEinkDeviceRequestSchema,
  CreateScheduleEventRequestSchema,
  DEFAULT_EINK_DEVICE_PROFILE_ID,
  DEFAULT_EINK_KINDLE_DEVICE_ID,
  EINK_CUSTOM_DIMENSION_MAX,
  EINK_CUSTOM_DIMENSION_MIN,
  EINK_DEVICE_PROFILES,
  EINK_DEVICE_PROFILE_IDS,
  EinkDeviceKioskRequestSchema,
  EinkDeviceLightRequestSchema,
  EinkDevicePullReportRequestSchema,
  EinkDevicePullStartRequestSchema,
  EinkDevicePullStopRequestSchema,
  EinkDevicePushRequestSchema,
  EinkDeviceRestoreRequestSchema,
  EventSourceSchema,
  KindleFrontlightRequestSchema,
  KindleKioskRequestSchema,
  KindlePullReportRequestSchema,
  KindlePullStartRequestSchema,
  KindlePullStopRequestSchema,
  KindlePushRequestSchema,
  KindleRestoreRequestSchema,
  StandaloneDeployRequestSchema,
  StandalonePreflightRequestSchema,
  StandaloneRestoreRequestSchema,
  StandaloneSyncScheduleRequestSchema,
  SummaryModeSchema,
  TAIWAN_COUNTIES,
  TAIWAN_LOCATIONS,
  TAIWAN_TOWNSHIPS,
  UpdateDefaultLocationRequestSchema,
  UpdateEinkDeviceRequestSchema,
  UpdateKindleSettingsRequestSchema,
  UpdateProviderConfigRequestSchema,
  UpdateScheduleEventRequestSchema,
  findEinkDeviceProfileById,
  findTaiwanCountyById,
  findTaiwanCountyByName,
  findTaiwanLocationById,
  findTaiwanTownshipsByCounty,
  type EinkDevice,
  type EinkDeviceProfileId,
  type EventSource,
  type HealthResponse,
  type KindleOrientation,
  type KindleRenderMode,
  type LocationRef,
  type SummaryMode,
} from '@weather/shared';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { createWeatherDatabase, type WeatherDatabase } from './db/index.js';
import {
  ApiError,
  mapErrorToHttpResponse,
  parseJsonBody,
  parseOptionalJsonBody,
} from './errors.js';
import {
  renderKindleWeatherPng,
  type KindleRenderFooterStatus,
} from './render/index.js';
import {
  EinkDeviceController,
  type EinkDeviceControllerOptions,
} from './services/eink/index.js';
import { ForecastService } from './services/forecast-service.js';
import {
  KindleController,
  type KindleControllerOptions,
} from './services/kindle-controller.js';
import {
  enrichProviderConfig,
  providerRequiresApiKey,
} from './services/provider-secrets.js';

export interface CreateAppOptions {
  /** SQLite 資料庫實例；未提供時自動建立獨立 `:memory:` 資料庫 */
  db?: WeatherDatabase;
  /** 靜態註冊的氣象 Provider 陣列 */
  providers?: readonly WeatherProvider[];
  /** 可注入自訂綜合評估引擎（預設使用標準 SynthesisEngine） */
  synthesisEngine?: SynthesisEngine;
  /** 可注入自訂行程地區解析器 */
  resolver?: ScheduleLocationResolver;
  /** 可注入時間函式，便於決定性測試 */
  now?: () => Date;
  /** CORS 來源設定（設為 false 可停用；未指定時預設開放） */
  corsOrigin?: string | string[] | boolean;
  /** 可注入自訂 Kindle 控制器或設定選項（便於離線 Mock 測試與排程啟用） */
  kindleController?: KindleController;
  kindle?: Omit<KindleControllerOptions, 'db' | 'forecastService' | 'now'> & {
    enableScheduler?: boolean;
  };
  /** 可注入自訂多品牌電子紙裝置控制器或設定選項（ADR-011） */
  einkDeviceController?: EinkDeviceController;
  eink?: Omit<EinkDeviceControllerOptions, 'db' | 'forecastService' | 'now'> & {
    enableScheduler?: boolean;
  };
  /**
   * 可選：前端建置靜態檔目錄（例如 `apps/web/dist`）。
   * 指定且目錄內存在 `index.html` 時，由同一服務提供 Web 管理後台與 SPA fallback；
   * 未指定時僅提供 `/api/*` 端點。
   */
  webDistDir?: string;
  /** 可選：覆寫讀取環境變數 CWA_API_KEY 的函式（便於離線測試，預設讀取 process.env.CWA_API_KEY） */
  envCwaApiKey?: () => string;
}

function isApiPath(path: string): boolean {
  return path === '/api' || path.startsWith('/api/');
}

function hasFileExtension(path: string): boolean {
  const lastSegment = path.slice(path.lastIndexOf('/') + 1);
  return lastSegment.includes('.');
}

/**
 * 解析前端建置靜態檔目錄（支援 `WEB_DIST_DIR` 環境變數覆寫或停用）。
 * - 未設定環境變數時自動檢查預設目錄（`apps/web/dist`）是否存在 `index.html`
 * - 設為 `false` / `0` / `disabled` / `none` 時停用靜態托管（僅提供純 API）
 */
export function resolveWebDistDir(options: {
  envValue?: string;
  defaultDir: string;
  cwd?: string;
}): string | undefined {
  const raw = options.envValue?.trim();
  if (raw !== undefined && raw !== '') {
    const normalized = raw.toLowerCase();
    if (
      normalized === 'false' ||
      normalized === '0' ||
      normalized === 'disabled' ||
      normalized === 'none'
    ) {
      return undefined;
    }
    const candidate = resolve(options.cwd ?? process.cwd(), raw);
    return existsSync(join(candidate, 'index.html')) ? candidate : undefined;
  }

  const fallback = resolve(options.defaultDir);
  return existsSync(join(fallback, 'index.html')) ? fallback : undefined;
}

function resolveLocationInput(input: {
  location?: LocationRef;
  locationId?: string;
}): LocationRef | undefined {
  if (input.location !== undefined) {
    return input.location;
  }
  if (input.locationId !== undefined) {
    const matched = findTaiwanLocationById(input.locationId);
    if (!matched) {
      throw new ApiError(
        404,
        'LOCATION_NOT_FOUND',
        `Unknown locationId "${input.locationId}"`,
      );
    }
    return matched;
  }
  return undefined;
}

function parseRefreshFlag(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

function parseOptionalSummaryMode(value: string | undefined): SummaryMode | undefined {
  if (!value || value.trim() === '') {
    return undefined;
  }
  const parsed = SummaryModeSchema.safeParse(value.trim().toLowerCase());
  if (!parsed.success) {
    throw new ApiError(
      400,
      'INVALID_INPUT',
      `Invalid summaryMode "${value}" (expected smart_day or full_range)`,
    );
  }
  return parsed.data;
}

function parseKindleOrientation(
  value: string | undefined,
  fallback: KindleOrientation,
): KindleOrientation {
  if (!value || value.trim() === '') {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'landscape' || normalized === 'landscape-right') {
    return 'landscape-right';
  }
  if (normalized === 'landscape-left') {
    return 'landscape-left';
  }
  if (normalized === 'portrait') {
    return 'portrait';
  }
  throw new ApiError(
    400,
    'INVALID_INPUT',
    `Invalid Kindle orientation "${value}" (expected landscape-right, landscape-left, or portrait)`,
  );
}

function parsePositiveHours(value: string | undefined): number | undefined {
  if (!value || value.trim() === '') {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 168) {
    throw new ApiError(
      400,
      'INVALID_INPUT',
      `Invalid hours "${value}" (expected a positive number up to 168)`,
    );
  }
  return parsed;
}

function parseOptionalKindleMode(value: string | undefined): KindleRenderMode | undefined {
  if (!value || value.trim() === '') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'pull' || normalized === 'push' || normalized === 'preview') {
    return normalized;
  }
  return undefined;
}

function parseOptionalIntRange(
  value: string | undefined,
  min: number,
  max: number,
): number | undefined {
  if (!value || value.trim() === '') {
    return undefined;
  }
  const num = Number(value.trim());
  if (!Number.isInteger(num) || num < min || num > max) {
    return undefined;
  }
  return num;
}

function parseOptionalBoolParam(value: string | undefined): boolean | undefined {
  if (!value || value.trim() === '') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no') {
    return false;
  }
  return undefined;
}

interface ParsedEinkRenderTarget {
  deviceProfileId?: EinkDeviceProfileId;
  width?: number;
  height?: number;
  deviceLabel?: string;
  /** 是否為預設 Kindle Paperwhite 5（無自訂尺寸覆寫） */
  isDefaultKindleProfile: boolean;
}

function parseStrictCustomDimension(name: 'width' | 'height', raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ApiError(
      400,
      'INVALID_INPUT',
      `Invalid ${name} "${raw}" (expected an integer between ${EINK_CUSTOM_DIMENSION_MIN} and ${EINK_CUSTOM_DIMENSION_MAX})`,
    );
  }
  const parsed = Number(trimmed);
  if (
    !Number.isInteger(parsed) ||
    parsed < EINK_CUSTOM_DIMENSION_MIN ||
    parsed > EINK_CUSTOM_DIMENSION_MAX
  ) {
    throw new ApiError(
      400,
      'INVALID_INPUT',
      `Invalid ${name} "${raw}" (expected an integer between ${EINK_CUSTOM_DIMENSION_MIN} and ${EINK_CUSTOM_DIMENSION_MAX})`,
    );
  }
  return parsed;
}

function parseEinkRenderTarget(
  rawDevice: string | undefined,
  rawWidth: string | undefined,
  rawHeight: string | undefined,
): ParsedEinkRenderTarget {
  const deviceTrimmed = rawDevice?.trim() || undefined;
  const widthTrimmed = rawWidth?.trim() || undefined;
  const heightTrimmed = rawHeight?.trim() || undefined;

  let matchedProfileId: EinkDeviceProfileId | undefined;
  let matchedProfileLabel: string | undefined;
  if (deviceTrimmed !== undefined) {
    const profile = findEinkDeviceProfileById(deviceTrimmed);
    if (!profile) {
      throw new ApiError(
        400,
        'INVALID_INPUT',
        `Unknown e-ink device profile "${deviceTrimmed}" (supported: ${EINK_DEVICE_PROFILE_IDS.join(', ')})`,
      );
    }
    matchedProfileId = profile.id;
    matchedProfileLabel = profile.label;
  }

  if (widthTrimmed !== undefined || heightTrimmed !== undefined) {
    if (widthTrimmed === undefined || heightTrimmed === undefined) {
      throw new ApiError(
        400,
        'INVALID_INPUT',
        'Both width and height must be provided together for custom e-ink dimensions',
      );
    }
    const width = parseStrictCustomDimension('width', widthTrimmed);
    const height = parseStrictCustomDimension('height', heightTrimmed);
    return {
      width,
      height,
      ...(matchedProfileLabel !== undefined ? { deviceLabel: matchedProfileLabel } : {}),
      isDefaultKindleProfile: false,
    };
  }

  const resolvedProfileId = matchedProfileId ?? DEFAULT_EINK_DEVICE_PROFILE_ID;
  return {
    deviceProfileId: resolvedProfileId,
    isDefaultKindleProfile: resolvedProfileId === DEFAULT_EINK_DEVICE_PROFILE_ID,
  };
}

export function createApp(options: CreateAppOptions = {}): Hono {
  const now = options.now ?? (() => new Date());
  const db = options.db ?? createWeatherDatabase({ path: ':memory:', now });
  const providers = options.providers ?? [];

  if (providers.length > 0) {
    db.providerConfigs.ensureDefaults(
      providers.map((provider) => createDefaultProviderConfig(provider)),
    );
  }

  const forecastService = new ForecastService({
    db,
    providers,
    synthesisEngine: options.synthesisEngine,
    resolver: options.resolver,
    now,
  });

  const explicitKindleController = options.kindleController;
  const einkDeviceController =
    options.einkDeviceController ??
    new EinkDeviceController({
      db,
      forecastService,
      now,
      ...(options.kindle ?? {}),
      ...(options.eink ?? {}),
    });

  if (options.eink?.enableScheduler || options.kindle?.enableScheduler) {
    if (explicitKindleController) {
      explicitKindleController.startScheduler();
    } else {
      einkDeviceController.startScheduler();
    }
  }

  const app = new Hono();

  if (options.corsOrigin !== false) {
    if (typeof options.corsOrigin === 'string' || Array.isArray(options.corsOrigin)) {
      app.use('/api/*', cors({ origin: options.corsOrigin }));
    } else {
      app.use('/api/*', cors());
    }
  }

  app.get('/api/health', (c) => {
    const payload: HealthResponse = {
      status: 'ok',
      service: '@weather/api',
      timestamp: now().toISOString(),
    };
    return c.json(payload);
  });

  // 台灣行政區參考目錄（預設回傳 22 縣市；支援 ?level=county|township|all 與 &countyId=...）
  app.get('/api/locations', (c) => {
    const rawLevel = c.req.query('level')?.trim().toLowerCase() || 'county';
    const countyId = c.req.query('countyId')?.trim() || undefined;

    if (rawLevel === 'county') {
      return c.json({ items: [...TAIWAN_COUNTIES] });
    }

    if (rawLevel === 'township') {
      if (countyId) {
        const county = findTaiwanCountyById(countyId) ?? findTaiwanCountyByName(countyId);
        if (!county) {
          throw new ApiError(404, 'LOCATION_NOT_FOUND', `Unknown county "${countyId}"`);
        }
        return c.json({ items: findTaiwanTownshipsByCounty(county.id) });
      }
      return c.json({ items: [...TAIWAN_TOWNSHIPS] });
    }

    if (rawLevel === 'all') {
      if (countyId) {
        const county = findTaiwanCountyById(countyId) ?? findTaiwanCountyByName(countyId);
        if (!county) {
          throw new ApiError(404, 'LOCATION_NOT_FOUND', `Unknown county "${countyId}"`);
        }
        return c.json({ items: [county, ...findTaiwanTownshipsByCounty(county.id)] });
      }
      return c.json({ items: [...TAIWAN_LOCATIONS] });
    }

    throw new ApiError(
      400,
      'INVALID_INPUT',
      `Invalid locations level "${rawLevel}" (expected county, township, or all)`,
    );
  });

  // 依縣市取得所屬鄉鎮市區清單
  app.get('/api/locations/:countyId/townships', (c) => {
    const countyId = c.req.param('countyId');
    const county = findTaiwanCountyById(countyId) ?? findTaiwanCountyByName(countyId);
    if (!county) {
      throw new ApiError(404, 'LOCATION_NOT_FOUND', `Unknown county "${countyId}"`);
    }
    return c.json({ items: findTaiwanTownshipsByCounty(county.id) });
  });

  // 預設地區 CRUD
  app.get('/api/default-locations', (c) => {
    return c.json({ items: db.defaultLocations.list() });
  });

  app.post('/api/default-locations', async (c) => {
    const body = await parseJsonBody(c, CreateDefaultLocationRequestSchema);
    const location = resolveLocationInput(body);
    if (!location) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Either location or locationId must be provided');
    }

    const created = db.defaultLocations.create({
      id: body.id,
      location,
      sortOrder: body.sortOrder,
      isPrimary: body.isPrimary,
    });
    return c.json(created, 201);
  });

  app.patch('/api/default-locations/:id', async (c) => {
    const id = c.req.param('id');
    const body = await parseJsonBody(c, UpdateDefaultLocationRequestSchema);
    const location = resolveLocationInput(body);

    const updated = db.defaultLocations.update(id, {
      ...(location !== undefined ? { location } : {}),
      ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
      ...(body.isPrimary !== undefined ? { isPrimary: body.isPrimary } : {}),
    });

    if (!updated) {
      throw new ApiError(404, 'NOT_FOUND', `Default location "${id}" not found`);
    }

    return c.json(updated);
  });

  app.delete('/api/default-locations/:id', (c) => {
    const id = c.req.param('id');
    const deleted = db.defaultLocations.delete(id);
    if (!deleted) {
      throw new ApiError(404, 'NOT_FOUND', `Default location "${id}" not found`);
    }
    return c.body(null, 204);
  });

  // 日曆行程 CRUD
  app.get('/api/schedule-events', (c) => {
    const startTime = c.req.query('startTime') || undefined;
    const endTime = c.req.query('endTime') || undefined;
    const rawSource = c.req.query('source') || undefined;

    let source: EventSource | undefined;
    if (rawSource !== undefined) {
      const parsedSource = EventSourceSchema.safeParse(rawSource);
      if (!parsedSource.success) {
        throw new ApiError(400, 'INVALID_INPUT', `Invalid event source: "${rawSource}"`);
      }
      source = parsedSource.data;
    }

    const items = db.scheduleEvents.list({ startTime, endTime, source });
    return c.json({ items });
  });

  app.post('/api/schedule-events', async (c) => {
    const body = await parseJsonBody(c, CreateScheduleEventRequestSchema);
    const created = db.scheduleEvents.create({
      id: body.id,
      title: body.title,
      startTime: body.startTime,
      endTime: body.endTime,
      locationId: body.locationId,
      rawLocationText: body.rawLocationText,
      source: body.source,
      externalEventId: body.externalEventId,
    });
    return c.json(created, 201);
  });

  app.patch('/api/schedule-events/:id', async (c) => {
    const id = c.req.param('id');
    const body = await parseJsonBody(c, UpdateScheduleEventRequestSchema);

    const updated = db.scheduleEvents.update(id, {
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.startTime !== undefined ? { startTime: body.startTime } : {}),
      ...(body.endTime !== undefined ? { endTime: body.endTime } : {}),
      ...(body.locationId !== undefined ? { locationId: body.locationId } : {}),
      ...(body.rawLocationText !== undefined ? { rawLocationText: body.rawLocationText } : {}),
      ...(body.source !== undefined ? { source: body.source } : {}),
      ...(body.externalEventId !== undefined ? { externalEventId: body.externalEventId } : {}),
    });

    if (!updated) {
      throw new ApiError(404, 'NOT_FOUND', `Schedule event "${id}" not found`);
    }

    return c.json(updated);
  });

  app.delete('/api/schedule-events/:id', (c) => {
    const id = c.req.param('id');
    const deleted = db.scheduleEvents.delete(id);
    if (!deleted) {
      throw new ApiError(404, 'NOT_FOUND', `Schedule event "${id}" not found`);
    }
    return c.body(null, 204);
  });

  // Provider 執行期設定管理
  app.get('/api/providers', (c) => {
    const items = db.providerConfigs
      .list()
      .map((item) => enrichProviderConfig(db, item, options.envCwaApiKey));
    return c.json({ items });
  });

  app.patch('/api/providers/:providerId', async (c) => {
    const providerId = c.req.param('providerId');
    const body = await parseJsonBody(c, UpdateProviderConfigRequestSchema);

    if (body.apiKey !== undefined && !providerRequiresApiKey(providerId)) {
      throw new ApiError(
        400,
        'INVALID_INPUT',
        `Provider "${providerId}" does not require an API key`,
      );
    }

    const existing = db.providerConfigs.getById(providerId);
    if (!existing) {
      throw new ApiError(404, 'NOT_FOUND', `Provider config "${providerId}" not found`);
    }

    let updated = existing;
    if (body.apiKey !== undefined) {
      updated = db.providerConfigs.setApiKey(providerId, body.apiKey) ?? updated;
      db.forecastCache.deleteByProvider(providerId);
    }

    if (
      body.enabled !== undefined ||
      body.fetchIntervalMinutes !== undefined ||
      body.weight !== undefined
    ) {
      updated =
        db.providerConfigs.update(providerId, {
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          ...(body.fetchIntervalMinutes !== undefined
            ? { fetchIntervalMinutes: body.fetchIntervalMinutes }
            : {}),
          ...(body.weight !== undefined ? { weight: body.weight } : {}),
        }) ?? updated;
    }

    return c.json(enrichProviderConfig(db, updated, options.envCwaApiKey));
  });

  // 綜合預報查詢端點
  app.get('/api/forecast', async (c) => {
    const startTime = c.req.query('startTime') || undefined;
    const endTime = c.req.query('endTime') || undefined;
    const locationId = c.req.query('locationId') || undefined;
    const refresh = parseRefreshFlag(c.req.query('refresh'));
    const summaryMode = parseOptionalSummaryMode(c.req.query('summaryMode'));

    const forecast = await forecastService.queryForecast({
      startTime,
      endTime,
      locationId,
      refresh,
      summaryMode,
      signal: c.req.raw.signal,
    });

    return c.json(forecast);
  });

  // 電子紙裝置規格目錄（支援 Kindle / Kobo / 通用電子紙）
  app.get('/api/render/profiles', (c) => {
    return c.json({
      defaultProfileId: DEFAULT_EINK_DEVICE_PROFILE_ID,
      items: [...EINK_DEVICE_PROFILES],
    });
  });

  const handleEinkPngRender = async (
    c: Context,
    routeOptions: { isLegacyKindleRoute: boolean },
  ): Promise<Response> => {
    const rawDeviceId = c.req.query('deviceId')?.trim() || undefined;
    let boundDevice: EinkDevice | undefined;
    if (rawDeviceId !== undefined) {
      const found = einkDeviceController.getDeviceRawOrNull(rawDeviceId);
      if (!found) {
        throw new ApiError(404, 'NOT_FOUND', `E-ink device "${rawDeviceId}" not found`);
      }
      boundDevice = found;
    }

    const legacyKindleSettings =
      routeOptions.isLegacyKindleRoute && !boundDevice
        ? explicitKindleController
          ? explicitKindleController.getSettings()
          : einkDeviceController.getLegacyKindleSettings()
        : undefined;

    const rawDeviceProfile = c.req.query('device');
    const rawWidth = c.req.query('width');
    const rawHeight = c.req.query('height');
    const hasExplicitDimensions = Boolean(
      rawDeviceProfile?.trim() || rawWidth?.trim() || rawHeight?.trim(),
    );

    const renderTarget: ParsedEinkRenderTarget =
      boundDevice && !hasExplicitDimensions
        ? boundDevice.deviceProfileId === 'custom' &&
          boundDevice.customWidth !== undefined &&
          boundDevice.customHeight !== undefined
          ? {
              width: boundDevice.customWidth,
              height: boundDevice.customHeight,
              deviceLabel: boundDevice.name,
              isDefaultKindleProfile: false,
            }
          : {
              deviceProfileId:
                boundDevice.deviceProfileId !== 'custom'
                  ? boundDevice.deviceProfileId
                  : DEFAULT_EINK_DEVICE_PROFILE_ID,
              isDefaultKindleProfile:
                boundDevice.deviceProfileId === DEFAULT_EINK_DEVICE_PROFILE_ID,
            }
        : parseEinkRenderTarget(rawDeviceProfile, rawWidth, rawHeight);

    const isLegacyKindleChannel =
      !boundDevice && routeOptions.isLegacyKindleRoute && renderTarget.isDefaultKindleProfile;

    const startTime = c.req.query('startTime') || undefined;
    const explicitEndTime = c.req.query('endTime') || undefined;
    let endTime = explicitEndTime;
    const explicitHours = parsePositiveHours(c.req.query('hours'));
    const defaultHours = boundDevice
      ? boundDevice.hours
      : legacyKindleSettings
        ? legacyKindleSettings.hours
        : 36;
    const hours = explicitHours ?? (endTime === undefined ? defaultHours : undefined);
    const locationId = c.req.query('locationId') || boundDevice?.locationId || undefined;
    const refresh = parseRefreshFlag(c.req.query('refresh'));
    const explicitSummaryMode = parseOptionalSummaryMode(c.req.query('summaryMode'));
    const summaryMode: SummaryMode =
      explicitSummaryMode ??
      (startTime === undefined && explicitEndTime === undefined ? 'smart_day' : 'full_range');
    const defaultOrientation: KindleOrientation = boundDevice
      ? boundDevice.orientation
      : legacyKindleSettings
        ? legacyKindleSettings.orientation
        : 'landscape-right';
    const orientation = parseKindleOrientation(c.req.query('orientation'), defaultOrientation);
    const preview = parseRefreshFlag(c.req.query('preview'));

    const mode = parseOptionalKindleMode(
      c.req.query('mode') ?? c.req.header('x-eink-mode') ?? c.req.header('x-kindle-mode'),
    );
    const batteryLevel = parseOptionalIntRange(
      c.req.query('battery') ?? c.req.header('x-eink-battery') ?? c.req.header('x-kindle-battery'),
      0,
      100,
    );
    const isCharging = parseOptionalBoolParam(
      c.req.query('charging') ??
        c.req.header('x-eink-charging') ??
        c.req.header('x-kindle-charging'),
    );
    const usbOnline = parseOptionalBoolParam(
      c.req.query('usb') ?? c.req.header('x-eink-usb') ?? c.req.header('x-kindle-usb'),
    );
    const cycleCount = parseOptionalIntRange(
      c.req.query('cycle') ?? c.req.header('x-eink-cycle') ?? c.req.header('x-kindle-cycle'),
      0,
      1_000_000,
    );
    const wifiReconnectSeconds = parseOptionalIntRange(
      c.req.query('wifiSec') ??
        c.req.header('x-eink-wifi-seconds') ??
        c.req.header('x-kindle-wifi-seconds'),
      0,
      600,
    );

    const pullTelemetry = {
      batteryLevel,
      isCharging,
      usbOnline,
      cycleCount,
      wifiReconnectSeconds,
    };

    const pullDirective =
      mode === 'pull'
        ? boundDevice
          ? einkDeviceController.handleDevicePullRenderRequest(boundDevice.id, pullTelemetry)
          : isLegacyKindleChannel
            ? explicitKindleController
              ? explicitKindleController.handlePullRenderRequest(pullTelemetry)
              : einkDeviceController.handleDevicePullRenderRequest(
                  DEFAULT_EINK_KINDLE_DEVICE_ID,
                  pullTelemetry,
                )
            : undefined
        : undefined;

    if (!endTime && hours !== undefined) {
      const baseMs = startTime ? Date.parse(startTime) : now().getTime();
      if (!Number.isNaN(baseMs)) {
        endTime = new Date(baseMs + hours * 60 * 60 * 1000).toISOString();
      }
    }

    const forecast = await forecastService.queryForecast({
      startTime,
      endTime,
      locationId,
      refresh,
      summaryMode,
      signal: c.req.raw.signal,
    });

    const showFooterStatus = boundDevice
      ? boundDevice.pullShowFooterStatus
      : legacyKindleSettings
        ? legacyKindleSettings.pullShowFooterStatus
        : true;
    const savedPullState = boundDevice
      ? boundDevice.pullState
      : legacyKindleSettings?.pullState;
    const savedHeartbeat = boundDevice
      ? boundDevice.pullHeartbeat
      : legacyKindleSettings?.pullHeartbeat;
    const savedPullInterval = boundDevice
      ? boundDevice.pullIntervalSeconds
      : legacyKindleSettings?.pullIntervalSeconds;

    let deviceFooter: KindleRenderFooterStatus | undefined;
    if (boundDevice || isLegacyKindleChannel) {
      if (showFooterStatus) {
        if (pullDirective) {
          deviceFooter = {
            mode: 'pull',
            pullState: pullDirective.action === 'stop' ? 'stopping' : 'active',
            batteryLevel,
            isCharging,
            nextWakeAt: pullDirective.expectedNextWakeAt,
            nextRefreshSeconds: pullDirective.nextRefreshSeconds,
            cycleCount,
          };
        } else if (mode === 'push') {
          deviceFooter = {
            mode: 'push',
            batteryLevel,
            isCharging,
          };
        } else if (preview && savedPullState && savedPullState !== 'idle') {
          deviceFooter = {
            mode: 'preview',
            pullState: savedPullState,
            batteryLevel: savedHeartbeat?.batteryLevel,
            isCharging: savedHeartbeat?.isCharging,
            nextWakeAt: savedHeartbeat?.expectedNextWakeAt,
            nextRefreshSeconds: savedPullInterval,
          };
        }
      }
    } else if (mode === 'pull' || mode === 'push' || batteryLevel !== undefined) {
      deviceFooter = {
        ...(mode !== undefined ? { mode } : {}),
        ...(batteryLevel !== undefined ? { batteryLevel } : {}),
        ...(isCharging !== undefined ? { isCharging } : {}),
      };
    }

    const rendered = renderKindleWeatherPng(forecast, {
      ...(options.eink?.renderPngOptions ?? options.kindle?.renderPngOptions ?? {}),
      orientation,
      preview,
      ...(renderTarget.deviceProfileId !== undefined
        ? { deviceProfileId: renderTarget.deviceProfileId }
        : {}),
      ...(renderTarget.width !== undefined && renderTarget.height !== undefined
        ? { width: renderTarget.width, height: renderTarget.height }
        : {}),
      ...(renderTarget.deviceLabel !== undefined ? { deviceLabel: renderTarget.deviceLabel } : {}),
      ...(deviceFooter !== undefined ? { deviceFooter } : {}),
    });

    const dimensions = `${rendered.width}x${rendered.height}`;
    const headers: Record<string, string> = {
      'Content-Type': 'image/png',
      'Content-Length': String(rendered.png.byteLength),
      'Cache-Control': 'no-store',
      'X-Eink-Device': rendered.deviceProfileId,
      'X-Eink-Orientation': rendered.orientation,
      'X-Eink-Dimensions': dimensions,
      'X-Kindle-Orientation': rendered.orientation,
      'X-Kindle-Dimensions': dimensions,
      'X-Forecast-Generated-At': forecast.generatedAt,
    };

    if (boundDevice) {
      headers['X-Eink-Device-Id'] = boundDevice.id;
    }

    if (pullDirective) {
      headers['X-Eink-Pull-Action'] = pullDirective.action;
      headers['X-Eink-Next-Wake-At'] = pullDirective.expectedNextWakeAt;
      headers['X-Kindle-Pull-Action'] = pullDirective.action;
      headers['X-Next-Refresh-Seconds'] = String(pullDirective.nextRefreshSeconds);
      headers['X-Kindle-Next-Wake-At'] = pullDirective.expectedNextWakeAt;
    }

    return new Response(new Uint8Array(rendered.png), {
      status: 200,
      headers,
    });
  };

  // 通用多解析度電子紙 PNG 渲染端點（支援 ?deviceId=...、?device=kobo-clara-2e 或 ?width=&height=）
  app.get('/api/render/eink.png', (c) =>
    handleEinkPngRender(c, { isLegacyKindleRoute: false }),
  );

  // Kindle Paperwhite 5 電子紙 PNG 渲染端點（保留 100% 向後相容，同時支援多裝置參數）
  app.get('/api/render/kindle.png', (c) =>
    handleEinkPngRender(c, { isLegacyKindleRoute: true }),
  );

  // 多品牌電子紙裝置管理與控制端點（ADR-011）
  app.get('/api/eink/devices', (c) => {
    return c.json(einkDeviceController.listDevices());
  });

  app.post('/api/eink/devices', async (c) => {
    const body = await parseJsonBody(c, CreateEinkDeviceRequestSchema);
    const created = einkDeviceController.createDevice(body);
    return c.json(created, 201);
  });

  app.get('/api/eink/devices/:id', (c) => {
    const id = c.req.param('id');
    return c.json(einkDeviceController.getDevice(id));
  });

  app.patch('/api/eink/devices/:id', async (c) => {
    const id = c.req.param('id');
    const body = await parseJsonBody(c, UpdateEinkDeviceRequestSchema);
    return c.json(einkDeviceController.updateDevice(id, body));
  });

  app.delete('/api/eink/devices/:id', (c) => {
    const id = c.req.param('id');
    const deleted = einkDeviceController.deleteDevice(id);
    if (!deleted) {
      throw new ApiError(404, 'NOT_FOUND', `E-ink device "${id}" not found`);
    }
    return c.body(null, 204);
  });

  app.get('/api/eink/devices/:id/status', async (c) => {
    const id = c.req.param('id');
    const host = c.req.query('host') || undefined;
    const status = await einkDeviceController.getDeviceStatus(id, host);
    return c.json(status);
  });

  app.post('/api/eink/devices/:id/status', async (c) => {
    const id = c.req.param('id');
    const body = await parseOptionalJsonBody(c, EinkDeviceRestoreRequestSchema);
    const host = body.host ?? (c.req.query('host') || undefined);
    const status = await einkDeviceController.getDeviceStatus(id, host);
    return c.json(status);
  });

  app.post('/api/eink/devices/:id/push', async (c) => {
    const id = c.req.param('id');
    const body = await parseOptionalJsonBody(c, EinkDevicePushRequestSchema);
    const result = await einkDeviceController.pushDevice(id, body, c.req.raw.signal);
    return c.json(result);
  });

  app.post('/api/eink/devices/:id/kiosk', async (c) => {
    const id = c.req.param('id');
    const body = await parseOptionalJsonBody(c, EinkDeviceKioskRequestSchema);
    const result = await einkDeviceController.enterDeviceKiosk(id, body, c.req.raw.signal);
    return c.json(result);
  });

  app.post('/api/eink/devices/:id/restore', async (c) => {
    const id = c.req.param('id');
    const body = await parseOptionalJsonBody(c, EinkDeviceRestoreRequestSchema);
    const result = await einkDeviceController.restoreDevice(id, body);
    return c.json(result);
  });

  app.patch('/api/eink/devices/:id/light', async (c) => {
    const id = c.req.param('id');
    const body = await parseJsonBody(c, EinkDeviceLightRequestSchema);
    const result = await einkDeviceController.setDeviceLight(id, body);
    return c.json(result);
  });

  app.post('/api/eink/devices/:id/pull/start', async (c) => {
    const id = c.req.param('id');
    const body = await parseOptionalJsonBody(c, EinkDevicePullStartRequestSchema);
    const result = await einkDeviceController.startDevicePullMode(id, body);
    return c.json(result);
  });

  app.post('/api/eink/devices/:id/pull/stop', async (c) => {
    const id = c.req.param('id');
    const body = await parseOptionalJsonBody(c, EinkDevicePullStopRequestSchema);
    const result = await einkDeviceController.stopDevicePullMode(id, body);
    return c.json(result);
  });

  app.post('/api/eink/devices/:id/pull/report', async (c) => {
    const id = c.req.param('id');
    const body = await parseJsonBody(c, EinkDevicePullReportRequestSchema);
    const result = einkDeviceController.recordDevicePullReport(id, body);
    return c.json(result);
  });

  // 兼容舊版 BusyBox wget（無 --post-data）之輕量 GET 上報備援
  app.get('/api/eink/devices/:id/pull/report', (c) => {
    const id = c.req.param('id');
    const parsed = EinkDevicePullReportRequestSchema.safeParse({
      event: c.req.query('event') || 'heartbeat',
      batteryLevel: parseOptionalIntRange(c.req.query('battery'), 0, 100),
      isCharging: parseOptionalBoolParam(c.req.query('charging')),
      usbOnline: parseOptionalBoolParam(c.req.query('usb')),
      cycleCount: parseOptionalIntRange(c.req.query('cycle'), 0, 1_000_000),
      wifiReconnectSeconds: parseOptionalIntRange(c.req.query('wifiSec'), 0, 600),
      reason: c.req.query('reason') || undefined,
      error: c.req.query('error') || undefined,
    });
    if (!parsed.success) {
      throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.message);
    }
    return c.json(einkDeviceController.recordDevicePullReport(id, parsed.data));
  });

  // Standalone 無伺服器獨立運作模式（ADR-012 / SESSION-020）
  app.post('/api/eink/devices/:id/standalone/preflight', async (c) => {
    const id = c.req.param('id');
    const body = await parseOptionalJsonBody(c, StandalonePreflightRequestSchema);
    const result = await einkDeviceController.preflightDeviceStandalone(id, body);
    return c.json(result);
  });

  app.get('/api/eink/devices/:id/standalone/status', async (c) => {
    const id = c.req.param('id');
    const host = c.req.query('host') || undefined;
    const result = await einkDeviceController.getDeviceStandaloneState(id, host);
    return c.json(result);
  });

  app.post('/api/eink/devices/:id/standalone/deploy', async (c) => {
    const id = c.req.param('id');
    const body = await parseOptionalJsonBody(c, StandaloneDeployRequestSchema);
    const result = await einkDeviceController.deployDeviceStandalone(id, body);
    return c.json(result);
  });

  app.post('/api/eink/devices/:id/standalone/restore', async (c) => {
    const id = c.req.param('id');
    const body = await parseOptionalJsonBody(c, StandaloneRestoreRequestSchema);
    const result = await einkDeviceController.restoreDeviceStandalone(id, body);
    return c.json(result);
  });

  app.post('/api/eink/devices/:id/standalone/sync-schedule', async (c) => {
    const id = c.req.param('id');
    const body = await parseOptionalJsonBody(c, StandaloneSyncScheduleRequestSchema);
    const result = await einkDeviceController.syncDeviceStandaloneSchedule(id, body);
    return c.json(result);
  });

  // Kindle 遠端控制與設定端點（100% 向後相容，代理至預設 Kindle 裝置）
  app.get('/api/kindle/settings', (c) => {
    return c.json(
      explicitKindleController
        ? explicitKindleController.getSettings()
        : einkDeviceController.getLegacyKindleSettings(),
    );
  });

  app.patch('/api/kindle/settings', async (c) => {
    const body = await parseJsonBody(c, UpdateKindleSettingsRequestSchema);
    return c.json(
      explicitKindleController
        ? explicitKindleController.updateSettings(body)
        : einkDeviceController.updateLegacyKindleSettings(body),
    );
  });

  app.get('/api/kindle/status', async (c) => {
    const host = c.req.query('host') || undefined;
    const status = explicitKindleController
      ? await explicitKindleController.getStatus(host)
      : await einkDeviceController.getLegacyKindleStatus(host);
    return c.json(status);
  });

  app.post('/api/kindle/push', async (c) => {
    const body = await parseOptionalJsonBody(c, KindlePushRequestSchema);
    const result = explicitKindleController
      ? await explicitKindleController.push(body, c.req.raw.signal)
      : await einkDeviceController.pushLegacyKindle(body, c.req.raw.signal);
    return c.json(result);
  });

  app.post('/api/kindle/kiosk', async (c) => {
    const body = await parseOptionalJsonBody(c, KindleKioskRequestSchema);
    const result = explicitKindleController
      ? await explicitKindleController.enterKiosk(body, c.req.raw.signal)
      : await einkDeviceController.enterLegacyKindleKiosk(body, c.req.raw.signal);
    return c.json(result);
  });

  app.post('/api/kindle/restore', async (c) => {
    const body = await parseOptionalJsonBody(c, KindleRestoreRequestSchema);
    const result = explicitKindleController
      ? await explicitKindleController.restore(body)
      : await einkDeviceController.restoreLegacyKindle(body);
    return c.json(result);
  });

  app.patch('/api/kindle/light', async (c) => {
    const body = await parseJsonBody(c, KindleFrontlightRequestSchema);
    const result = explicitKindleController
      ? await explicitKindleController.setFrontlight(body)
      : await einkDeviceController.setLegacyKindleFrontlight(body);
    return c.json(result);
  });

  app.post('/api/kindle/pull/start', async (c) => {
    const body = await parseOptionalJsonBody(c, KindlePullStartRequestSchema);
    const result = explicitKindleController
      ? await explicitKindleController.startPullMode(body)
      : await einkDeviceController.startLegacyKindlePullMode(body);
    return c.json(result);
  });

  app.post('/api/kindle/pull/stop', async (c) => {
    const body = await parseOptionalJsonBody(c, KindlePullStopRequestSchema);
    const result = explicitKindleController
      ? await explicitKindleController.stopPullMode(body)
      : await einkDeviceController.stopLegacyKindlePullMode(body);
    return c.json(result);
  });

  app.post('/api/kindle/pull/report', async (c) => {
    const body = await parseJsonBody(c, KindlePullReportRequestSchema);
    const result = explicitKindleController
      ? explicitKindleController.recordPullReport(body)
      : einkDeviceController.recordLegacyKindlePullReport(body);
    return c.json(result);
  });

  const resolvedWebDistDir = options.webDistDir ? resolve(options.webDistDir) : undefined;
  if (resolvedWebDistDir && existsSync(join(resolvedWebDistDir, 'index.html'))) {
    const staticRoot = relative(process.cwd(), resolvedWebDistDir) || '.';
    const serveAsset = serveStatic({ root: staticRoot });
    const serveSpaIndex = serveStatic({ root: staticRoot, path: 'index.html' });

    app.use('*', async (c, next) => {
      if ((c.req.method !== 'GET' && c.req.method !== 'HEAD') || isApiPath(c.req.path)) {
        return next();
      }
      let fellThrough = false;
      const response = await serveAsset(c, async () => {
        fellThrough = true;
        return next();
      });
      if (!fellThrough && response instanceof Response) {
        if (c.req.path.startsWith('/assets/')) {
          response.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (
          c.req.path === '/' ||
          c.req.path === '/index.html' ||
          c.req.path.endsWith('/index.html')
        ) {
          response.headers.set('Cache-Control', 'no-cache');
        }
      }
      return response;
    });

    app.use('*', async (c, next) => {
      if (
        (c.req.method !== 'GET' && c.req.method !== 'HEAD') ||
        isApiPath(c.req.path) ||
        hasFileExtension(c.req.path)
      ) {
        return next();
      }
      let fellThrough = false;
      const response = await serveSpaIndex(c, async () => {
        fellThrough = true;
        return next();
      });
      if (!fellThrough && response instanceof Response) {
        response.headers.set('Cache-Control', 'no-cache');
      }
      return response;
    });
  }

  app.notFound((c) => {
    return c.json(
      {
        error: {
          code: 'NOT_FOUND',
          message: `Route ${c.req.method} ${c.req.path} not found`,
        },
      },
      404,
    );
  });

  app.onError((error, c) => {
    const mapped = mapErrorToHttpResponse(error);
    return c.json(mapped.body, mapped.statusCode);
  });

  return app;
}
