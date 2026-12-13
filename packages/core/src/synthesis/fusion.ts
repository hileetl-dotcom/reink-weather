import type {
  LocationRef,
  NormalizedForecastSlot,
  ProviderConfig,
  SynthesizedForecastSegment,
  SynthesizedForecastSourceDetail,
  WeatherCondition,
} from '@weather/shared';
import type { ProviderFetchOutcome } from '../provider.js';
import { formatTaipeiIsoTimestamp } from '../providers/cwa/cwa-provider.js';
import { getWeatherConditionLabel } from './advisories.js';
import {
  DEFAULT_CONFIDENCE_THRESHOLDS,
  DEFAULT_PRIMARY_PROVIDER_ID,
  SynthesisError,
  type ConfidenceLevel,
  type ConfidenceThresholds,
  type TimeWindow,
} from './types.js';

/** 天氣現象嚴重度權重（高風險降水與雷雨優先） */
export const WEATHER_CONDITION_SEVERITY: Readonly<Record<WeatherCondition, number>> = Object.freeze({
  thunderstorm: 6,
  heavy_rain: 5,
  rain: 4,
  fog: 3,
  cloudy: 2,
  partly_cloudy: 1,
  clear: 0,
  unknown: -1,
});

const WET_CONDITIONS = new Set<WeatherCondition>(['rain', 'heavy_rain', 'thunderstorm']);
const SEVERE_WET_CONDITIONS = new Set<WeatherCondition>(['heavy_rain', 'thunderstorm']);
const CLEAR_LIKE_CONDITIONS = new Set<WeatherCondition>(['clear', 'partly_cloudy']);

export interface WeightedSlot {
  slot: NormalizedForecastSlot;
  weight: number;
}

interface ParsedSlotEntry {
  slot: NormalizedForecastSlot;
  providerId: string;
  weight: number;
  startMs: number;
  endMs: number;
  originalDurationMs: number;
  fetchedAtMs: number;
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

function weightedAverage(values: readonly number[], weights: readonly number[]): number {
  let weightedSum = 0;
  let totalWeight = 0;
  for (let i = 0; i < values.length; i += 1) {
    const val = values[i]!;
    const w = weights[i]!;
    weightedSum += val * w;
    totalWeight += w;
  }
  return totalWeight > 0 ? weightedSum / totalWeight : 0;
}

function parseTimestampMs(raw: string, label: string): number {
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    throw new SynthesisError('INVALID_TIME_RANGE', `Invalid ${label} timestamp: "${raw}"`);
  }
  return ms;
}

/** 正規化主錨點 Provider ID（undefined 預設 'cwa'；null / '' / 'none' 停用錨點退回純加權融合） */
export function normalizePrimaryProviderId(raw: string | null | undefined): string | null {
  if (raw === undefined) {
    return DEFAULT_PRIMARY_PROVIDER_ID;
  }
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'none') {
    return null;
  }
  return trimmed;
}

/**
 * 計算單一來源時段用於分歧判定與背書校驗的「有效降雨機率」（ADR-010）：
 * - 若來源模型無原生 PoP（`probabilityAvailable === false`），回傳 `undefined`（不參與 PoP 比較）。
 * - 若來源提供降水量 `amountMm` 且小於門檻（預設 `0.3 mm`），視為無有效降雨信號（回傳 `0`），
 *   避免 Open-Meteo 粗網格系集 `PoP=96%, mm=0` 造成假分歧與假備傘。
 */
export function getEffectiveRainProbability(
  precipitation: {
    probability: number;
    amountMm?: number;
    probabilityAvailable?: boolean;
  },
  effectiveRainMinMm: number = DEFAULT_CONFIDENCE_THRESHOLDS.effectiveRainMinMm,
): number | undefined {
  if (precipitation.probabilityAvailable === false) {
    return undefined;
  }
  if (precipitation.amountMm !== undefined && precipitation.amountMm < effectiveRainMinMm) {
    return 0;
  }
  return clamp(Math.round(precipitation.probability), 0, 100);
}

/**
 * 計算同一個時段內各來源用於「分歧／背書比較」的可比對降雨機率（ADR-010）：
 * - 無原生 PoP（`probabilityAvailable === false`）的來源略過不參與 PoP 分歧比較。
 * - 若來源提供降水量 `amountMm` 且小於門檻（預設 `0.3 mm`），視為未獲雨量驗證之 PoP：
 *   其數值不應高於已驗證來源去製造假分歧（例如 CWA 10% vs Open-Meteo 96% / 0mm → 壓齊 10%），
 *   但亦不強制歸零，避免與原本就看雨的來源反過來產生假衝突（例如 CWA 70% vs Open-Meteo 67% / 0.2mm → 保留 67% 共識）。
 */
export function computeComparableRainProbabilities(
  entries: readonly WeightedSlot[],
  effectiveRainMinMm: number = DEFAULT_CONFIDENCE_THRESHOLDS.effectiveRainMinMm,
): number[] {
  const nativeEntries = entries.filter(
    (entry) => entry.slot.precipitation.probabilityAvailable !== false,
  );
  if (nativeEntries.length === 0) {
    return [];
  }

  const verifiedPops: number[] = [];
  for (const entry of nativeEntries) {
    const { probability, amountMm } = entry.slot.precipitation;
    if (amountMm === undefined || amountMm >= effectiveRainMinMm) {
      verifiedPops.push(clamp(Math.round(probability), 0, 100));
    }
  }

  const unverifiedCeiling = verifiedPops.length > 0 ? Math.max(...verifiedPops) : 0;

  return nativeEntries.map((entry) => {
    const rawPop = clamp(Math.round(entry.slot.precipitation.probability), 0, 100);
    const { amountMm } = entry.slot.precipitation;
    if (amountMm !== undefined && amountMm < effectiveRainMinMm) {
      return Math.min(rawPop, unverifiedCeiling);
    }
    return rawPop;
  });
}

/** 依加權與高風險降水優先原則，選出無主錨點回退時的代表天氣現象與文字描述 */
export function selectRepresentativeCondition(
  entries: readonly WeightedSlot[],
  _fusedProbability: number,
): { condition: WeatherCondition; weatherText: string } {
  if (entries.length === 0) {
    return {
      condition: 'unknown',
      weatherText: getWeatherConditionLabel('unknown'),
    };
  }

  if (entries.length === 1) {
    const only = entries[0]!.slot;
    const text = only.weatherText.trim() || getWeatherConditionLabel(only.weatherCode);
    return { condition: only.weatherCode, weatherText: text };
  }

  const knownEntries = entries.filter((entry) => entry.slot.weatherCode !== 'unknown');
  if (knownEntries.length === 0) {
    const first = entries[0]!.slot;
    return {
      condition: 'unknown',
      weatherText: first.weatherText.trim() || getWeatherConditionLabel('unknown'),
    };
  }

  let selectedCondition: WeatherCondition;
  if (knownEntries.some((entry) => entry.slot.weatherCode === 'thunderstorm')) {
    selectedCondition = 'thunderstorm';
  } else if (knownEntries.some((entry) => entry.slot.weatherCode === 'heavy_rain')) {
    selectedCondition = 'heavy_rain';
  } else {
    const weightByCondition = new Map<WeatherCondition, number>();
    for (const entry of knownEntries) {
      const current = weightByCondition.get(entry.slot.weatherCode) ?? 0;
      weightByCondition.set(entry.slot.weatherCode, current + entry.weight);
    }

    let bestCondition: WeatherCondition = knownEntries[0]!.slot.weatherCode;
    let bestWeight = -1;
    for (const [condition, weight] of weightByCondition.entries()) {
      if (
        weight > bestWeight ||
        (weight === bestWeight &&
          WEATHER_CONDITION_SEVERITY[condition] > WEATHER_CONDITION_SEVERITY[bestCondition])
      ) {
        bestCondition = condition;
        bestWeight = weight;
      }
    }
    selectedCondition = bestCondition;
  }

  // 挑選與代表現象相符且權重最高來源的原始天氣文字
  let bestTextEntry: WeightedSlot | undefined;
  for (const entry of knownEntries) {
    if (entry.slot.weatherCode !== selectedCondition) {
      continue;
    }
    if (!bestTextEntry || entry.weight > bestTextEntry.weight) {
      bestTextEntry = entry;
    }
  }

  const weatherText =
    bestTextEntry?.slot.weatherText.trim() || getWeatherConditionLabel(selectedCondition);

  return {
    condition: selectedCondition,
    weatherText,
  };
}

/** 計算單一融合時段的背書／分歧信心度（ADR-010） */
export function evaluateSegmentConfidence(
  entries: readonly WeightedSlot[],
  tempDivergenceC: number,
  _rawProbDivergence: number,
  thresholdOverrides: Partial<ConfidenceThresholds> = {},
): ConfidenceLevel {
  // 單一來源無法交叉背書，維持 medium 信心度
  if (entries.length <= 1) {
    return 'medium';
  }

  const thresholds: ConfidenceThresholds = {
    ...DEFAULT_CONFIDENCE_THRESHOLDS,
    ...thresholdOverrides,
  };

  const effectivePops = computeComparableRainProbabilities(entries, thresholds.effectiveRainMinMm);

  let effectivePopSpread = 0;
  let maxEffectivePop = 0;
  let isSameSidePopConsensus = true;
  let hasCrossDecisionLineConflict = false;

  if (effectivePops.length >= 2) {
    const minEff = Math.min(...effectivePops);
    const maxEff = Math.max(...effectivePops);
    effectivePopSpread = maxEff - minEff;
    maxEffectivePop = maxEff;

    const allDrySide = effectivePops.every((pop) => pop < thresholds.conflictDryMaxPop);
    const allWetSide = effectivePops.every((pop) => pop >= thresholds.sameSideWetMinPop);
    isSameSidePopConsensus = allDrySide || allWetSide;

    hasCrossDecisionLineConflict =
      minEff < thresholds.conflictDryMaxPop && maxEff >= thresholds.conflictWetMinPop;
  }

  const conditions = entries.map((entry) => entry.slot.weatherCode);
  const hasClearLike = conditions.some((c) => CLEAR_LIKE_CONDITIONS.has(c));
  const hasSevereWet = conditions.some((c) => SEVERE_WET_CONDITIONS.has(c));
  const hasSevereConditionConflict = hasClearLike && hasSevereWet;

  if (
    tempDivergenceC >= thresholds.lowTempSpreadC ||
    (!isSameSidePopConsensus && effectivePopSpread >= thresholds.lowProbabilitySpread) ||
    hasCrossDecisionLineConflict ||
    hasSevereConditionConflict
  ) {
    return 'low';
  }

  if (
    tempDivergenceC >= thresholds.mediumTempSpreadC ||
    (!isSameSidePopConsensus &&
      effectivePopSpread >= thresholds.mediumProbabilitySpread &&
      maxEffectivePop >= thresholds.mediumProbabilityMinWetPop)
  ) {
    return 'medium';
  }

  return 'high';
}

export interface FuseIntervalOptions {
  location: LocationRef;
  sourceType: 'schedule' | 'default';
  matchedEventTitle?: string;
  startTime: string;
  endTime: string;
  /** 主錨點 Provider ID（預設 'cwa'；設為 null / '' / 'none' 退回純加權融合） */
  primaryProviderId?: string | null;
  confidenceThresholds?: Partial<ConfidenceThresholds>;
}

/**
 * 將同一個時間區段內的多個（或單一）NormalizedForecastSlot 融合為標準 SynthesizedForecastSegment：
 * - 若主錨點 Provider 在該時段有資料，主顯示數值與天氣現象以主錨點為準（不被背書來源平均稀釋）。
 * - 否則自動回退至加權融合。
 * - 同步輸出各來源原始明細 `sourceDetails` 與 ADR-010 背書／分歧信心度。
 */
export function fuseWeightedSlots(
  rawEntries: readonly WeightedSlot[],
  options: FuseIntervalOptions,
): SynthesizedForecastSegment {
  if (rawEntries.length === 0) {
    throw new SynthesisError('NO_FORECAST_DATA', 'Cannot fuse an empty slot list');
  }

  const positiveEntries = rawEntries.filter((entry) => entry.weight > 0);
  const effectiveEntries: WeightedSlot[] =
    positiveEntries.length > 0
      ? positiveEntries
      : rawEntries.map((entry) => ({ slot: entry.slot, weight: 1 }));

  const thresholds: ConfidenceThresholds = {
    ...DEFAULT_CONFIDENCE_THRESHOLDS,
    ...options.confidenceThresholds,
  };

  const anchorProviderId = normalizePrimaryProviderId(options.primaryProviderId);
  const anchorEntry = anchorProviderId
    ? effectiveEntries.find((entry) => entry.slot.provider === anchorProviderId)
    : undefined;

  const sources = effectiveEntries.map((entry) => entry.slot.provider);
  const weights = effectiveEntries.map((entry) => entry.weight);
  const minCs = effectiveEntries.map((entry) => entry.slot.temperature.minC);
  const maxCs = effectiveEntries.map((entry) => entry.slot.temperature.maxC);

  let minC: number;
  let maxC: number;
  let apparentC: number | undefined;
  let probability: number;
  let condition: WeatherCondition;
  let weatherText: string;

  if (anchorEntry) {
    minC = roundToOneDecimal(anchorEntry.slot.temperature.minC);
    maxC = roundToOneDecimal(anchorEntry.slot.temperature.maxC);
    apparentC =
      anchorEntry.slot.temperature.apparentC !== undefined
        ? roundToOneDecimal(anchorEntry.slot.temperature.apparentC)
        : undefined;
    probability = clamp(Math.round(anchorEntry.slot.precipitation.probability), 0, 100);
    condition = anchorEntry.slot.weatherCode;
    weatherText =
      anchorEntry.slot.weatherText.trim() || getWeatherConditionLabel(anchorEntry.slot.weatherCode);
  } else {
    minC = roundToOneDecimal(weightedAverage(minCs, weights));
    maxC = roundToOneDecimal(weightedAverage(maxCs, weights));

    const nativePopEntries = effectiveEntries.filter(
      (entry) => entry.slot.precipitation.probabilityAvailable !== false,
    );
    const popEntries = nativePopEntries.length > 0 ? nativePopEntries : effectiveEntries;
    probability = clamp(
      Math.round(
        weightedAverage(
          popEntries.map((entry) => entry.slot.precipitation.probability),
          popEntries.map((entry) => entry.weight),
        ),
      ),
      0,
      100,
    );

    const apparentEntries = effectiveEntries.filter(
      (entry) => entry.slot.temperature.apparentC !== undefined,
    );
    apparentC =
      apparentEntries.length > 0
        ? roundToOneDecimal(
            weightedAverage(
              apparentEntries.map((entry) => entry.slot.temperature.apparentC!),
              apparentEntries.map((entry) => entry.weight),
            ),
          )
        : undefined;

    const selected = selectRepresentativeCondition(effectiveEntries, probability);
    condition = selected.condition;
    weatherText = selected.weatherText;
  }

  const minOfMins = Math.min(...minCs);
  const maxOfMins = Math.max(...minCs);
  const minOfMaxs = Math.min(...maxCs);
  const maxOfMaxs = Math.max(...maxCs);
  const tempDivergenceC = roundToOneDecimal(
    Math.max(maxOfMins - minOfMins, maxOfMaxs - minOfMaxs),
  );

  const effectivePops = computeComparableRainProbabilities(
    effectiveEntries,
    thresholds.effectiveRainMinMm,
  );

  const minEffProb = effectivePops.length > 0 ? Math.min(...effectivePops) : probability;
  const maxEffProb = effectivePops.length > 0 ? Math.max(...effectivePops) : probability;
  const effectiveProbDivergence = Math.round(maxEffProb - minEffProb);

  const isMultiSource = effectiveEntries.length > 1;
  const spreadMinMaxC: [number, number] | undefined =
    isMultiSource && tempDivergenceC > 0
      ? [roundToOneDecimal(minOfMins), roundToOneDecimal(maxOfMaxs)]
      : undefined;

  const probabilitySpread: [number, number] | undefined =
    effectivePops.length >= 2 && effectiveProbDivergence > 0
      ? [clamp(Math.round(minEffProb), 0, 100), clamp(Math.round(maxEffProb), 0, 100)]
      : undefined;

  const confidence = evaluateSegmentConfidence(
    effectiveEntries,
    tempDivergenceC,
    effectiveProbDivergence,
    thresholds,
  );

  const sourceDetails: SynthesizedForecastSourceDetail[] = effectiveEntries.map((entry) => ({
    provider: entry.slot.provider,
    temperature: {
      minC: roundToOneDecimal(entry.slot.temperature.minC),
      maxC: roundToOneDecimal(entry.slot.temperature.maxC),
      ...(entry.slot.temperature.apparentC !== undefined
        ? { apparentC: roundToOneDecimal(entry.slot.temperature.apparentC) }
        : {}),
    },
    precipitation: {
      probability: clamp(Math.round(entry.slot.precipitation.probability), 0, 100),
      ...(entry.slot.precipitation.amountMm !== undefined
        ? { amountMm: roundToTwoDecimals(entry.slot.precipitation.amountMm) }
        : {}),
      ...(entry.slot.precipitation.probabilityAvailable === false
        ? { probabilityAvailable: false }
        : {}),
    },
    condition: entry.slot.weatherCode,
    weatherText:
      entry.slot.weatherText.trim() || getWeatherConditionLabel(entry.slot.weatherCode),
  }));

  return {
    location: options.location,
    sourceType: options.sourceType,
    ...(options.matchedEventTitle !== undefined
      ? { matchedEventTitle: options.matchedEventTitle }
      : {}),
    startTime: options.startTime,
    endTime: options.endTime,
    sources,
    sourceDetails,
    temperature: {
      minC,
      maxC,
      ...(apparentC !== undefined ? { apparentC } : {}),
      ...(spreadMinMaxC !== undefined ? { spreadMinMaxC } : {}),
    },
    precipitation: {
      probability,
      ...(probabilitySpread !== undefined ? { probabilitySpread } : {}),
    },
    condition,
    weatherText,
    confidence,
  };
}

export interface AlignAndFuseOptions {
  location: LocationRef;
  outcomes: readonly ProviderFetchOutcome[];
  sourceType: 'schedule' | 'default';
  matchedEventTitle?: string;
  window?: TimeWindow;
  providerConfigs?: readonly ProviderConfig[];
  /** 主錨點 Provider ID（預設 'cwa'；設為 null / '' / 'none' 退回純加權融合） */
  primaryProviderId?: string | null;
  confidenceThresholds?: Partial<ConfidenceThresholds>;
}

/**
 * 將多個 ProviderFetchOutcome 的時段依基本時間區間對齊並融合為不重疊的 SynthesizedForecastSegment[]。
 * - 單一來源或相同切分時段時完整保留原始時間邊界。
 * - 多來源切分粒度不同時（例如 12h vs 3h）自動切分為共同不重疊區段進行背書融合。
 */
export function alignAndFuseOutcomes(options: AlignAndFuseOptions): SynthesizedForecastSegment[] {
  const configMap = new Map<string, ProviderConfig>();
  if (options.providerConfigs) {
    for (const config of options.providerConfigs) {
      configMap.set(config.providerId, config);
    }
  }

  let windowStartMs: number | undefined;
  let windowEndMs: number | undefined;
  const timestampLabels = new Map<number, string>();

  if (options.window) {
    windowStartMs = parseTimestampMs(options.window.startTime, 'window.startTime');
    windowEndMs = parseTimestampMs(options.window.endTime, 'window.endTime');
    if (windowStartMs >= windowEndMs) {
      throw new SynthesisError(
        'INVALID_TIME_RANGE',
        `Window startTime "${options.window.startTime}" must be earlier than endTime "${options.window.endTime}"`,
      );
    }
    timestampLabels.set(windowStartMs, options.window.startTime);
    timestampLabels.set(windowEndMs, options.window.endTime);
  }

  const parsedEntries: ParsedSlotEntry[] = [];

  for (const outcome of options.outcomes) {
    if (!outcome.ok) {
      continue;
    }

    const config = configMap.get(outcome.providerId);
    if (config && !config.enabled) {
      continue;
    }
    const weight = config?.weight ?? 1.0;

    for (const slot of outcome.slots) {
      const rawStartMs = parseTimestampMs(slot.startTime, 'slot.startTime');
      const rawEndMs = parseTimestampMs(slot.endTime, 'slot.endTime');
      if (rawStartMs >= rawEndMs) {
        throw new SynthesisError(
          'INVALID_TIME_RANGE',
          `Slot startTime "${slot.startTime}" must be earlier than endTime "${slot.endTime}"`,
        );
      }

      const clippedStartMs =
        windowStartMs !== undefined ? Math.max(rawStartMs, windowStartMs) : rawStartMs;
      const clippedEndMs = windowEndMs !== undefined ? Math.min(rawEndMs, windowEndMs) : rawEndMs;

      if (clippedStartMs >= clippedEndMs) {
        continue;
      }

      if (!timestampLabels.has(rawStartMs)) {
        timestampLabels.set(rawStartMs, slot.startTime);
      }
      if (!timestampLabels.has(rawEndMs)) {
        timestampLabels.set(rawEndMs, slot.endTime);
      }

      const parsedFetchedAt = Date.parse(slot.fetchedAt);
      parsedEntries.push({
        slot,
        providerId: slot.provider || outcome.providerId,
        weight,
        startMs: clippedStartMs,
        endMs: clippedEndMs,
        originalDurationMs: rawEndMs - rawStartMs,
        fetchedAtMs: Number.isNaN(parsedFetchedAt) ? 0 : parsedFetchedAt,
      });
    }
  }

  if (parsedEntries.length === 0) {
    return [];
  }

  // 收集所有唯一時間邊界並排序，產生不重疊的基本時間區間
  const boundarySet = new Set<number>();
  for (const entry of parsedEntries) {
    boundarySet.add(entry.startMs);
    boundarySet.add(entry.endMs);
  }
  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);

  const segments: SynthesizedForecastSegment[] = [];

  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const intervalStartMs = boundaries[i]!;
    const intervalEndMs = boundaries[i + 1]!;
    if (intervalStartMs >= intervalEndMs) {
      continue;
    }

    // 同一來源若有多筆涵蓋此時段，優先保留粒度最細（時長最短）且最新抓取的資料
    const byProvider = new Map<string, ParsedSlotEntry>();
    for (const entry of parsedEntries) {
      if (entry.startMs <= intervalStartMs && entry.endMs >= intervalEndMs) {
        const existing = byProvider.get(entry.providerId);
        if (
          !existing ||
          entry.originalDurationMs < existing.originalDurationMs ||
          (entry.originalDurationMs === existing.originalDurationMs &&
            entry.fetchedAtMs > existing.fetchedAtMs)
        ) {
          byProvider.set(entry.providerId, entry);
        }
      }
    }

    if (byProvider.size === 0) {
      continue;
    }

    const weightedSlots: WeightedSlot[] = Array.from(byProvider.values()).map((entry) => ({
      slot: entry.slot,
      weight: entry.weight,
    }));

    const startTime =
      timestampLabels.get(intervalStartMs) ?? formatTaipeiIsoTimestamp(new Date(intervalStartMs));
    const endTime =
      timestampLabels.get(intervalEndMs) ?? formatTaipeiIsoTimestamp(new Date(intervalEndMs));

    segments.push(
      fuseWeightedSlots(weightedSlots, {
        location: options.location,
        sourceType: options.sourceType,
        matchedEventTitle: options.matchedEventTitle,
        startTime,
        endTime,
        primaryProviderId: options.primaryProviderId,
        confidenceThresholds: options.confidenceThresholds,
      }),
    );
  }

  return segments;
}

/**
 * 從所有融合後的時段中決定整體摘要的 primaryCondition：
 * - 若任一時段有降水風險（雷雨／大雨／降雨），優先回報最高嚴重度的降水狀態。
 * - 若無降水，依各天氣狀態涵蓋的總時長加權選出主導狀態（平手時取較高嚴重度）。
 */
export function selectPrimaryCondition(
  segments: readonly SynthesizedForecastSegment[],
): WeatherCondition {
  if (segments.length === 0) {
    return 'unknown';
  }

  let highestWet: WeatherCondition | undefined;
  for (const segment of segments) {
    if (WET_CONDITIONS.has(segment.condition)) {
      if (
        !highestWet ||
        WEATHER_CONDITION_SEVERITY[segment.condition] > WEATHER_CONDITION_SEVERITY[highestWet]
      ) {
        highestWet = segment.condition;
      }
    }
  }
  if (highestWet) {
    return highestWet;
  }

  const durationByCondition = new Map<WeatherCondition, number>();
  for (const segment of segments) {
    if (segment.condition === 'unknown') {
      continue;
    }
    const startMs = Date.parse(segment.startTime);
    const endMs = Date.parse(segment.endTime);
    const durationMs =
      !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs ? endMs - startMs : 1;
    durationByCondition.set(
      segment.condition,
      (durationByCondition.get(segment.condition) ?? 0) + durationMs,
    );
  }

  if (durationByCondition.size === 0) {
    return 'unknown';
  }

  let bestCondition: WeatherCondition = 'unknown';
  let bestDuration = -1;
  for (const [condition, duration] of durationByCondition.entries()) {
    if (
      duration > bestDuration ||
      (duration === bestDuration &&
        WEATHER_CONDITION_SEVERITY[condition] > WEATHER_CONDITION_SEVERITY[bestCondition])
    ) {
      bestCondition = condition;
      bestDuration = duration;
    }
  }

  return bestCondition;
}
