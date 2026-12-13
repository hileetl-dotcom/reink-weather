import {
  DEFAULT_ADVISORY_THRESHOLDS,
  DEFAULT_CONFIDENCE_THRESHOLDS,
  DEFAULT_OVERNIGHT_END_HOUR,
  DEFAULT_PRIMARY_PROVIDER_ID,
  DEFAULT_TOMORROW_SWITCH_HOUR,
  OPEN_METEO_DEFAULT_DRIZZLE_MAX_MM,
  OPEN_METEO_DEFAULT_MODEL,
  SynthesisEngine,
  normalizePrimaryProviderId,
  type AdvisoryThresholds,
  type ConfidenceThresholds,
  type CwaTownshipForecastMode,
  type SmartDayFocusConfig,
} from '@weather/core';

export const DEFAULT_SCHEDULE_EVENT_RETENTION_DAYS = 7;
export const MAX_SCHEDULE_EVENT_RETENTION_DAYS = 3650;

export interface WeatherAppConfig {
  cwaTownshipMode: CwaTownshipForecastMode;
  openMeteo: {
    model: string;
    drizzleMaxMm: number;
  };
  synthesis: {
    primaryProviderId: string | null;
    confidenceThresholds: ConfidenceThresholds;
    advisoryThresholds: Partial<AdvisoryThresholds>;
    smartDayFocus: Required<SmartDayFocusConfig>;
  };
  maintenance: {
    /** 手動自訂行程結束後保留天數（0 代表停用自動回收） */
    scheduleEventRetentionDays: number;
  };
}

function parseOptionalInt(
  raw: string | undefined,
  fallback: number,
  options: { min?: number; max?: number } = {},
): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed)) {
    return fallback;
  }
  if (options.min !== undefined && parsed < options.min) {
    return fallback;
  }
  if (options.max !== undefined && parsed > options.max) {
    return fallback;
  }
  return parsed;
}

function parseOptionalNumber(
  raw: string | undefined,
  fallback: number,
  options: { min?: number; max?: number } = {},
): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  if (options.min !== undefined && parsed < options.min) {
    return fallback;
  }
  if (options.max !== undefined && parsed > options.max) {
    return fallback;
  }
  return parsed;
}

export function parseCwaTownshipMode(raw: string | undefined): CwaTownshipForecastMode {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === '7d' || normalized === '3d+7d') {
    return normalized;
  }
  return '3d';
}

/**
 * 集中式解析氣象來源與 A+B 背書融合環境變數（ADR-010）。
 * 所有設定均為選填，未設定或格式不合法時自動套用安全預設值。
 */
export function loadWeatherAppConfig(
  env: Record<string, string | undefined> = process.env,
): WeatherAppConfig {
  const cwaTownshipMode = parseCwaTownshipMode(env.CWA_TOWNSHIP_MODE);

  const openMeteoModel = env.OPEN_METEO_MODEL?.trim() || OPEN_METEO_DEFAULT_MODEL;
  const openMeteoDrizzleMaxMm = parseOptionalNumber(
    env.OPEN_METEO_DRIZZLE_MAX_MM,
    OPEN_METEO_DEFAULT_DRIZZLE_MAX_MM,
    { min: 0, max: 50 },
  );

  const primaryProviderId =
    env.SYNTHESIS_PRIMARY_PROVIDER === undefined
      ? DEFAULT_PRIMARY_PROVIDER_ID
      : normalizePrimaryProviderId(env.SYNTHESIS_PRIMARY_PROVIDER);

  const mediumTempSpreadC = parseOptionalNumber(
    env.SYNTHESIS_CONFIDENCE_MEDIUM_TEMP_C,
    DEFAULT_CONFIDENCE_THRESHOLDS.mediumTempSpreadC,
    { min: 0.1, max: 30 },
  );
  const rawLowTempSpreadC = parseOptionalNumber(
    env.SYNTHESIS_CONFIDENCE_LOW_TEMP_C,
    DEFAULT_CONFIDENCE_THRESHOLDS.lowTempSpreadC,
    { min: 0.1, max: 30 },
  );
  const lowTempSpreadC = Math.max(rawLowTempSpreadC, mediumTempSpreadC);

  const mediumProbabilitySpread = parseOptionalNumber(
    env.SYNTHESIS_CONFIDENCE_MEDIUM_POP,
    DEFAULT_CONFIDENCE_THRESHOLDS.mediumProbabilitySpread,
    { min: 0, max: 100 },
  );
  const rawLowProbabilitySpread = parseOptionalNumber(
    env.SYNTHESIS_CONFIDENCE_LOW_POP,
    DEFAULT_CONFIDENCE_THRESHOLDS.lowProbabilitySpread,
    { min: 0, max: 100 },
  );
  const lowProbabilitySpread = Math.max(rawLowProbabilitySpread, mediumProbabilitySpread);

  const conflictDryMaxPop = parseOptionalNumber(
    env.SYNTHESIS_CONFIDENCE_CONFLICT_DRY_POP,
    DEFAULT_CONFIDENCE_THRESHOLDS.conflictDryMaxPop,
    { min: 0, max: 100 },
  );
  const rawConflictWetMinPop = parseOptionalNumber(
    env.SYNTHESIS_CONFIDENCE_CONFLICT_WET_POP,
    DEFAULT_CONFIDENCE_THRESHOLDS.conflictWetMinPop,
    { min: 0, max: 100 },
  );
  const conflictWetMinPop = Math.max(rawConflictWetMinPop, conflictDryMaxPop);

  const corroboratorUmbrellaProbabilityThreshold = parseOptionalNumber(
    env.SYNTHESIS_CORROBORATOR_UMBRELLA_POP,
    DEFAULT_ADVISORY_THRESHOLDS.corroboratorUmbrellaProbabilityThreshold,
    { min: 0, max: 100 },
  );

  const switchToTomorrowHour = Math.trunc(
    parseOptionalNumber(env.SYNTHESIS_TOMORROW_SWITCH_HOUR, DEFAULT_TOMORROW_SWITCH_HOUR, {
      min: 0,
      max: 23,
    }),
  );
  const overnightEndHour = Math.trunc(
    parseOptionalNumber(env.SYNTHESIS_OVERNIGHT_END_HOUR, DEFAULT_OVERNIGHT_END_HOUR, {
      min: 0,
      max: 12,
    }),
  );

  const confidenceThresholds: ConfidenceThresholds = {
    ...DEFAULT_CONFIDENCE_THRESHOLDS,
    mediumTempSpreadC,
    lowTempSpreadC,
    mediumProbabilitySpread,
    lowProbabilitySpread,
    conflictDryMaxPop,
    conflictWetMinPop,
    effectiveRainMinMm: openMeteoDrizzleMaxMm,
  };

  const advisoryThresholds: Partial<AdvisoryThresholds> = {
    corroboratorUmbrellaProbabilityThreshold,
    effectiveRainMinMm: openMeteoDrizzleMaxMm,
  };

  const scheduleEventRetentionDays = parseOptionalInt(
    env.SCHEDULE_EVENT_RETENTION_DAYS,
    DEFAULT_SCHEDULE_EVENT_RETENTION_DAYS,
    { min: 0, max: MAX_SCHEDULE_EVENT_RETENTION_DAYS },
  );

  return {
    cwaTownshipMode,
    openMeteo: {
      model: openMeteoModel,
      drizzleMaxMm: openMeteoDrizzleMaxMm,
    },
    synthesis: {
      primaryProviderId,
      confidenceThresholds,
      advisoryThresholds,
      smartDayFocus: {
        switchToTomorrowHour,
        overnightEndHour,
      },
    },
    maintenance: {
      scheduleEventRetentionDays,
    },
  };
}

/** 依集中式設定建立 SynthesisEngine 實例 */
export function createSynthesisEngineFromConfig(
  config: WeatherAppConfig,
  now?: () => Date,
): SynthesisEngine {
  return new SynthesisEngine({
    primaryProviderId: config.synthesis.primaryProviderId,
    confidenceThresholds: config.synthesis.confidenceThresholds,
    advisoryThresholds: config.synthesis.advisoryThresholds,
    ...(now ? { now } : {}),
  });
}
