import type {
  ConfidenceLevel,
  LocationRef,
  ProviderConfig,
  WeatherCondition,
} from '@weather/shared';
import type { ProviderFetchOutcome } from '../provider.js';
import type { SummaryFocusOptions } from './summary-focus.js';

export type { ConfidenceLevel };

/** 預設主錨點 Provider ID（ADR-010：台灣地點以 CWA 為主顯示錨點，避免平均稀釋） */
export const DEFAULT_PRIMARY_PROVIDER_ID = 'cwa';

export type SynthesisErrorCode = 'NO_FORECAST_DATA' | 'INVALID_TIME_RANGE';

export class SynthesisError extends Error {
  readonly code: SynthesisErrorCode;
  readonly failedProviders: Array<{ providerId: string; error: string }>;

  constructor(
    code: SynthesisErrorCode,
    message: string,
    options?: {
      failedProviders?: Array<{ providerId: string; error: string }>;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'SynthesisError';
    this.code = code;
    this.failedProviders = options?.failedProviders ?? [];
  }
}

/** 生活建議門檻設定（純數值門檻，便於閱讀、調整與單元測試） */
export interface AdvisoryThresholds {
  /** 建議攜帶雨具的降雨機率門檻（%），預設 40 */
  umbrellaProbabilityThreshold: number;
  /** 高降雨風險提示門檻（%），預設 70 */
  highRainProbabilityThreshold: number;
  /** 背書來源觸發非對稱保守備傘之降雨機率門檻（%），預設 50 */
  corroboratorUmbrellaProbabilityThreshold: number;
  /** 有效降雨量最低門檻（mm，低於此值不觸發非對稱備傘），預設 0.3 */
  effectiveRainMinMm: number;
  /** 日夜溫差提醒門檻（°C），預設 8 */
  largeTempSwingThresholdC: number;
  /** 偏冷保暖提示門檻（minC <= 此值，°C），預設 15 */
  coldThresholdC: number;
  /** 稍有涼意薄外套提示門檻（minC <= 此值，°C），預設 20 */
  coolThresholdC: number;
  /** 偏暖輕便穿著提示門檻（maxC >= 此值，°C），預設 28 */
  warmThresholdC: number;
  /** 高溫炎熱防曬補水提示門檻（maxC >= 此值，°C），預設 32 */
  hotThresholdC: number;
}

export const DEFAULT_ADVISORY_THRESHOLDS: Readonly<AdvisoryThresholds> = Object.freeze({
  umbrellaProbabilityThreshold: 40,
  highRainProbabilityThreshold: 70,
  corroboratorUmbrellaProbabilityThreshold: 50,
  effectiveRainMinMm: 0.3,
  largeTempSwingThresholdC: 8,
  coldThresholdC: 15,
  coolThresholdC: 20,
  warmThresholdC: 28,
  hotThresholdC: 32,
});

/** 多來源信心度評估門檻設定（ADR-010） */
export interface ConfidenceThresholds {
  /** 溫度分歧達此值（°C）判定為中信心度，預設 3 */
  mediumTempSpreadC: number;
  /** 溫度分歧達此值（°C）判定為低信心度，預設 5 */
  lowTempSpreadC: number;
  /** 降雨機率分歧達此值（%）且至少一邊達高雨門檻時判定為中信心度，預設 25 */
  mediumProbabilitySpread: number;
  /** 降雨機率分歧達此值（%）（且非同側共識）判定為低信心度，預設 40 */
  lowProbabilitySpread: number;
  /** 跨決策線乾燥側上限（< 此值視為安全側，%），預設 30 */
  conflictDryMaxPop: number;
  /** 跨決策線降雨側下限（>= 此值視為高雨側，%），預設 60 */
  conflictWetMinPop: number;
  /** 同側高雨共識門檻（所有來源皆 >= 此值不降級，%），預設 50 */
  sameSideWetMinPop: number;
  /** 中信心度降雨分歧時，至少一邊須達此降雨機率（%），預設 40 */
  mediumProbabilityMinWetPop: number;
  /** 有效降雨量最低門檻（mm，低於此值不視為有效看雨信號），預設 0.3 */
  effectiveRainMinMm: number;
}

export const DEFAULT_CONFIDENCE_THRESHOLDS: Readonly<ConfidenceThresholds> = Object.freeze({
  mediumTempSpreadC: 3,
  lowTempSpreadC: 5,
  mediumProbabilitySpread: 25,
  lowProbabilitySpread: 40,
  conflictDryMaxPop: 30,
  conflictWetMinPop: 60,
  sameSideWetMinPop: 50,
  mediumProbabilityMinWetPop: 40,
  effectiveRainMinMm: 0.3,
});

export interface SynthesisEngineOptions {
  /** 主錨點 Provider ID（預設 'cwa'；設為 null / '' / 'none' 則退回純加權融合） */
  primaryProviderId?: string | null;
  /** 預設各 Provider 設定（含 weight、enabled） */
  providerConfigs?: readonly ProviderConfig[];
  /** 生活建議門檻覆寫 */
  advisoryThresholds?: Partial<AdvisoryThresholds>;
  /** 信心度門檻覆寫 */
  confidenceThresholds?: Partial<ConfidenceThresholds>;
  /** 可注入時間函式以利決定性測試 */
  now?: () => Date;
}

export interface TimeWindow {
  startTime: string;
  endTime: string;
}

/** 單一地點（或行程區段）的綜合評估輸入 */
export interface SynthesisTargetInput {
  location: LocationRef;
  outcomes: readonly ProviderFetchOutcome[];
  sourceType?: 'schedule' | 'default';
  matchedEventTitle?: string;
  /** 可選時間區間裁切（供行程分段解析使用） */
  window?: TimeWindow;
}

/** 單地點綜合評估輸入 */
export interface SynthesizeSingleInput extends SynthesisTargetInput {
  providerConfigs?: readonly ProviderConfig[];
  generatedAt?: string;
  /** 可選主摘要聚焦模式（預設不傳時維持全區間彙總） */
  summaryFocus?: SummaryFocusOptions;
}

/** 多地點／多行程區段綜合評估輸入 */
export interface SynthesizeTargetsInput {
  targets: readonly SynthesisTargetInput[];
  providerConfigs?: readonly ProviderConfig[];
  generatedAt?: string;
  /** 可選主摘要聚焦模式（預設不傳時維持全區間彙總） */
  summaryFocus?: SummaryFocusOptions;
}

/** 背書來源觸發非對稱保守備傘時的分歧摘要資訊 */
export interface CorroboratorRainDivergence {
  /** 各來源降雨機率對比文字，例如 "CWA 20% / Open-Meteo 65%" */
  comparisonText: string;
  /** 背書來源最高有效降雨機率（%） */
  maxCorroboratorProbability: number;
}

export interface LifestyleAdvisoryInput {
  tempMinC: number;
  tempMaxC: number;
  maxRainProbability: number;
  primaryCondition: WeatherCondition;
  conditions: readonly WeatherCondition[];
  /** 主錨點未達帶傘門檻但背書來源有效看雨時提供 */
  corroboratorDivergence?: CorroboratorRainDivergence;
}

export interface LifestyleAdvisoryResult {
  umbrellaRecommended: boolean;
  advisories: string[];
}
