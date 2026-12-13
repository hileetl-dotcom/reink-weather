import type {
  SummaryFocusDay,
  SummaryMode,
  SynthesizedForecastSegment,
  SynthesizedForecastSummaryFocus,
} from '@weather/shared';
import { formatTaipeiIsoTimestamp } from '../providers/cwa/cwa-provider.js';

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** 預設晚間切換至「明日預報」的台灣當地小時（21:00 起關注明天） */
export const DEFAULT_TOMORROW_SWITCH_HOUR = 21;

/** 預設深夜休息時段結束小時（00:00–06:00 無行程時排除於主摘要計算外） */
export const DEFAULT_OVERNIGHT_END_HOUR = 6;

export interface SmartDayFocusConfig {
  /** 晚間切換至明日預報的台灣時間小時（0..23），預設 21 */
  switchToTomorrowHour?: number;
  /** 深夜休息時段結束小時（0..12），預設 6（代表 00:00–06:00） */
  overnightEndHour?: number;
}

export interface SummaryFocusOptions extends SmartDayFocusConfig {
  mode: SummaryMode;
  /** 計算「今日／明日」的基準時間，預設為引擎當前時間 */
  referenceTime?: Date;
}

export interface SmartDayFocusWindow {
  targetDay: Exclude<SummaryFocusDay, 'custom'>;
  label: '今日預報' | '明日預報';
  dayStartMs: number;
  overnightEndMs: number;
  activeStartMs: number;
  dayEndMs: number;
  activeStartTime: string;
  dayEndTime: string;
}

export interface SelectedSummarySegmentsResult {
  segments: SynthesizedForecastSegment[];
  focus: SynthesizedForecastSummaryFocus;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * 依台灣標準時間（+08:00）計算生活作息聚焦視窗：
 * - 00:00–05:59：聚焦今日活動時段（06:00–24:00），深夜 00:00–06:00 僅在有行程時納入
 * - 06:00–20:59：聚焦今日剩餘活動時段（now–24:00）
 * - 21:00–23:59：切換聚焦明日活動時段（明日 06:00–24:00），明日深夜 00:00–06:00 僅在有行程時納入
 */
export function computeSmartDayFocusWindow(
  referenceTime: Date,
  config: SmartDayFocusConfig = {},
): SmartDayFocusWindow {
  const switchToTomorrowHour = clampInt(
    config.switchToTomorrowHour,
    DEFAULT_TOMORROW_SWITCH_HOUR,
    0,
    23,
  );
  const overnightEndHour = clampInt(config.overnightEndHour, DEFAULT_OVERNIGHT_END_HOUR, 0, 12);

  const nowMs = referenceTime.getTime();
  const shifted = new Date(nowMs + TAIPEI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();

  const todayMidnightMs = Date.UTC(year, month, day, 0, 0, 0) - TAIPEI_OFFSET_MS;

  if (hour >= switchToTomorrowHour) {
    const dayStartMs = todayMidnightMs + DAY_MS;
    const overnightEndMs = dayStartMs + overnightEndHour * HOUR_MS;
    const dayEndMs = dayStartMs + DAY_MS;
    return {
      targetDay: 'tomorrow',
      label: '明日預報',
      dayStartMs,
      overnightEndMs,
      activeStartMs: overnightEndMs,
      dayEndMs,
      activeStartTime: formatTaipeiIsoTimestamp(new Date(overnightEndMs)),
      dayEndTime: formatTaipeiIsoTimestamp(new Date(dayEndMs)),
    };
  }

  const dayStartMs = todayMidnightMs;
  const overnightEndMs = dayStartMs + overnightEndHour * HOUR_MS;
  const activeStartMs = hour < overnightEndHour ? overnightEndMs : nowMs;
  const dayEndMs = dayStartMs + DAY_MS;

  return {
    targetDay: 'today',
    label: '今日預報',
    dayStartMs,
    overnightEndMs,
    activeStartMs,
    dayEndMs,
    activeStartTime: formatTaipeiIsoTimestamp(new Date(activeStartMs)),
    dayEndTime: formatTaipeiIsoTimestamp(new Date(dayEndMs)),
  };
}

function computeRawRange(segments: readonly SynthesizedForecastSegment[]): {
  startTime: string;
  endTime: string;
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
    startTime: earliest.startTime,
    endTime: latest.endTime,
  };
}

/**
 * 依 summaryFocus 設定從完整的 `allSegments`（Mode B，仍保留從現在往後的完整分時段）中，
 * 篩選出用來計算主摘要（Hero summary）的子集合。
 */
export function selectSummarySegments(
  allSegments: readonly SynthesizedForecastSegment[],
  options: SummaryFocusOptions,
  fallbackNow: Date,
): SelectedSummarySegmentsResult {
  const fullRange = computeRawRange(allSegments);

  if (options.mode !== 'smart_day') {
    return {
      segments: [...allSegments],
      focus: {
        mode: 'full_range',
        targetDay: 'custom',
        label: '全區間預報',
        startTime: fullRange.startTime,
        endTime: fullRange.endTime,
        excludedOvernight: false,
        segmentCount: allSegments.length,
      },
    };
  }

  const referenceTime = options.referenceTime ?? fallbackNow;
  const nowMs = referenceTime.getTime();
  const window = computeSmartDayFocusWindow(referenceTime, {
    switchToTomorrowHour: options.switchToTomorrowHour,
    overnightEndHour: options.overnightEndHour,
  });

  const selected: SynthesizedForecastSegment[] = [];
  let excludedOvernight = false;

  for (const segment of allSegments) {
    const segStartMs = Date.parse(segment.startTime);
    const segEndMs = Date.parse(segment.endTime);
    if (Number.isNaN(segStartMs) || Number.isNaN(segEndMs) || segStartMs >= segEndMs) {
      continue;
    }

    // 必須與目標日（今日或明日）有時間重疊
    if (segEndMs <= window.dayStartMs || segStartMs >= window.dayEndMs) {
      continue;
    }

    // 位於深夜休息時段（00:00–06:00）內的區段：僅在有排定行程（schedule）時納入主摘要
    if (segEndMs <= window.overnightEndMs) {
      if (segment.sourceType === 'schedule' && segEndMs > nowMs) {
        selected.push(segment);
      } else if (segment.sourceType === 'default') {
        excludedOvernight = true;
      }
      continue;
    }

    // 跨入白天活動時段的區段（含 12h 縣市級 18:00–06:00）：只要尚未結束於 activeStartMs 前即納入
    if (segEndMs > window.activeStartMs) {
      selected.push(segment);
    }
  }

  // 安全降級：若上游預報尚未涵蓋到目標日（例如 fixture 僅提供今夜資料），退回全區間避免中斷
  if (selected.length === 0) {
    return {
      segments: [...allSegments],
      focus: {
        mode: 'full_range',
        targetDay: 'custom',
        label: '全區間預報',
        startTime: fullRange.startTime,
        endTime: fullRange.endTime,
        excludedOvernight: false,
        segmentCount: allSegments.length,
      },
    };
  }

  const rawSelectedRange = computeRawRange(selected);
  const clampedStartMs = Math.max(Date.parse(rawSelectedRange.startTime), window.dayStartMs);
  const clampedEndMs = Math.min(Date.parse(rawSelectedRange.endTime), window.dayEndMs);

  const focusStartTime =
    clampedStartMs === Date.parse(rawSelectedRange.startTime)
      ? rawSelectedRange.startTime
      : formatTaipeiIsoTimestamp(new Date(clampedStartMs));
  const focusEndTime =
    clampedEndMs === Date.parse(rawSelectedRange.endTime)
      ? rawSelectedRange.endTime
      : formatTaipeiIsoTimestamp(new Date(clampedEndMs));

  return {
    segments: selected,
    focus: {
      mode: 'smart_day',
      targetDay: window.targetDay,
      label: window.label,
      startTime: focusStartTime,
      endTime: focusEndTime,
      excludedOvernight,
      segmentCount: selected.length,
    },
  };
}
