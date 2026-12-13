import {
  NormalizedForecastSlotSchema,
  type LocationRef,
  type NormalizedForecastSlot,
  type WeatherCondition,
} from '@weather/shared';
import type { WeatherProvider } from '../../provider.js';
import { formatTaipeiIsoTimestamp } from '../cwa/cwa-provider.js';
import {
  OpenMeteoErrorResponseSchema,
  OpenMeteoForecastResponseSchema,
} from './schema.js';
import { mapWmoWeatherCode } from './weather-code.js';

export const OPEN_METEO_PROVIDER_ID = 'open-meteo';
export const OPEN_METEO_PROVIDER_NAME = 'Open-Meteo';
export const OPEN_METEO_DEFAULT_BASE_URL = 'https://api.open-meteo.com/v1/forecast';
export const OPEN_METEO_DEFAULT_MODEL = 'best_match';
export const OPEN_METEO_DEFAULT_DRIZZLE_MAX_MM = 0.3;
export const OPEN_METEO_DEFAULT_FETCH_INTERVAL_MINUTES = 30;
export const OPEN_METEO_DEFAULT_FORECAST_DAYS = 4;
export const OPEN_METEO_DEFAULT_TIMEZONE = 'Asia/Taipei';
export const OPEN_METEO_DEFAULT_TIMEOUT_MS = 10_000;

export const OPEN_METEO_HOURLY_FIELDS =
  'temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code';

export type OpenMeteoProviderErrorCode =
  | 'UNSUPPORTED_LOCATION'
  | 'NETWORK_ERROR'
  | 'ABORTED'
  | 'HTTP_ERROR'
  | 'INVALID_JSON'
  | 'INVALID_RESPONSE';

export class OpenMeteoProviderError extends Error {
  readonly code: OpenMeteoProviderErrorCode;
  readonly statusCode?: number;

  constructor(
    code: OpenMeteoProviderErrorCode,
    message: string,
    options?: { statusCode?: number; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'OpenMeteoProviderError';
    this.code = code;
    this.statusCode = options?.statusCode;
  }
}

export interface OpenMeteoProviderOptions {
  /** API 基底網址，預設 https://api.open-meteo.com/v1/forecast */
  baseUrl?: string;
  /** Open-Meteo 模式名稱（預設 best_match；可設為 ecmwf_ifs025、jma_seamless 等） */
  model?: string;
  /** 3 小時降水量毛毛雨雜訊過濾門檻（mm），預設 0.3 */
  drizzleMaxMm?: number;
  /** 預報天數（1..16），預設 4（對齊 CWA 3 天逐 3 小時） */
  forecastDays?: number;
  /** 時區名稱，預設 Asia/Taipei */
  timezone?: string;
  /** 建議更新頻率（分鐘），預設 30 */
  defaultFetchIntervalMinutes?: number;
  /** 單次請求逾時毫秒數，預設 10000；設為 0 可停用內建逾時 */
  timeoutMs?: number;
  /** 可注入 fetch 實作以利離線單元測試 */
  fetchFn?: typeof fetch;
  /** 可注入時間函式以利決定性測試 */
  now?: () => Date;
}

export interface ParseOpenMeteoOptions {
  /** 3 小時降水量毛毛雨過濾門檻（mm），預設 0.3 */
  drizzleMaxMm?: number;
}

const LOCAL_ISO_HOUR_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const WMO_LIGHT_DRIZZLE_CODE = 51;
const DRIZZLE_FILTER_MAX_POP = 30;
const THREE_HOURS_MS = 3 * 60 * 60 * 1000;

const CONDITION_SEVERITY: Readonly<Record<WeatherCondition, number>> = Object.freeze({
  thunderstorm: 6,
  heavy_rain: 5,
  rain: 4,
  fog: 3,
  cloudy: 2,
  partly_cloudy: 1,
  clear: 0,
  unknown: -1,
});

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function formatOffsetSuffix(utcOffsetSeconds: number): string {
  const sign = utcOffsetSeconds >= 0 ? '+' : '-';
  const absSeconds = Math.abs(utcOffsetSeconds);
  const hours = Math.floor(absSeconds / 3600);
  const minutes = Math.floor((absSeconds % 3600) / 60);
  return `${sign}${pad2(hours)}:${pad2(minutes)}`;
}

function formatEpochWithOffset(epochMs: number, utcOffsetSeconds: number): string {
  const shifted = new Date(epochMs + utcOffsetSeconds * 1000);
  const year = shifted.getUTCFullYear();
  const month = pad2(shifted.getUTCMonth() + 1);
  const day = pad2(shifted.getUTCDate());
  const hour = pad2(shifted.getUTCHours());
  const minute = pad2(shifted.getUTCMinutes());
  const second = pad2(shifted.getUTCSeconds());
  return `${year}-${month}-${day}T${hour}:${minute}:${second}${formatOffsetSuffix(utcOffsetSeconds)}`;
}

interface ParsedLocalHour {
  bucketStartEpochMs: number;
}

function parseHourlyTimestampToBucket(
  rawTime: string,
  utcOffsetSeconds: number,
): ParsedLocalHour {
  const trimmed = rawTime.trim();
  const match = LOCAL_ISO_HOUR_RE.exec(trimmed);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const bucketHour = Math.floor(hour / 3) * 3;
    const localBucketUtcMs = Date.UTC(year, month - 1, day, bucketHour, 0, 0);
    return {
      bucketStartEpochMs: localBucketUtcMs - utcOffsetSeconds * 1000,
    };
  }

  const parsedMs = Date.parse(trimmed);
  if (Number.isNaN(parsedMs)) {
    throw new OpenMeteoProviderError(
      'INVALID_RESPONSE',
      `Invalid Open-Meteo hourly timestamp: "${rawTime}"`,
    );
  }
  const shifted = new Date(parsedMs + utcOffsetSeconds * 1000);
  const bucketHour = Math.floor(shifted.getUTCHours() / 3) * 3;
  const localBucketUtcMs = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
    bucketHour,
    0,
    0,
  );
  return {
    bucketStartEpochMs: localBucketUtcMs - utcOffsetSeconds * 1000,
  };
}

interface HourlyBucketAccumulator {
  bucketStartEpochMs: number;
  temps: number[];
  apparents: number[];
  probs: number[];
  precipAmounts: number[];
  weatherCodes: number[];
}

function estimateFallbackProbability(
  amountMm: number | undefined,
  condition: WeatherCondition,
  drizzleMaxMm: number,
): number {
  if (amountMm !== undefined) {
    if (amountMm >= 5) return 80;
    if (amountMm >= 1) return 65;
    if (amountMm >= drizzleMaxMm) return 45;
    return 0;
  }
  if (condition === 'thunderstorm' || condition === 'heavy_rain') {
    return 75;
  }
  if (condition === 'rain') {
    return 50;
  }
  return 0;
}

function selectBucketWeather(
  weatherCodes: readonly number[],
  amountMm: number | undefined,
  probability: number,
  probabilityAvailable: boolean,
  drizzleMaxMm: number,
): { condition: WeatherCondition; text: string } {
  if (weatherCodes.length === 0) {
    return { condition: 'unknown', text: '天氣變化' };
  }

  const shouldFilterLightDrizzle =
    amountMm !== undefined &&
    amountMm < drizzleMaxMm &&
    (!probabilityAvailable || probability < DRIZZLE_FILTER_MAX_POP);

  let bestCondition: WeatherCondition = 'unknown';
  let bestText = '天氣變化';
  let bestSeverity = -2;
  let bestCode = -1;

  for (const rawCode of weatherCodes) {
    const code = Math.round(rawCode);
    const mapped =
      shouldFilterLightDrizzle && code === WMO_LIGHT_DRIZZLE_CODE
        ? { condition: 'cloudy' as const, text: '多雲' }
        : mapWmoWeatherCode(code);
    const severity = CONDITION_SEVERITY[mapped.condition];
    if (severity > bestSeverity || (severity === bestSeverity && code > bestCode)) {
      bestSeverity = severity;
      bestCode = code;
      bestCondition = mapped.condition;
      bestText = mapped.text;
    }
  }

  return { condition: bestCondition, text: bestText };
}

/**
 * 將 Open-Meteo `/v1/forecast` 逐時預報回應聚合成 3 小時區段（對齊 00/03/06/09/12/15/18/21 邊界），
 * 並輸出通過 NormalizedForecastSlotSchema 驗證之標準時段陣列。
 */
export function parseOpenMeteoForecast(
  rawPayload: unknown,
  location: LocationRef,
  fetchedAt: string,
  options: ParseOpenMeteoOptions = {},
): NormalizedForecastSlot[] {
  const apiError = OpenMeteoErrorResponseSchema.safeParse(rawPayload);
  if (apiError.success) {
    throw new OpenMeteoProviderError(
      'INVALID_RESPONSE',
      `Open-Meteo API error: ${apiError.data.reason ?? 'unknown reason'}`,
    );
  }

  const parsed = OpenMeteoForecastResponseSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new OpenMeteoProviderError(
      'INVALID_RESPONSE',
      `Open-Meteo response schema validation failed: ${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')}`,
      { cause: parsed.error },
    );
  }

  const drizzleMaxMm =
    options.drizzleMaxMm !== undefined && Number.isFinite(options.drizzleMaxMm) && options.drizzleMaxMm >= 0
      ? options.drizzleMaxMm
      : OPEN_METEO_DEFAULT_DRIZZLE_MAX_MM;

  const utcOffsetSeconds = parsed.data.utc_offset_seconds ?? 8 * 3600;
  const { hourly } = parsed.data;
  const buckets = new Map<number, HourlyBucketAccumulator>();

  for (let i = 0; i < hourly.time.length; i += 1) {
    const rawTime = hourly.time[i]!;
    const { bucketStartEpochMs } = parseHourlyTimestampToBucket(rawTime, utcOffsetSeconds);

    let bucket = buckets.get(bucketStartEpochMs);
    if (!bucket) {
      bucket = {
        bucketStartEpochMs,
        temps: [],
        apparents: [],
        probs: [],
        precipAmounts: [],
        weatherCodes: [],
      };
      buckets.set(bucketStartEpochMs, bucket);
    }

    const temp = hourly.temperature_2m[i];
    if (typeof temp === 'number' && Number.isFinite(temp)) {
      bucket.temps.push(temp);
    }

    const apparent = hourly.apparent_temperature?.[i];
    if (typeof apparent === 'number' && Number.isFinite(apparent)) {
      bucket.apparents.push(apparent);
    }

    const pop = hourly.precipitation_probability?.[i];
    if (typeof pop === 'number' && Number.isFinite(pop)) {
      bucket.probs.push(pop);
    }

    const precip = hourly.precipitation?.[i];
    if (typeof precip === 'number' && Number.isFinite(precip)) {
      bucket.precipAmounts.push(Math.max(0, precip));
    }

    const wmoCode = hourly.weather_code[i];
    if (typeof wmoCode === 'number' && Number.isFinite(wmoCode)) {
      bucket.weatherCodes.push(wmoCode);
    }
  }

  const sortedBuckets = Array.from(buckets.values()).sort(
    (a, b) => a.bucketStartEpochMs - b.bucketStartEpochMs,
  );

  const slots: NormalizedForecastSlot[] = [];

  for (const bucket of sortedBuckets) {
    if (bucket.temps.length === 0) {
      continue;
    }

    const minC = roundToOneDecimal(Math.min(...bucket.temps));
    const maxC = roundToOneDecimal(Math.max(...bucket.temps));
    const apparentC =
      bucket.apparents.length > 0
        ? roundToOneDecimal(
            bucket.apparents.reduce((sum, val) => sum + val, 0) / bucket.apparents.length,
          )
        : undefined;

    const amountMm =
      bucket.precipAmounts.length > 0
        ? roundToTwoDecimals(bucket.precipAmounts.reduce((sum, val) => sum + val, 0))
        : undefined;

    const probabilityAvailable = bucket.probs.length > 0;
    const rawMaxProb = probabilityAvailable
      ? clamp(Math.round(Math.max(...bucket.probs)), 0, 100)
      : 0;

    const { condition, text } = selectBucketWeather(
      bucket.weatherCodes,
      amountMm,
      rawMaxProb,
      probabilityAvailable,
      drizzleMaxMm,
    );

    const probability = probabilityAvailable
      ? rawMaxProb
      : estimateFallbackProbability(amountMm, condition, drizzleMaxMm);

    const startTime = formatEpochWithOffset(bucket.bucketStartEpochMs, utcOffsetSeconds);
    const endTime = formatEpochWithOffset(
      bucket.bucketStartEpochMs + THREE_HOURS_MS,
      utcOffsetSeconds,
    );

    slots.push(
      NormalizedForecastSlotSchema.parse({
        provider: OPEN_METEO_PROVIDER_ID,
        locationId: location.id,
        startTime,
        endTime,
        temperature: {
          minC,
          maxC,
          ...(apparentC !== undefined ? { apparentC } : {}),
        },
        precipitation: {
          probability,
          ...(amountMm !== undefined ? { amountMm } : {}),
          ...(!probabilityAvailable ? { probabilityAvailable: false } : {}),
        },
        weatherCode: condition,
        weatherText: text,
        fetchedAt,
      }),
    );
  }

  if (slots.length === 0) {
    throw new OpenMeteoProviderError(
      'INVALID_RESPONSE',
      'Open-Meteo response contained no valid hourly temperature data',
    );
  }

  return slots;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

/**
 * Open-Meteo 氣象資料來源實作（免 API Key，支援台灣與全球經緯度地點，逐時聚合為 3 小時區段）。
 */
export class OpenMeteoProvider implements WeatherProvider {
  readonly id = OPEN_METEO_PROVIDER_ID;
  readonly name = OPEN_METEO_PROVIDER_NAME;
  readonly defaultFetchIntervalMinutes: number;

  private readonly baseUrl: string;
  private readonly model: string;
  private readonly drizzleMaxMm: number;
  private readonly forecastDays: number;
  private readonly timezone: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;

  constructor(options: OpenMeteoProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? OPEN_METEO_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.model = options.model?.trim() || OPEN_METEO_DEFAULT_MODEL;
    this.drizzleMaxMm =
      options.drizzleMaxMm !== undefined &&
      Number.isFinite(options.drizzleMaxMm) &&
      options.drizzleMaxMm >= 0
        ? options.drizzleMaxMm
        : OPEN_METEO_DEFAULT_DRIZZLE_MAX_MM;
    this.forecastDays =
      options.forecastDays !== undefined &&
      Number.isInteger(options.forecastDays) &&
      options.forecastDays >= 1 &&
      options.forecastDays <= 16
        ? options.forecastDays
        : OPEN_METEO_DEFAULT_FORECAST_DAYS;
    this.timezone = options.timezone?.trim() || OPEN_METEO_DEFAULT_TIMEZONE;
    this.defaultFetchIntervalMinutes =
      options.defaultFetchIntervalMinutes ?? OPEN_METEO_DEFAULT_FETCH_INTERVAL_MINUTES;
    this.timeoutMs = options.timeoutMs ?? OPEN_METEO_DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  supportsLocation(location: LocationRef): boolean {
    return (
      typeof location.lat === 'number' &&
      Number.isFinite(location.lat) &&
      location.lat >= -90 &&
      location.lat <= 90 &&
      typeof location.lon === 'number' &&
      Number.isFinite(location.lon) &&
      location.lon >= -180 &&
      location.lon <= 180
    );
  }

  getDatasetKey(): string {
    return `open-meteo:${this.model}`;
  }

  buildRequestUrl(location: LocationRef): string {
    if (!this.supportsLocation(location)) {
      throw new OpenMeteoProviderError(
        'UNSUPPORTED_LOCATION',
        `Open-Meteo requires valid lat/lon coordinates for location "${location.name}" (${location.id})`,
      );
    }

    const url = new URL(this.baseUrl);
    url.searchParams.set('latitude', String(location.lat));
    url.searchParams.set('longitude', String(location.lon));
    url.searchParams.set('hourly', OPEN_METEO_HOURLY_FIELDS);
    url.searchParams.set('timezone', this.timezone);
    url.searchParams.set('forecast_days', String(this.forecastDays));
    if (this.model && this.model !== OPEN_METEO_DEFAULT_MODEL) {
      url.searchParams.set('models', this.model);
    }
    return url.toString();
  }

  async fetchForecast(
    location: LocationRef,
    signal?: AbortSignal,
  ): Promise<NormalizedForecastSlot[]> {
    const requestUrl = this.buildRequestUrl(location);

    const controller = new AbortController();
    let timedOut = false;

    const onExternalAbort = (): void => {
      controller.abort(signal?.reason);
    };

    if (signal) {
      if (signal.aborted) {
        throw new OpenMeteoProviderError('ABORTED', 'Open-Meteo request was aborted');
      }
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timeoutId =
      this.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort(new Error(`Open-Meteo request timed out after ${this.timeoutMs}ms`));
          }, this.timeoutMs)
        : undefined;

    let response: Response;
    try {
      response = await this.fetchFn(requestUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut) {
        throw new OpenMeteoProviderError(
          'NETWORK_ERROR',
          `Open-Meteo request timed out after ${this.timeoutMs}ms`,
          { cause: error },
        );
      }
      if (signal?.aborted || isAbortError(error)) {
        throw new OpenMeteoProviderError('ABORTED', 'Open-Meteo request was aborted', {
          cause: error,
        });
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new OpenMeteoProviderError('NETWORK_ERROR', `Open-Meteo network error: ${message}`, {
        cause: error,
      });
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      if (signal) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }

    if (!response.ok) {
      throw new OpenMeteoProviderError(
        'HTTP_ERROR',
        `Open-Meteo API responded with HTTP ${response.status} ${response.statusText}`.trim(),
        { statusCode: response.status },
      );
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch (error) {
      throw new OpenMeteoProviderError('INVALID_JSON', 'Open-Meteo response body is not valid JSON', {
        cause: error,
      });
    }

    const fetchedAt = formatTaipeiIsoTimestamp(this.now());
    return parseOpenMeteoForecast(rawJson, location, fetchedAt, {
      drizzleMaxMm: this.drizzleMaxMm,
    });
  }
}
