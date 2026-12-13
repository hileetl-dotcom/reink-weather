import {
  SynthesizedForecastResponseSchema,
  type ConfidenceLevel,
  type ProviderConfig,
  type SynthesizedForecastResponse,
  type SynthesizedForecastSegment,
} from '@weather/shared';
import { formatTaipeiIsoTimestamp } from '../providers/cwa/cwa-provider.js';
import {
  buildForecastHeadline,
  evaluateLifestyleAdvisories,
  formatProviderShortName,
} from './advisories.js';
import {
  alignAndFuseOutcomes,
  getEffectiveRainProbability,
  normalizePrimaryProviderId,
  selectPrimaryCondition,
} from './fusion.js';
import { selectSummarySegments } from './summary-focus.js';
import {
  DEFAULT_ADVISORY_THRESHOLDS,
  DEFAULT_CONFIDENCE_THRESHOLDS,
  SynthesisError,
  type AdvisoryThresholds,
  type ConfidenceThresholds,
  type CorroboratorRainDivergence,
  type SynthesisEngineOptions,
  type SynthesizeSingleInput,
  type SynthesizeTargetsInput,
} from './types.js';

const CONFIDENCE_RANK: Readonly<Record<ConfidenceLevel, number>> = Object.freeze({
  low: 0,
  medium: 1,
  high: 2,
});

function resolveMode(
  segments: readonly SynthesizedForecastSegment[],
): 'schedule' | 'default' | 'mixed' {
  let hasSchedule = false;
  let hasDefault = false;
  for (const segment of segments) {
    if (segment.sourceType === 'schedule') {
      hasSchedule = true;
    } else {
      hasDefault = true;
    }
  }
  if (hasSchedule && hasDefault) {
    return 'mixed';
  }
  return hasSchedule ? 'schedule' : 'default';
}

function buildLocationLabel(segments: readonly SynthesizedForecastSegment[]): string {
  const uniqueNames: string[] = [];
  for (const segment of segments) {
    if (!uniqueNames.includes(segment.location.name)) {
      uniqueNames.push(segment.location.name);
    }
  }
  return uniqueNames.join(' → ');
}

function computeDateRange(segments: readonly SynthesizedForecastSegment[]): {
  start: string;
  end: string;
} {
  let earliest = segments[0]!;
  let latest = segments[0]!;

  for (const segment of segments) {
    if (Date.parse(segment.startTime) < Date.parse(earliest.startTime)) {
      earliest = segment;
    }
    if (Date.parse(segment.endTime) > Date.parse(latest.endTime)) {
      latest = segment;
    }
  }

  return {
    start: earliest.startTime,
    end: latest.endTime,
  };
}

function computeSummaryConfidence(
  segments: readonly SynthesizedForecastSegment[],
): ConfidenceLevel {
  let worst: ConfidenceLevel = 'high';
  for (const segment of segments) {
    if (CONFIDENCE_RANK[segment.confidence] < CONFIDENCE_RANK[worst]) {
      worst = segment.confidence;
    }
  }
  return worst;
}

/**
 * 檢查當主錨點未達帶傘門檻時，是否有背書來源滿足有效看雨門檻（ADR-010 非對稱保守備傘）。
 */
function detectCorroboratorRainDivergence(
  segments: readonly SynthesizedForecastSegment[],
  primaryProviderId: string | null,
  corroboratorPopThreshold: number,
  effectiveRainMinMm: number,
): CorroboratorRainDivergence | undefined {
  let bestSegment: SynthesizedForecastSegment | undefined;
  let bestCorroboratorPop = -1;

  for (const segment of segments) {
    const details = segment.sourceDetails;
    if (!details || details.length < 2) {
      continue;
    }

    for (const detail of details) {
      if (primaryProviderId && detail.provider === primaryProviderId) {
        continue;
      }
      const effectivePop = getEffectiveRainProbability(detail.precipitation, effectiveRainMinMm);
      if (effectivePop !== undefined && effectivePop >= corroboratorPopThreshold) {
        if (effectivePop > bestCorroboratorPop) {
          bestCorroboratorPop = effectivePop;
          bestSegment = segment;
        }
      }
    }
  }

  if (!bestSegment || !bestSegment.sourceDetails || bestCorroboratorPop < 0) {
    return undefined;
  }

  const orderedDetails = [...bestSegment.sourceDetails]
    .filter((detail) => detail.precipitation.probabilityAvailable !== false)
    .sort((a, b) => {
      if (primaryProviderId) {
        if (a.provider === primaryProviderId && b.provider !== primaryProviderId) return -1;
        if (b.provider === primaryProviderId && a.provider !== primaryProviderId) return 1;
      }
      return 0;
    });

  const comparisonText = orderedDetails
    .map(
      (detail) =>
        `${formatProviderShortName(detail.provider)} ${Math.round(detail.precipitation.probability)}%`,
    )
    .join(' / ');

  return {
    comparisonText,
    maxCorroboratorProbability: bestCorroboratorPop,
  };
}

/**
 * 綜合評估引擎（純函式核心，支援 ADR-010 A+B 背書融合策略）：
 * - (A) 主錨點策略：台灣有主錨點（預設 cwa）時保留主顯示數值不被稀釋；無錨點或海外自動回退加權融合
 * - (B) 背書／分歧判定：有效降雨量（mm）校驗、同側共識免降級、跨決策線分歧與非對稱保守備傘建議
 * - 輸出 API-first 精簡 summary（含整體信心度與分歧標記）+ 分時 segments（含各來源 sourceDetails）
 */
export class SynthesisEngine {
  private readonly primaryProviderId: string | null;
  private readonly defaultProviderConfigs: readonly ProviderConfig[] | undefined;
  private readonly advisoryThresholds: Partial<AdvisoryThresholds> | undefined;
  private readonly confidenceThresholds: Partial<ConfidenceThresholds> | undefined;
  private readonly now: () => Date;

  constructor(options: SynthesisEngineOptions = {}) {
    this.primaryProviderId = normalizePrimaryProviderId(options.primaryProviderId);
    this.defaultProviderConfigs = options.providerConfigs;
    this.advisoryThresholds = options.advisoryThresholds;
    this.confidenceThresholds = options.confidenceThresholds;
    this.now = options.now ?? (() => new Date());
  }

  /** 對單一地點的多來源（或單來源）抓取結果進行綜合評估 */
  synthesize(input: SynthesizeSingleInput): SynthesizedForecastResponse {
    return this.synthesizeTargets({
      targets: [
        {
          location: input.location,
          outcomes: input.outcomes,
          sourceType: input.sourceType,
          matchedEventTitle: input.matchedEventTitle,
          window: input.window,
        },
      ],
      providerConfigs: input.providerConfigs,
      generatedAt: input.generatedAt,
      summaryFocus: input.summaryFocus,
    });
  }

  /** 對多個地點／行程區段進行綜合評估並彙整單一 API-first 回應 */
  synthesizeTargets(input: SynthesizeTargetsInput): SynthesizedForecastResponse {
    const effectiveConfigs = input.providerConfigs ?? this.defaultProviderConfigs;
    const allSegments: SynthesizedForecastSegment[] = [];
    const failedProviders: Array<{ providerId: string; error: string }> = [];

    for (const target of input.targets) {
      for (const outcome of target.outcomes) {
        if (!outcome.ok) {
          failedProviders.push({
            providerId: outcome.providerId,
            error: outcome.error,
          });
        }
      }

      const targetSegments = alignAndFuseOutcomes({
        location: target.location,
        outcomes: target.outcomes,
        sourceType: target.sourceType ?? 'default',
        matchedEventTitle: target.matchedEventTitle,
        window: target.window,
        providerConfigs: effectiveConfigs,
        primaryProviderId: this.primaryProviderId,
        confidenceThresholds: this.confidenceThresholds,
      });

      allSegments.push(...targetSegments);
    }

    if (allSegments.length === 0) {
      const failureNote =
        failedProviders.length > 0
          ? ` (failed providers: ${failedProviders.map((f) => `${f.providerId}: ${f.error}`).join('; ')})`
          : '';
      throw new SynthesisError(
        'NO_FORECAST_DATA',
        `No valid forecast slots available for synthesis${failureNote}`,
        { failedProviders },
      );
    }

    allSegments.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));

    const dateRange = computeDateRange(allSegments);
    const resolvedBy = resolveMode(allSegments);

    const parsedGeneratedAtMs = input.generatedAt ? Date.parse(input.generatedAt) : Number.NaN;
    const fallbackNow = !Number.isNaN(parsedGeneratedAtMs)
      ? new Date(parsedGeneratedAtMs)
      : this.now();

    const selectedSummary = input.summaryFocus
      ? selectSummarySegments(allSegments, input.summaryFocus, fallbackNow)
      : undefined;
    const summarySegments = selectedSummary ? selectedSummary.segments : allSegments;

    const locationLabel = buildLocationLabel(summarySegments);

    const tempMinC = Math.min(...summarySegments.map((segment) => segment.temperature.minC));
    const tempMaxC = Math.max(...summarySegments.map((segment) => segment.temperature.maxC));
    const apparentTemps = summarySegments
      .map((segment) => segment.temperature.apparentC)
      .filter((value): value is number => value !== undefined);
    const apparentTempMinC =
      apparentTemps.length > 0 ? Math.min(...apparentTemps) : undefined;
    const apparentTempMaxC =
      apparentTemps.length > 0 ? Math.max(...apparentTemps) : undefined;
    const maxRainProbability = Math.max(
      ...summarySegments.map((segment) => segment.precipitation.probability),
    );
    const primaryCondition = selectPrimaryCondition(summarySegments);
    const allConditions = summarySegments.map((segment) => segment.condition);

    const mergedAdvisoryThresholds: AdvisoryThresholds = {
      ...DEFAULT_ADVISORY_THRESHOLDS,
      ...(this.confidenceThresholds?.effectiveRainMinMm !== undefined
        ? { effectiveRainMinMm: this.confidenceThresholds.effectiveRainMinMm }
        : {}),
      ...this.advisoryThresholds,
    };

    const effectiveRainMinMm =
      this.advisoryThresholds?.effectiveRainMinMm ??
      this.confidenceThresholds?.effectiveRainMinMm ??
      DEFAULT_CONFIDENCE_THRESHOLDS.effectiveRainMinMm;

    const primaryNeedsUmbrella =
      maxRainProbability >= mergedAdvisoryThresholds.umbrellaProbabilityThreshold ||
      primaryCondition === 'heavy_rain' ||
      primaryCondition === 'thunderstorm' ||
      allConditions.includes('heavy_rain') ||
      allConditions.includes('thunderstorm');

    const corroboratorDivergence = !primaryNeedsUmbrella
      ? detectCorroboratorRainDivergence(
          summarySegments,
          this.primaryProviderId,
          mergedAdvisoryThresholds.corroboratorUmbrellaProbabilityThreshold,
          effectiveRainMinMm,
        )
      : undefined;

    const { umbrellaRecommended, advisories } = evaluateLifestyleAdvisories(
      {
        tempMinC,
        tempMaxC,
        maxRainProbability,
        primaryCondition,
        conditions: allConditions,
        ...(corroboratorDivergence !== undefined ? { corroboratorDivergence } : {}),
      },
      mergedAdvisoryThresholds,
    );

    const headline = buildForecastHeadline({
      locationLabel,
      tempMinC,
      tempMaxC,
      maxRainProbability,
      primaryCondition,
      umbrellaRecommended,
      ...(corroboratorDivergence !== undefined ? { corroboratorUmbrellaTriggered: true } : {}),
    });

    const summaryConfidence = computeSummaryConfidence(summarySegments);
    const hasDivergence =
      summarySegments.some((segment) => segment.confidence === 'low') ||
      corroboratorDivergence !== undefined;

    const generatedAt = input.generatedAt ?? formatTaipeiIsoTimestamp(this.now());

    return SynthesizedForecastResponseSchema.parse({
      generatedAt,
      dateRange,
      resolvedBy,
      summary: {
        headline,
        locationLabel,
        tempMinC,
        tempMaxC,
        ...(apparentTempMinC !== undefined ? { apparentTempMinC } : {}),
        ...(apparentTempMaxC !== undefined ? { apparentTempMaxC } : {}),
        maxRainProbability,
        primaryCondition,
        umbrellaRecommended,
        advisories,
        confidence: summaryConfidence,
        hasDivergence,
        ...(selectedSummary ? { focus: selectedSummary.focus } : {}),
      },
      segments: allSegments,
    });
  }
}

/** 便利純函式入口：無須先實例化即可對單地點執行綜合評估 */
export function synthesizeForecast(
  input: SynthesizeSingleInput,
  options: SynthesisEngineOptions = {},
): SynthesizedForecastResponse {
  return new SynthesisEngine(options).synthesize(input);
}
