import type { LocationRef, ScheduleEvent } from '@weather/shared';
import type { ProviderFetchOutcome } from '../provider.js';
import { formatTaipeiIsoTimestamp } from '../providers/cwa/cwa-provider.js';
import type { SynthesisTargetInput } from '../synthesis/types.js';
import { buildLocationCatalog, resolveEventLocation } from './location-lookup.js';
import {
  ScheduleResolutionError,
  type ResolveScheduleLocationsInput,
  type ResolvedLocationSegment,
  type ScheduleLocationResolverOptions,
  type ScheduleResolutionResult,
  type UnresolvedScheduleEvent,
} from './types.js';

interface ActiveScheduleEvent {
  event: ScheduleEvent;
  location: LocationRef;
  clippedStartMs: number;
  clippedEndMs: number;
  originalStartMs: number;
  originalDurationMs: number;
  updatedAtMs: number;
}

function parseQueryTimestamp(raw: string, label: string): number {
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    throw new ScheduleResolutionError(
      'INVALID_TIME_RANGE',
      `Invalid ${label} timestamp: "${raw}"`,
    );
  }
  return ms;
}

/**
 * 重疊行程優先順序比較函式（回傳負值表示 a 優先於 b）：
 * 1. 原始時長較短的特定行程優先於較長／跨日行程（例如 2 小時台中會議優先於全天台北行程）
 * 2. 較晚更新的行程優先（updatedAt 較新者勝出）
 * 3. 原始開始時間較晚者優先（後接行程接管）
 * 4. 最後依 event.id 字典序確保完全決定性
 */
function compareEventPrecedence(a: ActiveScheduleEvent, b: ActiveScheduleEvent): number {
  if (a.originalDurationMs !== b.originalDurationMs) {
    return a.originalDurationMs - b.originalDurationMs;
  }
  if (a.updatedAtMs !== b.updatedAtMs) {
    return b.updatedAtMs - a.updatedAtMs;
  }
  if (a.originalStartMs !== b.originalStartMs) {
    return b.originalStartMs - a.originalStartMs;
  }
  return a.event.id.localeCompare(b.event.id);
}

function computeResolvedBy(
  segments: readonly ResolvedLocationSegment[],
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

function canMergeSegments(
  previous: ResolvedLocationSegment,
  next: ResolvedLocationSegment,
): boolean {
  return (
    previous.sourceType === next.sourceType &&
    previous.location.id === next.location.id &&
    previous.matchedEventId === next.matchedEventId &&
    previous.matchedEventTitle === next.matchedEventTitle &&
    Date.parse(previous.window.endTime) === Date.parse(next.window.startTime)
  );
}

/**
 * 行程優先 → 回退預設地區解析器（純函式核心）：
 * - 無行程或行程無可解析地點：整段回退至 defaultLocation（sourceType: 'default'）
 * - 單日單區行程：行程涵蓋範圍使用行程地點（sourceType: 'schedule'，保留 matchedEventTitle）
 * - 跨區分段與重疊行程：以基本時間區間切分為不重疊有序區段並合併相鄰同目標區段，
 *   輸出可直接轉換為 SynthesisTargetInput 供 SynthesisEngine.synthesizeTargets() 使用。
 */
export class ScheduleLocationResolver {
  private readonly defaultLocations: readonly LocationRef[] | undefined;

  constructor(options: ScheduleLocationResolverOptions = {}) {
    this.defaultLocations = options.locations;
  }

  resolve(input: ResolveScheduleLocationsInput): ScheduleResolutionResult {
    const queryStartMs = parseQueryTimestamp(input.startTime, 'startTime');
    const queryEndMs = parseQueryTimestamp(input.endTime, 'endTime');

    if (queryStartMs >= queryEndMs) {
      throw new ScheduleResolutionError(
        'INVALID_TIME_RANGE',
        `Query startTime "${input.startTime}" must be earlier than endTime "${input.endTime}"`,
      );
    }

    const catalog = buildLocationCatalog(
      input.locations ?? this.defaultLocations,
      [input.defaultLocation],
    );

    const timestampLabels = new Map<number, string>([
      [queryStartMs, input.startTime],
      [queryEndMs, input.endTime],
    ]);

    const boundarySet = new Set<number>([queryStartMs, queryEndMs]);
    const activeEvents: ActiveScheduleEvent[] = [];
    const unresolvedEvents: UnresolvedScheduleEvent[] = [];

    for (const event of input.scheduleEvents) {
      const eventStartMs = Date.parse(event.startTime);
      const eventEndMs = Date.parse(event.endTime);

      if (Number.isNaN(eventStartMs) || Number.isNaN(eventEndMs) || eventStartMs >= eventEndMs) {
        unresolvedEvents.push({
          eventId: event.id,
          title: event.title,
          reason: 'INVALID_TIME_RANGE',
          ...(event.locationId !== undefined ? { locationId: event.locationId } : {}),
          ...(event.rawLocationText !== undefined
            ? { rawLocationText: event.rawLocationText }
            : {}),
        });
        continue;
      }

      // Non-overlapping events outside the query window are irrelevant
      if (eventEndMs <= queryStartMs || eventStartMs >= queryEndMs) {
        continue;
      }

      const resolvedLocation = resolveEventLocation(event, catalog);
      if (!resolvedLocation) {
        unresolvedEvents.push({
          eventId: event.id,
          title: event.title,
          reason: 'UNRESOLVABLE_LOCATION',
          ...(event.locationId !== undefined ? { locationId: event.locationId } : {}),
          ...(event.rawLocationText !== undefined
            ? { rawLocationText: event.rawLocationText }
            : {}),
        });
        continue;
      }

      const clippedStartMs = Math.max(eventStartMs, queryStartMs);
      const clippedEndMs = Math.min(eventEndMs, queryEndMs);
      const parsedUpdatedAtMs = Date.parse(event.updatedAt);

      if (!timestampLabels.has(clippedStartMs) && clippedStartMs === eventStartMs) {
        timestampLabels.set(clippedStartMs, event.startTime);
      }
      if (!timestampLabels.has(clippedEndMs) && clippedEndMs === eventEndMs) {
        timestampLabels.set(clippedEndMs, event.endTime);
      }

      boundarySet.add(clippedStartMs);
      boundarySet.add(clippedEndMs);

      activeEvents.push({
        event,
        location: resolvedLocation,
        clippedStartMs,
        clippedEndMs,
        originalStartMs: eventStartMs,
        originalDurationMs: eventEndMs - eventStartMs,
        updatedAtMs: Number.isNaN(parsedUpdatedAtMs) ? 0 : parsedUpdatedAtMs,
      });
    }

    const boundaries = Array.from(boundarySet).sort((a, b) => a - b);
    const mergedSegments: ResolvedLocationSegment[] = [];

    for (let i = 0; i < boundaries.length - 1; i += 1) {
      const segStartMs = boundaries[i]!;
      const segEndMs = boundaries[i + 1]!;
      if (segStartMs >= segEndMs) {
        continue;
      }

      const covering = activeEvents.filter(
        (entry) => entry.clippedStartMs <= segStartMs && entry.clippedEndMs >= segEndMs,
      );

      const startTime =
        timestampLabels.get(segStartMs) ?? formatTaipeiIsoTimestamp(new Date(segStartMs));
      const endTime =
        timestampLabels.get(segEndMs) ?? formatTaipeiIsoTimestamp(new Date(segEndMs));

      let nextSegment: ResolvedLocationSegment;
      if (covering.length === 0) {
        nextSegment = {
          location: input.defaultLocation,
          sourceType: 'default',
          window: { startTime, endTime },
        };
      } else {
        covering.sort(compareEventPrecedence);
        const winner = covering[0]!;
        nextSegment = {
          location: winner.location,
          sourceType: 'schedule',
          matchedEventId: winner.event.id,
          matchedEventTitle: winner.event.title,
          window: { startTime, endTime },
        };
      }

      const previous = mergedSegments[mergedSegments.length - 1];
      if (previous && canMergeSegments(previous, nextSegment)) {
        previous.window = {
          startTime: previous.window.startTime,
          endTime: nextSegment.window.endTime,
        };
      } else {
        mergedSegments.push(nextSegment);
      }
    }

    return {
      dateRange: {
        start: input.startTime,
        end: input.endTime,
      },
      resolvedBy: computeResolvedBy(mergedSegments),
      segments: mergedSegments,
      unresolvedEvents,
    };
  }
}

/** 便利純函式入口：無須先實例化即可解析行程地區分段 */
export function resolveScheduleLocations(
  input: ResolveScheduleLocationsInput,
  options: ScheduleLocationResolverOptions = {},
): ScheduleResolutionResult {
  return new ScheduleLocationResolver(options).resolve(input);
}

/**
 * 將 ScheduleLocationResolver 解析出的區段與各位置抓取結果組裝為 SynthesisTargetInput[]，
 * 供直接傳入 SynthesisEngine.synthesizeTargets()。
 */
export function toSynthesisTargets(
  segments: readonly ResolvedLocationSegment[],
  outcomesByLocationId:
    | ReadonlyMap<string, readonly ProviderFetchOutcome[]>
    | Readonly<Record<string, readonly ProviderFetchOutcome[]>>,
): SynthesisTargetInput[] {
  const isMap = outcomesByLocationId instanceof Map;

  return segments.map((segment) => {
    const outcomes = isMap
      ? (outcomesByLocationId.get(segment.location.id) ?? [])
      : ((outcomesByLocationId as Record<string, readonly ProviderFetchOutcome[] | undefined>)[
          segment.location.id
        ] ?? []);

    return {
      location: segment.location,
      outcomes,
      sourceType: segment.sourceType,
      ...(segment.matchedEventTitle !== undefined
        ? { matchedEventTitle: segment.matchedEventTitle }
        : {}),
      window: segment.window,
    };
  });
}
