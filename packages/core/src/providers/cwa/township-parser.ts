import {
  NormalizedForecastSlotSchema,
  normalizeTaiwanCountyName,
  type LocationRef,
  type NormalizedForecastSlot,
  type WeatherCondition,
} from '@weather/shared';
import {
  CwaTownshipResponseSchema,
  type CwaTownshipLocation,
  type CwaTownshipTimeSlot,
  type CwaTownshipWeatherElement,
} from './schema.js';
import { mapCwaWeatherCode } from './weather-code.js';

const NUMBER_RE = /^-?\d+(?:\.\d+)?$/;
const NEAREST_POINT_MAX_DIFF_MS = 3 * 60 * 60 * 1000;

export interface TownshipParserHelpers {
  providerId: string;
  normalizeTimestamp: (raw: string) => string;
  createError: (
    code: 'INVALID_RESPONSE' | 'LOCATION_NOT_FOUND',
    message: string,
  ) => Error;
}

interface IndexedDataPoint {
  timeMs: number;
  value: number;
}

function roundTo1Decimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function parseOptionalNumber(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-' || !NUMBER_RE.test(trimmed)) {
    return undefined;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : undefined;
}

function parseStrictFieldNumber(
  raw: string | undefined,
  fieldName: string,
  helpers: TownshipParserHelpers,
): number {
  const value = parseOptionalNumber(raw);
  if (value === undefined) {
    throw helpers.createError(
      'INVALID_RESPONSE',
      `Invalid numeric value for CWA F-D0047 ${fieldName}: "${raw ?? ''}"`,
    );
  }
  return value;
}

/**
 * CWA F-D0047 1 週預報第 4–7 天的「12小時降雨機率」常為 "-"（未發布數值）。
 * 依天氣現象代碼推估保守降雨機率，避免雨天被誤判為 0%。
 */
function inferFallbackRainProbability(condition: WeatherCondition): number {
  switch (condition) {
    case 'heavy_rain':
      return 80;
    case 'thunderstorm':
      return 70;
    case 'rain':
      return 40;
    default:
      return 0;
  }
}

function extractTownshipLocation(
  rawPayload: unknown,
  location: LocationRef,
  datasetLabel: string,
  helpers: TownshipParserHelpers,
): { matchedLocation: CwaTownshipLocation; targetLabel: string } {
  const parsed = CwaTownshipResponseSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw helpers.createError(
      'INVALID_RESPONSE',
      `CWA ${datasetLabel} response schema validation failed: ${issueSummary}`,
    );
  }

  const canonicalCounty = normalizeTaiwanCountyName(location.county);
  const canonicalTownship = normalizeTaiwanCountyName(location.township ?? '');
  if (!canonicalTownship) {
    throw helpers.createError(
      'INVALID_RESPONSE',
      `Location "${location.id}" is missing township name for CWA ${datasetLabel}`,
    );
  }

  const targetLabel = `${canonicalCounty}${canonicalTownship}`;
  const matchingGroups = parsed.data.records.Locations.filter(
    (group) => normalizeTaiwanCountyName(group.LocationsName) === canonicalCounty,
  );
  const candidateGroups =
    matchingGroups.length > 0 ? matchingGroups : parsed.data.records.Locations;

  for (const group of candidateGroups) {
    const matched = group.Location.find(
      (item) => normalizeTaiwanCountyName(item.LocationName) === canonicalTownship,
    );
    if (matched) {
      return { matchedLocation: matched, targetLabel };
    }
  }

  throw helpers.createError(
    'LOCATION_NOT_FOUND',
    `CWA ${datasetLabel} response does not contain forecast data for "${targetLabel}"`,
  );
}

function buildElementMap(
  matchedLocation: CwaTownshipLocation,
): Map<string, CwaTownshipWeatherElement> {
  const map = new Map<string, CwaTownshipWeatherElement>();
  for (const element of matchedLocation.WeatherElement) {
    map.set(element.ElementName.trim(), element);
  }
  return map;
}

function indexRangeSlots(
  element: CwaTownshipWeatherElement | undefined,
  helpers: TownshipParserHelpers,
): Map<string, CwaTownshipTimeSlot> {
  const map = new Map<string, CwaTownshipTimeSlot>();
  if (!element) {
    return map;
  }
  for (const slot of element.Time) {
    if (!slot.StartTime || !slot.EndTime) {
      continue;
    }
    const startIso = helpers.normalizeTimestamp(slot.StartTime);
    const endIso = helpers.normalizeTimestamp(slot.EndTime);
    map.set(`${startIso}|${endIso}`, slot);
  }
  return map;
}

function indexPointSeries(
  element: CwaTownshipWeatherElement | undefined,
  valueKey: string,
  helpers: TownshipParserHelpers,
): IndexedDataPoint[] {
  if (!element) {
    return [];
  }
  const points: IndexedDataPoint[] = [];
  for (const slot of element.Time) {
    const rawTime = slot.DataTime ?? slot.StartTime;
    if (!rawTime) {
      continue;
    }
    const iso = helpers.normalizeTimestamp(rawTime);
    const value = parseOptionalNumber(slot.ElementValue[0]?.[valueKey]);
    if (value !== undefined) {
      points.push({ timeMs: Date.parse(iso), value });
    }
  }
  points.sort((a, b) => a.timeMs - b.timeMs);
  return points;
}

function collectValuesInWindow(
  points: readonly IndexedDataPoint[],
  startMs: number,
  endMs: number,
): number[] {
  const inside = points
    .filter((pt) => pt.timeMs >= startMs && pt.timeMs < endMs)
    .map((pt) => pt.value);

  if (inside.length > 0) {
    return inside;
  }

  // Fallback: nearest point within 3 hours if CWA shifts point timestamps slightly
  let bestPoint: IndexedDataPoint | undefined;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const pt of points) {
    const diff = Math.abs(pt.timeMs - startMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestPoint = pt;
    }
  }

  if (bestPoint && bestDiff <= NEAREST_POINT_MAX_DIFF_MS) {
    return [bestPoint.value];
  }

  return [];
}

function averageNumbers(values: readonly number[]): number {
  const total = values.reduce((sum, n) => sum + n, 0);
  return total / values.length;
}

/**
 * 驗證並解析 CWA F-D0047（3 天逐 3 小時鄉鎮預報，如 F-D0047-061）原始 JSON 為 NormalizedForecastSlot[]。
 */
export function parseCwaTownship3DayForecastWithHelpers(
  rawPayload: unknown,
  location: LocationRef,
  fetchedAt: string,
  helpers: TownshipParserHelpers,
): NormalizedForecastSlot[] {
  const { matchedLocation, targetLabel } = extractTownshipLocation(
    rawPayload,
    location,
    'F-D0047 (3-day)',
    helpers,
  );
  const elementMap = buildElementMap(matchedLocation);

  const wxElement = elementMap.get('天氣現象');
  const popElement = elementMap.get('3小時降雨機率');
  const tempElement = elementMap.get('溫度');

  for (const [name, el] of [
    ['天氣現象', wxElement],
    ['3小時降雨機率', popElement],
    ['溫度', tempElement],
  ] as const) {
    if (!el || el.Time.length === 0) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 (3-day) response for "${targetLabel}" is missing required WeatherElement "${name}"`,
      );
    }
  }

  const popByRange = indexRangeSlots(popElement, helpers);
  const tempPoints = indexPointSeries(tempElement, 'Temperature', helpers);
  const apparentPoints = indexPointSeries(
    elementMap.get('體感溫度'),
    'ApparentTemperature',
    helpers,
  );
  const humidityPoints = indexPointSeries(
    elementMap.get('相對濕度'),
    'RelativeHumidity',
    helpers,
  );
  const windPoints = indexPointSeries(elementMap.get('風速'), 'WindSpeed', helpers);

  const slots: NormalizedForecastSlot[] = [];

  for (const wxSlot of wxElement!.Time) {
    if (!wxSlot.StartTime || !wxSlot.EndTime) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 (3-day) WeatherElement "天氣現象" slot is missing StartTime/EndTime for "${targetLabel}"`,
      );
    }

    const startTime = helpers.normalizeTimestamp(wxSlot.StartTime);
    const endTime = helpers.normalizeTimestamp(wxSlot.EndTime);
    const startMs = Date.parse(startTime);
    const endMs = Date.parse(endTime);
    if (startMs >= endMs) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 slot startTime "${startTime}" must be earlier than endTime "${endTime}"`,
      );
    }

    const rangeKey = `${startTime}|${endTime}`;
    const popSlot = popByRange.get(rangeKey);
    if (!popSlot) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 (3-day) response for "${targetLabel}" is missing 3小時降雨機率 for "${rangeKey}"`,
      );
    }

    const probability = parseStrictFieldNumber(
      popSlot.ElementValue[0]?.ProbabilityOfPrecipitation,
      'ProbabilityOfPrecipitation',
      helpers,
    );
    if (probability < 0 || probability > 100) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 PoP value (${probability}) out of range 0–100 for "${targetLabel}"`,
      );
    }

    const temps = collectValuesInWindow(tempPoints, startMs, endMs);
    if (temps.length === 0) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 (3-day) response for "${targetLabel}" has no temperature data for "${rangeKey}"`,
      );
    }
    const minC = Math.min(...temps);
    const maxC = Math.max(...temps);

    const apparentValues = collectValuesInWindow(apparentPoints, startMs, endMs);
    const apparentC =
      apparentValues.length > 0 ? roundTo1Decimal(averageNumbers(apparentValues)) : undefined;

    const humidityValues = collectValuesInWindow(humidityPoints, startMs, endMs);
    const humidity =
      humidityValues.length > 0
        ? Math.min(100, Math.max(0, Math.round(averageNumbers(humidityValues))))
        : undefined;

    const windValues = collectValuesInWindow(windPoints, startMs, endMs);
    const windSpeedMs =
      windValues.length > 0
        ? Math.max(0, roundTo1Decimal(averageNumbers(windValues)))
        : undefined;

    const wxVal = wxSlot.ElementValue[0];
    const weatherText = (wxVal?.Weather ?? '').trim();
    if (!weatherText) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 (3-day) response for "${targetLabel}" is missing Weather text for "${rangeKey}"`,
      );
    }
    const weatherCode = mapCwaWeatherCode(wxVal?.WeatherCode, weatherText);

    const extras =
      humidity !== undefined || windSpeedMs !== undefined
        ? {
            ...(humidity !== undefined ? { humidity } : {}),
            ...(windSpeedMs !== undefined ? { windSpeedMs } : {}),
          }
        : undefined;

    const normalized = NormalizedForecastSlotSchema.parse({
      provider: helpers.providerId,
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
      },
      weatherCode,
      weatherText,
      ...(extras !== undefined ? { extras } : {}),
      fetchedAt,
    });

    slots.push(normalized);
  }

  slots.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  return slots;
}

/**
 * 驗證並解析 CWA F-D0047（1 週逐 12 小時鄉鎮預報，如 F-D0047-063）原始 JSON 為 NormalizedForecastSlot[]。
 */
export function parseCwaTownship1WeekForecastWithHelpers(
  rawPayload: unknown,
  location: LocationRef,
  fetchedAt: string,
  helpers: TownshipParserHelpers,
): NormalizedForecastSlot[] {
  const { matchedLocation, targetLabel } = extractTownshipLocation(
    rawPayload,
    location,
    'F-D0047 (1-week)',
    helpers,
  );
  const elementMap = buildElementMap(matchedLocation);

  const wxElement = elementMap.get('天氣現象');
  const minTElement = elementMap.get('最低溫度');
  const maxTElement = elementMap.get('最高溫度');

  for (const [name, el] of [
    ['天氣現象', wxElement],
    ['最低溫度', minTElement],
    ['最高溫度', maxTElement],
  ] as const) {
    if (!el || el.Time.length === 0) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 (1-week) response for "${targetLabel}" is missing required WeatherElement "${name}"`,
      );
    }
  }

  const minTByRange = indexRangeSlots(minTElement, helpers);
  const maxTByRange = indexRangeSlots(maxTElement, helpers);
  const popByRange = indexRangeSlots(elementMap.get('12小時降雨機率'), helpers);
  const maxApparentByRange = indexRangeSlots(elementMap.get('最高體感溫度'), helpers);
  const minApparentByRange = indexRangeSlots(elementMap.get('最低體感溫度'), helpers);
  const humidityByRange = indexRangeSlots(elementMap.get('平均相對濕度'), helpers);
  const windByRange = indexRangeSlots(elementMap.get('風速'), helpers);
  const uvByRange = indexRangeSlots(elementMap.get('紫外線指數'), helpers);

  const slots: NormalizedForecastSlot[] = [];

  for (const wxSlot of wxElement!.Time) {
    if (!wxSlot.StartTime || !wxSlot.EndTime) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 (1-week) WeatherElement "天氣現象" slot is missing StartTime/EndTime for "${targetLabel}"`,
      );
    }

    const startTime = helpers.normalizeTimestamp(wxSlot.StartTime);
    const endTime = helpers.normalizeTimestamp(wxSlot.EndTime);
    if (Date.parse(startTime) >= Date.parse(endTime)) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 (1-week) slot startTime "${startTime}" must be earlier than endTime "${endTime}"`,
      );
    }

    const rangeKey = `${startTime}|${endTime}`;
    const minTSlot = minTByRange.get(rangeKey);
    const maxTSlot = maxTByRange.get(rangeKey);
    if (!minTSlot || !maxTSlot) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 (1-week) response for "${targetLabel}" has mismatched temperature slots for "${rangeKey}"`,
      );
    }

    const minC = parseStrictFieldNumber(
      minTSlot.ElementValue[0]?.MinTemperature,
      'MinTemperature',
      helpers,
    );
    const maxC = parseStrictFieldNumber(
      maxTSlot.ElementValue[0]?.MaxTemperature,
      'MaxTemperature',
      helpers,
    );
    if (minC > maxC) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 (1-week) MinTemperature (${minC}) exceeds MaxTemperature (${maxC}) for "${targetLabel}"`,
      );
    }

    const wxVal = wxSlot.ElementValue[0];
    const weatherText = (wxVal?.Weather ?? '').trim();
    if (!weatherText) {
      throw helpers.createError(
        'INVALID_RESPONSE',
        `CWA F-D0047 (1-week) response for "${targetLabel}" is missing Weather text for "${rangeKey}"`,
      );
    }
    const weatherCode = mapCwaWeatherCode(wxVal?.WeatherCode, weatherText);

    const rawPop = popByRange.get(rangeKey)?.ElementValue[0]?.ProbabilityOfPrecipitation;
    const trimmedPop = rawPop?.trim();
    let probability: number;
    if (trimmedPop === undefined || trimmedPop === '' || trimmedPop === '-') {
      probability = inferFallbackRainProbability(weatherCode);
    } else {
      probability = parseStrictFieldNumber(trimmedPop, 'ProbabilityOfPrecipitation', helpers);
      if (probability < 0 || probability > 100) {
        throw helpers.createError(
          'INVALID_RESPONSE',
          `CWA F-D0047 (1-week) PoP value (${probability}) out of range 0–100 for "${targetLabel}"`,
        );
      }
    }

    const minApp = parseOptionalNumber(
      minApparentByRange.get(rangeKey)?.ElementValue[0]?.MinApparentTemperature,
    );
    const maxApp = parseOptionalNumber(
      maxApparentByRange.get(rangeKey)?.ElementValue[0]?.MaxApparentTemperature,
    );
    const apparentC =
      minApp !== undefined && maxApp !== undefined
        ? roundTo1Decimal((minApp + maxApp) / 2)
        : (maxApp ?? minApp);

    const rawHumidity = parseOptionalNumber(
      humidityByRange.get(rangeKey)?.ElementValue[0]?.RelativeHumidity,
    );
    const humidity =
      rawHumidity !== undefined ? Math.min(100, Math.max(0, Math.round(rawHumidity))) : undefined;

    const rawWind = parseOptionalNumber(windByRange.get(rangeKey)?.ElementValue[0]?.WindSpeed);
    const windSpeedMs = rawWind !== undefined ? Math.max(0, roundTo1Decimal(rawWind)) : undefined;

    const rawUv = parseOptionalNumber(uvByRange.get(rangeKey)?.ElementValue[0]?.UVIndex);
    const uvIndex = rawUv !== undefined ? Math.max(0, roundTo1Decimal(rawUv)) : undefined;

    const extras =
      humidity !== undefined || windSpeedMs !== undefined || uvIndex !== undefined
        ? {
            ...(humidity !== undefined ? { humidity } : {}),
            ...(windSpeedMs !== undefined ? { windSpeedMs } : {}),
            ...(uvIndex !== undefined ? { uvIndex } : {}),
          }
        : undefined;

    const normalized = NormalizedForecastSlotSchema.parse({
      provider: helpers.providerId,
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
      },
      weatherCode,
      weatherText,
      ...(extras !== undefined ? { extras } : {}),
      fetchedAt,
    });

    slots.push(normalized);
  }

  slots.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  return slots;
}

/**
 * 合併鄉鎮 3 天逐 3 小時與 1 週逐 12 小時預報：
 * - 完整保留高精細度 3 天逐 3 小時時段
 * - 若 1 週時段橫跨 3 天預報最後結束時間（start < maxThreeDayEnd < end），自動裁切起始時間至 maxThreeDayEnd，消除銜接空隙
 * - 銜接後續起始時間 >= 3 天預報最後結束時間的 1 週時段，確保整體時間軸連續不重疊
 */
export function mergeTownship3DayAnd1WeekSlots(
  threeDaySlots: readonly NormalizedForecastSlot[],
  oneWeekSlots: readonly NormalizedForecastSlot[],
): NormalizedForecastSlot[] {
  if (threeDaySlots.length === 0) {
    return [...oneWeekSlots].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  }
  if (oneWeekSlots.length === 0) {
    return [...threeDaySlots].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  }

  let lastThreeDaySlot = threeDaySlots[0]!;
  let maxThreeDayEndMs = Date.parse(lastThreeDaySlot.endTime);
  for (const slot of threeDaySlots) {
    const endMs = Date.parse(slot.endTime);
    if (endMs > maxThreeDayEndMs) {
      maxThreeDayEndMs = endMs;
      lastThreeDaySlot = slot;
    }
  }

  const tailSlots: NormalizedForecastSlot[] = [];
  for (const slot of oneWeekSlots) {
    const slotStartMs = Date.parse(slot.startTime);
    const slotEndMs = Date.parse(slot.endTime);
    if (slotEndMs <= maxThreeDayEndMs) {
      continue;
    }
    if (slotStartMs < maxThreeDayEndMs) {
      tailSlots.push({
        ...slot,
        startTime: lastThreeDaySlot.endTime,
      });
    } else {
      tailSlots.push(slot);
    }
  }

  return [...threeDaySlots, ...tailSlots].sort(
    (a, b) => Date.parse(a.startTime) - Date.parse(b.startTime),
  );
}
