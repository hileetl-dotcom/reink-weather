import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { formatTaipeiIsoTimestamp } from '@weather/core';
import {
  EventSourceSchema,
  ScheduleEventSchema,
  type EventSource,
  type ScheduleEvent,
} from '@weather/shared';
import {
  isSqliteUniqueConstraintError,
  parseIsoTimestampMs,
  runInTransaction,
} from '../transaction.js';
import {
  DatabaseError,
  type CreateScheduleEventInput,
  type ListScheduleEventsFilter,
  type UpdateScheduleEventInput,
} from '../types.js';

interface ScheduleEventRow {
  id: string;
  title: string;
  start_time: string;
  end_time: string;
  start_time_ms: number;
  end_time_ms: number;
  location_id: string | null;
  raw_location_text: string | null;
  source: string;
  external_event_id: string | null;
  created_at: string;
  updated_at: string;
}

function rowToScheduleEvent(row: ScheduleEventRow): ScheduleEvent {
  return ScheduleEventSchema.parse({
    id: row.id,
    title: row.title,
    startTime: row.start_time,
    endTime: row.end_time,
    ...(row.location_id !== null ? { locationId: row.location_id } : {}),
    ...(row.raw_location_text !== null ? { rawLocationText: row.raw_location_text } : {}),
    source: row.source,
    ...(row.external_event_id !== null ? { externalEventId: row.external_event_id } : {}),
    updatedAt: row.updated_at,
  });
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export class ScheduleEventRepository {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;

  constructor(db: DatabaseSync, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  list(filter: ListScheduleEventsFilter = {}): ScheduleEvent[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (filter.startTime !== undefined && filter.endTime !== undefined) {
      const startMs = parseIsoTimestampMs(filter.startTime, 'startTime');
      const endMs = parseIsoTimestampMs(filter.endTime, 'endTime');
      if (startMs >= endMs) {
        throw new DatabaseError('INVALID_INPUT', 'Filter startTime must be earlier than endTime');
      }
      // Overlap condition: event.endTime > query.startTime AND event.startTime < query.endTime
      clauses.push('end_time_ms > ? AND start_time_ms < ?');
      params.push(startMs, endMs);
    } else if (filter.startTime !== undefined) {
      const startMs = parseIsoTimestampMs(filter.startTime, 'startTime');
      clauses.push('end_time_ms > ?');
      params.push(startMs);
    } else if (filter.endTime !== undefined) {
      const endMs = parseIsoTimestampMs(filter.endTime, 'endTime');
      clauses.push('start_time_ms < ?');
      params.push(endMs);
    }

    if (filter.source !== undefined) {
      const parsedSource = EventSourceSchema.safeParse(filter.source);
      if (!parsedSource.success) {
        throw new DatabaseError('INVALID_INPUT', `Invalid event source: "${String(filter.source)}"`);
      }
      clauses.push('source = ?');
      params.push(parsedSource.data);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM schedule_events
         ${whereSql}
         ORDER BY start_time_ms ASC, end_time_ms ASC, id ASC`,
      )
      .all(...params) as unknown as ScheduleEventRow[];

    return rows.map(rowToScheduleEvent);
  }

  getById(id: string): ScheduleEvent | undefined {
    const row = this.db
      .prepare('SELECT * FROM schedule_events WHERE id = ?')
      .get(id) as unknown as ScheduleEventRow | undefined;

    return row ? rowToScheduleEvent(row) : undefined;
  }

  getByExternalId(source: EventSource, externalEventId: string): ScheduleEvent | undefined {
    const row = this.db
      .prepare('SELECT * FROM schedule_events WHERE source = ? AND external_event_id = ?')
      .get(source, externalEventId) as unknown as ScheduleEventRow | undefined;

    return row ? rowToScheduleEvent(row) : undefined;
  }

  create(input: CreateScheduleEventInput): ScheduleEvent {
    const title = input.title.trim();
    if (title.length === 0) {
      throw new DatabaseError('INVALID_INPUT', 'Schedule event title must not be empty');
    }

    const startMs = parseIsoTimestampMs(input.startTime, 'startTime');
    const endMs = parseIsoTimestampMs(input.endTime, 'endTime');
    if (startMs >= endMs) {
      throw new DatabaseError(
        'INVALID_INPUT',
        `Schedule event startTime "${input.startTime}" must be earlier than endTime "${input.endTime}"`,
      );
    }

    const source = EventSourceSchema.parse(input.source ?? 'manual');
    const id = input.id?.trim() || randomUUID();
    const locationId = normalizeOptionalString(input.locationId);
    const rawLocationText = normalizeOptionalString(input.rawLocationText);
    const externalEventId = normalizeOptionalString(input.externalEventId);
    const timestamp = formatTaipeiIsoTimestamp(this.now());

    try {
      this.db
        .prepare(
          `INSERT INTO schedule_events (
             id, title, start_time, end_time, start_time_ms, end_time_ms,
             location_id, raw_location_text, source, external_event_id,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          title,
          input.startTime,
          input.endTime,
          startMs,
          endMs,
          locationId,
          rawLocationText,
          source,
          externalEventId,
          timestamp,
          timestamp,
        );
    } catch (error) {
      if (isSqliteUniqueConstraintError(error)) {
        throw new DatabaseError(
          'DUPLICATE_RECORD',
          `Schedule event already exists (id="${id}", source="${source}", externalEventId="${externalEventId ?? ''}")`,
          { cause: error },
        );
      }
      throw error;
    }

    return this.getById(id)!;
  }

  update(id: string, input: UpdateScheduleEventInput): ScheduleEvent | undefined {
    const timestamp = formatTaipeiIsoTimestamp(this.now());

    return runInTransaction(this.db, () => {
      const existing = this.getById(id);
      if (!existing) {
        return undefined;
      }

      const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
      if (nextTitle.length === 0) {
        throw new DatabaseError('INVALID_INPUT', 'Schedule event title must not be empty');
      }

      const nextStartTime = input.startTime ?? existing.startTime;
      const nextEndTime = input.endTime ?? existing.endTime;
      const nextStartMs = parseIsoTimestampMs(nextStartTime, 'startTime');
      const nextEndMs = parseIsoTimestampMs(nextEndTime, 'endTime');
      if (nextStartMs >= nextEndMs) {
        throw new DatabaseError(
          'INVALID_INPUT',
          `Schedule event startTime "${nextStartTime}" must be earlier than endTime "${nextEndTime}"`,
        );
      }

      const nextSource =
        input.source !== undefined ? EventSourceSchema.parse(input.source) : existing.source;

      const nextLocationId =
        input.locationId !== undefined
          ? normalizeOptionalString(input.locationId)
          : (existing.locationId ?? null);

      const nextRawLocationText =
        input.rawLocationText !== undefined
          ? normalizeOptionalString(input.rawLocationText)
          : (existing.rawLocationText ?? null);

      const nextExternalEventId =
        input.externalEventId !== undefined
          ? normalizeOptionalString(input.externalEventId)
          : (existing.externalEventId ?? null);

      try {
        this.db
          .prepare(
            `UPDATE schedule_events
             SET title = ?, start_time = ?, end_time = ?, start_time_ms = ?, end_time_ms = ?,
                 location_id = ?, raw_location_text = ?, source = ?, external_event_id = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            nextTitle,
            nextStartTime,
            nextEndTime,
            nextStartMs,
            nextEndMs,
            nextLocationId,
            nextRawLocationText,
            nextSource,
            nextExternalEventId,
            timestamp,
            id,
          );
      } catch (error) {
        if (isSqliteUniqueConstraintError(error)) {
          throw new DatabaseError(
            'DUPLICATE_RECORD',
            `Schedule event duplicate externalEventId "${nextExternalEventId ?? ''}" for source "${nextSource}"`,
            { cause: error },
          );
        }
        throw error;
      }

      return this.getById(id)!;
    });
  }

  /**
   * 供外部日曆同步（如 Google Calendar）使用的冪等 Upsert：
   * 依 (source, externalEventId) 查找，存在則更新、否則建立新行程。
   */
  upsertByExternalId(
    input: Omit<CreateScheduleEventInput, 'source' | 'externalEventId'> & {
      source: EventSource;
      externalEventId: string;
    },
  ): ScheduleEvent {
    const trimmedExternalId = input.externalEventId.trim();
    if (trimmedExternalId.length === 0) {
      throw new DatabaseError('INVALID_INPUT', 'externalEventId must not be empty');
    }

    return runInTransaction(this.db, () => {
      const existing = this.getByExternalId(input.source, trimmedExternalId);
      if (existing) {
        return this.update(existing.id, {
          title: input.title,
          startTime: input.startTime,
          endTime: input.endTime,
          locationId: input.locationId ?? null,
          rawLocationText: input.rawLocationText ?? null,
        })!;
      }

      return this.create({
        ...input,
        externalEventId: trimmedExternalId,
      });
    });
  }

  delete(id: string): boolean {
    const result = this.db.prepare('DELETE FROM schedule_events WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  /** 檢查是否存在結束時間小於等於 cutoff 的過期行程（純讀取，不觸發磁碟寫入或寫鎖） */
  hasExpiredBefore(cutoff: Date | number, options: { source?: EventSource } = {}): boolean {
    const { cutoffMs, source } = normalizePurgeArgs(cutoff, options.source);
    const sql =
      source !== undefined
        ? 'SELECT 1 FROM schedule_events WHERE end_time_ms <= ? AND source = ? LIMIT 1'
        : 'SELECT 1 FROM schedule_events WHERE end_time_ms <= ? LIMIT 1';
    const row =
      source !== undefined
        ? this.db.prepare(sql).get(cutoffMs, source)
        : this.db.prepare(sql).get(cutoffMs);
    return row !== undefined;
  }

  /**
   * 回收結束時間小於等於 cutoff 的過期行程，回傳實際刪除筆數。
   * 採先查再刪策略：無過期資料時直接回傳 0，避免不必要的 SQLite 寫入與寫鎖。
   */
  purgeExpiredBefore(cutoff: Date | number, options: { source?: EventSource } = {}): number {
    const { cutoffMs, source } = normalizePurgeArgs(cutoff, options.source);
    if (!this.hasExpiredBefore(cutoffMs, { source })) {
      return 0;
    }

    const sql =
      source !== undefined
        ? 'DELETE FROM schedule_events WHERE end_time_ms <= ? AND source = ?'
        : 'DELETE FROM schedule_events WHERE end_time_ms <= ?';
    const result =
      source !== undefined
        ? this.db.prepare(sql).run(cutoffMs, source)
        : this.db.prepare(sql).run(cutoffMs);

    return Number(result.changes);
  }
}

function normalizePurgeArgs(
  cutoff: Date | number,
  rawSource?: EventSource,
): { cutoffMs: number; source?: EventSource } {
  const cutoffMs = cutoff instanceof Date ? cutoff.getTime() : cutoff;
  if (!Number.isFinite(cutoffMs)) {
    throw new DatabaseError('INVALID_INPUT', 'Cutoff timestamp must be a valid finite Date or ms');
  }

  let source: EventSource | undefined;
  if (rawSource !== undefined) {
    const parsedSource = EventSourceSchema.safeParse(rawSource);
    if (!parsedSource.success) {
      throw new DatabaseError('INVALID_INPUT', `Invalid event source: "${String(rawSource)}"`);
    }
    source = parsedSource.data;
  }

  return { cutoffMs, source };
}
