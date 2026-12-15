import type {
  EinkDevice,
  EinkDeviceCapabilities,
  EinkDeviceDriverType,
  EinkDeviceStatus,
} from '@weather/shared';
import {
  DEFAULT_KINDLE_ALLOWED_HOSTS,
  KindleControlError,
  isSafeKindleHostToken,
  type KindleSshExecOptions,
  type KindleSshExecResult,
  type KindleSshRunner,
} from '../kindle-controller.js';

export type EinkSshExecOptions = KindleSshExecOptions;
export type EinkSshExecResult = KindleSshExecResult;
export type EinkSshRunner = KindleSshRunner;

export const DEFAULT_EINK_ALLOWED_HOSTS = [
  ...DEFAULT_KINDLE_ALLOWED_HOSTS,
  'kobo',
  'kobo-clara2e',
  'kobo-clara-2e',
] as const;

export const SAFE_BIN_PATH_PATTERN = /^[a-zA-Z0-9/_.-]+$/;

export type EinkControlErrorCode =
  | 'EINK_CONTROL_DISABLED'
  | 'EINK_HOST_NOT_ALLOWED'
  | 'EINK_INVALID_CONFIG'
  | 'EINK_PREFLIGHT_FAILED'
  | 'EINK_OPERATION_NOT_SUPPORTED'
  | 'EINK_SSH_TIMEOUT'
  | 'EINK_SSH_ERROR'
  | 'KINDLE_CONTROL_DISABLED'
  | 'KINDLE_HOST_NOT_ALLOWED'
  | 'KINDLE_INVALID_CONFIG'
  | 'KINDLE_SSH_TIMEOUT'
  | 'KINDLE_SSH_ERROR';

export class EinkControlError extends Error {
  readonly code: EinkControlErrorCode;
  readonly host?: string;
  readonly deviceId?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    code: EinkControlErrorCode,
    message: string,
    options?: {
      host?: string;
      deviceId?: string;
      details?: Record<string, unknown>;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'EinkControlError';
    this.code = code;
    this.host = options?.host;
    this.deviceId = options?.deviceId;
    this.details = options?.details;
  }
}

/**
 * 判斷環境變數是否顯式啟用嚴格 SSH 主機白名單限制。
 * - 未設定 `EINK_ALLOWED_HOSTS` 與 `KINDLE_ALLOWED_HOSTS` 時回傳 `false`（允許任意通過安全字元檢查的 SSH 主機別名或 IP）。
 * - 若 `EINK_ALLOWED_HOSTS` 顯式設為 `*`，視為明確不限制（回傳 `false`）。
 */
export function isExplicitHostAllowlistConfigured(
  einkRaw: string | undefined,
  kindleRaw?: string | undefined,
): boolean {
  const trimmedEink = einkRaw?.trim();
  if (trimmedEink === '*') {
    return false;
  }
  const trimmedKindle = kindleRaw?.trim();
  return Boolean(trimmedEink || trimmedKindle);
}

/**
 * 合併 `EINK_ALLOWED_HOSTS` 與既有 `KINDLE_ALLOWED_HOSTS`（100% 向後相容）。
 * 兩者皆未設定（或設為 `*`）時回傳內建預設清單（`kindle-usb`, `kindle`, `kobo`, `kobo-clara2e`, `kobo-clara-2e`）。
 */
export function parseAllowedEinkHosts(
  einkRaw: string | undefined,
  kindleRaw?: string | undefined,
): string[] {
  const normalizedEink = einkRaw?.trim() === '*' ? undefined : einkRaw;
  const combined = [normalizedEink, kindleRaw]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(',');

  if (!combined) {
    return [...DEFAULT_EINK_ALLOWED_HOSTS];
  }

  const hosts = combined
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && isSafeKindleHostToken(item));

  const unique = [...new Set(hosts)];
  return unique.length > 0 ? unique : [...DEFAULT_EINK_ALLOWED_HOSTS];
}

export function isSafeRemotePath(path: string): boolean {
  return SAFE_BIN_PATH_PATTERN.test(path);
}

export function parseKeyValueLines(stdout: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const idx = line.indexOf('=');
    if (idx <= 0) {
      continue;
    }
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    result[key] = val;
  }
  return result;
}

export function parseOptionalIntInRange(
  raw: string | undefined,
  min: number,
  max: number,
): number | undefined {
  if (!raw) {
    return undefined;
  }
  const match = raw.match(/-?\d+/);
  if (!match) {
    return undefined;
  }
  const num = Number(match[0]);
  if (!Number.isInteger(num) || num < min || num > max) {
    return undefined;
  }
  return num;
}

export function parseOptionalFlag(raw: string | undefined): boolean | undefined {
  if (!raw) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true') {
    return true;
  }
  if (normalized === '0' || normalized === 'false') {
    return false;
  }
  return undefined;
}

export function toKindleControlError(error: unknown): KindleControlError {
  if (error instanceof KindleControlError) {
    return error;
  }
  if (error instanceof EinkControlError) {
    const mapCode = (): KindleControlError['code'] => {
      switch (error.code) {
        case 'EINK_CONTROL_DISABLED':
        case 'KINDLE_CONTROL_DISABLED':
          return 'KINDLE_CONTROL_DISABLED';
        case 'EINK_HOST_NOT_ALLOWED':
        case 'KINDLE_HOST_NOT_ALLOWED':
          return 'KINDLE_HOST_NOT_ALLOWED';
        case 'EINK_INVALID_CONFIG':
        case 'EINK_OPERATION_NOT_SUPPORTED':
        case 'KINDLE_INVALID_CONFIG':
          return 'KINDLE_INVALID_CONFIG';
        case 'EINK_SSH_TIMEOUT':
        case 'KINDLE_SSH_TIMEOUT':
          return 'KINDLE_SSH_TIMEOUT';
        default:
          return 'KINDLE_SSH_ERROR';
      }
    };
    return new KindleControlError(mapCode(), error.message, {
      host: error.host,
      cause: error,
    });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new KindleControlError('KINDLE_SSH_ERROR', message, { cause: error });
}

export interface EinkDriverContext {
  device: EinkDevice;
  host: string;
  fbinkBin: string;
  remoteDir: string;
  execSsh: (host: string, remoteCommand: string, stdin?: Buffer) => Promise<EinkSshExecResult>;
  now: () => Date;
}

export interface EinkDriverPullStartConfig {
  serverUrls: readonly string[];
  defaultIntervalSeconds: number;
  frontlight: number;
  warmth?: number;
  maxCycles: number;
  maxFailures: number;
  stopOnUsbReplug: boolean;
}

export interface EinkDeviceDriver {
  readonly type: EinkDeviceDriverType;
  readonly capabilities: EinkDeviceCapabilities;
  readonly defaultFbinkBin: string;
  readonly defaultRemoteDir: string;

  getStatus(ctx: EinkDriverContext): Promise<EinkDeviceStatus>;

  pushPng(
    ctx: EinkDriverContext,
    png: Buffer,
    options: { preventSleep: boolean },
  ): Promise<{ wokeFromState?: string }>;

  enterKiosk(
    ctx: EinkDriverContext,
    options: { light: number; warmth?: number },
  ): Promise<void>;

  restore(ctx: EinkDriverContext): Promise<{ hotRestored: boolean; message: string }>;

  setLight(
    ctx: EinkDriverContext,
    options: { light?: number; warmth?: number },
  ): Promise<void>;

  startPullMode(ctx: EinkDriverContext, config: EinkDriverPullStartConfig): Promise<void>;

  stopPullModeImmediate(ctx: EinkDriverContext): Promise<{ message: string }>;
}
