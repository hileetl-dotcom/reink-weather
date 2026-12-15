import { formatTaipeiIsoTimestamp } from '@weather/core';
import {
  DEFAULT_EINK_KINDLE_DEVICE_ID,
  EinkDeviceKioskResponseSchema,
  EinkDeviceLightResponseSchema,
  EinkDevicePullReportResponseSchema,
  EinkDevicePullStartResponseSchema,
  EinkDevicePullStopResponseSchema,
  EinkDevicePushResponseSchema,
  EinkDeviceResponseSchema,
  EinkDeviceRestoreResponseSchema,
  EinkDevicesListResponseSchema,
  KindleDeviceStatusSchema,
  KindleFrontlightResponseSchema,
  KindleKioskResponseSchema,
  KindlePullReportResponseSchema,
  KindlePullStartResponseSchema,
  KindlePullStopResponseSchema,
  KindlePushResponseSchema,
  KindleRestoreResponseSchema,
  KindleSettingsResponseSchema,
  getEinkDriverCapabilities,
  resolveEinkDeviceDimensions,
  type CreateEinkDeviceRequest,
  type EinkDevice,
  type EinkDeviceDriverType,
  type EinkDeviceKioskRequest,
  type EinkDeviceKioskResponse,
  type EinkDeviceLightRequest,
  type EinkDeviceLightResponse,
  type EinkDevicePullReportRequest,
  type EinkDevicePullReportResponse,
  type EinkDevicePullStartRequest,
  type EinkDevicePullStartResponse,
  type EinkDevicePullStopRequest,
  type EinkDevicePullStopResponse,
  type EinkDevicePushRequest,
  type EinkDevicePushResponse,
  type EinkDeviceResponse,
  type EinkDeviceRestoreRequest,
  type EinkDeviceRestoreResponse,
  type EinkDeviceStatus,
  type EinkDevicesListResponse,
  type EinkOrientation,
  type KindleDeviceStatus,
  type KindleFrontlightRequest,
  type KindleFrontlightResponse,
  type KindleKioskRequest,
  type KindleKioskResponse,
  type KindlePullAction,
  type KindlePullReportRequest,
  type KindlePullReportResponse,
  type KindlePullStartRequest,
  type KindlePullStartResponse,
  type KindlePullStopRequest,
  type KindlePullStopResponse,
  type KindlePushRequest,
  type KindlePushResponse,
  type KindleRestoreRequest,
  type KindleRestoreResponse,
  type KindleSettingsResponse,
  type StandaloneDeployRequest,
  type StandaloneDeployResponse,
  type StandaloneDeviceStateResponse,
  type StandalonePreflightRequest,
  type StandalonePreflightResponse,
  type StandaloneRestoreRequest,
  type StandaloneRestoreResponse,
  type StandaloneSyncScheduleRequest,
  type StandaloneSyncScheduleResponse,
  type SynthesizedForecastResponse,
  type UpdateEinkDeviceRequest,
  type UpdateKindleSettingsRequest,
} from '@weather/shared';
import { DatabaseError, type WeatherDatabase } from '../../db/index.js';
import {
  renderKindleWeatherPng,
  type KindlePngRenderOptions,
  type RenderedKindlePng,
} from '../../render/index.js';
import type { ForecastService } from '../forecast-service.js';
import { resolveEffectiveCwaApiKey } from '../provider-secrets.js';
import {
  DEFAULT_KINDLE_SSH_TIMEOUT_MS,
  KindleControlError,
  createDefaultKindleSshRunner,
  isSafeKindleHostToken,
  parseKindleControlEnabled,
  parseKindleSshTimeoutMs,
  type KindlePullRenderDirective,
  type KindlePullRenderTelemetry,
} from '../kindle-controller.js';
import {
  computeNextPullRefreshSeconds,
  discoverSuggestedServerUrls,
  isPullHeartbeatOverdue,
} from '../kindle-pull-schedule.js';
import {
  DEFAULT_EINK_ALLOWED_HOSTS,
  EinkControlError,
  isExplicitHostAllowlistConfigured,
  isSafeRemotePath,
  parseAllowedEinkHosts,
  toKindleControlError,
  type EinkDeviceDriver,
  type EinkDriverContext,
  type EinkSshExecResult,
  type EinkSshRunner,
} from './eink-driver.js';
import { GenericPullDriver } from './generic-pull-driver.js';
import { KindleDriver } from './kindle-driver.js';
import { KoboDriver } from './kobo-driver.js';
import { discoverSshConfigHosts } from './ssh-config.js';
import {
  StandaloneDeployService,
  type StandaloneOperationContext,
  type StandaloneServiceDeps,
} from './standalone-service.js';

export interface EinkDeviceControllerOptions {
  db: WeatherDatabase;
  forecastService: ForecastService;
  now?: () => Date;
  sshRunner?: EinkSshRunner;
  allowedHosts?: readonly string[];
  enabled?: boolean;
  fbinkBin?: string;
  pullRemoteDir?: string;
  sshTimeoutMs?: number;
  renderPngOptions?: Omit<KindlePngRenderOptions, 'orientation' | 'preview'>;
  renderPng?: (
    forecast: SynthesizedForecastResponse,
    options: KindlePngRenderOptions,
  ) => RenderedKindlePng;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
  discoverServerUrls?: () => string[];
  /** 可注入 `~/.ssh/config` 主機別名探測函式（供單元測試決定性輸出） */
  discoverSshHosts?: () => string[];
  /** 可注入 Standalone 佈署服務設定（路徑、CWA 金鑰與測試替換） */
  standalone?: StandaloneServiceDeps;
}

export class EinkDeviceController {
  private readonly db: WeatherDatabase;
  private readonly forecastService: ForecastService;
  private readonly now: () => Date;
  private readonly sshRunner: EinkSshRunner;
  private readonly allowedHosts: readonly string[];
  private readonly hostAllowlistRestricted: boolean;
  private readonly enabled: boolean;
  private readonly defaultKindleFbinkBin?: string;
  private readonly defaultKindlePullRemoteDir?: string;
  private readonly sshTimeoutMs: number;
  private readonly renderPngOptions?: Omit<KindlePngRenderOptions, 'orientation' | 'preview'>;
  private readonly renderPngImpl: (
    forecast: SynthesizedForecastResponse,
    options: KindlePngRenderOptions,
  ) => RenderedKindlePng;
  private readonly logger: Pick<Console, 'log' | 'warn' | 'error'>;
  private readonly discoverServerUrls: () => string[];
  private readonly discoverSshHosts: () => string[];
  private readonly drivers: Record<EinkDeviceDriverType, EinkDeviceDriver>;
  private readonly standaloneService: StandaloneDeployService;

  private schedulerStarted = false;
  private readonly schedulerTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly autoPushInFlight = new Set<string>();

  constructor(options: EinkDeviceControllerOptions) {
    this.db = options.db;
    this.forecastService = options.forecastService;
    this.now = options.now ?? (() => new Date());
    this.sshTimeoutMs =
      options.sshTimeoutMs ??
      parseKindleSshTimeoutMs(
        process.env.EINK_SSH_TIMEOUT_MS ?? process.env.KINDLE_SSH_TIMEOUT_MS,
        DEFAULT_KINDLE_SSH_TIMEOUT_MS,
      );
    this.sshRunner = options.sshRunner ?? createDefaultKindleSshRunner(this.sshTimeoutMs);

    this.hostAllowlistRestricted =
      options.allowedHosts !== undefined ||
      isExplicitHostAllowlistConfigured(
        process.env.EINK_ALLOWED_HOSTS,
        process.env.KINDLE_ALLOWED_HOSTS,
      );

    const configuredHosts =
      options.allowedHosts !== undefined
        ? options.allowedHosts.map((h) => h.trim()).filter(isSafeKindleHostToken)
        : parseAllowedEinkHosts(process.env.EINK_ALLOWED_HOSTS, process.env.KINDLE_ALLOWED_HOSTS);
    this.allowedHosts =
      configuredHosts.length > 0 ? [...new Set(configuredHosts)] : [...DEFAULT_EINK_ALLOWED_HOSTS];

    this.enabled =
      options.enabled ??
      parseKindleControlEnabled(
        process.env.EINK_CONTROL_ENABLED ?? process.env.KINDLE_CONTROL_ENABLED,
        true,
      );

    const candidateFbink = options.fbinkBin?.trim() || process.env.KINDLE_FBINK_BIN?.trim();
    this.defaultKindleFbinkBin =
      candidateFbink && isSafeRemotePath(candidateFbink) ? candidateFbink : undefined;

    const candidateRemoteDir =
      options.pullRemoteDir?.trim() || process.env.KINDLE_PULL_REMOTE_DIR?.trim();
    this.defaultKindlePullRemoteDir =
      candidateRemoteDir && isSafeRemotePath(candidateRemoteDir) ? candidateRemoteDir : undefined;

    this.renderPngOptions = options.renderPngOptions;
    this.renderPngImpl = options.renderPng ?? renderKindleWeatherPng;
    this.logger = options.logger ?? console;
    this.discoverServerUrls = options.discoverServerUrls ?? (() => discoverSuggestedServerUrls());
    this.discoverSshHosts = options.discoverSshHosts ?? (() => discoverSshConfigHosts());

    this.drivers = {
      kindle: new KindleDriver(),
      kobo: new KoboDriver(),
      'generic-pull': new GenericPullDriver(),
    };
    this.standaloneService = new StandaloneDeployService({
      now: this.now,
      serverCwaApiKey: () => resolveEffectiveCwaApiKey(this.db),
      ...options.standalone,
    });
  }

  getAllowedHosts(): readonly string[] {
    return this.allowedHosts;
  }

  isHostAllowlistRestricted(): boolean {
    return this.hostAllowlistRestricted;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getDriver(driverType: EinkDeviceDriverType): EinkDeviceDriver {
    return this.drivers[driverType];
  }

  private assertEnabled(): void {
    if (!this.enabled) {
      throw new EinkControlError(
        'EINK_CONTROL_DISABLED',
        'E-Ink remote SSH control is disabled by EINK_CONTROL_ENABLED / KINDLE_CONTROL_ENABLED',
      );
    }
  }

  assertHostAllowed(host: string): string {
    const trimmed = host.trim();
    if (!trimmed || !isSafeKindleHostToken(trimmed)) {
      throw new EinkControlError(
        'EINK_HOST_NOT_ALLOWED',
        `Invalid E-Ink SSH host "${host}": only letters, digits, ".", "_", "-" are allowed`,
        { host: trimmed || host },
      );
    }
    if (this.hostAllowlistRestricted && !this.allowedHosts.includes(trimmed)) {
      throw new EinkControlError(
        'EINK_HOST_NOT_ALLOWED',
        `E-Ink SSH host "${host}" is not in the allowed whitelist (${this.allowedHosts.join(', ')})`,
        { host: trimmed },
      );
    }
    return trimmed;
  }

  private resolveSuggestedSshHosts(devices: readonly EinkDevice[]): string[] {
    if (this.hostAllowlistRestricted) {
      return [...this.allowedHosts];
    }

    const candidates: string[] = [];
    const seen = new Set<string>();
    const pushIfValid = (raw: string | undefined): void => {
      const trimmed = raw?.trim();
      if (!trimmed || !isSafeKindleHostToken(trimmed) || seen.has(trimmed)) {
        return;
      }
      seen.add(trimmed);
      candidates.push(trimmed);
    };

    for (const host of this.discoverSshHosts()) {
      pushIfValid(host);
    }
    for (const device of devices) {
      pushIfValid(device.sshWifiHost);
      pushIfValid(device.sshUsbHost);
      pushIfValid(device.sshHost);
    }
    return candidates;
  }

  private assertSafePathOverride(label: string, path: string | null | undefined): void {
    if (path === undefined || path === null || path.trim() === '') {
      return;
    }
    if (!isSafeRemotePath(path.trim())) {
      throw new EinkControlError(
        'EINK_INVALID_CONFIG',
        `Invalid ${label} "${path}": only alphanumeric, /, _, ., - characters are allowed`,
      );
    }
  }

  private async execSsh(
    host: string,
    remoteCommand: string,
    stdin?: Buffer,
    timeoutMsOverride?: number,
  ): Promise<EinkSshExecResult> {
    this.assertEnabled();
    const safeHost = this.assertHostAllowed(host);
    const effectiveTimeoutMs =
      timeoutMsOverride !== undefined
        ? Math.max(this.sshTimeoutMs, timeoutMsOverride)
        : this.sshTimeoutMs;
    try {
      return await this.sshRunner(safeHost, remoteCommand, {
        ...(stdin !== undefined ? { stdin } : {}),
        timeoutMs: effectiveTimeoutMs,
      });
    } catch (error) {
      if (error instanceof EinkControlError) {
        throw error;
      }
      if (error instanceof KindleControlError) {
        throw new EinkControlError(error.code, error.message, { host: error.host, cause: error });
      }
      const message = error instanceof Error ? error.message : String(error);
      const isTimeout =
        message.toLowerCase().includes('timed out') || message.toLowerCase().includes('timeout');
      throw new EinkControlError(isTimeout ? 'EINK_SSH_TIMEOUT' : 'EINK_SSH_ERROR', message, {
        host: safeHost,
        cause: error,
      });
    }
  }

  private enrichDevice(device: EinkDevice): EinkDeviceResponse {
    const capabilities = getEinkDriverCapabilities(device.driver);
    const effectiveDimensions = resolveEinkDeviceDimensions(device);
    const pullOverdue = isPullHeartbeatOverdue(device, this.now());
    const pullUrlPath = `/api/render/eink.png?deviceId=${encodeURIComponent(device.id)}&mode=pull`;
    return EinkDeviceResponseSchema.parse({
      ...device,
      capabilities,
      effectiveDimensions,
      pullOverdue,
      pullUrlPath,
    });
  }

  private getDefaultKindleDevice(): EinkDevice {
    return this.db.einkDevices.ensureDefaultKindleDevice({
      sshHost: this.allowedHosts[0] ?? 'kindle-usb',
    });
  }

  private requireDevice(deviceId: string): EinkDevice {
    if (deviceId === DEFAULT_EINK_KINDLE_DEVICE_ID) {
      return this.getDefaultKindleDevice();
    }
    const found = this.db.einkDevices.getById(deviceId);
    if (!found) {
      throw new DatabaseError('NOT_FOUND', `E-ink device "${deviceId}" not found`);
    }
    return found;
  }

  private resolveDriverContext(device: EinkDevice, requestedHost?: string): EinkDriverContext {
    const driver = this.getDriver(device.driver);
    if (!driver.capabilities.canSshControl) {
      return {
        device,
        host: '',
        fbinkBin: '',
        remoteDir: '',
        execSsh: this.execSsh.bind(this),
        now: this.now,
      };
    }

    const candidateHost =
      requestedHost?.trim() ||
      device.sshHost?.trim() ||
      device.sshWifiHost?.trim() ||
      device.sshUsbHost?.trim() ||
      (device.driver === 'kobo'
        ? this.allowedHosts.find((h) => h.startsWith('kobo')) ?? this.allowedHosts[0]
        : this.allowedHosts[0]);
    if (!candidateHost) {
      throw new EinkControlError(
        'EINK_INVALID_CONFIG',
        `Device "${device.id}" has no SSH host configured`,
        { deviceId: device.id },
      );
    }

    const host = this.assertHostAllowed(candidateHost);
    const fbinkBin =
      device.fbinkBin?.trim() ||
      (device.driver === 'kindle' && this.defaultKindleFbinkBin
        ? this.defaultKindleFbinkBin
        : driver.defaultFbinkBin);
    const remoteDir =
      device.remoteDir?.trim() ||
      (device.driver === 'kindle' && this.defaultKindlePullRemoteDir
        ? this.defaultKindlePullRemoteDir
        : driver.defaultRemoteDir);

    if (!isSafeRemotePath(fbinkBin) || !isSafeRemotePath(remoteDir)) {
      throw new EinkControlError(
        'EINK_INVALID_CONFIG',
        `Unsafe remote path configuration on device "${device.id}"`,
        { host, deviceId: device.id },
      );
    }

    return {
      device,
      host,
      fbinkBin,
      remoteDir,
      execSsh: this.execSsh.bind(this),
      now: this.now,
    };
  }

  private assertLightRange(device: EinkDevice, light: number | undefined, warmth: number | undefined): void {
    const caps = getEinkDriverCapabilities(device.driver);
    if (light !== undefined) {
      if (!caps.canFrontlight) {
        throw new EinkControlError(
          'EINK_OPERATION_NOT_SUPPORTED',
          `Device "${device.id}" (${device.driver}) does not support frontlight control`,
          { deviceId: device.id },
        );
      }
      if (light < caps.frontlightMin || light > caps.frontlightMax) {
        throw new EinkControlError(
          'EINK_INVALID_CONFIG',
          `Frontlight must be between ${caps.frontlightMin} and ${caps.frontlightMax} for "${device.driver}"`,
          { deviceId: device.id },
        );
      }
    }
    if (warmth !== undefined) {
      if (!caps.canWarmth) {
        throw new EinkControlError(
          'EINK_OPERATION_NOT_SUPPORTED',
          `Device "${device.id}" (${device.driver}) does not support warmth control`,
          { deviceId: device.id },
        );
      }
      const min = caps.warmthMin ?? 0;
      const max = caps.warmthMax ?? 10;
      if (warmth < min || warmth > max) {
        throw new EinkControlError(
          'EINK_INVALID_CONFIG',
          `Warmth must be between ${min} and ${max} for "${device.driver}"`,
          { deviceId: device.id },
        );
      }
    }
  }

  // ===== Multi-device CRUD =====

  listDevices(): EinkDevicesListResponse {
    let devices = this.db.einkDevices.list();
    if (devices.length === 0) {
      this.getDefaultKindleDevice();
      devices = this.db.einkDevices.list();
    }
    const defaultDeviceId =
      devices.find((d) => d.id === DEFAULT_EINK_KINDLE_DEVICE_ID)?.id ?? devices[0]!.id;

    return EinkDevicesListResponseSchema.parse({
      items: devices.map((device) => this.enrichDevice(device)),
      allowedHosts: [...this.allowedHosts],
      suggestedSshHosts: this.resolveSuggestedSshHosts(devices),
      hostAllowlistRestricted: this.hostAllowlistRestricted,
      controlEnabled: this.enabled,
      suggestedServerUrls: this.discoverServerUrls(),
      defaultDeviceId,
    });
  }

  getDevice(deviceId: string): EinkDeviceResponse {
    return this.enrichDevice(this.requireDevice(deviceId));
  }

  getDeviceRawOrNull(deviceId: string): EinkDevice | null {
    if (deviceId === DEFAULT_EINK_KINDLE_DEVICE_ID) {
      return this.getDefaultKindleDevice();
    }
    return this.db.einkDevices.getById(deviceId);
  }

  createDevice(input: CreateEinkDeviceRequest): EinkDeviceResponse {
    const caps = getEinkDriverCapabilities(input.driver);
    if (caps.canSshControl) {
      if (input.sshHost !== undefined) {
        this.assertHostAllowed(input.sshHost);
      }
      if (input.sshWifiHost !== undefined) {
        this.assertHostAllowed(input.sshWifiHost);
      }
      if (input.sshUsbHost !== undefined) {
        this.assertHostAllowed(input.sshUsbHost);
      }
    }
    this.assertSafePathOverride('fbinkBin', input.fbinkBin);
    this.assertSafePathOverride('remoteDir', input.remoteDir);

    const hasAnyInputHost = Boolean(
      input.sshHost?.trim() || input.sshWifiHost?.trim() || input.sshUsbHost?.trim(),
    );
    const created = this.db.einkDevices.create({
      ...input,
      ...(caps.canSshControl && !hasAnyInputHost
        ? {
            sshHost:
              input.driver === 'kobo'
                ? this.allowedHosts.find((h) => h.startsWith('kobo')) ?? this.allowedHosts[0]
                : this.allowedHosts[0],
          }
        : {}),
    });
    this.syncDeviceScheduler(created.id);
    return this.enrichDevice(created);
  }

  updateDevice(deviceId: string, patch: UpdateEinkDeviceRequest): EinkDeviceResponse {
    const existing = this.requireDevice(deviceId);
    const caps = getEinkDriverCapabilities(existing.driver);
    if (caps.canSshControl) {
      if (patch.sshHost !== undefined && patch.sshHost !== null) {
        this.assertHostAllowed(patch.sshHost);
      }
      if (patch.sshWifiHost !== undefined && patch.sshWifiHost !== null) {
        this.assertHostAllowed(patch.sshWifiHost);
      }
      if (patch.sshUsbHost !== undefined && patch.sshUsbHost !== null) {
        this.assertHostAllowed(patch.sshUsbHost);
      }
      if (
        patch.sshHost !== undefined ||
        patch.sshWifiHost !== undefined ||
        patch.sshUsbHost !== undefined
      ) {
        const nextWifi =
          patch.sshWifiHost !== undefined
            ? patch.sshWifiHost?.trim() || undefined
            : existing.sshWifiHost;
        const nextUsb =
          patch.sshUsbHost !== undefined
            ? patch.sshUsbHost?.trim() || undefined
            : existing.sshUsbHost;
        const nextActive =
          patch.sshHost !== undefined ? patch.sshHost?.trim() || undefined : existing.sshHost;
        const endpointsTouched =
          patch.sshWifiHost !== undefined || patch.sshUsbHost !== undefined;
        if (endpointsTouched ? !nextWifi && !nextUsb && !patch.sshHost : !nextActive && !nextWifi && !nextUsb) {
          throw new EinkControlError(
            'EINK_INVALID_CONFIG',
            'SSH device must configure at least one Wi-Fi or USB SSH host',
            { deviceId: existing.id },
          );
        }
      }
    }
    this.assertSafePathOverride('fbinkBin', patch.fbinkBin);
    this.assertSafePathOverride('remoteDir', patch.remoteDir);
    if (patch.frontlight !== undefined || (patch.warmth !== undefined && patch.warmth !== null)) {
      this.assertLightRange(
        existing,
        patch.frontlight,
        patch.warmth !== null ? patch.warmth : undefined,
      );
    }

    const updated = this.db.einkDevices.update(existing.id, patch);
    if (!updated) {
      throw new DatabaseError('NOT_FOUND', `E-ink device "${deviceId}" not found`);
    }
    this.syncDeviceScheduler(updated.id);
    return this.enrichDevice(updated);
  }

  deleteDevice(deviceId: string): boolean {
    this.clearDeviceTimer(deviceId);
    return this.db.einkDevices.delete(deviceId);
  }

  // ===== Multi-device Control Operations =====

  async getDeviceStatus(deviceId: string, requestedHost?: string): Promise<EinkDeviceStatus> {
    const device = this.requireDevice(deviceId);
    const driver = this.getDriver(device.driver);
    const ctx = this.resolveDriverContext(device, requestedHost);
    return driver.getStatus(ctx);
  }

  async pushDevice(
    deviceId: string,
    options: EinkDevicePushRequest = {},
    signal?: AbortSignal,
  ): Promise<EinkDevicePushResponse> {
    const device = this.requireDevice(deviceId);
    const driver = this.getDriver(device.driver);
    if (!driver.capabilities.canPush) {
      throw new EinkControlError(
        'EINK_OPERATION_NOT_SUPPORTED',
        `Push is not supported for device "${device.id}" (${device.driver})`,
        { deviceId: device.id },
      );
    }

    const ctx = this.resolveDriverContext(device, options.host);
    this.assertEnabled();

    const orientation: EinkOrientation = options.orientation ?? device.orientation;
    const hours = options.hours ?? device.hours;
    const locationId = options.locationId ?? device.locationId;
    const preventSleep = options.preventSleep ?? device.preventSleepOnPush;
    const baseMs = this.now().getTime();
    const endTime = new Date(baseMs + hours * 60 * 60 * 1000).toISOString();

    try {
      const forecast = await this.forecastService.queryForecast({
        endTime,
        locationId,
        refresh: options.refresh,
        summaryMode: 'smart_day',
        signal,
      });

      const rendered = this.renderPngImpl(forecast, {
        ...this.renderPngOptions,
        orientation,
        preview: false,
        ...(device.deviceProfileId === 'custom' &&
        device.customWidth !== undefined &&
        device.customHeight !== undefined
          ? {
              width: device.customWidth,
              height: device.customHeight,
              deviceLabel: device.name,
            }
          : device.deviceProfileId !== 'custom'
            ? { deviceProfileId: device.deviceProfileId }
            : {}),
        ...(device.pullShowFooterStatus
          ? {
              deviceFooter: {
                mode: 'push',
              },
            }
          : {}),
      });

      const { wokeFromState } = await driver.pushPng(ctx, rendered.png, { preventSleep });

      const pushedAt = formatTaipeiIsoTimestamp(this.now());
      this.db.einkDevices.recordPushSuccess(device.id, pushedAt);

      return EinkDevicePushResponseSchema.parse({
        ok: true,
        deviceId: device.id,
        driver: device.driver,
        host: ctx.host,
        orientation: rendered.orientation,
        dimensions: `${rendered.width}x${rendered.height}`,
        bytes: rendered.png.byteLength,
        forecastGeneratedAt: forecast.generatedAt,
        ...(wokeFromState !== undefined ? { wokeFromState } : {}),
        pushedAt,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.db.einkDevices.recordPushError(device.id, message);
      throw error;
    }
  }

  async enterDeviceKiosk(
    deviceId: string,
    options: EinkDeviceKioskRequest = {},
    signal?: AbortSignal,
  ): Promise<EinkDeviceKioskResponse> {
    const device = this.requireDevice(deviceId);
    const driver = this.getDriver(device.driver);
    if (!driver.capabilities.canKiosk) {
      throw new EinkControlError(
        'EINK_OPERATION_NOT_SUPPORTED',
        `Kiosk mode is not supported for device "${device.id}" (${device.driver})`,
        { deviceId: device.id },
      );
    }

    const light = options.light ?? device.frontlight;
    const warmth = options.warmth ?? device.warmth;
    this.assertLightRange(device, light, warmth);

    const ctx = this.resolveDriverContext(device, options.host);
    await driver.enterKiosk(ctx, { light, warmth });

    const lightChanged = options.light !== undefined && options.light !== device.frontlight;
    const warmthChanged = options.warmth !== undefined && options.warmth !== device.warmth;
    if (lightChanged || warmthChanged) {
      this.db.einkDevices.update(device.id, {
        ...(lightChanged ? { frontlight: light } : {}),
        ...(warmthChanged ? { warmth } : {}),
      });
    }

    let pushResult: EinkDevicePushResponse | undefined;
    if (options.pushAfter) {
      pushResult = await this.pushDevice(
        device.id,
        {
          host: ctx.host,
          orientation: options.orientation,
          locationId: options.locationId,
          hours: options.hours,
          refresh: options.refresh,
        },
        signal,
      );
    }

    return EinkDeviceKioskResponseSchema.parse({
      ok: true,
      deviceId: device.id,
      driver: device.driver,
      host: ctx.host,
      frontlight: light,
      ...(warmth !== undefined ? { warmth } : {}),
      mode: 'kiosk',
      ...(pushResult !== undefined ? { pushResult } : {}),
      updatedAt: formatTaipeiIsoTimestamp(this.now()),
    });
  }

  async restoreDevice(
    deviceId: string,
    options: EinkDeviceRestoreRequest = {},
  ): Promise<EinkDeviceRestoreResponse> {
    const device = this.requireDevice(deviceId);
    const driver = this.getDriver(device.driver);
    if (!driver.capabilities.canKiosk) {
      throw new EinkControlError(
        'EINK_OPERATION_NOT_SUPPORTED',
        `Restore is not supported for device "${device.id}" (${device.driver})`,
        { deviceId: device.id },
      );
    }

    const ctx = this.resolveDriverContext(device, options.host);
    const { hotRestored, message } = await driver.restore(ctx);

    return EinkDeviceRestoreResponseSchema.parse({
      ok: true,
      deviceId: device.id,
      driver: device.driver,
      host: ctx.host,
      mode: 'normal',
      hotRestored,
      message,
      updatedAt: formatTaipeiIsoTimestamp(this.now()),
    });
  }

  async setDeviceLight(
    deviceId: string,
    options: EinkDeviceLightRequest,
  ): Promise<EinkDeviceLightResponse> {
    const device = this.requireDevice(deviceId);
    const driver = this.getDriver(device.driver);
    this.assertLightRange(device, options.light, options.warmth);

    const ctx = this.resolveDriverContext(device, options.host);
    await driver.setLight(ctx, { light: options.light, warmth: options.warmth });

    const updated = this.db.einkDevices.update(device.id, {
      ...(options.light !== undefined ? { frontlight: options.light } : {}),
      ...(options.warmth !== undefined ? { warmth: options.warmth } : {}),
    })!;

    return EinkDeviceLightResponseSchema.parse({
      ok: true,
      deviceId: device.id,
      driver: device.driver,
      host: ctx.host,
      frontlight: updated.frontlight,
      ...(updated.warmth !== undefined ? { warmth: updated.warmth } : {}),
      updatedAt: formatTaipeiIsoTimestamp(this.now()),
    });
  }

  async startDevicePullMode(
    deviceId: string,
    options: EinkDevicePullStartRequest = {},
  ): Promise<EinkDevicePullStartResponse> {
    const existing = this.requireDevice(deviceId);
    const driver = this.getDriver(existing.driver);
    if (!driver.capabilities.canPullDeploy) {
      throw new EinkControlError(
        'EINK_OPERATION_NOT_SUPPORTED',
        `SSH Pull deploy is not supported for device "${existing.id}" (${existing.driver})`,
        { deviceId: existing.id },
      );
    }

    const ctx = this.resolveDriverContext(existing, options.host);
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
      throw new EinkControlError(
        'EINK_INVALID_CONFIG',
        'At least one reachable Server URL (e.g. http://192.168.x.x:3000) is required to start Wireless Pull Mode',
        { host: ctx.host, deviceId: existing.id },
      );
    }

    const intervalSeconds = options.intervalSeconds ?? existing.pullIntervalSeconds;
    const frontlight = options.light ?? existing.frontlight;
    const warmth = options.warmth ?? existing.warmth;
    this.assertLightRange(existing, frontlight, warmth);

    const maxCycles = options.maxCycles ?? (options.testMode ? 3 : 0);
    const maxFailures = options.maxFailures ?? existing.pullMaxFailures;
    const stopOnUsbReplug = options.stopOnUsbReplug ?? existing.pullStopOnUsbReplug;

    const updated = this.db.einkDevices.update(existing.id, {
      sshHost: ctx.host,
      frontlight,
      ...(warmth !== undefined ? { warmth } : {}),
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
    })!;

    const updatedCtx = this.resolveDriverContext(updated, ctx.host);
    await driver.startPullMode(updatedCtx, {
      serverUrls: updated.pullServerUrls,
      defaultIntervalSeconds: updated.pullIntervalSeconds,
      frontlight: updated.frontlight,
      warmth: updated.warmth,
      maxCycles,
      maxFailures: updated.pullMaxFailures,
      stopOnUsbReplug: updated.pullStopOnUsbReplug,
    });

    const startedAt = formatTaipeiIsoTimestamp(this.now());
    const firstExpectedWakeAt = formatTaipeiIsoTimestamp(
      new Date(this.now().getTime() + Math.max(30, intervalSeconds) * 1000),
    );
    this.db.einkDevices.markPullStarted(updated.id, firstExpectedWakeAt);

    return EinkDevicePullStartResponseSchema.parse({
      ok: true,
      deviceId: updated.id,
      driver: updated.driver,
      host: updatedCtx.host,
      pullState: 'active',
      serverUrls: updated.pullServerUrls,
      intervalSeconds: updated.pullIntervalSeconds,
      frontlight: updated.frontlight,
      ...(updated.warmth !== undefined ? { warmth: updated.warmth } : {}),
      maxCycles,
      remoteDir: updatedCtx.remoteDir,
      startedAt,
    });
  }

  async stopDevicePullMode(
    deviceId: string,
    options: EinkDevicePullStopRequest = {},
  ): Promise<EinkDevicePullStopResponse> {
    const existing = this.requireDevice(deviceId);
    const driver = this.getDriver(existing.driver);
    const updatedAt = formatTaipeiIsoTimestamp(this.now());

    if (options.immediateSsh) {
      if (!driver.capabilities.canPullDeploy) {
        throw new EinkControlError(
          'EINK_OPERATION_NOT_SUPPORTED',
          `Immediate SSH stop is not supported for device "${existing.id}" (${existing.driver})`,
          { deviceId: existing.id },
        );
      }

      const ctx = this.resolveDriverContext(existing, options.host);
      const { message } = await driver.stopPullModeImmediate(ctx);
      this.db.einkDevices.recordPullStopped(existing.id, {
        stoppedAt: updatedAt,
        reason: 'dashboard_immediate_ssh',
      });

      return EinkDevicePullStopResponseSchema.parse({
        ok: true,
        deviceId: existing.id,
        driver: existing.driver,
        pullState: 'idle',
        immediateSshExecuted: true,
        message,
        updatedAt,
      });
    }

    if (existing.pullState === 'idle') {
      return EinkDevicePullStopResponseSchema.parse({
        ok: true,
        deviceId: existing.id,
        driver: existing.driver,
        pullState: 'idle',
        immediateSshExecuted: false,
        message: '無線 Pull 模式目前未啟用（已處於 idle 狀態）',
        updatedAt,
      });
    }

    this.db.einkDevices.markPullStopping(existing.id);
    return EinkDevicePullStopResponseSchema.parse({
      ok: true,
      deviceId: existing.id,
      driver: existing.driver,
      pullState: 'stopping',
      immediateSshExecuted: false,
      message: `已預約停止：${existing.name} 下一次定時喚醒拉圖時將收到 stop 指令並自動退出恢復正常閱讀`,
      updatedAt,
    });
  }

  handleDevicePullRenderRequest(
    deviceId: string,
    telemetry: KindlePullRenderTelemetry,
  ): KindlePullRenderDirective {
    const nowDate = this.now();
    const nowIso = formatTaipeiIsoTimestamp(nowDate);
    const device = this.requireDevice(deviceId);

    const action: KindlePullAction = device.pullState === 'stopping' ? 'stop' : 'continue';
    const nextRefresh = computeNextPullRefreshSeconds(nowDate, device);

    if (action === 'stop') {
      this.db.einkDevices.recordPullHeartbeat(device.id, {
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
      this.db.einkDevices.recordPullHeartbeat(device.id, {
        heartbeatAt: nowIso,
        batteryLevel: telemetry.batteryLevel,
        isCharging: telemetry.isCharging,
        usbOnline: telemetry.usbOnline,
        mode: 'pull',
        cycleCount: telemetry.cycleCount,
        wifiReconnectSeconds: telemetry.wifiReconnectSeconds,
        expectedNextWakeAt: nextRefresh.expectedNextWakeAt,
        lastAction: 'continue',
        nextPullState: device.pullState === 'idle' ? 'active' : device.pullState,
      });
    }

    return {
      action,
      nextRefreshSeconds: nextRefresh.seconds,
      expectedNextWakeAt: nextRefresh.expectedNextWakeAt,
      inNightSleep: nextRefresh.inNightSleep,
      showFooterStatus: device.pullShowFooterStatus,
      pullStateBefore: device.pullState,
    };
  }

  recordDevicePullReport(
    deviceId: string,
    report: EinkDevicePullReportRequest,
  ): EinkDevicePullReportResponse {
    const nowDate = this.now();
    const recordedAt = formatTaipeiIsoTimestamp(nowDate);
    const current = this.requireDevice(deviceId);
    const nextRefresh = computeNextPullRefreshSeconds(nowDate, current);

    if (report.event === 'stopped') {
      const updated = this.db.einkDevices.recordPullStopped(current.id, {
        stoppedAt: recordedAt,
        reason: report.reason ?? 'device_stopped',
        batteryLevel: report.batteryLevel,
        isCharging: report.isCharging,
        usbOnline: report.usbOnline,
        cycleCount: report.cycleCount,
      })!;
      return EinkDevicePullReportResponseSchema.parse({
        ok: true,
        deviceId: current.id,
        pullState: updated.pullState,
        action: 'stop',
        nextRefreshSeconds: nextRefresh.seconds,
        expectedNextWakeAt: nextRefresh.expectedNextWakeAt,
        recordedAt,
      });
    }

    if (report.event === 'error') {
      const updated = this.db.einkDevices.recordPullError(current.id, {
        recordedAt,
        error: report.error ?? report.reason ?? 'Device pull error',
        batteryLevel: report.batteryLevel,
        isCharging: report.isCharging,
        usbOnline: report.usbOnline,
        cycleCount: report.cycleCount,
      })!;
      const action: KindlePullAction = updated.pullState === 'stopping' ? 'stop' : 'continue';
      return EinkDevicePullReportResponseSchema.parse({
        ok: true,
        deviceId: current.id,
        pullState: updated.pullState,
        action,
        nextRefreshSeconds: nextRefresh.seconds,
        expectedNextWakeAt: nextRefresh.expectedNextWakeAt,
        recordedAt,
      });
    }

    const action: KindlePullAction = current.pullState === 'stopping' ? 'stop' : 'continue';
    const updated = this.db.einkDevices.recordPullHeartbeat(current.id, {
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
    })!;

    return EinkDevicePullReportResponseSchema.parse({
      ok: true,
      deviceId: current.id,
      pullState: updated.pullState,
      action,
      nextRefreshSeconds: nextRefresh.seconds,
      expectedNextWakeAt: nextRefresh.expectedNextWakeAt,
      recordedAt,
    });
  }

  // ===== Legacy /api/kindle/* 100% Backward-Compatibility Adapter =====

  private deviceToLegacyKindleSettings(device: EinkDevice): KindleSettingsResponse {
    return KindleSettingsResponseSchema.parse({
      host: device.sshHost ?? this.allowedHosts[0] ?? 'kindle-usb',
      orientation: device.orientation,
      frontlight: Math.min(24, Math.max(0, device.frontlight)),
      hours: device.hours,
      autoPushEnabled: device.autoPushEnabled,
      autoPushIntervalMinutes: device.autoPushIntervalMinutes,
      preventSleepOnPush: device.preventSleepOnPush,
      ...(device.lastPushedAt !== undefined ? { lastPushedAt: device.lastPushedAt } : {}),
      ...(device.lastPushError !== undefined ? { lastPushError: device.lastPushError } : {}),
      pullState: device.pullState,
      pullServerUrls: device.pullServerUrls,
      pullIntervalSeconds: device.pullIntervalSeconds,
      pullNightSleepEnabled: device.pullNightSleepEnabled,
      pullNightStartHour: device.pullNightStartHour,
      pullNightEndHour: device.pullNightEndHour,
      pullShowFooterStatus: device.pullShowFooterStatus,
      pullMaxFailures: device.pullMaxFailures,
      pullStopOnUsbReplug: device.pullStopOnUsbReplug,
      pullHeartbeat: device.pullHeartbeat,
      updatedAt: device.updatedAt,
      allowedHosts: [...this.allowedHosts],
      controlEnabled: this.enabled,
      suggestedServerUrls: this.discoverServerUrls(),
      pullOverdue: isPullHeartbeatOverdue(device, this.now()),
    });
  }

  getLegacyKindleSettings(): KindleSettingsResponse {
    return this.deviceToLegacyKindleSettings(this.getDefaultKindleDevice());
  }

  updateLegacyKindleSettings(patch: UpdateKindleSettingsRequest): KindleSettingsResponse {
    try {
      const existing = this.getDefaultKindleDevice();
      const updated = this.updateDevice(existing.id, {
        ...(patch.host !== undefined ? { sshHost: patch.host } : {}),
        ...(patch.orientation !== undefined ? { orientation: patch.orientation } : {}),
        ...(patch.frontlight !== undefined ? { frontlight: patch.frontlight } : {}),
        ...(patch.hours !== undefined ? { hours: patch.hours } : {}),
        ...(patch.autoPushEnabled !== undefined ? { autoPushEnabled: patch.autoPushEnabled } : {}),
        ...(patch.autoPushIntervalMinutes !== undefined
          ? { autoPushIntervalMinutes: patch.autoPushIntervalMinutes }
          : {}),
        ...(patch.preventSleepOnPush !== undefined
          ? { preventSleepOnPush: patch.preventSleepOnPush }
          : {}),
        ...(patch.pullServerUrls !== undefined ? { pullServerUrls: patch.pullServerUrls } : {}),
        ...(patch.pullIntervalSeconds !== undefined
          ? { pullIntervalSeconds: patch.pullIntervalSeconds }
          : {}),
        ...(patch.pullNightSleepEnabled !== undefined
          ? { pullNightSleepEnabled: patch.pullNightSleepEnabled }
          : {}),
        ...(patch.pullNightStartHour !== undefined
          ? { pullNightStartHour: patch.pullNightStartHour }
          : {}),
        ...(patch.pullNightEndHour !== undefined ? { pullNightEndHour: patch.pullNightEndHour } : {}),
        ...(patch.pullShowFooterStatus !== undefined
          ? { pullShowFooterStatus: patch.pullShowFooterStatus }
          : {}),
        ...(patch.pullMaxFailures !== undefined ? { pullMaxFailures: patch.pullMaxFailures } : {}),
        ...(patch.pullStopOnUsbReplug !== undefined
          ? { pullStopOnUsbReplug: patch.pullStopOnUsbReplug }
          : {}),
      });
      return this.deviceToLegacyKindleSettings(updated);
    } catch (error) {
      throw toKindleControlError(error);
    }
  }

  async getLegacyKindleStatus(requestedHost?: string): Promise<KindleDeviceStatus> {
    try {
      const status = await this.getDeviceStatus(DEFAULT_EINK_KINDLE_DEVICE_ID, requestedHost);
      return KindleDeviceStatusSchema.parse({
        host: status.host,
        connected: status.connected,
        checkedAt: status.checkedAt,
        ...(status.firmwareVersion !== undefined ? { firmwareVersion: status.firmwareVersion } : {}),
        ...(status.powerdState !== undefined ? { powerdState: status.powerdState } : {}),
        ...(status.batteryLevel !== undefined ? { batteryLevel: status.batteryLevel } : {}),
        ...(status.isCharging !== undefined ? { isCharging: status.isCharging } : {}),
        ...(status.preventScreenSaver !== undefined
          ? { preventScreenSaver: status.preventScreenSaver }
          : {}),
        ...(status.disableScreenOff !== undefined
          ? { disableScreenOff: status.disableScreenOff }
          : {}),
        ...(status.frontlight !== undefined ? { frontlight: Math.min(24, status.frontlight) } : {}),
        ...(status.nativeUiRunning !== undefined ? { lab126GuiRunning: status.nativeUiRunning } : {}),
        ...(status.nativeUiRaw !== undefined ? { lab126GuiRaw: status.nativeUiRaw } : {}),
        mode: status.mode,
      });
    } catch (error) {
      throw toKindleControlError(error);
    }
  }

  async pushLegacyKindle(
    options: KindlePushRequest = {},
    signal?: AbortSignal,
  ): Promise<KindlePushResponse> {
    try {
      const result = await this.pushDevice(DEFAULT_EINK_KINDLE_DEVICE_ID, options, signal);
      return KindlePushResponseSchema.parse({
        ok: true,
        host: result.host,
        orientation: result.orientation,
        dimensions: result.dimensions,
        bytes: result.bytes,
        forecastGeneratedAt: result.forecastGeneratedAt,
        ...(result.wokeFromState !== undefined ? { wokeFromState: result.wokeFromState } : {}),
        pushedAt: result.pushedAt,
      });
    } catch (error) {
      throw toKindleControlError(error);
    }
  }

  async enterLegacyKindleKiosk(
    options: KindleKioskRequest = {},
    signal?: AbortSignal,
  ): Promise<KindleKioskResponse> {
    try {
      const result = await this.enterDeviceKiosk(DEFAULT_EINK_KINDLE_DEVICE_ID, options, signal);
      return KindleKioskResponseSchema.parse({
        ok: true,
        host: result.host,
        frontlight: Math.min(24, result.frontlight),
        mode: 'kiosk',
        ...(result.pushResult !== undefined
          ? {
              pushResult: {
                ok: true,
                host: result.pushResult.host,
                orientation: result.pushResult.orientation,
                dimensions: result.pushResult.dimensions,
                bytes: result.pushResult.bytes,
                forecastGeneratedAt: result.pushResult.forecastGeneratedAt,
                ...(result.pushResult.wokeFromState !== undefined
                  ? { wokeFromState: result.pushResult.wokeFromState }
                  : {}),
                pushedAt: result.pushResult.pushedAt,
              },
            }
          : {}),
        updatedAt: result.updatedAt,
      });
    } catch (error) {
      throw toKindleControlError(error);
    }
  }

  async restoreLegacyKindle(options: KindleRestoreRequest = {}): Promise<KindleRestoreResponse> {
    try {
      const result = await this.restoreDevice(DEFAULT_EINK_KINDLE_DEVICE_ID, options);
      return KindleRestoreResponseSchema.parse({
        ok: true,
        host: result.host,
        mode: 'normal',
        updatedAt: result.updatedAt,
      });
    } catch (error) {
      throw toKindleControlError(error);
    }
  }

  async setLegacyKindleFrontlight(
    options: KindleFrontlightRequest,
  ): Promise<KindleFrontlightResponse> {
    try {
      const result = await this.setDeviceLight(DEFAULT_EINK_KINDLE_DEVICE_ID, {
        host: options.host,
        light: options.light,
      });
      return KindleFrontlightResponseSchema.parse({
        ok: true,
        host: result.host,
        frontlight: Math.min(24, result.frontlight),
        updatedAt: result.updatedAt,
      });
    } catch (error) {
      throw toKindleControlError(error);
    }
  }

  async startLegacyKindlePullMode(
    options: KindlePullStartRequest = {},
  ): Promise<KindlePullStartResponse> {
    try {
      const result = await this.startDevicePullMode(DEFAULT_EINK_KINDLE_DEVICE_ID, options);
      return KindlePullStartResponseSchema.parse({
        ok: true,
        host: result.host,
        pullState: 'active',
        serverUrls: result.serverUrls,
        intervalSeconds: result.intervalSeconds,
        frontlight: Math.min(24, result.frontlight),
        maxCycles: result.maxCycles,
        remoteDir: result.remoteDir,
        startedAt: result.startedAt,
      });
    } catch (error) {
      throw toKindleControlError(error);
    }
  }

  async stopLegacyKindlePullMode(
    options: KindlePullStopRequest = {},
  ): Promise<KindlePullStopResponse> {
    try {
      const result = await this.stopDevicePullMode(DEFAULT_EINK_KINDLE_DEVICE_ID, options);
      return KindlePullStopResponseSchema.parse({
        ok: true,
        pullState: result.pullState,
        immediateSshExecuted: result.immediateSshExecuted,
        message: result.message,
        updatedAt: result.updatedAt,
      });
    } catch (error) {
      throw toKindleControlError(error);
    }
  }

  recordLegacyKindlePullReport(report: KindlePullReportRequest): KindlePullReportResponse {
    const result = this.recordDevicePullReport(DEFAULT_EINK_KINDLE_DEVICE_ID, report);
    return KindlePullReportResponseSchema.parse({
      ok: true,
      pullState: result.pullState,
      action: result.action,
      nextRefreshSeconds: result.nextRefreshSeconds,
      expectedNextWakeAt: result.expectedNextWakeAt,
      recordedAt: result.recordedAt,
    });
  }

  // ===== Standalone 無伺服器獨立運作模式（ADR-012 / SESSION-020） =====

  private buildStandaloneContext(
    deviceId: string,
    hostOverride?: string,
  ): { device: EinkDevice; ctx: StandaloneOperationContext } {
    const device = this.requireDevice(deviceId);
    const driver = this.drivers[device.driver];
    if (!driver.capabilities.canStandaloneDeploy) {
      throw new EinkControlError(
        'EINK_OPERATION_NOT_SUPPORTED',
        `Device "${device.name}" (${device.driver}) does not support Standalone deployment`,
        { deviceId: device.id },
      );
    }
    this.assertEnabled();
    const rawHost = hostOverride?.trim() || device.sshHost?.trim() || '';
    if (!rawHost) {
      throw new EinkControlError(
        'EINK_INVALID_CONFIG',
        `Device "${device.name}" has no SSH host configured for Standalone deployment`,
        { deviceId: device.id },
      );
    }
    const host = this.assertHostAllowed(rawHost);
    const fbinkBin = device.fbinkBin?.trim() || driver.defaultFbinkBin;
    const savedDefaults = this.db.defaultLocations.list();
    const primaryDefault = savedDefaults[0]?.location;
    const defaultLocations = savedDefaults.map((item) => item.location);

    return {
      device,
      ctx: {
        device,
        host,
        fbinkBin,
        ...(primaryDefault ? { primaryDefaultLocation: primaryDefault } : {}),
        defaultLocations,
        listScheduleEvents: (filter) => this.db.scheduleEvents.list(filter),
        execSsh: (h, cmd, stdin, timeoutMs) => this.execSsh(h, cmd, stdin, timeoutMs),
      },
    };
  }

  async preflightDeviceStandalone(
    deviceId: string,
    request: Partial<StandalonePreflightRequest> = {},
  ): Promise<StandalonePreflightResponse> {
    const { ctx } = this.buildStandaloneContext(deviceId, request.host);
    return this.standaloneService.runPreflight(ctx, request);
  }

  async getDeviceStandaloneState(
    deviceId: string,
    hostOverride?: string,
  ): Promise<StandaloneDeviceStateResponse> {
    const { ctx } = this.buildStandaloneContext(deviceId, hostOverride);
    return this.standaloneService.getDeviceStandaloneState(ctx);
  }

  async deployDeviceStandalone(
    deviceId: string,
    request: Partial<StandaloneDeployRequest> = {},
  ): Promise<StandaloneDeployResponse> {
    const { device, ctx } = this.buildStandaloneContext(deviceId, request.host);
    const result = await this.standaloneService.deploy(ctx, request);

    this.db.einkDevices.update(device.id, {
      pullState: 'idle',
      ...(result.mode === 'production' ? { operationMode: 'standalone' } : {}),
      ...(request.orientation ? { orientation: request.orientation } : {}),
      ...(request.locationId ? { locationId: request.locationId } : {}),
    });
    this.syncDeviceScheduler(device.id);
    return result;
  }

  async restoreDeviceStandalone(
    deviceId: string,
    request: Partial<StandaloneRestoreRequest> = {},
  ): Promise<StandaloneRestoreResponse> {
    const { device, ctx } = this.buildStandaloneContext(deviceId, request.host);
    const result = await this.standaloneService.restore(ctx, request);

    this.db.einkDevices.update(device.id, {
      operationMode: 'push',
      pullState: 'idle',
    });
    this.syncDeviceScheduler(device.id);
    return result;
  }

  async syncDeviceStandaloneSchedule(
    deviceId: string,
    request: Partial<StandaloneSyncScheduleRequest> = {},
  ): Promise<StandaloneSyncScheduleResponse> {
    const { ctx } = this.buildStandaloneContext(deviceId, request.host);
    return this.standaloneService.syncSchedule(ctx, request);
  }

  // ===== Per-Device Auto-Push Scheduler =====

  startScheduler(): void {
    this.schedulerStarted = true;
    const devices = this.db.einkDevices.list();
    for (const device of devices) {
      this.syncDeviceScheduler(device.id);
    }
  }

  stopScheduler(): void {
    this.schedulerStarted = false;
    for (const timer of this.schedulerTimers.values()) {
      clearTimeout(timer);
    }
    this.schedulerTimers.clear();
  }

  private clearDeviceTimer(deviceId: string): void {
    const existing = this.schedulerTimers.get(deviceId);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.schedulerTimers.delete(deviceId);
    }
  }

  private syncDeviceScheduler(deviceId: string): void {
    this.clearDeviceTimer(deviceId);

    if (!this.schedulerStarted || !this.enabled) {
      return;
    }

    const device = this.db.einkDevices.getById(deviceId);
    if (!device || !device.autoPushEnabled) {
      return;
    }

    const caps = getEinkDriverCapabilities(device.driver);
    if (!caps.canPush) {
      return;
    }

    const delayMs = Math.max(1, device.autoPushIntervalMinutes) * 60_000;
    const timer = setTimeout(() => {
      void this.runScheduledPush(deviceId);
    }, delayMs);
    timer.unref?.();
    this.schedulerTimers.set(deviceId, timer);
  }

  private async runScheduledPush(deviceId: string): Promise<void> {
    if (!this.schedulerStarted) {
      return;
    }

    if (!this.autoPushInFlight.has(deviceId)) {
      const current = this.db.einkDevices.getById(deviceId);
      if (!current || !current.autoPushEnabled) {
        this.clearDeviceTimer(deviceId);
        return;
      }
      if (current.pullState !== 'idle' || current.operationMode === 'standalone') {
        this.syncDeviceScheduler(deviceId);
        return;
      }

      this.autoPushInFlight.add(deviceId);
      try {
        const result = await this.pushDevice(deviceId);
        this.logger.log(
          `[@weather/api] E-Ink scheduled push ok (${result.deviceId}/${result.driver}, ${result.host}, ${result.orientation}, ${result.bytes} bytes)`,
        );
      } catch (error) {
        this.logger.error(
          `[@weather/api] E-Ink scheduled push failed (${deviceId}):`,
          error instanceof Error ? error.message : error,
        );
      } finally {
        this.autoPushInFlight.delete(deviceId);
      }
    }

    this.syncDeviceScheduler(deviceId);
  }
}
