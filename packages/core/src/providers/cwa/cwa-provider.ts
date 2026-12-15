import {
  findCwaCountyDatasets,
  findTaiwanCountyByName,
  findTaiwanTownshipByName,
  NormalizedForecastSlotSchema,
  normalizeTaiwanCountyName,
  type LocationRef,
  type NormalizedForecastSlot,
} from '@weather/shared';
import type { WeatherProvider } from '../../provider.js';
import {
  Cwa36HourResponseSchema,
  type CwaTimeSlot,
  type CwaWeatherElement,
} from './schema.js';
import {
  mergeTownship3DayAnd1WeekSlots,
  parseCwaTownship1WeekForecastWithHelpers,
  parseCwaTownship3DayForecastWithHelpers,
  type TownshipParserHelpers,
} from './township-parser.js';
import { mapCwaWeatherCode } from './weather-code.js';

export const CWA_PROVIDER_ID = 'cwa';
export const CWA_PROVIDER_NAME = '中央氣象署 CWA';
export const CWA_DEFAULT_BASE_URL = 'https://opendata.cwa.gov.tw/api/v1/rest/datastore';
export const CWA_36H_DATASET_ID = 'F-C0032-001';
export const CWA_DEFAULT_FETCH_INTERVAL_MINUTES = 30;
export const CWA_DEFAULT_TIMEOUT_MS = 10_000;

export type CwaProviderErrorCode =
  | 'MISSING_API_KEY'
  | 'UNSUPPORTED_LOCATION'
  | 'NETWORK_ERROR'
  | 'ABORTED'
  | 'HTTP_ERROR'
  | 'INVALID_JSON'
  | 'INVALID_RESPONSE'
  | 'LOCATION_NOT_FOUND';

export class CwaProviderError extends Error {
  readonly code: CwaProviderErrorCode;
  readonly statusCode?: number;

  constructor(
    code: CwaProviderErrorCode,
    message: string,
    options?: { statusCode?: number; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'CwaProviderError';
    this.code = code;
    this.statusCode = options?.statusCode;
  }
}

/** 鄉鎮市區預報資料集模式：3d（3天逐3小時）、7d（1週逐12小時）、3d+7d（前3–4天逐3小時銜接第4–7天逐12小時） */
export type CwaTownshipForecastMode = '3d' | '7d' | '3d+7d';

export interface CwaProviderOptions {
  /** 中央氣象署 Open Data 授權碼（支援靜態字串或動態讀取函式，便於執行期熱更新，不可寫死於程式碼或日誌） */
  apiKey: string | (() => string);
  /** API 基底網址，預設 https://opendata.cwa.gov.tw/api/v1/rest/datastore */
  baseUrl?: string;
  /** 縣市級資料集代碼，MVP 預設 F-C0032-001（一般天氣預報—今明 36 小時） */
  datasetId?: string;
  /** 鄉鎮市區預報模式，預設 '3d'（各縣市 F-D0047 未來 3 天逐 3 小時） */
  townshipForecastMode?: CwaTownshipForecastMode;
  /** 建議更新頻率（分鐘），預設 30 */
  defaultFetchIntervalMinutes?: number;
  /** 單次請求逾時毫秒數，預設 10000；設為 0 可停用內建逾時 */
  timeoutMs?: number;
  /** 可注入 fetch 實作以利離線單元測試 */
  fetchFn?: typeof fetch;
  /** 可注入時間函式以利決定性測試 */
  now?: () => Date;
}

const CWA_LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/;
const ISO_WITH_TZ_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const NUMBER_RE = /^-?\d+(?:\.\d+)?$/;
const REQUIRED_ELEMENTS = ['Wx', 'PoP', 'MinT', 'MaxT'] as const;

/** 避免敏感金鑰（原文或 URL 編碼）出現在錯誤訊息中 */
export function redactSecret(text: string, secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) {
    return text;
  }
  let sanitized = text.replaceAll(trimmed, '[REDACTED]');
  const encoded = encodeURIComponent(trimmed);
  if (encoded !== trimmed) {
    sanitized = sanitized.replaceAll(encoded, '[REDACTED]');
  }
  return sanitized;
}

function isValidCalendarDateTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return false;
  }
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day &&
    probe.getUTCHours() === hour &&
    probe.getUTCMinutes() === minute &&
    probe.getUTCSeconds() === second
  );
}

/**
 * 將 CWA 台灣時間字串（如 "2026-12-11 12:00:00"）正規化為 ISO 8601（+08:00）。
 */
export function normalizeCwaTimestamp(raw: string): string {
  const trimmed = raw.trim();
  const localMatch = CWA_LOCAL_DATETIME_RE.exec(trimmed);
  if (localMatch) {
    const [, yStr, mStr, dStr, hStr, minStr, sStr] = localMatch;
    if (
      !yStr ||
      !mStr ||
      !dStr ||
      !hStr ||
      !minStr ||
      !sStr ||
      !isValidCalendarDateTime(
        Number(yStr),
        Number(mStr),
        Number(dStr),
        Number(hStr),
        Number(minStr),
        Number(sStr),
      )
    ) {
      throw new CwaProviderError('INVALID_RESPONSE', `Invalid CWA timestamp value: "${trimmed}"`);
    }
    return `${yStr}-${mStr}-${dStr}T${hStr}:${minStr}:${sStr}+08:00`;
  }

  const isoMatch = ISO_WITH_TZ_RE.exec(trimmed);
  if (isoMatch && !Number.isNaN(Date.parse(trimmed))) {
    const [, yStr, mStr, dStr, hStr, minStr, sStr] = isoMatch;
    if (
      yStr &&
      mStr &&
      dStr &&
      hStr &&
      minStr &&
      sStr &&
      isValidCalendarDateTime(
        Number(yStr),
        Number(mStr),
        Number(dStr),
        Number(hStr),
        Number(minStr),
        Number(sStr),
      )
    ) {
      return trimmed;
    }
  }

  throw new CwaProviderError('INVALID_RESPONSE', `Invalid CWA timestamp format: "${trimmed}"`);
}

/** 將 Date 轉為台灣標準時間（+08:00）ISO 8601 字串 */
export function formatTaipeiIsoTimestamp(date: Date): string {
  const taipeiMs = date.getTime() + 8 * 60 * 60 * 1000;
  const shifted = new Date(taipeiMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = shifted.getUTCFullYear();
  const month = pad(shifted.getUTCMonth() + 1);
  const day = pad(shifted.getUTCDate());
  const hour = pad(shifted.getUTCHours());
  const minute = pad(shifted.getUTCMinutes());
  const second = pad(shifted.getUTCSeconds());
  return `${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`;
}

function parseStrictNumber(raw: string, fieldName: string): number {
  const trimmed = raw.trim();
  if (!NUMBER_RE.test(trimmed)) {
    throw new CwaProviderError(
      'INVALID_RESPONSE',
      `Invalid numeric value for CWA ${fieldName}: "${trimmed}"`,
    );
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    throw new CwaProviderError(
      'INVALID_RESPONSE',
      `Non-finite numeric value for CWA ${fieldName}: "${trimmed}"`,
    );
  }
  return num;
}

function indexSlotsByRange(element: CwaWeatherElement): Map<string, CwaTimeSlot> {
  const map = new Map<string, CwaTimeSlot>();
  for (const slot of element.time) {
    const key = `${slot.startTime.trim()}|${slot.endTime.trim()}`;
    map.set(key, slot);
  }
  return map;
}

/**
 * 驗證並解析 CWA F-C0032-001 原始 JSON 為標準化的 NormalizedForecastSlot[]。
 */
export function parseCwa36HourForecast(
  rawPayload: unknown,
  location: LocationRef,
  fetchedAt: string,
): NormalizedForecastSlot[] {
  const parsed = Cwa36HourResponseSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new CwaProviderError(
      'INVALID_RESPONSE',
      `CWA F-C0032-001 response schema validation failed: ${issueSummary}`,
    );
  }

  const canonicalCounty = normalizeTaiwanCountyName(location.county);
  const matchedLocation = parsed.data.records.location.find(
    (item) => normalizeTaiwanCountyName(item.locationName) === canonicalCounty,
  );

  if (!matchedLocation) {
    throw new CwaProviderError(
      'LOCATION_NOT_FOUND',
      `CWA response does not contain forecast data for county "${canonicalCounty}"`,
    );
  }

  const elementMap = new Map<string, CwaWeatherElement>();
  for (const element of matchedLocation.weatherElement) {
    elementMap.set(element.elementName, element);
  }

  for (const requiredName of REQUIRED_ELEMENTS) {
    if (!elementMap.has(requiredName)) {
      throw new CwaProviderError(
        'INVALID_RESPONSE',
        `CWA response for "${canonicalCounty}" is missing required weatherElement "${requiredName}"`,
      );
    }
  }

  const wxElement = elementMap.get('Wx')!;
  const popByRange = indexSlotsByRange(elementMap.get('PoP')!);
  const minTByRange = indexSlotsByRange(elementMap.get('MinT')!);
  const maxTByRange = indexSlotsByRange(elementMap.get('MaxT')!);

  const slots: NormalizedForecastSlot[] = [];

  for (const wxSlot of wxElement.time) {
    const rangeKey = `${wxSlot.startTime.trim()}|${wxSlot.endTime.trim()}`;
    const popSlot = popByRange.get(rangeKey);
    const minTSlot = minTByRange.get(rangeKey);
    const maxTSlot = maxTByRange.get(rangeKey);

    if (!popSlot || !minTSlot || !maxTSlot) {
      throw new CwaProviderError(
        'INVALID_RESPONSE',
        `CWA response for "${canonicalCounty}" has mismatched time slots for range "${rangeKey}"`,
      );
    }

    const startTime = normalizeCwaTimestamp(wxSlot.startTime);
    const endTime = normalizeCwaTimestamp(wxSlot.endTime);
    if (Date.parse(startTime) >= Date.parse(endTime)) {
      throw new CwaProviderError(
        'INVALID_RESPONSE',
        `CWA slot startTime "${startTime}" must be earlier than endTime "${endTime}"`,
      );
    }

    const minC = parseStrictNumber(minTSlot.parameter.parameterName, 'MinT');
    const maxC = parseStrictNumber(maxTSlot.parameter.parameterName, 'MaxT');
    if (minC > maxC) {
      throw new CwaProviderError(
        'INVALID_RESPONSE',
        `CWA slot MinT (${minC}) exceeds MaxT (${maxC}) for "${canonicalCounty}"`,
      );
    }

    const probability = parseStrictNumber(popSlot.parameter.parameterName, 'PoP');
    if (probability < 0 || probability > 100) {
      throw new CwaProviderError(
        'INVALID_RESPONSE',
        `CWA PoP value (${probability}) out of range 0–100 for "${canonicalCounty}"`,
      );
    }

    const weatherText = wxSlot.parameter.parameterName.trim();
    const weatherCode = mapCwaWeatherCode(wxSlot.parameter.parameterValue, weatherText);

    const normalized = NormalizedForecastSlotSchema.parse({
      provider: CWA_PROVIDER_ID,
      locationId: location.id,
      startTime,
      endTime,
      temperature: {
        minC,
        maxC,
      },
      precipitation: {
        probability,
      },
      weatherCode,
      weatherText,
      fetchedAt,
    });

    slots.push(normalized);
  }

  slots.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  return slots;
}

const TOWNSHIP_PARSER_HELPERS: TownshipParserHelpers = {
  providerId: CWA_PROVIDER_ID,
  normalizeTimestamp: normalizeCwaTimestamp,
  createError: (code, message) => new CwaProviderError(code, message),
};

/**
 * 驗證並解析 CWA F-D0047 未來 3 天逐 3 小時鄉鎮預報 JSON 為 NormalizedForecastSlot[]。
 */
export function parseCwaTownship3DayForecast(
  rawPayload: unknown,
  location: LocationRef,
  fetchedAt: string,
): NormalizedForecastSlot[] {
  return parseCwaTownship3DayForecastWithHelpers(
    rawPayload,
    location,
    fetchedAt,
    TOWNSHIP_PARSER_HELPERS,
  );
}

/**
 * 驗證並解析 CWA F-D0047 未來 1 週逐 12 小時鄉鎮預報 JSON 為 NormalizedForecastSlot[]。
 */
export function parseCwaTownship1WeekForecast(
  rawPayload: unknown,
  location: LocationRef,
  fetchedAt: string,
): NormalizedForecastSlot[] {
  return parseCwaTownship1WeekForecastWithHelpers(
    rawPayload,
    location,
    fetchedAt,
    TOWNSHIP_PARSER_HELPERS,
  );
}

export { mergeTownship3DayAnd1WeekSlots };

/**
 * 中央氣象署 CWA Open Data Adapter：
 * - 縣市級 LocationRef（無 township）：使用 F-C0032-001（台灣 22 縣市今明 36 小時預報）
 * - 鄉鎮級 LocationRef（含 township）：自動對應所屬縣市 F-D0047 資料集（3 天逐 3 小時／1 週逐 12 小時）
 */
export class CwaProvider implements WeatherProvider {
  readonly id = CWA_PROVIDER_ID;
  readonly name = CWA_PROVIDER_NAME;
  readonly defaultFetchIntervalMinutes: number;

  private readonly resolveApiKey: () => string;
  private readonly baseUrl: string;
  private readonly datasetId: string;
  private readonly townshipForecastMode: CwaTownshipForecastMode;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;

  constructor(options: CwaProviderOptions) {
    const apiKeyInput = options.apiKey;
    this.resolveApiKey =
      typeof apiKeyInput === 'function' ? () => apiKeyInput().trim() : () => apiKeyInput.trim();
    this.baseUrl = (options.baseUrl ?? CWA_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.datasetId = options.datasetId ?? CWA_36H_DATASET_ID;
    this.townshipForecastMode = options.townshipForecastMode ?? '3d';
    this.defaultFetchIntervalMinutes =
      options.defaultFetchIntervalMinutes ?? CWA_DEFAULT_FETCH_INTERVAL_MINUTES;
    this.timeoutMs = options.timeoutMs ?? CWA_DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.now = options.now ?? (() => new Date());
  }

  supportsLocation(location: LocationRef): boolean {
    if (location.countryCode.trim().toUpperCase() !== 'TW') {
      return false;
    }
    const countyRef = findTaiwanCountyByName(location.county);
    if (!countyRef) {
      return false;
    }
    const trimmedTownship = location.township?.trim();
    if (trimmedTownship) {
      return findTaiwanTownshipByName(countyRef.county, trimmedTownship) !== undefined;
    }
    return true;
  }

  getDatasetKey(location: LocationRef): string {
    const trimmedTownship = location.township?.trim();
    if (trimmedTownship) {
      const datasets = findCwaCountyDatasets(location.county);
      if (datasets) {
        if (this.townshipForecastMode === '7d') {
          return datasets.oneWeek;
        }
        if (this.townshipForecastMode === '3d+7d') {
          return `${datasets.threeDay}+${datasets.oneWeek}`;
        }
        return datasets.threeDay;
      }
    }
    return this.datasetId;
  }

  async fetchForecast(
    location: LocationRef,
    signal?: AbortSignal,
  ): Promise<NormalizedForecastSlot[]> {
    if (!this.supportsLocation(location)) {
      throw new CwaProviderError(
        'UNSUPPORTED_LOCATION',
        `CWA provider does not support location "${location.name}" (countryCode=${location.countryCode}, county=${location.county}${location.township ? `, township=${location.township}` : ''})`,
      );
    }

    const apiKey = this.resolveApiKey();
    if (!apiKey) {
      throw new CwaProviderError(
        'MISSING_API_KEY',
        '尚未設定中央氣象署 CWA 授權碼（可於後台「氣象來源」頁面填入，或設定環境變數 CWA_API_KEY）',
      );
    }

    const canonicalCounty = findTaiwanCountyByName(location.county)!.county;
    const trimmedTownship = location.township?.trim();

    if (trimmedTownship) {
      return this.fetchTownshipForecast(location, canonicalCounty, trimmedTownship, apiKey, signal);
    }

    const rawJson = await this.fetchDatasetJson(
      this.datasetId,
      { locationName: canonicalCounty },
      canonicalCounty,
      apiKey,
      signal,
    );
    const fetchedAt = formatTaipeiIsoTimestamp(this.now());
    return parseCwa36HourForecast(rawJson, location, fetchedAt);
  }

  private async fetchTownshipForecast(
    location: LocationRef,
    canonicalCounty: string,
    rawTownship: string,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<NormalizedForecastSlot[]> {
    const townshipRef = findTaiwanTownshipByName(canonicalCounty, rawTownship);
    const datasets = findCwaCountyDatasets(canonicalCounty);
    if (!townshipRef?.township || !datasets) {
      throw new CwaProviderError(
        'UNSUPPORTED_LOCATION',
        `CWA provider cannot map township "${canonicalCounty}${rawTownship}" to an F-D0047 dataset`,
      );
    }

    const canonicalTownship = townshipRef.township;
    const targetLabel = `${canonicalCounty}${canonicalTownship}`;

    if (this.townshipForecastMode === '7d') {
      const rawJson = await this.fetchDatasetJson(
        datasets.oneWeek,
        { LocationName: canonicalTownship },
        targetLabel,
        apiKey,
        signal,
      );
      const fetchedAt = formatTaipeiIsoTimestamp(this.now());
      return parseCwaTownship1WeekForecast(rawJson, location, fetchedAt);
    }

    if (this.townshipForecastMode === '3d+7d') {
      const [threeDayResult, oneWeekResult] = await Promise.allSettled([
        this.fetchDatasetJson(
          datasets.threeDay,
          { LocationName: canonicalTownship },
          targetLabel,
          apiKey,
          signal,
        ),
        this.fetchDatasetJson(
          datasets.oneWeek,
          { LocationName: canonicalTownship },
          targetLabel,
          apiKey,
          signal,
        ),
      ]);

      if (threeDayResult.status === 'rejected') {
        throw threeDayResult.reason;
      }

      const fetchedAt = formatTaipeiIsoTimestamp(this.now());
      const threeDaySlots = parseCwaTownship3DayForecast(
        threeDayResult.value,
        location,
        fetchedAt,
      );

      if (oneWeekResult.status === 'fulfilled') {
        try {
          const oneWeekSlots = parseCwaTownship1WeekForecast(
            oneWeekResult.value,
            location,
            fetchedAt,
          );
          return mergeTownship3DayAnd1WeekSlots(threeDaySlots, oneWeekSlots);
        } catch {
          // 1 週資料異常時優雅降級回傳完整 3 天逐 3 小時預報
          return threeDaySlots;
        }
      }

      return threeDaySlots;
    }

    // Default: '3d'（未來 3 天逐 3 小時）
    const rawJson = await this.fetchDatasetJson(
      datasets.threeDay,
      { LocationName: canonicalTownship },
      targetLabel,
      apiKey,
      signal,
    );
    const fetchedAt = formatTaipeiIsoTimestamp(this.now());
    return parseCwaTownship3DayForecast(rawJson, location, fetchedAt);
  }

  private async fetchDatasetJson(
    datasetId: string,
    queryParams: Record<string, string>,
    targetLabel: string,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const url = new URL(`${this.baseUrl}/${encodeURIComponent(datasetId)}`);
    url.searchParams.set('format', 'JSON');
    for (const [key, value] of Object.entries(queryParams)) {
      url.searchParams.set(key, value);
    }

    const requestSignal = this.buildRequestSignal(signal);

    let response: Response;
    try {
      // 透過 Authorization HTTP Header 傳遞金鑰，避免金鑰出現在 URL 或存取紀錄中
      response = await this.fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          Authorization: apiKey,
          Accept: 'application/json',
        },
        signal: requestSignal,
      });
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      const safeMessage = redactSecret(rawMessage, apiKey);
      const isAborted =
        (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) ||
        Boolean(requestSignal?.aborted);

      throw new CwaProviderError(
        isAborted ? 'ABORTED' : 'NETWORK_ERROR',
        isAborted
          ? `CWA request aborted or timed out for "${targetLabel}": ${safeMessage}`
          : `CWA network request failed for "${targetLabel}": ${safeMessage}`,
      );
    }

    if (!response.ok) {
      const safeStatusText = redactSecret(response.statusText || 'Unknown error', apiKey);
      throw new CwaProviderError(
        'HTTP_ERROR',
        `CWA API returned HTTP ${response.status} (${safeStatusText}) for "${targetLabel}"`,
        { statusCode: response.status },
      );
    }

    try {
      return await response.json();
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      const safeMessage = redactSecret(rawMessage, apiKey);
      throw new CwaProviderError(
        'INVALID_JSON',
        `CWA API returned invalid JSON for "${targetLabel}": ${safeMessage}`,
      );
    }
  }

  private buildRequestSignal(externalSignal?: AbortSignal): AbortSignal | undefined {
    const hasTimeout = this.timeoutMs > 0;
    if (externalSignal && hasTimeout) {
      return AbortSignal.any([externalSignal, AbortSignal.timeout(this.timeoutMs)]);
    }
    if (externalSignal) {
      return externalSignal;
    }
    if (hasTimeout) {
      return AbortSignal.timeout(this.timeoutMs);
    }
    return undefined;
  }
}
