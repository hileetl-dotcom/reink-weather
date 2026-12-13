import type { LocationRef, ScheduleEvent } from '@weather/shared';
import type { TimeWindow } from '../synthesis/types.js';

export type ScheduleResolutionErrorCode = 'INVALID_TIME_RANGE';

export class ScheduleResolutionError extends Error {
  readonly code: ScheduleResolutionErrorCode;

  constructor(code: ScheduleResolutionErrorCode, message: string) {
    super(message);
    this.name = 'ScheduleResolutionError';
    this.code = code;
  }
}

export interface ScheduleLocationResolverOptions {
  /** 地點對照表；預設為台灣 22 縣市（TAIWAN_COUNTIES） */
  locations?: readonly LocationRef[];
}

export interface ResolveScheduleLocationsInput {
  /** 查詢起始時間（ISO 8601） */
  startTime: string;
  /** 查詢結束時間（ISO 8601，必須晚於 startTime） */
  endTime: string;
  /** 主要預設地區（無行程涵蓋或行程無可解析地點時回退使用） */
  defaultLocation: LocationRef;
  /** 待解析的行程清單 */
  scheduleEvents: readonly ScheduleEvent[];
  /** 可選覆寫地點對照表；未提供時使用建構子設定或 TAIWAN_COUNTIES */
  locations?: readonly LocationRef[];
}

/**
 * 解析後的單一時段目標，欄位結構與 SynthesisTargetInput 對齊，
 * 補上 outcomes 後即可直接傳入 SynthesisEngine.synthesizeTargets()。
 */
export interface ResolvedLocationSegment {
  location: LocationRef;
  sourceType: 'schedule' | 'default';
  matchedEventId?: string;
  matchedEventTitle?: string;
  window: TimeWindow;
}

export type UnresolvedScheduleEventReason = 'UNRESOLVABLE_LOCATION' | 'INVALID_TIME_RANGE';

export interface UnresolvedScheduleEvent {
  eventId: string;
  title: string;
  reason: UnresolvedScheduleEventReason;
  locationId?: string;
  rawLocationText?: string;
}

export interface ScheduleResolutionResult {
  dateRange: {
    start: string;
    end: string;
  };
  resolvedBy: 'schedule' | 'default' | 'mixed';
  segments: ResolvedLocationSegment[];
  /** 因地點無法辨識或時間格式無效而被跳過（回退預設／其他行程）的行程清單 */
  unresolvedEvents: UnresolvedScheduleEvent[];
}
