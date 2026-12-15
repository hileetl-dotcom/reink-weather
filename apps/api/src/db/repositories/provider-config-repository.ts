import type { DatabaseSync } from 'node:sqlite';
import { formatTaipeiIsoTimestamp } from '@weather/core';
import { ProviderConfigSchema, type ProviderConfig } from '@weather/shared';
import { runInTransaction } from '../transaction.js';
import {
  DatabaseError,
  type UpdateProviderConfigInput,
  type UpsertProviderConfigInput,
} from '../types.js';

interface ProviderConfigRow {
  provider_id: string;
  enabled: number;
  fetch_interval_minutes: number;
  weight: number;
  last_fetched_at: string | null;
  last_error: string | null;
  updated_at: string;
}

function rowToProviderConfig(row: ProviderConfigRow): ProviderConfig {
  return ProviderConfigSchema.parse({
    providerId: row.provider_id,
    enabled: row.enabled === 1,
    fetchIntervalMinutes: row.fetch_interval_minutes,
    weight: row.weight,
    ...(row.last_fetched_at !== null ? { lastFetchedAt: row.last_fetched_at } : {}),
    ...(row.last_error !== null ? { lastError: row.last_error } : {}),
  });
}

export class ProviderConfigRepository {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;

  constructor(db: DatabaseSync, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  list(): ProviderConfig[] {
    const rows = this.db
      .prepare('SELECT * FROM provider_configs ORDER BY provider_id ASC')
      .all() as unknown as ProviderConfigRow[];

    return rows.map(rowToProviderConfig);
  }

  getById(providerId: string): ProviderConfig | undefined {
    const row = this.db
      .prepare('SELECT * FROM provider_configs WHERE provider_id = ?')
      .get(providerId) as unknown as ProviderConfigRow | undefined;

    return row ? rowToProviderConfig(row) : undefined;
  }

  upsert(input: UpsertProviderConfigInput): ProviderConfig {
    const parsed = ProviderConfigSchema.safeParse({
      providerId: input.providerId.trim(),
      enabled: input.enabled ?? true,
      fetchIntervalMinutes: input.fetchIntervalMinutes,
      weight: input.weight ?? 1.0,
      ...(input.lastFetchedAt !== undefined ? { lastFetchedAt: input.lastFetchedAt } : {}),
      ...(input.lastError !== undefined ? { lastError: input.lastError } : {}),
    });

    if (!parsed.success) {
      throw new DatabaseError(
        'INVALID_INPUT',
        `Invalid provider config: ${parsed.error.message}`,
      );
    }

    const config = parsed.data;
    const timestamp = formatTaipeiIsoTimestamp(this.now());

    this.db
      .prepare(
        `INSERT INTO provider_configs (
           provider_id, enabled, fetch_interval_minutes, weight,
           last_fetched_at, last_error, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (provider_id) DO UPDATE SET
           enabled = excluded.enabled,
           fetch_interval_minutes = excluded.fetch_interval_minutes,
           weight = excluded.weight,
           last_fetched_at = excluded.last_fetched_at,
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      )
      .run(
        config.providerId,
        config.enabled ? 1 : 0,
        config.fetchIntervalMinutes,
        config.weight,
        config.lastFetchedAt ?? null,
        config.lastError ?? null,
        timestamp,
      );

    return this.getById(config.providerId)!;
  }

  /** 若尚未存在對應 providerId，寫入預設設定（保留既有執行期調整與狀態） */
  ensureDefaults(defaults: readonly ProviderConfig[]): ProviderConfig[] {
    const timestamp = formatTaipeiIsoTimestamp(this.now());

    return runInTransaction(this.db, () => {
      const insertStmt = this.db.prepare(
        `INSERT OR IGNORE INTO provider_configs (
           provider_id, enabled, fetch_interval_minutes, weight,
           last_fetched_at, last_error, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const item of defaults) {
        const parsed = ProviderConfigSchema.safeParse(item);
        if (!parsed.success) {
          throw new DatabaseError(
            'INVALID_INPUT',
            `Invalid default provider config: ${parsed.error.message}`,
          );
        }
        const config = parsed.data;
        insertStmt.run(
          config.providerId,
          config.enabled ? 1 : 0,
          config.fetchIntervalMinutes,
          config.weight,
          config.lastFetchedAt ?? null,
          config.lastError ?? null,
          timestamp,
        );
      }

      return this.list();
    });
  }

  update(providerId: string, patch: UpdateProviderConfigInput): ProviderConfig | undefined {
    const timestamp = formatTaipeiIsoTimestamp(this.now());

    return runInTransaction(this.db, () => {
      const existing = this.getById(providerId);
      if (!existing) {
        return undefined;
      }

      const nextLastFetchedAt =
        patch.lastFetchedAt !== undefined
          ? (patch.lastFetchedAt ?? undefined)
          : existing.lastFetchedAt;
      const nextLastError =
        patch.lastError !== undefined ? (patch.lastError ?? undefined) : existing.lastError;

      const parsed = ProviderConfigSchema.safeParse({
        providerId: existing.providerId,
        enabled: patch.enabled ?? existing.enabled,
        fetchIntervalMinutes: patch.fetchIntervalMinutes ?? existing.fetchIntervalMinutes,
        weight: patch.weight ?? existing.weight,
        ...(nextLastFetchedAt !== undefined ? { lastFetchedAt: nextLastFetchedAt } : {}),
        ...(nextLastError !== undefined ? { lastError: nextLastError } : {}),
      });

      if (!parsed.success) {
        throw new DatabaseError(
          'INVALID_INPUT',
          `Invalid provider config update: ${parsed.error.message}`,
        );
      }

      const config = parsed.data;
      this.db
        .prepare(
          `UPDATE provider_configs
           SET enabled = ?, fetch_interval_minutes = ?, weight = ?,
               last_fetched_at = ?, last_error = ?, updated_at = ?
           WHERE provider_id = ?`,
        )
        .run(
          config.enabled ? 1 : 0,
          config.fetchIntervalMinutes,
          config.weight,
          config.lastFetchedAt ?? null,
          config.lastError ?? null,
          timestamp,
          providerId,
        );

      return this.getById(providerId)!;
    });
  }

  /** 記錄單一 Provider 成功抓取時間並清除先前錯誤 */
  recordFetchSuccess(providerId: string, fetchedAt?: string): ProviderConfig | undefined {
    const timestamp = fetchedAt ?? formatTaipeiIsoTimestamp(this.now());
    return this.update(providerId, {
      lastFetchedAt: timestamp,
      lastError: null,
    });
  }

  /** 記錄單一 Provider 抓取錯誤（保留上次成功時間 lastFetchedAt） */
  recordFetchError(providerId: string, errorMessage: string): ProviderConfig | undefined {
    return this.update(providerId, {
      lastError: errorMessage,
    });
  }

  /** 讀取資料庫中儲存之 Provider API Key（僅供後端內部使用，絕不直接回傳給前端） */
  getApiKey(providerId: string): string | undefined {
    const row = this.db
      .prepare('SELECT api_key FROM provider_configs WHERE provider_id = ?')
      .get(providerId) as unknown as { api_key: string | null } | undefined;

    const trimmed = row?.api_key?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  }

  /**
   * 寫入或清除 Provider API Key（傳入 null 或空字串時清除資料庫中儲存的金鑰）。
   * 更新金鑰時同時清除舊的 last_error，便於重新驗證與抓取。
   */
  setApiKey(providerId: string, apiKey: string | null): ProviderConfig | undefined {
    const timestamp = formatTaipeiIsoTimestamp(this.now());
    const normalized = apiKey?.trim() || null;

    return runInTransaction(this.db, () => {
      const existing = this.getById(providerId);
      if (!existing) {
        return undefined;
      }

      this.db
        .prepare(
          `UPDATE provider_configs
           SET api_key = ?, last_error = NULL, updated_at = ?
           WHERE provider_id = ?`,
        )
        .run(normalized, timestamp, providerId);

      return this.getById(providerId)!;
    });
  }

  delete(providerId: string): boolean {
    const result = this.db
      .prepare('DELETE FROM provider_configs WHERE provider_id = ?')
      .run(providerId);

    return Number(result.changes) > 0;
  }
}
