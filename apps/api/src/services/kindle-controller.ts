import { spawn } from 'node:child_process';
import { formatTaipeiIsoTimestamp } from '@weather/core';
import {
  KindleDeviceStatusSchema,
  KindleFrontlightResponseSchema,
  KindleKioskResponseSchema,
  KindlePullReportResponseSchema,
  KindlePullStartResponseSchema,
  KindlePullStopResponseSchema,
  KindlePushResponseSchema,
  KindleRestoreResponseSchema,
  KindleSettingsResponseSchema,
  type KindleDeviceMode,
  type KindleDeviceStatus,
  type KindleFrontlightRequest,
  type KindleFrontlightResponse,
  type KindleKioskRequest,
  type KindleKioskResponse,
  type KindleOrientation,
  type KindlePullAction,
  type KindlePullReportRequest,
  type KindlePullReportResponse,
  type KindlePullStartRequest,
  type KindlePullStartResponse,
  type KindlePullState,
  type KindlePullStopRequest,
  type KindlePullStopResponse,
  type KindlePushRequest,
  type KindlePushResponse,
  type KindleRestoreRequest,
  type KindleRestoreResponse,
  type KindleSettingsResponse,
  type SynthesizedForecastResponse,
  type UpdateKindleSettingsRequest,
} from '@weather/shared';
import type { WeatherDatabase } from '../db/index.js';
import {
  renderKindleWeatherPng,
  type KindlePngRenderOptions,
  type RenderedKindlePng,
} from '../render/index.js';
import type { ForecastService } from './forecast-service.js';
import {
  computeNextPullRefreshSeconds,
  discoverSuggestedServerUrls,
  isPullHeartbeatOverdue,
} from './kindle-pull-schedule.js';
import {
  DEFAULT_KINDLE_PULL_PID_FILE,
  DEFAULT_KINDLE_PULL_REMOTE_DIR,
  buildKindlePullConfigScript,
  buildKindlePullLoopScript,
} from './kindle-pull-script.js';

export const DEFAULT_KINDLE_ALLOWED_HOSTS = ['kindle-usb', 'kindle'] as const;
export const DEFAULT_KINDLE_FBINK_BIN = '/var/local/kmc/kindlehf/bin/fbink';
export const DEFAULT_KINDLE_SSH_TIMEOUT_MS = 20_000;

const SAFE_SSH_HOST_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const SAFE_BIN_PATH_PATTERN = /^[a-zA-Z0-9/_.-]+$/;

export type KindleControlErrorCode =
  | 'KINDLE_CONTROL_DISABLED'
  | 'KINDLE_HOST_NOT_ALLOWED'
  | 'KINDLE_INVALID_CONFIG'
  | 'KINDLE_SSH_TIMEOUT'
  | 'KINDLE_SSH_ERROR';

export class KindleControlError extends Error {
  readonly code: KindleControlErrorCode;
  readonly host?: string;

  constructor(
    code: KindleControlErrorCode,
    message: string,
    options?: { host?: string; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'KindleControlError';
    this.code = code;
    this.host = options?.host;
  }
}

export interface KindleSshExecOptions {
  stdin?: Buffer;
  timeoutMs?: number;
}

export interface KindleSshExecResult {
  stdout: string;
  stderr: string;
}

export type KindleSshRunner = (
  host: string,
  remoteCommand: string,
  options?: KindleSshExecOptions,
) => Promise<KindleSshExecResult>;

export interface KindleControllerOptions {
  db: WeatherDatabase;
  forecastService: ForecastService;
  now?: () => Date;
  sshRunner?: KindleSshRunner;
  allowedHosts?: readonly string[];
  enabled?: boolean;
  fbinkBin?: string;
  sshTimeoutMs?: number;
  renderPngOptions?: Omit<KindlePngRenderOptions, 'orientation' | 'preview'>;
  renderPng?: (
    forecast: SynthesizedForecastResponse,
    options: KindlePngRenderOptions,
  ) => RenderedKindlePng;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
  /** 可注入建議 Server URL 偵測函式（供單元測試決定性輸出） */
  discoverServerUrls?: () => string[];
  /** Kindle 遠端 Pull 腳本與設定安裝目錄（預設 /mnt/us/weather-kiosk） */
  pullRemoteDir?: string;
}

export interface KindlePullRenderTelemetry {
  batteryLevel?: number;
  isCharging?: boolean;
  usbOnline?: boolean;
  cycleCount?: number;
  wifiReconnectSeconds?: number;
}

export interface KindlePullRenderDirective {
  action: KindlePullAction;
  nextRefreshSeconds: number;
  expectedNextWakeAt: string;
  inNightSleep: boolean;
  showFooterStatus: boolean;
  pullStateBefore: KindlePullState;
}

export function isSafeKindleHostToken(host: string): boolean {
  return SAFE_SSH_HOST_PATTERN.test(host);
}

export function parseAllowedKindleHosts(raw: string | undefined): string[] {
  if (!raw || raw.trim() === '') {
    return [...DEFAULT_KINDLE_ALLOWED_HOSTS];
  }
  const hosts = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && isSafeKindleHostToken(item));

  const unique = [...new Set(hosts)];
  return unique.length > 0 ? unique : [...DEFAULT_KINDLE_ALLOWED_HOSTS];
}

export function parseKindleControlEnabled(raw: string | undefined, fallback = true): boolean {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'false' || normalized === '0' || normalized === 'off' || normalized === 'no') {
    return false;
  }
  if (normalized === 'true' || normalized === '1' || normalized === 'on' || normalized === 'yes') {
    return true;
  }
  return fallback;
}

export function parseKindleSshTimeoutMs(
  raw: string | undefined,
  fallback = DEFAULT_KINDLE_SSH_TIMEOUT_MS,
): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 1_000 || parsed > 120_000) {
    return fallback;
  }
  return Math.trunc(parsed);
}

function cleanSshStderr(stderr: string): string {
  return stderr
    .split('\n')
    .filter(
      (line) =>
        !line.startsWith('** WARNING:') &&
        !line.startsWith('** This session') &&
        !line.startsWith('** The server'),
    )
    .join('\n')
    .trim();
}

export function createDefaultKindleSshRunner(
  defaultTimeoutMs = DEFAULT_KINDLE_SSH_TIMEOUT_MS,
): KindleSshRunner {
  return (host, remoteCommand, options = {}) => {
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;

    return new Promise<KindleSshExecResult>((resolvePromise, rejectPromise) => {
      const child = spawn(
        'ssh',
        ['-o', 'ConnectTimeout=8', '-o', 'BatchMode=yes', '--', host, remoteCommand],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      );

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let settled = false;
      let timedOut = false;

      const finish = (fn: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        const forceKill = setTimeout(() => child.kill('SIGKILL'), 1500);
        forceKill.unref?.();
        finish(() => {
          rejectPromise(
            new KindleControlError(
              'KINDLE_SSH_TIMEOUT',
              `SSH command timed out after ${timeoutMs}ms on "${host}"`,
              { host },
            ),
          );
        });
      }, timeoutMs);
      timer.unref?.();

      child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

      child.stdin.on('error', () => {
        // Ignore EPIPE if remote ssh closes stdin early on error
      });

      child.on('error', (cause) => {
        finish(() => {
          rejectPromise(
            new KindleControlError(
              'KINDLE_SSH_ERROR',
              `Failed to spawn ssh for "${host}": ${cause.message}`,
              { host, cause },
            ),
          );
        });
      });

      child.on('close', (code) => {
        if (timedOut) {
          return;
        }
        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        const stderr = Buffer.concat(stderrChunks).toString('utf8');
        if (code === 0) {
          finish(() => resolvePromise({ stdout, stderr }));
          return;
        }

        const cleanedErr = cleanSshStderr(stderr);
        const lowerErr = cleanedErr.toLowerCase();
        const isTimeout =
          lowerErr.includes('timed out') ||
          lowerErr.includes('connection timed out') ||
          lowerErr.includes('operation timed out');

        finish(() => {
          rejectPromise(
            new KindleControlError(
              isTimeout ? 'KINDLE_SSH_TIMEOUT' : 'KINDLE_SSH_ERROR',
              `SSH command failed on "${host}" (exit ${code ?? 'signal'})${cleanedErr ? `: ${cleanedErr}` : ''}`,
              { host },
            ),
          );
        });
      });

      if (options.stdin !== undefined) {
        child.stdin.write(options.stdin);
      }
      child.stdin.end();
    });
  };
}

function parseKeyValueLines(stdout: string): Record<string, string> {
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

function parseOptionalIntInRange(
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

function parseOptionalFlag(raw: string | undefined): boolean | undefined {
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

function parseLab126GuiRunning(raw: string | undefined): boolean | undefined {
  if (!raw) {
    return undefined;
  }
  const normalized = raw.toLowerCase();
  if (normalized.includes('running')) {
    return true;
  }
  if (normalized.includes('waiting') || normalized.includes('stop')) {
    return false;
  }
  return undefined;
}

export function parseKindleStatusOutput(
  host: string,
  stdout: string,
  checkedAt: string,
): KindleDeviceStatus {
  const kv = parseKeyValueLines(stdout);
  const firmwareVersion = kv.KINDLE_VERSION || undefined;
  const powerdState = kv.POWERD_STATE || undefined;
  const batteryLevel = parseOptionalIntInRange(kv.BATT_LEVEL, 0, 100);
  const isCharging = parseOptionalFlag(kv.IS_CHARGING);
  const preventScreenSaver = parseOptionalFlag(kv.PREVENT_SCREENSAVER);
  const disableScreenOff = parseOptionalFlag(kv.DISABLE_SCREEN_OFF);
  const frontlight = parseOptionalIntInRange(kv.FL_INTENSITY, 0, 24);
  const lab126GuiRaw = kv.LAB126_GUI || undefined;
  const lab126GuiRunning = parseLab126GuiRunning(lab126GuiRaw);

  let mode: KindleDeviceMode = 'unknown';
  if (lab126GuiRunning === false) {
    mode = 'kiosk';
  } else if (lab126GuiRunning === true) {
    mode = 'normal';
  }

  return KindleDeviceStatusSchema.parse({
    host,
    connected: true,
    checkedAt,
    ...(firmwareVersion !== undefined ? { firmwareVersion } : {}),
    ...(powerdState !== undefined ? { powerdState } : {}),
    ...(batteryLevel !== undefined ? { batteryLevel } : {}),
    ...(isCharging !== undefined ? { isCharging } : {}),
    ...(preventScreenSaver !== undefined ? { preventScreenSaver } : {}),
    ...(disableScreenOff !== undefined ? { disableScreenOff } : {}),
    ...(frontlight !== undefined ? { frontlight } : {}),
    ...(lab126GuiRunning !== undefined ? { lab126GuiRunning } : {}),
    ...(lab126GuiRaw !== undefined ? { lab126GuiRaw } : {}),
    mode,
  });
}

export class KindleController {
  private readonly db: WeatherDatabase;
  private readonly forecastService: ForecastService;
  private readonly now: () => Date;
  private readonly sshRunner: KindleSshRunner;
  private readonly allowedHosts: readonly string[];
  private readonly enabled: boolean;
  private readonly fbinkBin: string;
  private readonly sshTimeoutMs: number;
  private readonly renderPngOptions?: Omit<KindlePngRenderOptions, 'orientation' | 'preview'>;
  private readonly renderPngImpl: (
    forecast: SynthesizedForecastResponse,
    options: KindlePngRenderOptions,
  ) => RenderedKindlePng;
  private readonly logger: Pick<Console, 'log' | 'warn' | 'error'>;
  private readonly discoverServerUrls: () => string[];
  private readonly pullRemoteDir: string;

  private schedulerStarted = false;
  private schedulerTimer: ReturnType<typeof setTimeout> | null = null;
  private autoPushInFlight = false;

  constructor(options: KindleControllerOptions) {
    this.db = options.db;
    this.forecastService = options.forecastService;
    this.now = options.now ?? (() => new Date());
    this.sshTimeoutMs =
      options.sshTimeoutMs ?? parseKindleSshTimeoutMs(process.env.KINDLE_SSH_TIMEOUT_MS);
    this.sshRunner = options.sshRunner ?? createDefaultKindleSshRunner(this.sshTimeoutMs);

    const configuredHosts =
      options.allowedHosts !== undefined
        ? options.allowedHosts.map((h) => h.trim()).filter(isSafeKindleHostToken)
        : parseAllowedKindleHosts(process.env.KINDLE_ALLOWED_HOSTS);
    this.allowedHosts =
      configuredHosts.length > 0 ? [...new Set(configuredHosts)] : [...DEFAULT_KINDLE_ALLOWED_HOSTS];

    this.enabled =
      options.enabled ?? parseKindleControlEnabled(process.env.KINDLE_CONTROL_ENABLED, true);

    const candidateFbink =
      options.fbinkBin?.trim() || process.env.KINDLE_FBINK_BIN?.trim() || DEFAULT_KINDLE_FBINK_BIN;
    this.fbinkBin = SAFE_BIN_PATH_PATTERN.test(candidateFbink)
      ? candidateFbink
      : DEFAULT_KINDLE_FBINK_BIN;

    this.renderPngOptions = options.renderPngOptions;
    this.renderPngImpl = options.renderPng ?? renderKindleWeatherPng;
    this.logger = options.logger ?? console;
    this.discoverServerUrls = options.discoverServerUrls ?? (() => discoverSuggestedServerUrls());
    const candidateDir =
      options.pullRemoteDir?.trim() ||
      process.env.KINDLE_PULL_REMOTE_DIR?.trim() ||
      DEFAULT_KINDLE_PULL_REMOTE_DIR;
    this.pullRemoteDir = SAFE_BIN_PATH_PATTERN.test(candidateDir)
      ? candidateDir
      : DEFAULT_KINDLE_PULL_REMOTE_DIR;
  }

  getAllowedHosts(): readonly string[] {
    return this.allowedHosts;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private assertEnabled(): void {
    if (!this.enabled) {
      throw new KindleControlError(
        'KINDLE_CONTROL_DISABLED',
        'Kindle remote control is disabled by KINDLE_CONTROL_ENABLED',
      );
    }
  }

  assertHostAllowed(host: string): string {
    const trimmed = host.trim();
    if (!trimmed || !isSafeKindleHostToken(trimmed) || !this.allowedHosts.includes(trimmed)) {
      throw new KindleControlError(
        'KINDLE_HOST_NOT_ALLOWED',
        `Kindle SSH host "${host}" is not in the allowed whitelist (${this.allowedHosts.join(', ')})`,
        { host: trimmed || host },
      );
    }
    return trimmed;
  }

  private resolveTargetHost(requestedHost?: string): string {
    const fallbackHost = this.db.kindleSettings.get({
      host: this.allowedHosts[0] ?? 'kindle-usb',
    }).host;
    return this.assertHostAllowed(requestedHost ?? fallbackHost);
  }

  private async execSsh(
    host: string,
    remoteCommand: string,
    stdin?: Buffer,
  ): Promise<KindleSshExecResult> {
    this.assertEnabled();
    const safeHost = this.assertHostAllowed(host);
    try {
      return await this.sshRunner(safeHost, remoteCommand, {
        ...(stdin !== undefined ? { stdin } : {}),
        timeoutMs: this.sshTimeoutMs,
      });
    } catch (error) {
      if (error instanceof KindleControlError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      const isTimeout = message.toLowerCase().includes('timed out') || message.toLowerCase().includes('timeout');
      throw new KindleControlError(
        isTimeout ? 'KINDLE_SSH_TIMEOUT' : 'KINDLE_SSH_ERROR',
        message,
        { host: safeHost, cause: error },
      );
    }
  }

  getSettings(): KindleSettingsResponse {
    const settings = this.db.kindleSettings.get({
      host: this.allowedHosts[0] ?? 'kindle-usb',
    });
    return KindleSettingsResponseSchema.parse({
      ...settings,
      allowedHosts: [...this.allowedHosts],
      controlEnabled: this.enabled,
      suggestedServerUrls: this.discoverServerUrls(),
      pullOverdue: isPullHeartbeatOverdue(settings, this.now()),
    });
  }

  updateSettings(patch: UpdateKindleSettingsRequest): KindleSettingsResponse {
    if (patch.host !== undefined) {
      this.assertHostAllowed(patch.host);
    }
    const updated = this.db.kindleSettings.update(patch);
    this.syncScheduler();
    return KindleSettingsResponseSchema.parse({
      ...updated,
      allowedHosts: [...this.allowedHosts],
      controlEnabled: this.enabled,
      suggestedServerUrls: this.discoverServerUrls(),
      pullOverdue: isPullHeartbeatOverdue(updated, this.now()),
    });
  }

  async getStatus(requestedHost?: string): Promise<KindleDeviceStatus> {
    const host = this.resolveTargetHost(requestedHost);
    const cmd = [
      'echo "KINDLE_VERSION=$(cat /etc/prettyversion.txt 2>/dev/null)"',
      'echo "POWERD_STATE=$(lipc-get-prop com.lab126.powerd state 2>/dev/null)"',
      'echo "BATT_LEVEL=$(lipc-get-prop com.lab126.powerd battLevel 2>/dev/null)"',
      'echo "IS_CHARGING=$(lipc-get-prop com.lab126.powerd isCharging 2>/dev/null)"',
      'echo "PREVENT_SCREENSAVER=$(lipc-get-prop com.lab126.powerd preventScreenSaver 2>/dev/null)"',
      'echo "DISABLE_SCREEN_OFF=$(lipc-get-prop com.lab126.powerd disableScreenOff 2>/dev/null)"',
      'echo "FL_INTENSITY=$(lipc-get-prop com.lab126.powerd flIntensity 2>/dev/null)"',
      'echo "LAB126_GUI=$(initctl status lab126_gui 2>/dev/null)"',
    ].join('; ');

    const { stdout } = await this.execSsh(host, cmd);
    return parseKindleStatusOutput(host, stdout, formatTaipeiIsoTimestamp(this.now()));
  }

  private async wakeIfSleeping(
    host: string,
    preventSleep: boolean,
  ): Promise<string | undefined> {
    const remoteLines = [
      'STATE=$(lipc-get-prop com.lab126.powerd state 2>/dev/null || echo unknown)',
      'echo "POWERD_STATE=$STATE"',
      'if [ "$STATE" != "active" ]; then',
      '  lipc-set-prop com.lab126.powerd abortSuspend 1 2>/dev/null || true',
      '  lipc-set-prop com.lab126.powerd wakeUp 1 2>/dev/null || true',
      '  sleep 1',
      '  NEW_STATE=$(lipc-get-prop com.lab126.powerd state 2>/dev/null || echo unknown)',
      '  echo "POWERD_WOKEN=$NEW_STATE"',
      'fi',
    ];

    if (preventSleep) {
      remoteLines.push(
        'lipc-set-prop com.lab126.powerd preventScreenSaver 1 2>/dev/null || true',
        'lipc-set-prop com.lab126.powerd disableScreenOff 1 2>/dev/null || true',
      );
    }

    const { stdout } = await this.execSsh(host, remoteLines.join('\n'));
    const kv = parseKeyValueLines(stdout);
    if (kv.POWERD_WOKEN) {
      return kv.POWERD_STATE || 'unknown';
    }
    return undefined;
  }

  async push(
    options: KindlePushRequest = {},
    signal?: AbortSignal,
  ): Promise<KindlePushResponse> {
    const settings = this.db.kindleSettings.get({
      host: this.allowedHosts[0] ?? 'kindle-usb',
    });
    const host = this.assertHostAllowed(options.host ?? settings.host);
    this.assertEnabled();

    const orientation: KindleOrientation = options.orientation ?? settings.orientation;
    const hours = options.hours ?? settings.hours;
    const preventSleep = options.preventSleep ?? settings.preventSleepOnPush;
    const baseMs = this.now().getTime();
    const endTime = new Date(baseMs + hours * 60 * 60 * 1000).toISOString();

    try {
      const forecast = await this.forecastService.queryForecast({
        endTime,
        locationId: options.locationId,
        refresh: options.refresh,
        summaryMode: 'smart_day',
        signal,
      });

      const rendered = this.renderPngImpl(forecast, {
        ...this.renderPngOptions,
        orientation,
        preview: false,
        ...(settings.pullShowFooterStatus
          ? {
              deviceFooter: {
                mode: 'push',
              },
            }
          : {}),
      });

      const wokeFromState = await this.wakeIfSleeping(host, preventSleep);
      await this.execSsh(host, `${this.fbinkBin} -q -c -f -a -W GC16 -g file=-`, rendered.png);

      const pushedAt = formatTaipeiIsoTimestamp(this.now());
      this.db.kindleSettings.recordPushSuccess(pushedAt);

      return KindlePushResponseSchema.parse({
        ok: true,
        host,
        orientation: rendered.orientation,
        dimensions: `${rendered.width}x${rendered.height}`,
        bytes: rendered.png.byteLength,
        forecastGeneratedAt: forecast.generatedAt,
        ...(wokeFromState !== undefined ? { wokeFromState } : {}),
        pushedAt,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.db.kindleSettings.recordPushError(message);
      throw error;
    }
  }

  async enterKiosk(
    options: KindleKioskRequest = {},
    signal?: AbortSignal,
  ): Promise<KindleKioskResponse> {
    const settings = this.db.kindleSettings.get({
      host: this.allowedHosts[0] ?? 'kindle-usb',
    });
    const host = this.assertHostAllowed(options.host ?? settings.host);
    const light = options.light ?? settings.frontlight;

    const cmd = [
      'lipc-set-prop com.lab126.powerd abortSuspend 1 2>/dev/null || true',
      'lipc-set-prop com.lab126.powerd wakeUp 1 2>/dev/null || true',
      'lipc-set-prop com.lab126.powerd preventScreenSaver 1',
      'lipc-set-prop com.lab126.powerd disableScreenOff 1',
      `lipc-set-prop com.lab126.powerd flIntensity ${light}`,
      'if initctl status lab126_gui 2>/dev/null | grep -q "running"; then initctl stop lab126_gui; fi',
      'echo "OK"',
    ].join(' && ');

    await this.execSsh(host, cmd);

    if (options.light !== undefined && options.light !== settings.frontlight) {
      this.db.kindleSettings.update({ frontlight: light });
    }

    let pushResult: KindlePushResponse | undefined;
    if (options.pushAfter) {
      pushResult = await this.push(
        {
          host,
          orientation: options.orientation,
          locationId: options.locationId,
          hours: options.hours,
          refresh: options.refresh,
        },
        signal,
      );
    }

    return KindleKioskResponseSchema.parse({
      ok: true,
      host,
      frontlight: light,
      mode: 'kiosk',
      ...(pushResult !== undefined ? { pushResult } : {}),
      updatedAt: formatTaipeiIsoTimestamp(this.now()),
    });
  }

  async restore(options: KindleRestoreRequest = {}): Promise<KindleRestoreResponse> {
    const host = this.resolveTargetHost(options.host);
    const cmd = [
      'lipc-set-prop com.lab126.powerd preventScreenSaver 0',
      'lipc-set-prop com.lab126.powerd disableScreenOff 0',
      `(${this.fbinkBin} -q -c -f -m -M -p "Restoring Kindle UI... (30-60s)" 2>/dev/null || true)`,
      'if ! initctl status lab126_gui 2>/dev/null | grep -q "running"; then initctl start lab126_gui; fi',
      'echo "OK"',
    ].join(' && ');

    await this.execSsh(host, cmd);

    return KindleRestoreResponseSchema.parse({
      ok: true,
      host,
      mode: 'normal',
      updatedAt: formatTaipeiIsoTimestamp(this.now()),
    });
  }

  async startPullMode(options: KindlePullStartRequest = {}): Promise<KindlePullStartResponse> {
    const existing = this.db.kindleSettings.get({
      host: this.allowedHosts[0] ?? 'kindle-usb',
    });
    const host = this.assertHostAllowed(options.host ?? existing.host);
    this.assertEnabled();

    const candidateUrls =
      options.serverUrls && options.serverUrls.length > 0
        ? options.serverUrls
        : existing.pullServerUrls.length > 0
          ? existing.pullServerUrls
          : this.discoverServerUrls();
    const serverUrls = [
      ...new Set(candidateUrls.map((u) => u.trim().replace(/\/+$/, '')).filter((u) => u.length > 0)),
    ];

    if (serverUrls.length === 0) {
      throw new KindleControlError(
        'KINDLE_INVALID_CONFIG',
        'At least one reachable Server URL (e.g. http://192.168.x.x:3000) is required to start Wireless Pull Mode',
        { host },
      );
    }

    const intervalSeconds = options.intervalSeconds ?? existing.pullIntervalSeconds;
    const frontlight = options.light ?? existing.frontlight;
    const maxCycles = options.maxCycles ?? (options.testMode ? 3 : 0);
    const maxFailures = options.maxFailures ?? existing.pullMaxFailures;
    const stopOnUsbReplug = options.stopOnUsbReplug ?? existing.pullStopOnUsbReplug;

    const updated = this.db.kindleSettings.update({
      host,
      frontlight,
      pullServerUrls: serverUrls,
      pullIntervalSeconds: intervalSeconds,
      ...(options.nightSleepEnabled !== undefined
        ? { pullNightSleepEnabled: options.nightSleepEnabled }
        : {}),
      ...(options.nightStartHour !== undefined ? { pullNightStartHour: options.nightStartHour } : {}),
      ...(options.nightEndHour !== undefined ? { pullNightEndHour: options.nightEndHour } : {}),
      ...(options.showFooterStatus !== undefined
        ? { pullShowFooterStatus: options.showFooterStatus }
        : {}),
      pullMaxFailures: maxFailures,
      pullStopOnUsbReplug: stopOnUsbReplug,
    });

    const configContent = buildKindlePullConfigScript({
      serverUrls: updated.pullServerUrls,
      defaultIntervalSeconds: updated.pullIntervalSeconds,
      frontlight: updated.frontlight,
      maxCycles,
      maxFailures: updated.pullMaxFailures,
      stopOnUsbReplug: updated.pullStopOnUsbReplug,
      fbinkBin: this.fbinkBin,
    });
    const loopScriptContent = buildKindlePullLoopScript(this.pullRemoteDir);

    // 透過 SSH stdin 串流寫入設定與腳本，避開 Kindle Dropbear 單條 exec 指令長度上限
    await this.execSsh(
      host,
      `mkdir -p ${this.pullRemoteDir} && cat > ${this.pullRemoteDir}/config.sh`,
      Buffer.from(configContent, 'utf8'),
    );
    await this.execSsh(
      host,
      `cat > ${this.pullRemoteDir}/pull-loop.sh && chmod +x ${this.pullRemoteDir}/config.sh ${this.pullRemoteDir}/pull-loop.sh`,
      Buffer.from(loopScriptContent, 'utf8'),
    );

    const launchCmd = [
      `rm -f ${this.pullRemoteDir}/STOP`,
      `if [ -f ${DEFAULT_KINDLE_PULL_PID_FILE} ]; then OLD_PID=$(cat ${DEFAULT_KINDLE_PULL_PID_FILE} 2>/dev/null); if [ -n "$OLD_PID" ]; then kill "$OLD_PID" 2>/dev/null || true; fi; rm -f ${DEFAULT_KINDLE_PULL_PID_FILE}; fi`,
      `(nohup /bin/sh ${this.pullRemoteDir}/pull-loop.sh </dev/null >/dev/null 2>&1 &); echo "PULL_STARTED"`,
    ].join(' && ');

    await this.execSsh(host, launchCmd);

    const startedAt = formatTaipeiIsoTimestamp(this.now());
    const firstExpectedWakeAt = formatTaipeiIsoTimestamp(
      new Date(this.now().getTime() + Math.max(30, intervalSeconds) * 1000),
    );
    this.db.kindleSettings.markPullStarted(firstExpectedWakeAt);

    return KindlePullStartResponseSchema.parse({
      ok: true,
      host,
      pullState: 'active',
      serverUrls: updated.pullServerUrls,
      intervalSeconds: updated.pullIntervalSeconds,
      frontlight: updated.frontlight,
      maxCycles,
      remoteDir: this.pullRemoteDir,
      startedAt,
    });
  }

  async stopPullMode(options: KindlePullStopRequest = {}): Promise<KindlePullStopResponse> {
    const updatedAt = formatTaipeiIsoTimestamp(this.now());

    if (options.immediateSsh) {
      const host = this.resolveTargetHost(options.host);
      const stopCmd = [
        `mkdir -p ${this.pullRemoteDir}`,
        `touch ${this.pullRemoteDir}/STOP`,
        `if [ -f ${DEFAULT_KINDLE_PULL_PID_FILE} ]; then OLD_PID=$(cat ${DEFAULT_KINDLE_PULL_PID_FILE} 2>/dev/null); if [ -n "$OLD_PID" ]; then kill "$OLD_PID" 2>/dev/null || true; fi; rm -f ${DEFAULT_KINDLE_PULL_PID_FILE}; fi`,
        'echo 0 > /sys/class/rtc/rtc0/wakealarm 2>/dev/null || true',
        'lipc-set-prop com.lab126.cmd wirelessEnable 1 2>/dev/null || true',
        'lipc-set-prop com.lab126.powerd preventScreenSaver 0 2>/dev/null || true',
        'lipc-set-prop com.lab126.powerd disableScreenOff 0 2>/dev/null || true',
        `(${this.fbinkBin} -q -c -f -m -M -p "Pull Mode Stopped. Restoring Kindle UI (30-60s)..." 2>/dev/null || true)`,
        'if ! initctl status lab126_gui 2>/dev/null | grep -q "running"; then initctl start lab126_gui; fi',
        'echo "PULL_STOPPED_SSH"',
      ].join(' && ');

      await this.execSsh(host, stopCmd);
      this.db.kindleSettings.recordPullStopped({
        stoppedAt: updatedAt,
        reason: 'dashboard_immediate_ssh',
      });

      return KindlePullStopResponseSchema.parse({
        ok: true,
        pullState: 'idle',
        immediateSshExecuted: true,
        message: `已透過 SSH 立即停止 ${host} 無線 Pull 模式並恢復正常閱讀（原生介面重啟約需 30–60 秒）`,
        updatedAt,
      });
    }

    const existing = this.db.kindleSettings.get({
      host: this.allowedHosts[0] ?? 'kindle-usb',
    });

    if (existing.pullState === 'idle') {
      return KindlePullStopResponseSchema.parse({
        ok: true,
        pullState: 'idle',
        immediateSshExecuted: false,
        message: '無線 Pull 模式目前未啟用（已處於 idle 狀態）',
        updatedAt,
      });
    }

    this.db.kindleSettings.markPullStopping();
    return KindlePullStopResponseSchema.parse({
      ok: true,
      pullState: 'stopping',
      immediateSshExecuted: false,
      message: '已預約停止：Kindle 下一次定時喚醒拉圖時將收到 stop 指令並自動退出恢復正常閱讀',
      updatedAt,
    });
  }

  handlePullRenderRequest(telemetry: KindlePullRenderTelemetry): KindlePullRenderDirective {
    const nowDate = this.now();
    const nowIso = formatTaipeiIsoTimestamp(nowDate);
    const settings = this.db.kindleSettings.get({
      host: this.allowedHosts[0] ?? 'kindle-usb',
    });

    const action: KindlePullAction = settings.pullState === 'stopping' ? 'stop' : 'continue';
    const nextRefresh = computeNextPullRefreshSeconds(nowDate, settings);

    if (action === 'stop') {
      this.db.kindleSettings.recordPullHeartbeat({
        heartbeatAt: nowIso,
        batteryLevel: telemetry.batteryLevel,
        isCharging: telemetry.isCharging,
        usbOnline: telemetry.usbOnline,
        mode: 'pull',
        cycleCount: telemetry.cycleCount,
        wifiReconnectSeconds: telemetry.wifiReconnectSeconds,
        expectedNextWakeAt: null,
        lastAction: 'stop',
        nextPullState: 'idle',
        lastStoppedAt: nowIso,
        lastStopReason: 'server_stop',
      });
    } else {
      this.db.kindleSettings.recordPullHeartbeat({
        heartbeatAt: nowIso,
        batteryLevel: telemetry.batteryLevel,
        isCharging: telemetry.isCharging,
        usbOnline: telemetry.usbOnline,
        mode: 'pull',
        cycleCount: telemetry.cycleCount,
        wifiReconnectSeconds: telemetry.wifiReconnectSeconds,
        expectedNextWakeAt: nextRefresh.expectedNextWakeAt,
        lastAction: 'continue',
        nextPullState: settings.pullState === 'idle' ? 'active' : settings.pullState,
      });
    }

    return {
      action,
      nextRefreshSeconds: nextRefresh.seconds,
      expectedNextWakeAt: nextRefresh.expectedNextWakeAt,
      inNightSleep: nextRefresh.inNightSleep,
      showFooterStatus: settings.pullShowFooterStatus,
      pullStateBefore: settings.pullState,
    };
  }

  recordPullReport(report: KindlePullReportRequest): KindlePullReportResponse {
    const nowDate = this.now();
    const recordedAt = formatTaipeiIsoTimestamp(nowDate);
    const current = this.db.kindleSettings.get({
      host: this.allowedHosts[0] ?? 'kindle-usb',
    });
    const nextRefresh = computeNextPullRefreshSeconds(nowDate, current);

    if (report.event === 'stopped') {
      const updated = this.db.kindleSettings.recordPullStopped({
        stoppedAt: recordedAt,
        reason: report.reason ?? 'device_stopped',
        batteryLevel: report.batteryLevel,
        isCharging: report.isCharging,
        usbOnline: report.usbOnline,
        cycleCount: report.cycleCount,
      });
      return KindlePullReportResponseSchema.parse({
        ok: true,
        pullState: updated.pullState,
        action: 'stop',
        nextRefreshSeconds: nextRefresh.seconds,
        expectedNextWakeAt: nextRefresh.expectedNextWakeAt,
        recordedAt,
      });
    }

    if (report.event === 'error') {
      const updated = this.db.kindleSettings.recordPullError({
        recordedAt,
        error: report.error ?? report.reason ?? 'Kindle pull error',
        batteryLevel: report.batteryLevel,
        isCharging: report.isCharging,
        usbOnline: report.usbOnline,
        cycleCount: report.cycleCount,
      });
      const action: KindlePullAction = updated.pullState === 'stopping' ? 'stop' : 'continue';
      return KindlePullReportResponseSchema.parse({
        ok: true,
        pullState: updated.pullState,
        action,
        nextRefreshSeconds: nextRefresh.seconds,
        expectedNextWakeAt: nextRefresh.expectedNextWakeAt,
        recordedAt,
      });
    }

    const action: KindlePullAction = current.pullState === 'stopping' ? 'stop' : 'continue';
    const updated = this.db.kindleSettings.recordPullHeartbeat({
      heartbeatAt: recordedAt,
      batteryLevel: report.batteryLevel,
      isCharging: report.isCharging,
      usbOnline: report.usbOnline,
      mode: 'pull',
      cycleCount: report.cycleCount,
      wifiReconnectSeconds: report.wifiReconnectSeconds,
      expectedNextWakeAt: action === 'stop' ? null : nextRefresh.expectedNextWakeAt,
      lastAction: action,
      nextPullState: action === 'stop' ? 'idle' : current.pullState,
      ...(action === 'stop'
        ? { lastStoppedAt: recordedAt, lastStopReason: 'server_stop' }
        : {}),
    });

    return KindlePullReportResponseSchema.parse({
      ok: true,
      pullState: updated.pullState,
      action,
      nextRefreshSeconds: nextRefresh.seconds,
      expectedNextWakeAt: nextRefresh.expectedNextWakeAt,
      recordedAt,
    });
  }

  async setFrontlight(options: KindleFrontlightRequest): Promise<KindleFrontlightResponse> {
    const host = this.resolveTargetHost(options.host);
    const light = options.light;

    await this.execSsh(host, `lipc-set-prop com.lab126.powerd flIntensity ${light}`);
    this.db.kindleSettings.update({ frontlight: light });

    return KindleFrontlightResponseSchema.parse({
      ok: true,
      host,
      frontlight: light,
      updatedAt: formatTaipeiIsoTimestamp(this.now()),
    });
  }

  startScheduler(): void {
    this.schedulerStarted = true;
    this.syncScheduler();
  }

  stopScheduler(): void {
    this.schedulerStarted = false;
    if (this.schedulerTimer !== null) {
      clearTimeout(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private syncScheduler(): void {
    if (this.schedulerTimer !== null) {
      clearTimeout(this.schedulerTimer);
      this.schedulerTimer = null;
    }

    if (!this.schedulerStarted || !this.enabled) {
      return;
    }

    const settings = this.db.kindleSettings.get({
      host: this.allowedHosts[0] ?? 'kindle-usb',
    });
    if (!settings.autoPushEnabled) {
      return;
    }

    const delayMs = Math.max(1, settings.autoPushIntervalMinutes) * 60_000;
    this.schedulerTimer = setTimeout(() => {
      void this.runScheduledPush();
    }, delayMs);
    this.schedulerTimer.unref?.();
  }

  private async runScheduledPush(): Promise<void> {
    if (!this.schedulerStarted) {
      return;
    }

    if (!this.autoPushInFlight) {
      const currentSettings = this.db.kindleSettings.get({
        host: this.allowedHosts[0] ?? 'kindle-usb',
      });
      if (currentSettings.pullState !== 'idle') {
        this.syncScheduler();
        return;
      }

      this.autoPushInFlight = true;
      try {
        const result = await this.push();
        this.logger.log(
          `[@weather/api] Kindle scheduled push ok (${result.host}, ${result.orientation}, ${result.bytes} bytes)`,
        );
      } catch (error) {
        this.logger.error(
          '[@weather/api] Kindle scheduled push failed:',
          error instanceof Error ? error.message : error,
        );
      } finally {
        this.autoPushInFlight = false;
      }
    }

    this.syncScheduler();
  }
}
