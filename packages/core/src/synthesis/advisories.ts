import type { WeatherCondition } from '@weather/shared';
import {
  DEFAULT_ADVISORY_THRESHOLDS,
  type AdvisoryThresholds,
  type LifestyleAdvisoryInput,
  type LifestyleAdvisoryResult,
} from './types.js';

const CONDITION_LABELS: Record<WeatherCondition, string> = {
  clear: '晴朗',
  partly_cloudy: '晴時多雲',
  cloudy: '多雲陰天',
  rain: '有雨',
  heavy_rain: '大雨',
  thunderstorm: '雷雨',
  fog: '有霧',
  unknown: '天氣變化',
};

const PROVIDER_SHORT_LABELS: Readonly<Record<string, string>> = Object.freeze({
  cwa: 'CWA',
  'open-meteo': 'Open-Meteo',
});

/** 將 Provider ID 轉為精簡可讀名稱（供生活建議與多來源分歧文案使用） */
export function formatProviderShortName(providerId: string): string {
  const normalized = providerId.trim().toLowerCase();
  return PROVIDER_SHORT_LABELS[normalized] ?? providerId;
}

/** 將標準天氣代碼轉為精簡中文標籤（供摘要與回退描述使用） */
export function getWeatherConditionLabel(condition: WeatherCondition): string {
  return CONDITION_LABELS[condition];
}

/** 格式化溫度數值（整數不顯示 .0，小數保留至小數點後一位） */
export function formatTemperatureValue(valueC: number): string {
  const rounded = Math.round(valueC * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * 依降雨與溫度指標計算生活建議（純函式、門檻透明可測）：
 * - 帶傘判斷（umbrellaRecommended）與降雨風險提示（含 ADR-010 背書來源非對稱備傘）
 * - 日夜溫差提醒（洋蔥式穿搭）
 * - 高／低溫基本穿著建議
 * - 霧氣能見度提醒（有霧時）
 */
export function evaluateLifestyleAdvisories(
  input: LifestyleAdvisoryInput,
  thresholdOverrides: Partial<AdvisoryThresholds> = {},
): LifestyleAdvisoryResult {
  const thresholds: AdvisoryThresholds = {
    ...DEFAULT_ADVISORY_THRESHOLDS,
    ...thresholdOverrides,
  };

  const hasThunderstorm =
    input.primaryCondition === 'thunderstorm' || input.conditions.includes('thunderstorm');
  const hasHeavyRain =
    input.primaryCondition === 'heavy_rain' || input.conditions.includes('heavy_rain');
  const hasFog = input.primaryCondition === 'fog' || input.conditions.includes('fog');

  const primaryUmbrellaRecommended =
    input.maxRainProbability >= thresholds.umbrellaProbabilityThreshold ||
    hasHeavyRain ||
    hasThunderstorm;

  const corroboratorTriggered =
    !primaryUmbrellaRecommended && input.corroboratorDivergence !== undefined;

  const umbrellaRecommended = primaryUmbrellaRecommended || corroboratorTriggered;

  const advisories: string[] = [];

  // 1. 降雨與帶傘建議
  if (hasThunderstorm) {
    advisories.push('有雷雨風險，請攜帶雨具並留意雷擊與瞬間陣風');
  } else if (hasHeavyRain) {
    advisories.push('有大雨或豪雨風險，外出請攜帶雨具並注意路面積水');
  } else if (input.maxRainProbability >= thresholds.highRainProbabilityThreshold) {
    advisories.push('降雨機率偏高，外出務必攜帶雨具');
  } else if (primaryUmbrellaRecommended) {
    advisories.push('有降雨機率，建議攜帶折疊傘');
  } else if (corroboratorTriggered && input.corroboratorDivergence) {
    advisories.push(
      `氣象來源對降雨看法分歧（${input.corroboratorDivergence.comparisonText}），天氣變數較大，建議備用雨具`,
    );
  }

  // 2. 日夜溫差建議
  const tempSwing = Math.round((input.tempMaxC - input.tempMinC) * 10) / 10;
  const hasLargeSwing = tempSwing >= thresholds.largeTempSwingThresholdC;
  if (hasLargeSwing) {
    advisories.push(`日夜溫差達 ${formatTemperatureValue(tempSwing)}°C，建議採洋蔥式穿搭`);
  }

  // 3. 高／低溫基本穿著建議（避免與溫差洋蔥式穿搭重複囉唆）
  if (input.tempMinC <= thresholds.coldThresholdC) {
    advisories.push('低溫偏冷，請加強保暖並穿著厚外套');
  } else if (input.tempMinC <= thresholds.coolThresholdC && !hasLargeSwing) {
    advisories.push('早晚稍有涼意，建議備件薄外套');
  }

  if (input.tempMaxC >= thresholds.hotThresholdC) {
    advisories.push('高溫炎熱，建議穿著透氣衣物並注意防曬補水');
  } else if (input.tempMaxC >= thresholds.warmThresholdC && !hasLargeSwing) {
    advisories.push('白天偏暖，建議穿著輕便透氣衣物');
  }

  // 4. 能見度提示
  if (hasFog) {
    advisories.push('局部有霧，外出或行車請留意能見度');
  }

  // 5. 若無特殊警示，提供一句精簡舒適穿著建議
  if (advisories.length === 0) {
    advisories.push('氣溫舒適且降雨機率低，穿著輕便衣物即可');
  }

  return {
    umbrellaRecommended,
    advisories,
  };
}

export interface BuildHeadlineInput {
  locationLabel: string;
  tempMinC: number;
  tempMaxC: number;
  maxRainProbability: number;
  primaryCondition: WeatherCondition;
  umbrellaRecommended: boolean;
  /** 是否為背書來源分歧觸發的非對稱備傘 */
  corroboratorUmbrellaTriggered?: boolean;
}

/**
 * 組合 API-first 精簡摘要標題（專為電子紙、Widget、卡片頂部設計）。
 * 範例：「臺北市｜18–24°C｜降雨機率 70%，建議攜帶雨具」
 */
export function buildForecastHeadline(input: BuildHeadlineInput): string {
  const minText = formatTemperatureValue(input.tempMinC);
  const maxText = formatTemperatureValue(input.tempMaxC);
  const tempRange = minText === maxText ? `${minText}°C` : `${minText}–${maxText}°C`;
  const probText = `${Math.round(input.maxRainProbability)}%`;

  let statusText: string;
  if (input.primaryCondition === 'thunderstorm') {
    statusText = `雷雨風險（降雨機率 ${probText}），建議攜帶雨具`;
  } else if (input.primaryCondition === 'heavy_rain') {
    statusText = `大雨風險（降雨機率 ${probText}），建議攜帶雨具`;
  } else if (input.umbrellaRecommended && input.corroboratorUmbrellaTriggered) {
    statusText = `降雨機率 ${probText}（來源分歧），建議備用雨具`;
  } else if (input.umbrellaRecommended) {
    statusText = `降雨機率 ${probText}，建議攜帶雨具`;
  } else {
    statusText = `${getWeatherConditionLabel(input.primaryCondition)}，降雨機率 ${probText}`;
  }

  return `${input.locationLabel}｜${tempRange}｜${statusText}`;
}
