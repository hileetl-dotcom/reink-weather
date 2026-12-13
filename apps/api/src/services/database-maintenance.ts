import { formatTaipeiIsoTimestamp } from '@weather/core';
import { DEFAULT_SCHEDULE_EVENT_RETENTION_DAYS } from '../config.js';
import { runInTransaction, type WeatherDatabase } from '../db/index.js';

export const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const DEFAULT_MAINTENANCE_INTERVAL_MS = MS_PER_DAY;
/**
 * 預報快取過期後的寬限時間（24 小時）：
 * - 保留近期過期快取供上游 API 異常時 stale-while-error 降級使用
 * - 避免頻繁刪除再重建常駐預設地點的快取列（降低樹莓派 SD 卡寫入）
 * - 僅回收長時間未被查詢的一次性行程地點等廢棄快取
 */
export const DEFAULT_FORECAST_CACHE_GRACE_MS = MS_PER_DAY;

export interface DatabaseMaintenanceOptions {
  db: WeatherDatabase;
  /** 手動自訂行程（source = 'manual'）結束後保留天數；設為 0 表示停用行程回收 */
  scheduleEventRetentionDays?: number;
  /** 預報快取超過 expires_at 後的保留寬限毫秒數；設為 null 表示停用快取回收 */
  forecastCacheGraceMs?: number | null;
  /** 定期維護執行間隔毫秒數（預設 24 小時） */
  intervalMs?: number;
  /** 可注入時間函式，便於決定性測試 */
  now?: () => Date;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
}

export interface DatabaseMaintenanceRunResult {
  ranAt: string;
  deletedScheduleEvents: number;
  deletedForecastCache: number;
  /** 本次維護是否實際觸發 SQLite 寫入交易 */
  wroteToDisk: boolean;
}

/**
 * 樹莓派 SD 卡友善的每日低頻資料庫維護服務：
 * - 啟動時立即檢查一次，之後每 24 小時檢查一次
 * - 先以純讀取查詢確認是否有過期資料，無過期資料時零寫入、不開交易、不輸出多餘日誌
 * - 有過期資料時，將手動自訂行程回收與過期預報快取清理合併於單一交易內完成
 * - 絕不自動執行 VACUUM，避免重寫整個資料庫造成寫入放大
 */
export class DatabaseMaintenanceService {
  private readonly db: WeatherDatabase;
  private readonly scheduleEventRetentionDays: number;
  private readonly forecastCacheGraceMs: number | null;
  private readonly intervalMs: number;
  private readonly now: () => Date;
  private readonly logger: Pick<Console, 'log' | 'warn' | 'error'>;

  private started = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: DatabaseMaintenanceOptions) {
    this.db = options.db;
    const rawRetention =
      options.scheduleEventRetentionDays ?? DEFAULT_SCHEDULE_EVENT_RETENTION_DAYS;
    this.scheduleEventRetentionDays =
      Number.isInteger(rawRetention) && rawRetention >= 0
        ? rawRetention
        : DEFAULT_SCHEDULE_EVENT_RETENTION_DAYS;

    if (options.forecastCacheGraceMs === null) {
      this.forecastCacheGraceMs = null;
    } else if (
      options.forecastCacheGraceMs !== undefined &&
      Number.isFinite(options.forecastCacheGraceMs) &&
      options.forecastCacheGraceMs >= 0
    ) {
      this.forecastCacheGraceMs = Math.trunc(options.forecastCacheGraceMs);
    } else {
      this.forecastCacheGraceMs = DEFAULT_FORECAST_CACHE_GRACE_MS;
    }

    const rawInterval = options.intervalMs ?? DEFAULT_MAINTENANCE_INTERVAL_MS;
    this.intervalMs =
      Number.isFinite(rawInterval) && rawInterval >= 1_000
        ? Math.trunc(rawInterval)
        : DEFAULT_MAINTENANCE_INTERVAL_MS;

    this.now = options.now ?? (() => new Date());
    this.logger = options.logger ?? console;
  }

  getRetentionDays(): number {
    return this.scheduleEventRetentionDays;
  }

  isRunning(): boolean {
    return this.started;
  }

  /**
   * 執行單次維護檢查與回收（同步、冪等、無過期資料時零磁碟寫入）。
   */
  runMaintenance(): DatabaseMaintenanceRunResult {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const ranAt = formatTaipeiIsoTimestamp(nowDate);

    const eventCutoffMs =
      this.scheduleEventRetentionDays > 0
        ? nowMs - this.scheduleEventRetentionDays * MS_PER_DAY
        : null;
    const cacheCutoffDate =
      this.forecastCacheGraceMs !== null
        ? new Date(nowMs - this.forecastCacheGraceMs)
        : null;

    const hasExpiredEvents =
      eventCutoffMs !== null &&
      this.db.scheduleEvents.hasExpiredBefore(eventCutoffMs, { source: 'manual' });
    const hasExpiredCache =
      cacheCutoffDate !== null && this.db.forecastCache.hasExpired(cacheCutoffDate);

    if (!hasExpiredEvents && !hasExpiredCache) {
      return {
        ranAt,
        deletedScheduleEvents: 0,
        deletedForecastCache: 0,
        wroteToDisk: false,
      };
    }

    let deletedScheduleEvents = 0;
    let deletedForecastCache = 0;

    runInTransaction(this.db.db, () => {
      if (hasExpiredEvents && eventCutoffMs !== null) {
        deletedScheduleEvents = this.db.scheduleEvents.purgeExpiredBefore(eventCutoffMs, {
          source: 'manual',
        });
      }
      if (hasExpiredCache && cacheCutoffDate !== null) {
        deletedForecastCache = this.db.forecastCache.purgeExpired(cacheCutoffDate);
      }
    });

    const wroteToDisk = deletedScheduleEvents > 0 || deletedForecastCache > 0;
    if (wroteToDisk) {
      const parts: string[] = [];
      if (deletedScheduleEvents > 0) {
        parts.push(
          `${deletedScheduleEvents} expired manual schedule event(s) (retention=${this.scheduleEventRetentionDays}d)`,
        );
      }
      if (deletedForecastCache > 0) {
        parts.push(`${deletedForecastCache} stale forecast cache row(s)`);
      }
      this.logger.log(`[@weather/api] DB maintenance purged ${parts.join(', ')}`);
    }

    return {
      ranAt,
      deletedScheduleEvents,
      deletedForecastCache,
      wroteToDisk,
    };
  }

  /**
   * 啟動每日維護排程：立即執行一次啟動檢查，並排程後續每 24 小時執行。
   */
  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;

    if (this.scheduleEventRetentionDays === 0 && this.forecastCacheGraceMs === null) {
      return;
    }

    this.safeRunMaintenance();
    this.scheduleNext();
  }

  /** 停止定期維護排程 */
  stop(): void {
    this.started = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleNext(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.started) {
      return;
    }

    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.started) {
        return;
      }
      this.safeRunMaintenance();
      this.scheduleNext();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  private safeRunMaintenance(): void {
    try {
      this.runMaintenance();
    } catch (error) {
      this.logger.error(
        '[@weather/api] DB maintenance failed:',
        error instanceof Error ? error.message : error,
      );
    }
  }
}
