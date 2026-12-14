import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from './migrations.js';
import { DefaultLocationRepository } from './repositories/default-location-repository.js';
import { EinkDeviceRepository } from './repositories/eink-device-repository.js';
import { ForecastCacheRepository } from './repositories/forecast-cache-repository.js';
import { KindleSettingsRepository } from './repositories/kindle-settings-repository.js';
import { ProviderConfigRepository } from './repositories/provider-config-repository.js';
import { ScheduleEventRepository } from './repositories/schedule-event-repository.js';
import type { OpenDatabaseOptions } from './types.js';

export const DEFAULT_DATABASE_PATH = './data/weather.sqlite';

export function resolveDatabasePath(explicitPath?: string): string {
  const candidate = explicitPath?.trim() || process.env.DATABASE_PATH?.trim();
  return candidate && candidate.length > 0 ? candidate : DEFAULT_DATABASE_PATH;
}

function isInMemoryPath(dbPath: string): boolean {
  return dbPath === ':memory:' || dbPath.startsWith('file::memory:');
}

export interface WeatherDatabase {
  readonly path: string;
  readonly db: DatabaseSync;
  readonly appliedMigrations: readonly number[];
  readonly defaultLocations: DefaultLocationRepository;
  readonly scheduleEvents: ScheduleEventRepository;
  readonly forecastCache: ForecastCacheRepository;
  readonly providerConfigs: ProviderConfigRepository;
  readonly kindleSettings: KindleSettingsRepository;
  readonly einkDevices: EinkDeviceRepository;
  close(): void;
}

/**
 * 開啟並自動遷移 SQLite 資料庫（基於 Node 24 內建 node:sqlite）：
 * - 支援檔案路徑（自動建立上層目錄並啟用 WAL 模式）與 `:memory:`（測試專用）
 * - 自動套用尚未執行的 Schema Migrations（冪等）
 */
export function createWeatherDatabase(options: OpenDatabaseOptions = {}): WeatherDatabase {
  const dbPath = resolveDatabasePath(options.path);
  const now = options.now ?? (() => new Date());

  if (!isInMemoryPath(dbPath)) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath, {
    enableForeignKeyConstraints: true,
    timeout: 5000,
  });

  if (!isInMemoryPath(dbPath)) {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }

  const appliedMigrations = runMigrations(db, now);

  return {
    path: dbPath,
    db,
    appliedMigrations,
    defaultLocations: new DefaultLocationRepository(db, now),
    scheduleEvents: new ScheduleEventRepository(db, now),
    forecastCache: new ForecastCacheRepository(db, now),
    providerConfigs: new ProviderConfigRepository(db, now),
    kindleSettings: new KindleSettingsRepository(db, now),
    einkDevices: new EinkDeviceRepository(db, now),
    close() {
      db.close();
    },
  };
}
