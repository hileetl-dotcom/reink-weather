import type { DatabaseSync } from 'node:sqlite';
import { formatTaipeiIsoTimestamp } from '@weather/core';
import {
  KindleSettingsSchema,
  type KindleOrientation,
  type KindlePullState,
  type KindleSettings,
} from '@weather/shared';
import { runInTransaction } from '../transaction.js';
import {
  DatabaseError,
  type RecordKindlePullErrorInput,
  type RecordKindlePullHeartbeatInput,
  type RecordKindlePullStoppedInput,
  type UpdateKindleSettingsInput,
} from '../types.js';

interface KindleSettingsRow {
  id: number;
  host: string;
  orientation: string;
  frontlight: number;
  hours: number;
  auto_push_enabled: number;
  auto_push_interval_minutes: number;
  prevent_sleep_on_push: number;
  last_pushed_at: string | null;
  last_push_error: string | null;
  pull_state: string;
  pull_server_urls_json: string;
  pull_interval_seconds: number;
  pull_night_sleep_enabled: number;
  pull_night_start_hour: number;
  pull_night_end_hour: number;
  pull_show_footer_status: number;
  pull_max_failures: number;
  pull_stop_on_usb_replug: number;
  pull_last_heartbeat_at: string | null;
  pull_battery_level: number | null;
  pull_is_charging: number | null;
  pull_usb_online: number | null;
  pull_last_mode: string | null;
  pull_cycle_count: number | null;
  pull_wifi_reconnect_seconds: number | null;
  pull_expected_next_wake_at: string | null;
  pull_last_action: string | null;
  pull_consecutive_successes: number;
  pull_consecutive_failures: number;
  pull_last_error: string | null;
  pull_last_stopped_at: string | null;
  pull_last_stop_reason: string | null;
  updated_at: string;
}

export interface DefaultKindleSettings {
  host: string;
  orientation: KindleOrientation;
  frontlight: number;
  hours: number;
  autoPushEnabled: boolean;
  autoPushIntervalMinutes: number;
  preventSleepOnPush: boolean;
  pullState: KindlePullState;
  pullServerUrls: string[];
  pullIntervalSeconds: number;
  pullNightSleepEnabled: boolean;
  pullNightStartHour: number;
  pullNightEndHour: number;
  pullShowFooterStatus: boolean;
  pullMaxFailures: number;
  pullStopOnUsbReplug: boolean;
}

export const DEFAULT_KINDLE_SETTINGS: DefaultKindleSettings = {
  host: 'kindle-usb',
  orientation: 'landscape-right',
  frontlight: 0,
  hours: 36,
  autoPushEnabled: false,
  autoPushIntervalMinutes: 15,
  preventSleepOnPush: false,
  pullState: 'idle',
  pullServerUrls: [],
  pullIntervalSeconds: 1800,
  pullNightSleepEnabled: true,
  pullNightStartHour: 23,
  pullNightEndHour: 7,
  pullShowFooterStatus: true,
  pullMaxFailures: 5,
  pullStopOnUsbReplug: true,
};

function parseServerUrlsJson(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim());
  } catch {
    return [];
  }
}

function rowToKindleSettings(row: KindleSettingsRow): KindleSettings {
  return KindleSettingsSchema.parse({
    host: row.host,
    orientation: row.orientation,
    frontlight: row.frontlight,
    hours: row.hours,
    autoPushEnabled: row.auto_push_enabled === 1,
    autoPushIntervalMinutes: row.auto_push_interval_minutes,
    preventSleepOnPush: row.prevent_sleep_on_push === 1,
    ...(row.last_pushed_at !== null ? { lastPushedAt: row.last_pushed_at } : {}),
    ...(row.last_push_error !== null ? { lastPushError: row.last_push_error } : {}),
    pullState: row.pull_state,
    pullServerUrls: parseServerUrlsJson(row.pull_server_urls_json),
    pullIntervalSeconds: row.pull_interval_seconds,
    pullNightSleepEnabled: row.pull_night_sleep_enabled === 1,
    pullNightStartHour: row.pull_night_start_hour,
    pullNightEndHour: row.pull_night_end_hour,
    pullShowFooterStatus: row.pull_show_footer_status === 1,
    pullMaxFailures: row.pull_max_failures,
    pullStopOnUsbReplug: row.pull_stop_on_usb_replug === 1,
    pullHeartbeat: {
      ...(row.pull_last_heartbeat_at !== null ? { lastHeartbeatAt: row.pull_last_heartbeat_at } : {}),
      ...(row.pull_battery_level !== null ? { batteryLevel: row.pull_battery_level } : {}),
      ...(row.pull_is_charging !== null ? { isCharging: row.pull_is_charging === 1 } : {}),
      ...(row.pull_usb_online !== null ? { usbOnline: row.pull_usb_online === 1 } : {}),
      ...(row.pull_last_mode !== null ? { mode: row.pull_last_mode } : {}),
      ...(row.pull_cycle_count !== null ? { cycleCount: row.pull_cycle_count } : {}),
      ...(row.pull_wifi_reconnect_seconds !== null
        ? { wifiReconnectSeconds: row.pull_wifi_reconnect_seconds }
        : {}),
      ...(row.pull_expected_next_wake_at !== null
        ? { expectedNextWakeAt: row.pull_expected_next_wake_at }
        : {}),
      ...(row.pull_last_action !== null ? { lastAction: row.pull_last_action } : {}),
      consecutiveSuccesses: row.pull_consecutive_successes,
      consecutiveFailures: row.pull_consecutive_failures,
      ...(row.pull_last_error !== null ? { lastError: row.pull_last_error } : {}),
      ...(row.pull_last_stopped_at !== null ? { lastStoppedAt: row.pull_last_stopped_at } : {}),
      ...(row.pull_last_stop_reason !== null ? { lastStopReason: row.pull_last_stop_reason } : {}),
    },
    updatedAt: row.updated_at,
  });
}

export class KindleSettingsRepository {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;

  constructor(db: DatabaseSync, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  private ensureRow(defaults: Partial<DefaultKindleSettings> = {}): KindleSettingsRow {
    const existing = this.db
      .prepare('SELECT * FROM kindle_settings WHERE id = 1')
      .get() as unknown as KindleSettingsRow | undefined;
    if (existing) {
      return existing;
    }

    const timestamp = formatTaipeiIsoTimestamp(this.now());
    const merged: DefaultKindleSettings = {
      ...DEFAULT_KINDLE_SETTINGS,
      ...defaults,
    };

    this.db
      .prepare(
        `INSERT OR IGNORE INTO kindle_settings (
           id, host, orientation, frontlight, hours,
           auto_push_enabled, auto_push_interval_minutes, prevent_sleep_on_push,
           last_pushed_at, last_push_error,
           pull_state, pull_server_urls_json, pull_interval_seconds,
           pull_night_sleep_enabled, pull_night_start_hour, pull_night_end_hour,
           pull_show_footer_status, pull_max_failures, pull_stop_on_usb_replug,
           updated_at
         ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        merged.host,
        merged.orientation,
        merged.frontlight,
        merged.hours,
        merged.autoPushEnabled ? 1 : 0,
        merged.autoPushIntervalMinutes,
        merged.preventSleepOnPush ? 1 : 0,
        merged.pullState,
        JSON.stringify(merged.pullServerUrls),
        merged.pullIntervalSeconds,
        merged.pullNightSleepEnabled ? 1 : 0,
        merged.pullNightStartHour,
        merged.pullNightEndHour,
        merged.pullShowFooterStatus ? 1 : 0,
        merged.pullMaxFailures,
        merged.pullStopOnUsbReplug ? 1 : 0,
        timestamp,
      );

    return this.db
      .prepare('SELECT * FROM kindle_settings WHERE id = 1')
      .get() as unknown as KindleSettingsRow;
  }

  get(defaults?: Partial<DefaultKindleSettings>): KindleSettings {
    return rowToKindleSettings(this.ensureRow(defaults));
  }

  update(patch: UpdateKindleSettingsInput): KindleSettings {
    const timestamp = formatTaipeiIsoTimestamp(this.now());

    return runInTransaction(this.db, () => {
      const existing = this.get();

      const nextLastPushedAt =
        patch.lastPushedAt !== undefined
          ? (patch.lastPushedAt ?? undefined)
          : existing.lastPushedAt;
      const nextLastPushError =
        patch.lastPushError !== undefined
          ? (patch.lastPushError ?? undefined)
          : existing.lastPushError;

      const normalizedServerUrls =
        patch.pullServerUrls !== undefined
          ? patch.pullServerUrls.map((url) => url.trim().replace(/\/+$/, ''))
          : existing.pullServerUrls;

      const parsed = KindleSettingsSchema.safeParse({
        host: patch.host !== undefined ? patch.host.trim() : existing.host,
        orientation: patch.orientation ?? existing.orientation,
        frontlight: patch.frontlight ?? existing.frontlight,
        hours: patch.hours ?? existing.hours,
        autoPushEnabled: patch.autoPushEnabled ?? existing.autoPushEnabled,
        autoPushIntervalMinutes:
          patch.autoPushIntervalMinutes ?? existing.autoPushIntervalMinutes,
        preventSleepOnPush: patch.preventSleepOnPush ?? existing.preventSleepOnPush,
        ...(nextLastPushedAt !== undefined ? { lastPushedAt: nextLastPushedAt } : {}),
        ...(nextLastPushError !== undefined ? { lastPushError: nextLastPushError } : {}),
        pullState: patch.pullState ?? existing.pullState,
        pullServerUrls: normalizedServerUrls,
        pullIntervalSeconds: patch.pullIntervalSeconds ?? existing.pullIntervalSeconds,
        pullNightSleepEnabled: patch.pullNightSleepEnabled ?? existing.pullNightSleepEnabled,
        pullNightStartHour: patch.pullNightStartHour ?? existing.pullNightStartHour,
        pullNightEndHour: patch.pullNightEndHour ?? existing.pullNightEndHour,
        pullShowFooterStatus: patch.pullShowFooterStatus ?? existing.pullShowFooterStatus,
        pullMaxFailures: patch.pullMaxFailures ?? existing.pullMaxFailures,
        pullStopOnUsbReplug: patch.pullStopOnUsbReplug ?? existing.pullStopOnUsbReplug,
        pullHeartbeat: existing.pullHeartbeat,
        updatedAt: timestamp,
      });

      if (!parsed.success) {
        throw new DatabaseError(
          'INVALID_INPUT',
          `Invalid Kindle settings update: ${parsed.error.message}`,
        );
      }

      const next = parsed.data;
      this.db
        .prepare(
          `UPDATE kindle_settings
           SET host = ?, orientation = ?, frontlight = ?, hours = ?,
               auto_push_enabled = ?, auto_push_interval_minutes = ?, prevent_sleep_on_push = ?,
               last_pushed_at = ?, last_push_error = ?,
               pull_state = ?, pull_server_urls_json = ?, pull_interval_seconds = ?,
               pull_night_sleep_enabled = ?, pull_night_start_hour = ?, pull_night_end_hour = ?,
               pull_show_footer_status = ?, pull_max_failures = ?, pull_stop_on_usb_replug = ?,
               updated_at = ?
           WHERE id = 1`,
        )
        .run(
          next.host,
          next.orientation,
          next.frontlight,
          next.hours,
          next.autoPushEnabled ? 1 : 0,
          next.autoPushIntervalMinutes,
          next.preventSleepOnPush ? 1 : 0,
          next.lastPushedAt ?? null,
          next.lastPushError ?? null,
          next.pullState,
          JSON.stringify(next.pullServerUrls),
          next.pullIntervalSeconds,
          next.pullNightSleepEnabled ? 1 : 0,
          next.pullNightStartHour,
          next.pullNightEndHour,
          next.pullShowFooterStatus ? 1 : 0,
          next.pullMaxFailures,
          next.pullStopOnUsbReplug ? 1 : 0,
          next.updatedAt,
        );

      return this.get();
    });
  }

  recordPushSuccess(pushedAt?: string): KindleSettings {
    const timestamp = pushedAt ?? formatTaipeiIsoTimestamp(this.now());
    return this.update({
      lastPushedAt: timestamp,
      lastPushError: null,
    });
  }

  recordPushError(errorMessage: string): KindleSettings {
    return this.update({
      lastPushError: errorMessage.trim() || 'Unknown Kindle push error',
    });
  }

  markPullStarted(expectedNextWakeAt: string | null = null): KindleSettings {
    const timestamp = formatTaipeiIsoTimestamp(this.now());
    return runInTransaction(this.db, () => {
      this.ensureRow();
      this.db
        .prepare(
          `UPDATE kindle_settings
           SET pull_state = 'active',
               pull_expected_next_wake_at = ?,
               pull_consecutive_failures = 0,
               pull_last_error = NULL,
               pull_last_stop_reason = NULL,
               updated_at = ?
           WHERE id = 1`,
        )
        .run(expectedNextWakeAt, timestamp);
      return this.get();
    });
  }

  markPullStopping(): KindleSettings {
    const timestamp = formatTaipeiIsoTimestamp(this.now());
    return runInTransaction(this.db, () => {
      this.ensureRow();
      this.db
        .prepare(
          `UPDATE kindle_settings
           SET pull_state = 'stopping',
               updated_at = ?
           WHERE id = 1`,
        )
        .run(timestamp);
      return this.get();
    });
  }

  recordPullHeartbeat(input: RecordKindlePullHeartbeatInput): KindleSettings {
    const timestamp = input.heartbeatAt ?? formatTaipeiIsoTimestamp(this.now());
    return runInTransaction(this.db, () => {
      const row = this.ensureRow();
      const nextPullState = input.nextPullState ?? (row.pull_state as KindlePullState);
      const nextExpectedWakeAt =
        input.expectedNextWakeAt !== undefined
          ? input.expectedNextWakeAt
          : row.pull_expected_next_wake_at;
      const nextStopReason =
        input.lastStopReason !== undefined ? input.lastStopReason : row.pull_last_stop_reason;
      const nextStoppedAt =
        input.lastStoppedAt !== undefined ? input.lastStoppedAt : row.pull_last_stopped_at;

      this.db
        .prepare(
          `UPDATE kindle_settings
           SET pull_state = ?,
               pull_last_heartbeat_at = ?,
               pull_battery_level = COALESCE(?, pull_battery_level),
               pull_is_charging = COALESCE(?, pull_is_charging),
               pull_usb_online = COALESCE(?, pull_usb_online),
               pull_last_mode = COALESCE(?, pull_last_mode),
               pull_cycle_count = COALESCE(?, pull_cycle_count),
               pull_wifi_reconnect_seconds = COALESCE(?, pull_wifi_reconnect_seconds),
               pull_expected_next_wake_at = ?,
               pull_last_action = COALESCE(?, pull_last_action),
               pull_consecutive_successes = pull_consecutive_successes + 1,
               pull_consecutive_failures = 0,
               pull_last_error = NULL,
               pull_last_stopped_at = ?,
               pull_last_stop_reason = ?,
               updated_at = ?
           WHERE id = 1`,
        )
        .run(
          nextPullState,
          timestamp,
          input.batteryLevel ?? null,
          input.isCharging !== undefined ? (input.isCharging ? 1 : 0) : null,
          input.usbOnline !== undefined ? (input.usbOnline ? 1 : 0) : null,
          input.mode ?? null,
          input.cycleCount ?? null,
          input.wifiReconnectSeconds ?? null,
          nextExpectedWakeAt,
          input.lastAction ?? null,
          nextStoppedAt,
          nextStopReason,
          timestamp,
        );

      return this.get();
    });
  }

  recordPullStopped(input: RecordKindlePullStoppedInput = {}): KindleSettings {
    const timestamp = input.stoppedAt ?? formatTaipeiIsoTimestamp(this.now());
    return runInTransaction(this.db, () => {
      this.ensureRow();
      this.db
        .prepare(
          `UPDATE kindle_settings
           SET pull_state = 'idle',
               pull_last_heartbeat_at = ?,
               pull_battery_level = COALESCE(?, pull_battery_level),
               pull_is_charging = COALESCE(?, pull_is_charging),
               pull_usb_online = COALESCE(?, pull_usb_online),
               pull_cycle_count = COALESCE(?, pull_cycle_count),
               pull_expected_next_wake_at = NULL,
               pull_last_action = 'stop',
               pull_last_stopped_at = ?,
               pull_last_stop_reason = ?,
               updated_at = ?
           WHERE id = 1`,
        )
        .run(
          timestamp,
          input.batteryLevel ?? null,
          input.isCharging !== undefined ? (input.isCharging ? 1 : 0) : null,
          input.usbOnline !== undefined ? (input.usbOnline ? 1 : 0) : null,
          input.cycleCount ?? null,
          timestamp,
          input.reason?.trim() || 'stopped',
          timestamp,
        );
      return this.get();
    });
  }

  recordPullError(input: RecordKindlePullErrorInput): KindleSettings {
    const timestamp = input.recordedAt ?? formatTaipeiIsoTimestamp(this.now());
    return runInTransaction(this.db, () => {
      this.ensureRow();
      this.db
        .prepare(
          `UPDATE kindle_settings
           SET pull_last_heartbeat_at = ?,
               pull_battery_level = COALESCE(?, pull_battery_level),
               pull_is_charging = COALESCE(?, pull_is_charging),
               pull_usb_online = COALESCE(?, pull_usb_online),
               pull_cycle_count = COALESCE(?, pull_cycle_count),
               pull_consecutive_failures = pull_consecutive_failures + 1,
               pull_last_error = ?,
               updated_at = ?
           WHERE id = 1`,
        )
        .run(
          timestamp,
          input.batteryLevel ?? null,
          input.isCharging !== undefined ? (input.isCharging ? 1 : 0) : null,
          input.usbOnline !== undefined ? (input.usbOnline ? 1 : 0) : null,
          input.cycleCount ?? null,
          input.error.trim() || 'Unknown Kindle pull error',
          timestamp,
        );
      return this.get();
    });
  }
}
