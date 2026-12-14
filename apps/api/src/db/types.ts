import type {
  EinkDeviceDriverType,
  EinkDeviceProfileRef,
  EinkOperationMode,
  EinkOrientation,
  EventSource,
  KindleOrientation,
  KindlePullAction,
  KindlePullState,
  KindleRenderMode,
  LocationRef,
  NormalizedForecastSlot,
} from '@weather/shared';

export type DatabaseErrorCode = 'INVALID_INPUT' | 'DUPLICATE_RECORD' | 'NOT_FOUND';

export class DatabaseError extends Error {
  readonly code: DatabaseErrorCode;

  constructor(code: DatabaseErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'DatabaseError';
    this.code = code;
  }
}

export interface OpenDatabaseOptions {
  /** SQLite 檔案路徑或 ':memory:'；未指定時讀取 process.env.DATABASE_PATH ?? './data/weather.sqlite' */
  path?: string;
  /** 可注入時間函式，便於決定性測試 */
  now?: () => Date;
}

export interface CreateDefaultLocationInput {
  id?: string;
  location: LocationRef;
  sortOrder?: number;
  isPrimary?: boolean;
}

export interface UpdateDefaultLocationInput {
  location?: LocationRef;
  sortOrder?: number;
  isPrimary?: boolean;
}

export interface CreateScheduleEventInput {
  id?: string;
  title: string;
  startTime: string;
  endTime: string;
  locationId?: string;
  rawLocationText?: string;
  source?: EventSource;
  externalEventId?: string;
}

export interface UpdateScheduleEventInput {
  title?: string;
  startTime?: string;
  endTime?: string;
  locationId?: string | null;
  rawLocationText?: string | null;
  source?: EventSource;
  externalEventId?: string | null;
}

export interface ListScheduleEventsFilter {
  /** 若提供，僅回傳與 [startTime, endTime) 重疊的行程 */
  startTime?: string;
  endTime?: string;
  source?: EventSource;
}

export interface ForecastCacheKey {
  provider: string;
  dataset: string;
  locationKey: string;
}

export interface SetForecastCacheInput extends ForecastCacheKey {
  slots: readonly NormalizedForecastSlot[];
  /** TTL（分鐘），與 expiresAt 二擇一；皆未指定時預設 30 分鐘 */
  ttlMinutes?: number;
  fetchedAt?: string;
  expiresAt?: string;
}

export interface ForecastCacheEntry extends ForecastCacheKey {
  slots: NormalizedForecastSlot[];
  fetchedAt: string;
  expiresAt: string;
  isExpired: boolean;
}

export interface UpsertProviderConfigInput {
  providerId: string;
  enabled?: boolean;
  fetchIntervalMinutes: number;
  weight?: number;
  lastFetchedAt?: string;
  lastError?: string;
}

export interface UpdateProviderConfigInput {
  enabled?: boolean;
  fetchIntervalMinutes?: number;
  weight?: number;
  lastFetchedAt?: string | null;
  lastError?: string | null;
}

export interface UpdateKindleSettingsInput {
  host?: string;
  orientation?: KindleOrientation;
  frontlight?: number;
  hours?: number;
  autoPushEnabled?: boolean;
  autoPushIntervalMinutes?: number;
  preventSleepOnPush?: boolean;
  lastPushedAt?: string | null;
  lastPushError?: string | null;
  pullState?: KindlePullState;
  pullServerUrls?: string[];
  pullIntervalSeconds?: number;
  pullNightSleepEnabled?: boolean;
  pullNightStartHour?: number;
  pullNightEndHour?: number;
  pullShowFooterStatus?: boolean;
  pullMaxFailures?: number;
  pullStopOnUsbReplug?: boolean;
}

export interface RecordKindlePullHeartbeatInput {
  heartbeatAt?: string;
  batteryLevel?: number;
  isCharging?: boolean;
  usbOnline?: boolean;
  mode?: KindleRenderMode;
  cycleCount?: number;
  wifiReconnectSeconds?: number;
  expectedNextWakeAt?: string | null;
  lastAction?: KindlePullAction;
  nextPullState?: KindlePullState;
  lastStopReason?: string | null;
  lastStoppedAt?: string | null;
}

export interface RecordKindlePullStoppedInput {
  stoppedAt?: string;
  reason?: string;
  batteryLevel?: number;
  isCharging?: boolean;
  usbOnline?: boolean;
  cycleCount?: number;
}

export interface RecordKindlePullErrorInput {
  recordedAt?: string;
  error: string;
  batteryLevel?: number;
  isCharging?: boolean;
  usbOnline?: boolean;
  cycleCount?: number;
}

export interface CreateEinkDeviceInput {
  id?: string;
  name: string;
  driver: EinkDeviceDriverType;
  deviceProfileId?: EinkDeviceProfileRef;
  customWidth?: number;
  customHeight?: number;
  sshHost?: string;
  sshWifiHost?: string;
  sshUsbHost?: string;
  fbinkBin?: string;
  remoteDir?: string;
  orientation?: EinkOrientation;
  locationId?: string;
  hours?: number;
  frontlight?: number;
  warmth?: number;
  operationMode?: EinkOperationMode;
  autoPushEnabled?: boolean;
  autoPushIntervalMinutes?: number;
  preventSleepOnPush?: boolean;
  pullServerUrls?: string[];
  pullIntervalSeconds?: number;
  pullNightSleepEnabled?: boolean;
  pullNightStartHour?: number;
  pullNightEndHour?: number;
  pullShowFooterStatus?: boolean;
  pullMaxFailures?: number;
  pullStopOnUsbReplug?: boolean;
}

export interface UpdateEinkDeviceInput {
  name?: string;
  deviceProfileId?: EinkDeviceProfileRef;
  customWidth?: number | null;
  customHeight?: number | null;
  sshHost?: string | null;
  sshWifiHost?: string | null;
  sshUsbHost?: string | null;
  fbinkBin?: string | null;
  remoteDir?: string | null;
  orientation?: EinkOrientation;
  locationId?: string | null;
  hours?: number;
  frontlight?: number;
  warmth?: number | null;
  operationMode?: EinkOperationMode;
  autoPushEnabled?: boolean;
  autoPushIntervalMinutes?: number;
  preventSleepOnPush?: boolean;
  lastPushedAt?: string | null;
  lastPushError?: string | null;
  pullState?: KindlePullState;
  pullServerUrls?: string[];
  pullIntervalSeconds?: number;
  pullNightSleepEnabled?: boolean;
  pullNightStartHour?: number;
  pullNightEndHour?: number;
  pullShowFooterStatus?: boolean;
  pullMaxFailures?: number;
  pullStopOnUsbReplug?: boolean;
}
