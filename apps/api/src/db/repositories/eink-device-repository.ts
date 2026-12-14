import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { formatTaipeiIsoTimestamp } from '@weather/core';
import {
  DEFAULT_EINK_KINDLE_DEVICE_ID,
  EinkDeviceSchema,
  getDefaultProfileForDriver,
  getEinkDriverCapabilities,
  type EinkDevice,
  type EinkDeviceDriverType,
  type EinkOperationMode,
  type KindlePullState,
} from '@weather/shared';
import { runInTransaction } from '../transaction.js';
import {
  DatabaseError,
  type CreateEinkDeviceInput,
  type RecordKindlePullErrorInput,
  type RecordKindlePullHeartbeatInput,
  type RecordKindlePullStoppedInput,
  type UpdateEinkDeviceInput,
} from '../types.js';

interface EinkDeviceRow {
  id: string;
  name: string;
  driver: string;
  device_profile_id: string;
  custom_width: number | null;
  custom_height: number | null;
  ssh_host: string | null;
  ssh_wifi_host: string | null;
  ssh_usb_host: string | null;
  fbink_bin: string | null;
  remote_dir: string | null;
  orientation: string;
  location_id: string | null;
  hours: number;
  frontlight: number;
  warmth: number | null;
  operation_mode: string;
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
  created_at: string;
  updated_at: string;
}

interface LegacyKindleRow {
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

function rowToEinkDevice(row: EinkDeviceRow): EinkDevice {
  return EinkDeviceSchema.parse({
    id: row.id,
    name: row.name,
    driver: row.driver,
    deviceProfileId: row.device_profile_id,
    ...(row.custom_width !== null ? { customWidth: row.custom_width } : {}),
    ...(row.custom_height !== null ? { customHeight: row.custom_height } : {}),
    ...(row.ssh_host !== null ? { sshHost: row.ssh_host } : {}),
    ...(row.ssh_wifi_host !== null ? { sshWifiHost: row.ssh_wifi_host } : {}),
    ...(row.ssh_usb_host !== null ? { sshUsbHost: row.ssh_usb_host } : {}),
    ...(row.fbink_bin !== null ? { fbinkBin: row.fbink_bin } : {}),
    ...(row.remote_dir !== null ? { remoteDir: row.remote_dir } : {}),
    orientation: row.orientation,
    ...(row.location_id !== null ? { locationId: row.location_id } : {}),
    hours: row.hours,
    frontlight: row.frontlight,
    ...(row.warmth !== null ? { warmth: row.warmth } : {}),
    operationMode: row.operation_mode,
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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function isLikelyUsbSshHost(host: string): boolean {
  return host.toLowerCase().includes('usb');
}

function resolveCreatedSshEndpoints(input: {
  driver: EinkDeviceDriverType;
  sshHost?: string;
  sshWifiHost?: string;
  sshUsbHost?: string;
}): { sshHost?: string; sshWifiHost?: string; sshUsbHost?: string } {
  let sshHost = input.sshHost?.trim() || undefined;
  let sshWifiHost = input.sshWifiHost?.trim() || undefined;
  let sshUsbHost = input.sshUsbHost?.trim() || undefined;

  if (sshHost && !sshWifiHost && !sshUsbHost) {
    if (isLikelyUsbSshHost(sshHost)) {
      sshUsbHost = sshHost;
    } else {
      sshWifiHost = sshHost;
    }
  }

  if (!sshHost) {
    sshHost =
      input.driver === 'kindle'
        ? (sshUsbHost ?? sshWifiHost)
        : (sshWifiHost ?? sshUsbHost);
  }

  return { sshHost, sshWifiHost, sshUsbHost };
}

function generateDeviceId(driver: EinkDeviceDriverType): string {
  const short = randomUUID().split('-')[0]!;
  return `${driver}-${short}`;
}

function defaultOperationModeForDriver(driver: EinkDeviceDriverType): EinkOperationMode {
  return driver === 'generic-pull' ? 'pull' : 'push';
}

function normalizeServerUrls(urls: readonly string[]): string[] {
  return [...new Set(urls.map((u) => u.trim().replace(/\/+$/, '')).filter((u) => u.length > 0))];
}

function assertDriverValueConstraints(device: {
  driver: EinkDeviceDriverType;
  deviceProfileId: string;
  customWidth?: number;
  customHeight?: number;
  frontlight: number;
  warmth?: number;
}): void {
  const caps = getEinkDriverCapabilities(device.driver);
  if (
    device.frontlight < caps.frontlightMin ||
    device.frontlight > Math.max(caps.frontlightMax, 0)
  ) {
    if (caps.canFrontlight) {
      throw new DatabaseError(
        'INVALID_INPUT',
        `frontlight must be between ${caps.frontlightMin} and ${caps.frontlightMax} for driver "${device.driver}"`,
      );
    }
  }
  if (device.warmth !== undefined && caps.canWarmth) {
    const min = caps.warmthMin ?? 0;
    const max = caps.warmthMax ?? 10;
    if (device.warmth < min || device.warmth > max) {
      throw new DatabaseError(
        'INVALID_INPUT',
        `warmth must be between ${min} and ${max} for driver "${device.driver}"`,
      );
    }
  }
  if (
    device.deviceProfileId === 'custom' &&
    (device.customWidth === undefined || device.customHeight === undefined)
  ) {
    throw new DatabaseError(
      'INVALID_INPUT',
      'customWidth and customHeight are required when deviceProfileId is "custom"',
    );
  }
}

export class EinkDeviceRepository {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;

  constructor(db: DatabaseSync, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  list(): EinkDevice[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM eink_devices
         ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, created_at ASC, id ASC`,
      )
      .all(DEFAULT_EINK_KINDLE_DEVICE_ID) as unknown as EinkDeviceRow[];
    return rows.map(rowToEinkDevice);
  }

  getById(id: string): EinkDevice | null {
    const trimmed = id.trim();
    if (!trimmed) {
      return null;
    }
    const row = this.db
      .prepare('SELECT * FROM eink_devices WHERE id = ?')
      .get(trimmed) as unknown as EinkDeviceRow | undefined;
    return row ? rowToEinkDevice(row) : null;
  }

  /**
   * 確保預設 Kindle 裝置（`kindle-default`）存在於 `eink_devices`。
   * - 若尚未建立且 `kindle_settings`（舊版單筆設定）存在資料，自動無痛匯入。
   * - 否則依 `defaults` 建立預設 Kindle Paperwhite 5 裝置。
   */
  ensureDefaultKindleDevice(defaults: { sshHost?: string } = {}): EinkDevice {
    const existing = this.getById(DEFAULT_EINK_KINDLE_DEVICE_ID);
    if (existing) {
      return existing;
    }

    return runInTransaction(this.db, () => {
      const recheck = this.getById(DEFAULT_EINK_KINDLE_DEVICE_ID);
      if (recheck) {
        return recheck;
      }

      const legacy = this.db
        .prepare('SELECT * FROM kindle_settings WHERE id = 1')
        .get() as unknown as LegacyKindleRow | undefined;
      const timestamp = formatTaipeiIsoTimestamp(this.now());

      if (legacy) {
        const legacyEndpoints = resolveCreatedSshEndpoints({
          driver: 'kindle',
          sshHost: legacy.host,
        });
        this.db
          .prepare(
            `INSERT OR IGNORE INTO eink_devices (
               id, name, driver, device_profile_id,
               ssh_host, ssh_wifi_host, ssh_usb_host, orientation, hours, frontlight, operation_mode,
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
             ) VALUES (
               ?, 'Kindle Paperwhite 5', 'kindle', 'kindle-pw5',
               ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?,
               ?, ?,
               ?, ?, ?,
               ?, ?, ?,
               ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?,
               ?, ?,
               ?, ?, ?,
               ?, ?,
               ?, ?
             )`,
          )
          .run(
            DEFAULT_EINK_KINDLE_DEVICE_ID,
            legacyEndpoints.sshHost ?? legacy.host,
            legacyEndpoints.sshWifiHost ?? null,
            legacyEndpoints.sshUsbHost ?? null,
            legacy.orientation,
            legacy.hours,
            legacy.frontlight,
            legacy.pull_state !== 'idle' ? 'pull' : 'push',
            legacy.auto_push_enabled,
            legacy.auto_push_interval_minutes,
            legacy.prevent_sleep_on_push,
            legacy.last_pushed_at,
            legacy.last_push_error,
            legacy.pull_state,
            legacy.pull_server_urls_json,
            legacy.pull_interval_seconds,
            legacy.pull_night_sleep_enabled,
            legacy.pull_night_start_hour,
            legacy.pull_night_end_hour,
            legacy.pull_show_footer_status,
            legacy.pull_max_failures,
            legacy.pull_stop_on_usb_replug,
            legacy.pull_last_heartbeat_at,
            legacy.pull_battery_level,
            legacy.pull_is_charging,
            legacy.pull_usb_online,
            legacy.pull_last_mode,
            legacy.pull_cycle_count,
            legacy.pull_wifi_reconnect_seconds,
            legacy.pull_expected_next_wake_at,
            legacy.pull_last_action,
            legacy.pull_consecutive_successes,
            legacy.pull_consecutive_failures,
            legacy.pull_last_error,
            legacy.pull_last_stopped_at,
            legacy.pull_last_stop_reason,
            legacy.updated_at || timestamp,
            legacy.updated_at || timestamp,
          );
      } else {
        const defaultEndpoints = resolveCreatedSshEndpoints({
          driver: 'kindle',
          sshHost: defaults.sshHost ?? 'kindle-usb',
        });
        this.db
          .prepare(
            `INSERT OR IGNORE INTO eink_devices (
               id, name, driver, device_profile_id,
               ssh_host, ssh_wifi_host, ssh_usb_host, orientation, hours, frontlight, operation_mode,
               created_at, updated_at
             ) VALUES (?, 'Kindle Paperwhite 5', 'kindle', 'kindle-pw5', ?, ?, ?, 'landscape-right', 36, 0, 'push', ?, ?)`,
          )
          .run(
            DEFAULT_EINK_KINDLE_DEVICE_ID,
            defaultEndpoints.sshHost ?? 'kindle-usb',
            defaultEndpoints.sshWifiHost ?? null,
            defaultEndpoints.sshUsbHost ?? null,
            timestamp,
            timestamp,
          );
      }

      return this.getById(DEFAULT_EINK_KINDLE_DEVICE_ID)!;
    });
  }

  create(input: CreateEinkDeviceInput): EinkDevice {
    const timestamp = formatTaipeiIsoTimestamp(this.now());
    const id = input.id?.trim() || generateDeviceId(input.driver);
    const deviceProfileId = input.deviceProfileId ?? getDefaultProfileForDriver(input.driver);
    const caps = getEinkDriverCapabilities(input.driver);
    const frontlight = caps.canFrontlight ? (input.frontlight ?? 0) : 0;
    const warmth = caps.canWarmth ? input.warmth : undefined;
    const operationMode = input.operationMode ?? defaultOperationModeForDriver(input.driver);
    const serverUrls = normalizeServerUrls(input.pullServerUrls ?? []);

    const sshEndpoints = caps.canSshControl
      ? resolveCreatedSshEndpoints({
          driver: input.driver,
          sshHost: input.sshHost,
          sshWifiHost: input.sshWifiHost,
          sshUsbHost: input.sshUsbHost,
        })
      : {};

    const parsed = EinkDeviceSchema.safeParse({
      id,
      name: input.name.trim(),
      driver: input.driver,
      deviceProfileId,
      ...(deviceProfileId === 'custom' && input.customWidth !== undefined
        ? { customWidth: input.customWidth }
        : {}),
      ...(deviceProfileId === 'custom' && input.customHeight !== undefined
        ? { customHeight: input.customHeight }
        : {}),
      ...(sshEndpoints.sshHost ? { sshHost: sshEndpoints.sshHost } : {}),
      ...(sshEndpoints.sshWifiHost ? { sshWifiHost: sshEndpoints.sshWifiHost } : {}),
      ...(sshEndpoints.sshUsbHost ? { sshUsbHost: sshEndpoints.sshUsbHost } : {}),
      ...(caps.canSshControl && input.fbinkBin?.trim() ? { fbinkBin: input.fbinkBin.trim() } : {}),
      ...(caps.canSshControl && input.remoteDir?.trim()
        ? { remoteDir: input.remoteDir.trim() }
        : {}),
      orientation: input.orientation ?? 'landscape-right',
      ...(input.locationId?.trim() ? { locationId: input.locationId.trim() } : {}),
      hours: input.hours ?? 36,
      frontlight,
      ...(warmth !== undefined ? { warmth } : {}),
      operationMode,
      autoPushEnabled: caps.canPush ? (input.autoPushEnabled ?? false) : false,
      autoPushIntervalMinutes: input.autoPushIntervalMinutes ?? 15,
      preventSleepOnPush: caps.canPush ? (input.preventSleepOnPush ?? false) : false,
      pullState: 'idle',
      pullServerUrls: serverUrls,
      pullIntervalSeconds: input.pullIntervalSeconds ?? 1800,
      pullNightSleepEnabled: input.pullNightSleepEnabled ?? true,
      pullNightStartHour: input.pullNightStartHour ?? 23,
      pullNightEndHour: input.pullNightEndHour ?? 7,
      pullShowFooterStatus: input.pullShowFooterStatus ?? true,
      pullMaxFailures: input.pullMaxFailures ?? 5,
      pullStopOnUsbReplug: input.pullStopOnUsbReplug ?? true,
      pullHeartbeat: {
        consecutiveSuccesses: 0,
        consecutiveFailures: 0,
      },
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    if (!parsed.success) {
      throw new DatabaseError('INVALID_INPUT', `Invalid e-ink device: ${parsed.error.message}`);
    }

    assertDriverValueConstraints(parsed.data);

    const record = parsed.data;
    return runInTransaction(this.db, () => {
      const existing = this.getById(record.id);
      if (existing) {
        throw new DatabaseError('DUPLICATE_RECORD', `E-ink device "${record.id}" already exists`);
      }

      this.db
        .prepare(
          `INSERT INTO eink_devices (
             id, name, driver, device_profile_id, custom_width, custom_height,
             ssh_host, ssh_wifi_host, ssh_usb_host, fbink_bin, remote_dir, orientation, location_id,
             hours, frontlight, warmth, operation_mode,
             auto_push_enabled, auto_push_interval_minutes, prevent_sleep_on_push,
             pull_state, pull_server_urls_json, pull_interval_seconds,
             pull_night_sleep_enabled, pull_night_start_hour, pull_night_end_hour,
             pull_show_footer_status, pull_max_failures, pull_stop_on_usb_replug,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.id,
          record.name,
          record.driver,
          record.deviceProfileId,
          record.customWidth ?? null,
          record.customHeight ?? null,
          record.sshHost ?? null,
          record.sshWifiHost ?? null,
          record.sshUsbHost ?? null,
          record.fbinkBin ?? null,
          record.remoteDir ?? null,
          record.orientation,
          record.locationId ?? null,
          record.hours,
          record.frontlight,
          record.warmth ?? null,
          record.operationMode,
          record.autoPushEnabled ? 1 : 0,
          record.autoPushIntervalMinutes,
          record.preventSleepOnPush ? 1 : 0,
          record.pullState,
          JSON.stringify(record.pullServerUrls),
          record.pullIntervalSeconds,
          record.pullNightSleepEnabled ? 1 : 0,
          record.pullNightStartHour,
          record.pullNightEndHour,
          record.pullShowFooterStatus ? 1 : 0,
          record.pullMaxFailures,
          record.pullStopOnUsbReplug ? 1 : 0,
          record.createdAt,
          record.updatedAt,
        );

      return this.getById(record.id)!;
    });
  }

  update(id: string, patch: UpdateEinkDeviceInput): EinkDevice | null {
    const timestamp = formatTaipeiIsoTimestamp(this.now());

    return runInTransaction(this.db, () => {
      const existing = this.getById(id);
      if (!existing) {
        return null;
      }

      const nextProfileId = patch.deviceProfileId ?? existing.deviceProfileId;
      const nextCustomWidth =
        nextProfileId !== 'custom'
          ? undefined
          : patch.customWidth !== undefined
            ? (patch.customWidth ?? undefined)
            : existing.customWidth;
      const nextCustomHeight =
        nextProfileId !== 'custom'
          ? undefined
          : patch.customHeight !== undefined
            ? (patch.customHeight ?? undefined)
            : existing.customHeight;
      let nextSshWifiHost =
        patch.sshWifiHost !== undefined
          ? (patch.sshWifiHost?.trim() || undefined)
          : existing.sshWifiHost;
      let nextSshUsbHost =
        patch.sshUsbHost !== undefined
          ? (patch.sshUsbHost?.trim() || undefined)
          : existing.sshUsbHost;
      let nextSshHost =
        patch.sshHost !== undefined ? (patch.sshHost?.trim() || undefined) : existing.sshHost;

      const endpointsExplicitlyPatched =
        patch.sshWifiHost !== undefined || patch.sshUsbHost !== undefined;
      if (endpointsExplicitlyPatched) {
        const candidates = [nextSshWifiHost, nextSshUsbHost].filter(
          (value): value is string => Boolean(value),
        );
        if (candidates.length === 0) {
          if (patch.sshHost === undefined) {
            nextSshHost = undefined;
          }
        } else if (!nextSshHost || !candidates.includes(nextSshHost)) {
          nextSshHost =
            existing.driver === 'kindle'
              ? (nextSshUsbHost ?? nextSshWifiHost)
              : (nextSshWifiHost ?? nextSshUsbHost);
        }
      } else if (patch.sshHost !== undefined && nextSshHost) {
        if (nextSshHost !== nextSshUsbHost && nextSshHost !== nextSshWifiHost) {
          if (isLikelyUsbSshHost(nextSshHost)) {
            nextSshUsbHost = nextSshHost;
          } else {
            nextSshWifiHost = nextSshHost;
          }
        }
      }

      const nextFbinkBin =
        patch.fbinkBin !== undefined ? (patch.fbinkBin?.trim() || undefined) : existing.fbinkBin;
      const nextRemoteDir =
        patch.remoteDir !== undefined
          ? (patch.remoteDir?.trim() || undefined)
          : existing.remoteDir;
      const nextLocationId =
        patch.locationId !== undefined
          ? (patch.locationId?.trim() || undefined)
          : existing.locationId;
      const nextWarmth =
        patch.warmth !== undefined ? (patch.warmth ?? undefined) : existing.warmth;
      const nextLastPushedAt =
        patch.lastPushedAt !== undefined
          ? (patch.lastPushedAt ?? undefined)
          : existing.lastPushedAt;
      const nextLastPushError =
        patch.lastPushError !== undefined
          ? (patch.lastPushError ?? undefined)
          : existing.lastPushError;
      const nextServerUrls =
        patch.pullServerUrls !== undefined
          ? normalizeServerUrls(patch.pullServerUrls)
          : existing.pullServerUrls;

      const parsed = EinkDeviceSchema.safeParse({
        ...existing,
        name: patch.name !== undefined ? patch.name.trim() : existing.name,
        deviceProfileId: nextProfileId,
        customWidth: nextCustomWidth,
        customHeight: nextCustomHeight,
        sshHost: nextSshHost,
        sshWifiHost: nextSshWifiHost,
        sshUsbHost: nextSshUsbHost,
        fbinkBin: nextFbinkBin,
        remoteDir: nextRemoteDir,
        orientation: patch.orientation ?? existing.orientation,
        locationId: nextLocationId,
        hours: patch.hours ?? existing.hours,
        frontlight: patch.frontlight ?? existing.frontlight,
        warmth: nextWarmth,
        operationMode: patch.operationMode ?? existing.operationMode,
        autoPushEnabled: patch.autoPushEnabled ?? existing.autoPushEnabled,
        autoPushIntervalMinutes:
          patch.autoPushIntervalMinutes ?? existing.autoPushIntervalMinutes,
        preventSleepOnPush: patch.preventSleepOnPush ?? existing.preventSleepOnPush,
        lastPushedAt: nextLastPushedAt,
        lastPushError: nextLastPushError,
        pullState: patch.pullState ?? existing.pullState,
        pullServerUrls: nextServerUrls,
        pullIntervalSeconds: patch.pullIntervalSeconds ?? existing.pullIntervalSeconds,
        pullNightSleepEnabled: patch.pullNightSleepEnabled ?? existing.pullNightSleepEnabled,
        pullNightStartHour: patch.pullNightStartHour ?? existing.pullNightStartHour,
        pullNightEndHour: patch.pullNightEndHour ?? existing.pullNightEndHour,
        pullShowFooterStatus: patch.pullShowFooterStatus ?? existing.pullShowFooterStatus,
        pullMaxFailures: patch.pullMaxFailures ?? existing.pullMaxFailures,
        pullStopOnUsbReplug: patch.pullStopOnUsbReplug ?? existing.pullStopOnUsbReplug,
        updatedAt: timestamp,
      });

      if (!parsed.success) {
        throw new DatabaseError(
          'INVALID_INPUT',
          `Invalid e-ink device update: ${parsed.error.message}`,
        );
      }

      assertDriverValueConstraints(parsed.data);

      const next = parsed.data;
      this.db
        .prepare(
          `UPDATE eink_devices
           SET name = ?, device_profile_id = ?, custom_width = ?, custom_height = ?,
               ssh_host = ?, ssh_wifi_host = ?, ssh_usb_host = ?, fbink_bin = ?, remote_dir = ?, orientation = ?, location_id = ?,
               hours = ?, frontlight = ?, warmth = ?, operation_mode = ?,
               auto_push_enabled = ?, auto_push_interval_minutes = ?, prevent_sleep_on_push = ?,
               last_pushed_at = ?, last_push_error = ?,
               pull_state = ?, pull_server_urls_json = ?, pull_interval_seconds = ?,
               pull_night_sleep_enabled = ?, pull_night_start_hour = ?, pull_night_end_hour = ?,
               pull_show_footer_status = ?, pull_max_failures = ?, pull_stop_on_usb_replug = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          next.name,
          next.deviceProfileId,
          next.customWidth ?? null,
          next.customHeight ?? null,
          next.sshHost ?? null,
          next.sshWifiHost ?? null,
          next.sshUsbHost ?? null,
          next.fbinkBin ?? null,
          next.remoteDir ?? null,
          next.orientation,
          next.locationId ?? null,
          next.hours,
          next.frontlight,
          next.warmth ?? null,
          next.operationMode,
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
          next.id,
        );

      return this.getById(next.id);
    });
  }

  delete(id: string): boolean {
    const result = this.db.prepare('DELETE FROM eink_devices WHERE id = ?').run(id.trim());
    return Number(result.changes) > 0;
  }

  recordPushSuccess(id: string, pushedAt?: string): EinkDevice | null {
    const timestamp = pushedAt ?? formatTaipeiIsoTimestamp(this.now());
    return this.update(id, {
      lastPushedAt: timestamp,
      lastPushError: null,
    });
  }

  recordPushError(id: string, errorMessage: string): EinkDevice | null {
    return this.update(id, {
      lastPushError: errorMessage.trim() || 'Unknown e-ink push error',
    });
  }

  markPullStarted(id: string, expectedNextWakeAt: string | null = null): EinkDevice | null {
    const timestamp = formatTaipeiIsoTimestamp(this.now());
    return runInTransaction(this.db, () => {
      if (!this.getById(id)) {
        return null;
      }
      this.db
        .prepare(
          `UPDATE eink_devices
           SET operation_mode = 'pull',
               pull_state = 'active',
               pull_expected_next_wake_at = ?,
               pull_consecutive_failures = 0,
               pull_last_error = NULL,
               pull_last_stop_reason = NULL,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(expectedNextWakeAt, timestamp, id);
      return this.getById(id);
    });
  }

  markPullStopping(id: string): EinkDevice | null {
    const timestamp = formatTaipeiIsoTimestamp(this.now());
    return runInTransaction(this.db, () => {
      if (!this.getById(id)) {
        return null;
      }
      this.db
        .prepare(
          `UPDATE eink_devices
           SET pull_state = 'stopping',
               updated_at = ?
           WHERE id = ?`,
        )
        .run(timestamp, id);
      return this.getById(id);
    });
  }

  recordPullHeartbeat(id: string, input: RecordKindlePullHeartbeatInput): EinkDevice | null {
    const timestamp = input.heartbeatAt ?? formatTaipeiIsoTimestamp(this.now());
    return runInTransaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT * FROM eink_devices WHERE id = ?')
        .get(id) as unknown as EinkDeviceRow | undefined;
      if (!existing) {
        return null;
      }

      const nextPullState = input.nextPullState ?? (existing.pull_state as KindlePullState);
      const nextExpectedWakeAt =
        input.expectedNextWakeAt !== undefined
          ? input.expectedNextWakeAt
          : existing.pull_expected_next_wake_at;
      const nextStopReason =
        input.lastStopReason !== undefined ? input.lastStopReason : existing.pull_last_stop_reason;
      const nextStoppedAt =
        input.lastStoppedAt !== undefined ? input.lastStoppedAt : existing.pull_last_stopped_at;

      this.db
        .prepare(
          `UPDATE eink_devices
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
           WHERE id = ?`,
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
          id,
        );

      return this.getById(id);
    });
  }

  recordPullStopped(id: string, input: RecordKindlePullStoppedInput = {}): EinkDevice | null {
    const timestamp = input.stoppedAt ?? formatTaipeiIsoTimestamp(this.now());
    return runInTransaction(this.db, () => {
      if (!this.getById(id)) {
        return null;
      }
      this.db
        .prepare(
          `UPDATE eink_devices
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
           WHERE id = ?`,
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
          id,
        );
      return this.getById(id);
    });
  }

  recordPullError(id: string, input: RecordKindlePullErrorInput): EinkDevice | null {
    const timestamp = input.recordedAt ?? formatTaipeiIsoTimestamp(this.now());
    return runInTransaction(this.db, () => {
      if (!this.getById(id)) {
        return null;
      }
      this.db
        .prepare(
          `UPDATE eink_devices
           SET pull_last_heartbeat_at = ?,
               pull_battery_level = COALESCE(?, pull_battery_level),
               pull_is_charging = COALESCE(?, pull_is_charging),
               pull_usb_online = COALESCE(?, pull_usb_online),
               pull_cycle_count = COALESCE(?, pull_cycle_count),
               pull_consecutive_failures = pull_consecutive_failures + 1,
               pull_last_error = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          timestamp,
          input.batteryLevel ?? null,
          input.isCharging !== undefined ? (input.isCharging ? 1 : 0) : null,
          input.usbOnline !== undefined ? (input.usbOnline ? 1 : 0) : null,
          input.cycleCount ?? null,
          input.error.trim() || 'Unknown e-ink pull error',
          timestamp,
          id,
        );
      return this.getById(id);
    });
  }
}
