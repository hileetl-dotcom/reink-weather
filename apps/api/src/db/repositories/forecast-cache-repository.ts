import type { DatabaseSync } from 'node:sqlite';
import { formatTaipeiIsoTimestamp } from '@weather/core';
import { NormalizedForecastSlotSchema } from '@weather/shared';
import { parseIsoTimestampMs } from '../transaction.js';
import {
  DatabaseError,
  type ForecastCacheEntry,
  type ForecastCacheKey,
  type SetForecastCacheInput,
} from '../types.js';

const ForecastSlotsArraySchema = NormalizedForecastSlotSchema.array();
const DEFAULT_CACHE_TTL_MINUTES = 30;

interface ForecastCacheRow {
  provider: string;
  dataset: string;
  location_key: string;
  payload_json: string;
  fetched_at: string;
  expires_at: string;
  expires_at_ms: number;
}

function validateCacheKey(key: ForecastCacheKey): ForecastCacheKey {
  const provider = key.provider.trim();
  const dataset = key.dataset.trim();
  const locationKey = key.locationKey.trim();

  if (provider.length === 0 || dataset.length === 0 || locationKey.length === 0) {
    throw new DatabaseError(
      'INVALID_INPUT',
      'Forecast cache key (provider, dataset, locationKey) must all be non-empty',
    );
  }

  return { provider, dataset, locationKey };
}

export class ForecastCacheRepository {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;

  constructor(db: DatabaseSync, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  /** 寫入或覆寫指定 (provider, dataset, locationKey) 的標準化預報快取 */
  set(input: SetForecastCacheInput): ForecastCacheEntry {
    const key = validateCacheKey(input);
    const parsedSlots = ForecastSlotsArraySchema.safeParse(input.slots);
    if (!parsedSlots.success) {
      throw new DatabaseError(
        'INVALID_INPUT',
        `Invalid forecast slots payload: ${parsedSlots.error.message}`,
      );
    }

    const nowDate = this.now();
    const fetchedAt = input.fetchedAt ?? formatTaipeiIsoTimestamp(nowDate);
    const fetchedAtMs = parseIsoTimestampMs(fetchedAt, 'fetchedAt');

    let expiresAt: string;
    let expiresAtMs: number;

    if (input.expiresAt !== undefined) {
      expiresAt = input.expiresAt;
      expiresAtMs = parseIsoTimestampMs(expiresAt, 'expiresAt');
    } else {
      const ttlMinutes = input.ttlMinutes ?? DEFAULT_CACHE_TTL_MINUTES;
      if (!Number.isFinite(ttlMinutes) || ttlMinutes <= 0) {
        throw new DatabaseError('INVALID_INPUT', 'ttlMinutes must be a positive number');
      }
      expiresAtMs = fetchedAtMs + Math.round(ttlMinutes * 60_000);
      expiresAt = formatTaipeiIsoTimestamp(new Date(expiresAtMs));
    }

    const payloadJson = JSON.stringify(parsedSlots.data);

    this.db
      .prepare(
        `INSERT INTO forecast_cache (
           provider, dataset, location_key, payload_json,
           fetched_at, expires_at, expires_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (provider, dataset, location_key) DO UPDATE SET
           payload_json = excluded.payload_json,
           fetched_at = excluded.fetched_at,
           expires_at = excluded.expires_at,
           expires_at_ms = excluded.expires_at_ms`,
      )
      .run(
        key.provider,
        key.dataset,
        key.locationKey,
        payloadJson,
        fetchedAt,
        expiresAt,
        expiresAtMs,
      );

    return {
      ...key,
      slots: parsedSlots.data,
      fetchedAt,
      expiresAt,
      isExpired: nowDate.getTime() >= expiresAtMs,
    };
  }

  /** 讀取快取紀錄（不論是否過期，附帶 isExpired 標記供降級回退判斷） */
  get(key: ForecastCacheKey, asOf?: Date): ForecastCacheEntry | undefined {
    const normalizedKey = validateCacheKey(key);
    const row = this.db
      .prepare(
        `SELECT * FROM forecast_cache
         WHERE provider = ? AND dataset = ? AND location_key = ?`,
      )
      .get(
        normalizedKey.provider,
        normalizedKey.dataset,
        normalizedKey.locationKey,
      ) as unknown as ForecastCacheRow | undefined;

    if (!row) {
      return undefined;
    }

    const rawJson: unknown = JSON.parse(row.payload_json);
    const slots = ForecastSlotsArraySchema.parse(rawJson);
    const referenceMs = (asOf ?? this.now()).getTime();

    return {
      provider: row.provider,
      dataset: row.dataset,
      locationKey: row.location_key,
      slots,
      fetchedAt: row.fetched_at,
      expiresAt: row.expires_at,
      isExpired: referenceMs >= row.expires_at_ms,
    };
  }

  /** 僅在未過期時回傳快取紀錄（TTL 命中） */
  getValid(key: ForecastCacheKey, asOf?: Date): ForecastCacheEntry | undefined {
    const entry = this.get(key, asOf);
    if (!entry || entry.isExpired) {
      return undefined;
    }
    return entry;
  }

  delete(key: ForecastCacheKey): boolean {
    const normalizedKey = validateCacheKey(key);
    const result = this.db
      .prepare(
        `DELETE FROM forecast_cache
         WHERE provider = ? AND dataset = ? AND location_key = ?`,
      )
      .run(normalizedKey.provider, normalizedKey.dataset, normalizedKey.locationKey);

    return Number(result.changes) > 0;
  }

  /** 清除指定 Provider 之所有快取紀錄（例如更換或清除 API Key 時） */
  deleteByProvider(providerId: string): number {
    const normalizedProvider = providerId.trim();
    if (!normalizedProvider) {
      return 0;
    }
    const result = this.db
      .prepare('DELETE FROM forecast_cache WHERE provider = ?')
      .run(normalizedProvider);

    return Number(result.changes);
  }

  /** 檢查是否存在截至指定時間點已過期的快取紀錄（純讀取，不觸發磁碟寫入或寫鎖） */
  hasExpired(asOf?: Date): boolean {
    const referenceMs = (asOf ?? this.now()).getTime();
    const row = this.db
      .prepare('SELECT 1 FROM forecast_cache WHERE expires_at_ms <= ? LIMIT 1')
      .get(referenceMs);
    return row !== undefined;
  }

  /**
   * 清除截至指定時間點已過期的快取紀錄，回傳刪除筆數。
   * 採先查再刪策略：無過期資料時不執行寫入操作。
   */
  purgeExpired(asOf?: Date): number {
    const referenceDate = asOf ?? this.now();
    if (!this.hasExpired(referenceDate)) {
      return 0;
    }

    const result = this.db
      .prepare('DELETE FROM forecast_cache WHERE expires_at_ms <= ?')
      .run(referenceDate.getTime());

    return Number(result.changes);
  }
}
