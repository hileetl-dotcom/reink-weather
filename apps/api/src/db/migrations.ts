import type { DatabaseSync } from 'node:sqlite';
import { formatTaipeiIsoTimestamp } from '@weather/core';
import { runInTransaction } from './transaction.js';

export interface DatabaseMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export const DATABASE_MIGRATIONS: readonly DatabaseMigration[] = [
  {
    version: 1,
    name: '001_initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS default_locations (
        id TEXT PRIMARY KEY,
        location_id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        country_code TEXT NOT NULL DEFAULT 'TW',
        county TEXT NOT NULL,
        township TEXT,
        lat REAL,
        lon REAL,
        sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
        is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_default_locations_single_primary
        ON default_locations (is_primary)
        WHERE is_primary = 1;

      CREATE INDEX IF NOT EXISTS idx_default_locations_sort
        ON default_locations (sort_order ASC, created_at ASC);

      CREATE TABLE IF NOT EXISTS schedule_events (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        start_time_ms INTEGER NOT NULL,
        end_time_ms INTEGER NOT NULL,
        location_id TEXT,
        raw_location_text TEXT,
        source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'google_calendar')),
        external_event_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (end_time_ms > start_time_ms)
      );

      CREATE INDEX IF NOT EXISTS idx_schedule_events_time_range
        ON schedule_events (start_time_ms ASC, end_time_ms ASC);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_schedule_events_external_source_id
        ON schedule_events (source, external_event_id)
        WHERE external_event_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS forecast_cache (
        provider TEXT NOT NULL,
        dataset TEXT NOT NULL,
        location_key TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        PRIMARY KEY (provider, dataset, location_key)
      );

      CREATE INDEX IF NOT EXISTS idx_forecast_cache_expires_at_ms
        ON forecast_cache (expires_at_ms ASC);

      CREATE TABLE IF NOT EXISTS provider_configs (
        provider_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        fetch_interval_minutes INTEGER NOT NULL CHECK (fetch_interval_minutes > 0),
        weight REAL NOT NULL DEFAULT 1.0 CHECK (weight >= 0),
        last_fetched_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: '002_kindle_settings',
    sql: `
      CREATE TABLE IF NOT EXISTS kindle_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        host TEXT NOT NULL DEFAULT 'kindle-usb',
        orientation TEXT NOT NULL DEFAULT 'landscape-right'
          CHECK (orientation IN ('landscape-right', 'landscape-left', 'portrait')),
        frontlight INTEGER NOT NULL DEFAULT 0 CHECK (frontlight >= 0 AND frontlight <= 24),
        hours INTEGER NOT NULL DEFAULT 36 CHECK (hours > 0 AND hours <= 168),
        auto_push_enabled INTEGER NOT NULL DEFAULT 0 CHECK (auto_push_enabled IN (0, 1)),
        auto_push_interval_minutes INTEGER NOT NULL DEFAULT 15
          CHECK (auto_push_interval_minutes >= 1 AND auto_push_interval_minutes <= 1440),
        prevent_sleep_on_push INTEGER NOT NULL DEFAULT 0 CHECK (prevent_sleep_on_push IN (0, 1)),
        last_pushed_at TEXT,
        last_push_error TEXT,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 3,
    name: '003_kindle_pull_mode',
    sql: `
      ALTER TABLE kindle_settings ADD COLUMN pull_state TEXT NOT NULL DEFAULT 'idle'
        CHECK (pull_state IN ('idle', 'active', 'stopping'));
      ALTER TABLE kindle_settings ADD COLUMN pull_server_urls_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE kindle_settings ADD COLUMN pull_interval_seconds INTEGER NOT NULL DEFAULT 1800
        CHECK (pull_interval_seconds >= 15 AND pull_interval_seconds <= 86400);
      ALTER TABLE kindle_settings ADD COLUMN pull_night_sleep_enabled INTEGER NOT NULL DEFAULT 1
        CHECK (pull_night_sleep_enabled IN (0, 1));
      ALTER TABLE kindle_settings ADD COLUMN pull_night_start_hour INTEGER NOT NULL DEFAULT 23
        CHECK (pull_night_start_hour >= 0 AND pull_night_start_hour <= 23);
      ALTER TABLE kindle_settings ADD COLUMN pull_night_end_hour INTEGER NOT NULL DEFAULT 7
        CHECK (pull_night_end_hour >= 0 AND pull_night_end_hour <= 23);
      ALTER TABLE kindle_settings ADD COLUMN pull_show_footer_status INTEGER NOT NULL DEFAULT 1
        CHECK (pull_show_footer_status IN (0, 1));
      ALTER TABLE kindle_settings ADD COLUMN pull_max_failures INTEGER NOT NULL DEFAULT 5
        CHECK (pull_max_failures >= 1 AND pull_max_failures <= 20);
      ALTER TABLE kindle_settings ADD COLUMN pull_stop_on_usb_replug INTEGER NOT NULL DEFAULT 1
        CHECK (pull_stop_on_usb_replug IN (0, 1));
      ALTER TABLE kindle_settings ADD COLUMN pull_last_heartbeat_at TEXT;
      ALTER TABLE kindle_settings ADD COLUMN pull_battery_level INTEGER;
      ALTER TABLE kindle_settings ADD COLUMN pull_is_charging INTEGER;
      ALTER TABLE kindle_settings ADD COLUMN pull_usb_online INTEGER;
      ALTER TABLE kindle_settings ADD COLUMN pull_last_mode TEXT;
      ALTER TABLE kindle_settings ADD COLUMN pull_cycle_count INTEGER;
      ALTER TABLE kindle_settings ADD COLUMN pull_wifi_reconnect_seconds INTEGER;
      ALTER TABLE kindle_settings ADD COLUMN pull_expected_next_wake_at TEXT;
      ALTER TABLE kindle_settings ADD COLUMN pull_last_action TEXT;
      ALTER TABLE kindle_settings ADD COLUMN pull_consecutive_successes INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE kindle_settings ADD COLUMN pull_consecutive_failures INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE kindle_settings ADD COLUMN pull_last_error TEXT;
      ALTER TABLE kindle_settings ADD COLUMN pull_last_stopped_at TEXT;
      ALTER TABLE kindle_settings ADD COLUMN pull_last_stop_reason TEXT;
    `,
  },
  {
    version: 4,
    name: '004_eink_devices',
    sql: `
      CREATE TABLE IF NOT EXISTS eink_devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        driver TEXT NOT NULL CHECK (driver IN ('kindle', 'kobo', 'generic-pull')),
        device_profile_id TEXT NOT NULL DEFAULT 'kindle-pw5',
        custom_width INTEGER CHECK (custom_width IS NULL OR (custom_width >= 400 AND custom_width <= 3000)),
        custom_height INTEGER CHECK (custom_height IS NULL OR (custom_height >= 400 AND custom_height <= 3000)),
        ssh_host TEXT,
        fbink_bin TEXT,
        remote_dir TEXT,
        orientation TEXT NOT NULL DEFAULT 'landscape-right'
          CHECK (orientation IN ('landscape-right', 'landscape-left', 'portrait')),
        location_id TEXT,
        hours INTEGER NOT NULL DEFAULT 36 CHECK (hours > 0 AND hours <= 168),
        frontlight INTEGER NOT NULL DEFAULT 0 CHECK (frontlight >= 0 AND frontlight <= 100),
        warmth INTEGER CHECK (warmth IS NULL OR (warmth >= 0 AND warmth <= 10)),
        operation_mode TEXT NOT NULL DEFAULT 'push'
          CHECK (operation_mode IN ('push', 'pull', 'standalone')),
        auto_push_enabled INTEGER NOT NULL DEFAULT 0 CHECK (auto_push_enabled IN (0, 1)),
        auto_push_interval_minutes INTEGER NOT NULL DEFAULT 15
          CHECK (auto_push_interval_minutes >= 1 AND auto_push_interval_minutes <= 1440),
        prevent_sleep_on_push INTEGER NOT NULL DEFAULT 0 CHECK (prevent_sleep_on_push IN (0, 1)),
        last_pushed_at TEXT,
        last_push_error TEXT,
        pull_state TEXT NOT NULL DEFAULT 'idle'
          CHECK (pull_state IN ('idle', 'active', 'stopping')),
        pull_server_urls_json TEXT NOT NULL DEFAULT '[]',
        pull_interval_seconds INTEGER NOT NULL DEFAULT 1800
          CHECK (pull_interval_seconds >= 15 AND pull_interval_seconds <= 86400),
        pull_night_sleep_enabled INTEGER NOT NULL DEFAULT 1 CHECK (pull_night_sleep_enabled IN (0, 1)),
        pull_night_start_hour INTEGER NOT NULL DEFAULT 23
          CHECK (pull_night_start_hour >= 0 AND pull_night_start_hour <= 23),
        pull_night_end_hour INTEGER NOT NULL DEFAULT 7
          CHECK (pull_night_end_hour >= 0 AND pull_night_end_hour <= 23),
        pull_show_footer_status INTEGER NOT NULL DEFAULT 1 CHECK (pull_show_footer_status IN (0, 1)),
        pull_max_failures INTEGER NOT NULL DEFAULT 5
          CHECK (pull_max_failures >= 1 AND pull_max_failures <= 20),
        pull_stop_on_usb_replug INTEGER NOT NULL DEFAULT 1 CHECK (pull_stop_on_usb_replug IN (0, 1)),
        pull_last_heartbeat_at TEXT,
        pull_battery_level INTEGER,
        pull_is_charging INTEGER,
        pull_usb_online INTEGER,
        pull_last_mode TEXT,
        pull_cycle_count INTEGER,
        pull_wifi_reconnect_seconds INTEGER,
        pull_expected_next_wake_at TEXT,
        pull_last_action TEXT,
        pull_consecutive_successes INTEGER NOT NULL DEFAULT 0,
        pull_consecutive_failures INTEGER NOT NULL DEFAULT 0,
        pull_last_error TEXT,
        pull_last_stopped_at TEXT,
        pull_last_stop_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_eink_devices_created_at
        ON eink_devices (created_at ASC);

      INSERT OR IGNORE INTO eink_devices (
        id, name, driver, device_profile_id,
        ssh_host, orientation, hours, frontlight, operation_mode,
        auto_push_enabled, auto_push_interval_minutes, prevent_sleep_on_push,
        last_pushed_at, last_push_error,
        pull_state, pull_server_urls_json, pull_interval_seconds,
        pull_night_sleep_enabled, pull_night_start_hour, pull_night_end_hour,
        pull_show_footer_status, pull_max_failures, pull_stop_on_usb_replug,
        pull_last_heartbeat_at, pull_battery_level, pull_is_charging, pull_usb_online,
        pull_last_mode, pull_cycle_count, pull_wifi_reconnect_seconds,
        pull_expected_next_wake_at, pull_last_action,
        pull_consecutive_successes, pull_consecutive_failures, pull_last_error,
        pull_last_stopped_at, pull_last_stop_reason,
        created_at, updated_at
      )
      SELECT
        'kindle-default', 'Kindle Paperwhite 5', 'kindle', 'kindle-pw5',
        host, orientation, hours, frontlight,
        CASE WHEN pull_state != 'idle' THEN 'pull' ELSE 'push' END,
        auto_push_enabled, auto_push_interval_minutes, prevent_sleep_on_push,
        last_pushed_at, last_push_error,
        pull_state, pull_server_urls_json, pull_interval_seconds,
        pull_night_sleep_enabled, pull_night_start_hour, pull_night_end_hour,
        pull_show_footer_status, pull_max_failures, pull_stop_on_usb_replug,
        pull_last_heartbeat_at, pull_battery_level, pull_is_charging, pull_usb_online,
        pull_last_mode, pull_cycle_count, pull_wifi_reconnect_seconds,
        pull_expected_next_wake_at, pull_last_action,
        pull_consecutive_successes, pull_consecutive_failures, pull_last_error,
        pull_last_stopped_at, pull_last_stop_reason,
        updated_at, updated_at
      FROM kindle_settings
      WHERE id = 1;
    `,
  },
  {
    version: 5,
    name: '005_eink_device_ssh_endpoints',
    sql: `
      ALTER TABLE eink_devices ADD COLUMN ssh_wifi_host TEXT;
      ALTER TABLE eink_devices ADD COLUMN ssh_usb_host TEXT;

      UPDATE eink_devices
      SET ssh_usb_host = ssh_host
      WHERE ssh_host IS NOT NULL
        AND lower(ssh_host) LIKE '%usb%';

      UPDATE eink_devices
      SET ssh_wifi_host = ssh_host
      WHERE ssh_host IS NOT NULL
        AND lower(ssh_host) NOT LIKE '%usb%';
    `,
  },
  {
    version: 6,
    name: '006_provider_api_key',
    sql: `
      ALTER TABLE provider_configs ADD COLUMN api_key TEXT;
    `,
  },
];

/**
 * 冪等執行所有尚未套用的 SQLite Schema Migrations。
 * 回傳本次新套用的版本號清單。
 */
export function runMigrations(
  db: DatabaseSync,
  now: () => Date = () => new Date(),
): number[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: number }>;
  const appliedVersions = new Set(appliedRows.map((row) => row.version));

  const newlyApplied: number[] = [];
  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  );

  for (const migration of DATABASE_MIGRATIONS) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    runInTransaction(db, () => {
      db.exec(migration.sql);
      insertMigration.run(migration.version, migration.name, formatTaipeiIsoTimestamp(now()));
    });

    newlyApplied.push(migration.version);
  }

  return newlyApplied;
}
