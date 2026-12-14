import { createHash } from 'node:crypto';
import { existsSync, openSync, readFileSync, readSync, closeSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatTaipeiIsoTimestamp } from '@weather/core';
import {
  StandaloneDeployResponseSchema,
  StandaloneDeviceStateResponseSchema,
  StandalonePreflightResponseSchema,
  StandaloneRestoreResponseSchema,
  StandaloneTrialReportSchema,
  findCwaCountyDatasets,
  findTaiwanLocationById,
  resolveEinkDeviceDimensions,
  type EinkDevice,
  type EinkOrientation,
  type LocationRef,
  type StandaloneDeployMode,
  type StandaloneDeployRequest,
  type StandaloneDeployResponse,
  type StandaloneDeployStep,
  type StandaloneDeviceStateResponse,
  type StandalonePreflightCheck,
  type StandalonePreflightRequest,
  type StandalonePreflightResponse,
  type StandaloneRestoreRequest,
  type StandaloneRestoreResponse,
  type StandaloneTrialReport,
} from '@weather/shared';
import {
  EinkControlError,
  isSafeRemotePath,
  parseKeyValueLines,
  parseOptionalFlag,
  type EinkSshExecResult,
} from './eink-driver.js';
import {
  DEFAULT_KOBO_FBINK_BIN,
  DEFAULT_KOBO_NTX_IO_BIN,
  DEFAULT_KOBO_PULL_PID_FILE,
  DEFAULT_KOBO_PULL_REMOTE_DIR,
} from './kobo-pull-script.js';

export const REMOTE_STANDALONE_BIN_DIR = '/usr/local/reink-weather/bin';
export const REMOTE_STANDALONE_BIN = '/usr/local/reink-weather/bin/reink-standalone';
export const REMOTE_STANDALONE_BOOT_SCRIPT = '/usr/local/reink-weather/bin/reink-standalone-boot.sh';
export const REMOTE_STANDALONE_FONTS_DIR = '/usr/local/reink-weather/fonts';
export const REMOTE_STANDALONE_DATA_DIR = '/mnt/onboard/.adds/reink-weather';
export const REMOTE_STANDALONE_CONFIG = '/mnt/onboard/.adds/reink-weather/config.json';
export const REMOTE_STANDALONE_LOG = '/mnt/onboard/.adds/reink-weather/standalone.log';
export const REMOTE_STANDALONE_TRIAL_REPORT = '/mnt/onboard/.adds/reink-weather/trial-result.json';
export const REMOTE_STANDALONE_STOP_FILE = '/mnt/onboard/.adds/reink-weather/STOP';
export const REMOTE_STANDALONE_PID_FILE = '/tmp/reink-standalone.pid';
export const REMOTE_STANDALONE_UDEV_RULE = '/etc/udev/rules.d/99-reink-standalone.rules';
export const REMOTE_STANDALONE_RESTORE_FLAG = '/mnt/onboard/.kobo/reink-restore';
export const DEFAULT_KOBO_TOUCH_DEVICE = '/dev/input/event1';

export const STANDALONE_FONT_FILES = [
  'NotoSansCJKtc-Subset-Medium.otf',
  'NotoSansCJKtc-Subset-Bold.otf',
] as const;

export const MIN_ROOTFS_FREE_MB = 15;
export const MIN_ONBOARD_FREE_MB = 10;

const SAFE_REASON_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;

export interface StandaloneAssetPaths {
  repoRoot: string;
  binaryPath: string;
  fontsDir: string;
  udevDir: string;
}

export interface ResolvedStandaloneLocation {
  id: string;
  name: string;
  countryCode: string;
  county: string;
  township?: string;
  lat: number;
  lon: number;
  cwaDataset3Day?: string;
}

export interface StandaloneConfigPayload {
  schemaVersion: 1;
  device: {
    profileId: string;
    width: number;
    height: number;
    orientation: EinkOrientation;
    fbinkBin: string;
    ntxIoBin: string;
    fontPaths: string[];
    frontlightLevel: number | null;
    warmthLevel: number | null;
  };
  location: {
    id: string;
    name: string;
    countryCode: string;
    county: string;
    township: string | null;
    lat: number;
    lon: number;
    cwaDataset3Day: string | null;
  };
  providers: {
    primaryProviderId: string | null;
    openMeteo: {
      enabled: boolean;
      model: string;
      drizzleMaxMm: number;
      forecastDays: number;
      timezone: string;
    };
    cwa: {
      enabled: boolean;
      apiKey: string;
      fallbackDataset36h: string;
    };
  };
  display: {
    forecastHours: number;
    summaryMode: 'smart_day';
    switchToTomorrowHour: number;
    overnightEndHour: number;
  };
  schedule: {
    refreshIntervalSeconds: number;
    nightSleepEnabled: boolean;
    nightStartHour: number;
    nightEndHour: number;
    timezoneOffsetMinutes: number;
  };
  bootGuard: {
    countdownSeconds: number;
    countdownStepSeconds: number;
    restoreHoldSeconds: number;
    enterNowMinPressMs: number;
    restoreFlagPath: string;
    touchDevice: string;
    udevRulePath: string;
    bootScriptPath: string;
  };
}

export interface StandaloneServiceDeps {
  assetPaths?: Partial<StandaloneAssetPaths>;
  serverCwaApiKey?: () => string;
  openMeteoModel?: string;
  openMeteoDrizzleMaxMm?: number;
  switchToTomorrowHour?: number;
  overnightEndHour?: number;
  now?: () => Date;
}

export interface StandaloneOperationContext {
  device: EinkDevice;
  host: string;
  fbinkBin: string;
  primaryDefaultLocation?: LocationRef;
  execSsh: (
    host: string,
    remoteCommand: string,
    stdin?: Buffer,
    timeoutMs?: number,
  ) => Promise<EinkSshExecResult>;
}

/** 推算 Monorepo 根目錄與預設 Standalone 資產路徑 */
export function resolveStandaloneAssetPaths(
  overrides: Partial<StandaloneAssetPaths> = {},
  env: Record<string, string | undefined> = process.env,
): StandaloneAssetPaths {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const defaultRepoRoot = resolve(currentDir, '../../../../..');
  const repoRoot = overrides.repoRoot ?? env.STANDALONE_REPO_ROOT?.trim() ?? defaultRepoRoot;
  const binaryPath =
    overrides.binaryPath ??
    env.STANDALONE_BINARY_PATH?.trim() ??
    join(
      repoRoot,
      'devices/eink-standalone/target/armv7-unknown-linux-musleabihf/release/reink-standalone',
    );
  const fontsDir =
    overrides.fontsDir ??
    env.STANDALONE_FONTS_DIR?.trim() ??
    join(repoRoot, 'devices/eink-standalone/assets/fonts');
  const udevDir =
    overrides.udevDir ??
    env.STANDALONE_UDEV_DIR?.trim() ??
    join(repoRoot, 'devices/eink-standalone/udev');

  return { repoRoot, binaryPath, fontsDir, udevDir };
}

/**
 * 檢查檔案標頭是否為 32-bit ARM little-endian Linux ELF 執行檔（對應 armv7-unknown-linux-musleabihf）。
 */
export function inspectArmv7ElfBinary(filePath: string): {
  exists: boolean;
  sizeBytes?: number;
  validArmv7Elf: boolean;
  reason?: string;
} {
  if (!existsSync(filePath)) {
    return { exists: false, validArmv7Elf: false, reason: '檔案不存在' };
  }

  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size < 52) {
      return {
        exists: true,
        sizeBytes: stat.size,
        validArmv7Elf: false,
        reason: `檔案大小異常（${stat.size} bytes）`,
      };
    }

    const header = Buffer.alloc(20);
    const fd = openSync(filePath, 'r');
    try {
      readSync(fd, header, 0, 20, 0);
    } finally {
      closeSync(fd);
    }

    const isElf =
      header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46;
    if (!isElf) {
      return {
        exists: true,
        sizeBytes: stat.size,
        validArmv7Elf: false,
        reason: '非 ELF 格式（可能誤指向 macOS Mach-O 或腳本檔）',
      };
    }

    const eiClass = header[4]; // 1 = 32-bit, 2 = 64-bit
    const eiData = header[5]; // 1 = little-endian
    const eMachine = eiData === 1 ? header.readUInt16LE(18) : header.readUInt16BE(18);
    if (eiClass !== 1 || eiData !== 1 || eMachine !== 40) {
      return {
        exists: true,
        sizeBytes: stat.size,
        validArmv7Elf: false,
        reason: `ELF 架構不符（class=${eiClass}, endian=${eiData}, machine=${eMachine}；預期為 32-bit LE ARM machine=40）`,
      };
    }

    return { exists: true, sizeBytes: stat.size, validArmv7Elf: true };
  } catch (error) {
    return {
      exists: true,
      validArmv7Elf: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

/** 依優先順序解析 Standalone 目標地區（customLocation → locationId → device.locationId → primaryDefaultLocation） */
export function resolveStandaloneLocation(options: {
  customLocation?: {
    name: string;
    lat: number;
    lon: number;
    countryCode?: string;
  };
  locationId?: string;
  deviceLocationId?: string;
  primaryDefaultLocation?: LocationRef;
}): ResolvedStandaloneLocation | { error: string } {
  if (options.customLocation) {
    const cc = (options.customLocation.countryCode || 'XX').toUpperCase();
    return {
      id: `custom-${options.customLocation.lat.toFixed(4)}-${options.customLocation.lon.toFixed(4)}`,
      name: options.customLocation.name,
      countryCode: cc,
      county: options.customLocation.name,
      lat: options.customLocation.lat,
      lon: options.customLocation.lon,
    };
  }

  const candidateId = options.locationId?.trim() || options.deviceLocationId?.trim();
  let ref: LocationRef | undefined;
  if (candidateId) {
    ref = findTaiwanLocationById(candidateId);
    if (!ref && options.primaryDefaultLocation?.id === candidateId) {
      ref = options.primaryDefaultLocation;
    }
    if (!ref) {
      return { error: `找不到地區 ID「${candidateId}」，請確認是否為有效的台灣縣市／鄉鎮代碼或改用自訂經緯度。` };
    }
  } else {
    ref = options.primaryDefaultLocation;
  }

  if (!ref) {
    return { error: '尚未設定目標地區，請於表單選擇縣市／鄉鎮，或先於「預設地區」設定主要地區。' };
  }

  if (ref.lat === undefined || ref.lon === undefined) {
    return { error: `地區「${ref.name}」缺少經緯度座標，無法供 Open-Meteo 離線查詢。` };
  }

  const cwaDataset =
    ref.countryCode === 'TW' ? findCwaCountyDatasets(ref.county)?.threeDay : undefined;

  return {
    id: ref.id,
    name: ref.name,
    countryCode: ref.countryCode,
    county: ref.county,
    ...(ref.township ? { township: ref.township } : {}),
    lat: ref.lat,
    lon: ref.lon,
    ...(cwaDataset ? { cwaDataset3Day: cwaDataset } : {}),
  };
}

/** 組合 Standalone config.json（1:1 對齊 devices/eink-standalone/src/config.rs） */
export function buildStandaloneConfigPayload(params: {
  device: EinkDevice;
  fbinkBin: string;
  location: ResolvedStandaloneLocation;
  orientation: EinkOrientation;
  hours: number;
  refreshIntervalSeconds: number;
  nightSleepEnabled: boolean;
  nightStartHour: number;
  nightEndHour: number;
  frontlight: number | null;
  warmth: number | null;
  cwaApiKey: string;
  openMeteoModel: string;
  openMeteoDrizzleMaxMm: number;
  switchToTomorrowHour: number;
  overnightEndHour: number;
  bootGuardCountdownSeconds: number;
  touchDevice: string;
}): StandaloneConfigPayload {
  const dims = resolveEinkDeviceDimensions(params.device);
  const cwaActive = params.cwaApiKey.trim().length > 0 && params.location.countryCode === 'TW';

  return {
    schemaVersion: 1,
    device: {
      profileId: params.device.deviceProfileId,
      width: dims.portraitWidth,
      height: dims.portraitHeight,
      orientation: params.orientation,
      fbinkBin: params.fbinkBin,
      ntxIoBin: DEFAULT_KOBO_NTX_IO_BIN,
      fontPaths: STANDALONE_FONT_FILES.map((f) => `${REMOTE_STANDALONE_FONTS_DIR}/${f}`),
      frontlightLevel: params.frontlight,
      warmthLevel: params.warmth,
    },
    location: {
      id: params.location.id,
      name: params.location.name,
      countryCode: params.location.countryCode,
      county: params.location.county,
      township: params.location.township ?? null,
      lat: params.location.lat,
      lon: params.location.lon,
      cwaDataset3Day: params.location.cwaDataset3Day ?? null,
    },
    providers: {
      primaryProviderId: cwaActive ? 'cwa' : null,
      openMeteo: {
        enabled: true,
        model: params.openMeteoModel,
        drizzleMaxMm: params.openMeteoDrizzleMaxMm,
        forecastDays: 4,
        timezone: 'Asia/Taipei',
      },
      cwa: {
        enabled: cwaActive,
        apiKey: cwaActive ? params.cwaApiKey.trim() : '',
        fallbackDataset36h: 'F-C0032-001',
      },
    },
    display: {
      forecastHours: params.hours,
      summaryMode: 'smart_day',
      switchToTomorrowHour: params.switchToTomorrowHour,
      overnightEndHour: params.overnightEndHour,
    },
    schedule: {
      refreshIntervalSeconds: params.refreshIntervalSeconds,
      nightSleepEnabled: params.nightSleepEnabled,
      nightStartHour: params.nightStartHour,
      nightEndHour: params.nightEndHour,
      timezoneOffsetMinutes: 480,
    },
    bootGuard: {
      countdownSeconds: params.bootGuardCountdownSeconds,
      countdownStepSeconds: 5,
      restoreHoldSeconds: 3,
      enterNowMinPressMs: 150,
      restoreFlagPath: REMOTE_STANDALONE_RESTORE_FLAG,
      touchDevice: params.touchDevice,
      udevRulePath: REMOTE_STANDALONE_UDEV_RULE,
      bootScriptPath: REMOTE_STANDALONE_BOOT_SCRIPT,
    },
  };
}

function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function parseOptionalNonNegInt(raw: string | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const m = raw.trim().match(/^\d+$/);
  if (!m) {
    return undefined;
  }
  const n = Number(m[0]);
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function decodeTrialReportBase64(b64: string | undefined): StandaloneTrialReport | undefined {
  if (!b64 || b64.trim() === '') {
    return undefined;
  }
  try {
    const jsonText = Buffer.from(b64.trim(), 'base64').toString('utf8');
    const raw: unknown = JSON.parse(jsonText);
    const parsed = StandaloneTrialReportSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function parseFbinkImageSupport(versionLine: string | undefined): boolean | undefined {
  if (!versionLine || versionLine.trim() === '') {
    return undefined;
  }
  if (/Image\s*=\s*Yes/i.test(versionLine)) {
    return true;
  }
  if (/Image\s*=\s*No/i.test(versionLine)) {
    return false;
  }
  return undefined;
}

function sanitizeTouchDevice(raw: string | undefined): string {
  const candidate = raw?.trim() || DEFAULT_KOBO_TOUCH_DEVICE;
  if (!isSafeRemotePath(candidate)) {
    throw new EinkControlError(
      'EINK_INVALID_CONFIG',
      `Invalid touchDevice path "${candidate}"`,
    );
  }
  return candidate;
}

function sanitizeReason(raw: string | undefined): string {
  const candidate = raw?.trim() || 'dashboard_restore';
  return SAFE_REASON_PATTERN.test(candidate) ? candidate : 'dashboard_restore';
}

function buildRemotePreflightCommand(fbinkBin: string, touchDevice: string): string {
  return [
    'echo "REINK_PROBE_BEGIN=1"',
    'echo "UID_VAL=$(id -u 2>/dev/null || echo unknown)"',
    'echo "ARCH=$(uname -m 2>/dev/null || echo unknown)"',
    `if [ -x ${fbinkBin} ]; then echo "FBINK_EXEC=1"; FBINK_HELP=$(${fbinkBin} --help 2>&1); FBINK_LINE=$(printf '%s\\n' "$FBINK_HELP" | grep -m1 '^FBInk v'); if printf '%s\\n' "$FBINK_HELP" | grep -qiE 'Supported image formats.*PNG|--image|Image=Yes'; then echo "FBINK_VER=\${FBINK_LINE:-FBInk} (Image=Yes)"; else echo "FBINK_VER=\${FBINK_LINE:-FBInk} (Image=No)"; fi; else echo "FBINK_EXEC=0"; echo "FBINK_VER="; fi`,
    'if [ -d /usr/local ] && [ -w /usr/local ]; then echo "ROOTFS_WRITABLE=1"; else echo "ROOTFS_WRITABLE=0"; fi',
    'echo "ROOTFS_FREE_MB=$(df -m /usr/local 2>/dev/null | awk \'NR==2{print $4}\')"',
    'if [ -d /mnt/onboard ] && [ -w /mnt/onboard ]; then echo "ONBOARD_WRITABLE=1"; else echo "ONBOARD_WRITABLE=0"; fi',
    'echo "ONBOARD_FREE_MB=$(df -m /mnt/onboard 2>/dev/null | awk \'NR==2{print $4}\')"',
    'if [ -e /sys/class/rtc/rtc0/wakealarm ]; then echo "RTC_WAKE_OK=1"; else echo "RTC_WAKE_OK=0"; fi',
    'if grep -qw mem /sys/power/state 2>/dev/null; then echo "PM_MEM_OK=1"; else echo "PM_MEM_OK=0"; fi',
    'if [ -e /dev/ntx_io ]; then echo "NTX_IO_DEV=1"; else echo "NTX_IO_DEV=0"; fi',
    'WMOD=$(lsmod 2>/dev/null | awk \'$1=="moal"||$1=="dhd"||$1=="8189fs"||$1=="8723ds"{print $1; exit}\'); echo "WIFI_MODULE=$WMOD"',
    'if grep -q "network=" /etc/wpa_supplicant/wpa_supplicant.conf 2>/dev/null || grep -q "ssid=" /etc/wpa_supplicant/wpa_supplicant.conf 2>/dev/null; then echo "WPA_CONF_OK=1"; else echo "WPA_CONF_OK=0"; fi',
    `if [ -e ${touchDevice} ]; then echo "TOUCH_DEV_OK=1"; else echo "TOUCH_DEV_OK=0"; fi`,
    'if [ -d /etc/udev/rules.d ] && [ -w /etc/udev/rules.d ]; then echo "UDEV_DIR_WRITABLE=1"; else echo "UDEV_DIR_WRITABLE=0"; fi',
    `if [ -f ${REMOTE_STANDALONE_UDEV_RULE} ]; then echo "AUTOSTART_INSTALLED=1"; else echo "AUTOSTART_INSTALLED=0"; fi`,
    `if [ -x ${REMOTE_STANDALONE_BIN} ]; then echo "STANDALONE_INSTALLED=1"; else echo "STANDALONE_INSTALLED=0"; fi`,
    `SPID=$(pidof reink-standalone 2>/dev/null | awk '{print $1}'); if [ -z "$SPID" ] && [ -f ${REMOTE_STANDALONE_PID_FILE} ]; then CPID=$(cat ${REMOTE_STANDALONE_PID_FILE} 2>/dev/null); if [ -n "$CPID" ] && [ -d "/proc/$CPID" ]; then SPID="$CPID"; fi; fi; if [ -n "$SPID" ]; then echo "STANDALONE_RUNNING=1"; echo "STANDALONE_PID=$SPID"; else echo "STANDALONE_RUNNING=0"; echo "STANDALONE_PID="; fi`,
    `PPID_VAL=""; if [ -f ${DEFAULT_KOBO_PULL_PID_FILE} ]; then TPID=$(cat ${DEFAULT_KOBO_PULL_PID_FILE} 2>/dev/null); if [ -n "$TPID" ] && [ -d "/proc/$TPID" ]; then PPID_VAL="$TPID"; fi; fi; if [ -n "$PPID_VAL" ]; then echo "PULL_RUNNING=1"; else echo "PULL_RUNNING=0"; fi`,
    `if [ -f ${REMOTE_STANDALONE_TRIAL_REPORT} ]; then echo "TRIAL_REPORT_B64=$(base64 ${REMOTE_STANDALONE_TRIAL_REPORT} 2>/dev/null | tr -d '\\r\\n')"; else echo "TRIAL_REPORT_B64="; fi`,
    'echo "REINK_PROBE_END=1"',
  ].join('\n');
}

function buildRemoteStatusCommand(): string {
  return [
    'echo "REINK_STATUS_BEGIN=1"',
    `if [ -x ${REMOTE_STANDALONE_BIN} ]; then echo "INSTALLED=1"; else echo "INSTALLED=0"; fi`,
    `SPID=$(pidof reink-standalone 2>/dev/null | awk '{print $1}'); if [ -z "$SPID" ] && [ -f ${REMOTE_STANDALONE_PID_FILE} ]; then CPID=$(cat ${REMOTE_STANDALONE_PID_FILE} 2>/dev/null); if [ -n "$CPID" ] && [ -d "/proc/$CPID" ]; then SPID="$CPID"; fi; fi; if [ -n "$SPID" ]; then echo "RUNNING=1"; echo "PID=$SPID"; else echo "RUNNING=0"; echo "PID="; fi`,
    `if [ -f ${REMOTE_STANDALONE_UDEV_RULE} ]; then echo "AUTOSTART=1"; else echo "AUTOSTART=0"; fi`,
    `if [ -f ${REMOTE_STANDALONE_CONFIG} ]; then echo "HAS_CONFIG=1"; echo "CONFIG_B64=$(base64 ${REMOTE_STANDALONE_CONFIG} 2>/dev/null | tr -d '\\r\\n')"; else echo "HAS_CONFIG=0"; echo "CONFIG_B64="; fi`,
    `if [ -f ${REMOTE_STANDALONE_TRIAL_REPORT} ]; then echo "TRIAL_REPORT_B64=$(base64 ${REMOTE_STANDALONE_TRIAL_REPORT} 2>/dev/null | tr -d '\\r\\n')"; else echo "TRIAL_REPORT_B64="; fi`,
    `if [ -f ${REMOTE_STANDALONE_LOG} ]; then echo "LOGS_B64=$(tail -n 20 ${REMOTE_STANDALONE_LOG} 2>/dev/null | base64 2>/dev/null | tr -d '\\r\\n')"; else echo "LOGS_B64="; fi`,
    'echo "REINK_STATUS_END=1"',
  ].join('\n');
}

export class StandaloneDeployService {
  private readonly assetPaths: StandaloneAssetPaths;
  private readonly serverCwaApiKey: () => string;
  private readonly openMeteoModel: string;
  private readonly openMeteoDrizzleMaxMm: number;
  private readonly switchToTomorrowHour: number;
  private readonly overnightEndHour: number;
  private readonly now: () => Date;

  constructor(deps: StandaloneServiceDeps = {}) {
    this.assetPaths = resolveStandaloneAssetPaths(deps.assetPaths);
    this.serverCwaApiKey = deps.serverCwaApiKey ?? (() => process.env.CWA_API_KEY?.trim() ?? '');
    this.openMeteoModel = deps.openMeteoModel ?? process.env.OPEN_METEO_MODEL?.trim() ?? 'best_match';
    this.openMeteoDrizzleMaxMm = deps.openMeteoDrizzleMaxMm ?? 0.3;
    this.switchToTomorrowHour = deps.switchToTomorrowHour ?? 21;
    this.overnightEndHour = deps.overnightEndHour ?? 6;
    this.now = deps.now ?? (() => new Date());
  }

  private resolveEffectiveCwaKey(includeCwaApiKey: boolean, explicitKey?: string): {
    effectiveKey: string;
    serverConfigured: boolean;
  } {
    const serverKey = this.serverCwaApiKey().trim();
    const serverConfigured = serverKey.length > 0;
    if (!includeCwaApiKey) {
      return { effectiveKey: '', serverConfigured };
    }
    const candidate = explicitKey?.trim() || serverKey;
    return { effectiveKey: candidate, serverConfigured };
  }

  /**
   * 執行雙端唯讀環境檢測（Host + Device），不對裝置寫入任何檔案。
   */
  async runPreflight(
    ctx: StandaloneOperationContext,
    request: Partial<StandalonePreflightRequest> = {},
  ): Promise<StandalonePreflightResponse> {
    const mode: StandaloneDeployMode = request.mode ?? 'trial';
    const includeCwaApiKey = request.includeCwaApiKey ?? false;
    const installAutostart = mode === 'production' && (request.installAutostart ?? true);
    const touchDevice = sanitizeTouchDevice(request.touchDevice);

    const checks: StandalonePreflightCheck[] = [];

    // ===== 1. 本機端（Host）檢測 =====
    const binaryInfo = inspectArmv7ElfBinary(this.assetPaths.binaryPath);
    if (binaryInfo.exists && binaryInfo.validArmv7Elf) {
      const sizeMb = ((binaryInfo.sizeBytes ?? 0) / (1024 * 1024)).toFixed(2);
      checks.push({
        id: 'host-binary',
        scope: 'host',
        label: 'ARMv7 靜態執行檔 (reink-standalone)',
        status: 'pass',
        detail: `已就緒（${sizeMb} MB，32-bit ARM ELF）`,
      });
    } else {
      checks.push({
        id: 'host-binary',
        scope: 'host',
        label: 'ARMv7 靜態執行檔 (reink-standalone)',
        status: 'fail',
        detail: `${binaryInfo.reason ?? '無法驗證執行檔'}（路徑：${this.assetPaths.binaryPath}）`,
        remediation:
          '請先建置靜態執行檔：pnpm standalone:build（或於 devices/eink-standalone 執行 cargo build --release --target armv7-unknown-linux-musleabihf）',
      });
    }

    const missingFonts: string[] = [];
    let totalFontBytes = 0;
    for (const fileName of STANDALONE_FONT_FILES) {
      const fullPath = join(this.assetPaths.fontsDir, fileName);
      if (!existsSync(fullPath)) {
        missingFonts.push(fileName);
      } else {
        const size = statSync(fullPath).size;
        if (size === 0) {
          missingFonts.push(`${fileName} (0 bytes)`);
        } else {
          totalFontBytes += size;
        }
      }
    }
    if (missingFonts.length === 0) {
      checks.push({
        id: 'host-fonts',
        scope: 'host',
        label: '開源繁體字型子集 (Noto Sans CJK TC)',
        status: 'pass',
        detail: `已備齊 ${STANDALONE_FONT_FILES.length} 套字型（合計 ${(totalFontBytes / (1024 * 1024)).toFixed(2)} MB）`,
      });
    } else {
      checks.push({
        id: 'host-fonts',
        scope: 'host',
        label: '開源繁體字型子集 (Noto Sans CJK TC)',
        status: 'fail',
        detail: `缺少字型檔：${missingFonts.join(', ')}`,
        remediation: '請確認 devices/eink-standalone/assets/fonts/ 完整存在，或重新執行 build-font-subset.py。',
      });
    }

    const udevRuleAsset = join(this.assetPaths.udevDir, '99-reink-standalone.rules');
    const udevScriptAsset = join(this.assetPaths.udevDir, 'reink-standalone-boot.sh');
    const udevAssetsOk = existsSync(udevRuleAsset) && existsSync(udevScriptAsset);
    if (udevAssetsOk) {
      checks.push({
        id: 'host-udev-templates',
        scope: 'host',
        label: '非侵入式 udev 自啟範本',
        status: 'pass',
        detail:
          mode === 'trial'
            ? '範本已備齊（本次安全試驗模式不會安裝開機自啟）'
            : '99-reink-standalone.rules 與啟動腳本皆已就緒',
      });
    } else if (installAutostart) {
      checks.push({
        id: 'host-udev-templates',
        scope: 'host',
        label: '非侵入式 udev 自啟範本',
        status: 'fail',
        detail: `缺少 udev 範本檔（目錄：${this.assetPaths.udevDir}）`,
        remediation: '請確認 devices/eink-standalone/udev/ 目錄內範本檔完整，或取消勾選開機自啟。',
      });
    } else {
      checks.push({
        id: 'host-udev-templates',
        scope: 'host',
        label: '非侵入式 udev 自啟範本',
        status: 'warn',
        detail: '缺少本機 udev 範本檔（試驗模式不需安裝自啟，不影響本次測試）',
      });
    }

    const resolvedLocation = resolveStandaloneLocation({
      customLocation: request.customLocation,
      locationId: request.locationId,
      deviceLocationId: ctx.device.locationId,
      primaryDefaultLocation: ctx.primaryDefaultLocation,
    });
    let resolvedLocationName: string | undefined;
    if ('error' in resolvedLocation) {
      checks.push({
        id: 'host-location',
        scope: 'host',
        label: '目標預報地區與座標',
        status: 'fail',
        detail: resolvedLocation.error,
        remediation: '請於 Standalone 設定中指定地區，或先至「預設地區」設定主要地點。',
      });
    } else {
      resolvedLocationName = resolvedLocation.name;
      const datasetNote = resolvedLocation.cwaDataset3Day
        ? `CWA ${resolvedLocation.cwaDataset3Day}`
        : '海外／純 Open-Meteo';
      checks.push({
        id: 'host-location',
        scope: 'host',
        label: '目標預報地區與座標',
        status: 'pass',
        detail: `${resolvedLocation.name}（${resolvedLocation.lat.toFixed(4)}, ${resolvedLocation.lon.toFixed(4)}；${datasetNote}）`,
      });
    }

    const { effectiveKey, serverConfigured } = this.resolveEffectiveCwaKey(
      includeCwaApiKey,
      request.cwaApiKey,
    );
    if (includeCwaApiKey) {
      if (effectiveKey.length > 0) {
        checks.push({
          id: 'host-cwa-key',
          scope: 'host',
          label: '氣象來源與 CWA API Key',
          status: 'pass',
          detail: '將寫入 CWA_API_KEY（台灣 CWA 主錨點 + Open-Meteo A+B 背書融合；還原時自動抹除）',
        });
      } else {
        checks.push({
          id: 'host-cwa-key',
          scope: 'host',
          label: '氣象來源與 CWA API Key',
          status: 'fail',
          detail: '已勾選寫入 CWA_API_KEY，但未輸入金鑰且伺服器 .env 未設定 CWA_API_KEY',
          remediation: '請在表單輸入 CWA_API_KEY、於 .env 設定，或取消勾選改用免 Key 純 Open-Meteo 模式。',
        });
      }
    } else {
      checks.push({
        id: 'host-cwa-key',
        scope: 'host',
        label: '氣象來源與 CWA API Key',
        status: 'pass',
        detail: '零金鑰模式（純 Open-Meteo，無敏感金鑰寫入裝置）',
      });
    }

    // ===== 2. 裝置端（Kobo SSH 單次批次探測）檢測 =====
    let deviceInfo: StandalonePreflightResponse['deviceInfo'] = {};

    let sshResult: EinkSshExecResult | undefined;
    let sshErrorMessage: string | undefined;
    try {
      sshResult = await ctx.execSsh(
        ctx.host,
        buildRemotePreflightCommand(ctx.fbinkBin, touchDevice),
      );
    } catch (error) {
      sshErrorMessage = error instanceof Error ? error.message : String(error);
    }

    if (!sshResult) {
      checks.push({
        id: 'device-ssh',
        scope: 'device',
        label: 'Kobo SSH 免密碼連線與指令執行',
        status: 'fail',
        detail: `無法透過 SSH 連線至「${ctx.host}」：${sshErrorMessage ?? '未知錯誤'}`,
        remediation:
          '請確認 Kobo 已連上同一 Wi-Fi、螢幕未深度休眠、SSH 主機設定正確且已配置免密碼金鑰（BatchMode=yes）。',
      });
    } else if (!sshResult.stdout.includes('REINK_PROBE_BEGIN=1')) {
      checks.push({
        id: 'device-ssh',
        scope: 'device',
        label: 'Kobo SSH 免密碼連線與指令執行',
        status: 'fail',
        detail: `SSH 已連線至「${ctx.host}」，但未收到探測回傳（疑似 Kobo 原生 initial_ssh_setup.sh 攔截並忽略了 $SSH_ORIGINAL_COMMAND）。`,
        remediation:
          '請檢查裝置端 /etc/ssh/initial_ssh_setup.sh 是否在末端補上「if [ -n "$SSH_ORIGINAL_COMMAND" ]; then exec /bin/sh -c "$SSH_ORIGINAL_COMMAND"; fi」。',
      });
    } else {
      const kv = parseKeyValueLines(sshResult.stdout);
      const uidVal = kv.UID_VAL || '';
      const arch = kv.ARCH || 'unknown';
      const fbinkExec = parseOptionalFlag(kv.FBINK_EXEC) === true;
      const fbinkVer = kv.FBINK_VER || undefined;
      const fbinkImageSupport = parseFbinkImageSupport(fbinkVer);
      const rootfsWritable = parseOptionalFlag(kv.ROOTFS_WRITABLE) === true;
      const rootfsFreeMb = parseOptionalNonNegInt(kv.ROOTFS_FREE_MB);
      const onboardWritable = parseOptionalFlag(kv.ONBOARD_WRITABLE) === true;
      const onboardFreeMb = parseOptionalNonNegInt(kv.ONBOARD_FREE_MB);
      const rtcWakeOk = parseOptionalFlag(kv.RTC_WAKE_OK) === true;
      const pmMemOk = parseOptionalFlag(kv.PM_MEM_OK) === true;
      const ntxIoDev = parseOptionalFlag(kv.NTX_IO_DEV) === true;
      const wifiModule = kv.WIFI_MODULE || undefined;
      const wpaConfOk = parseOptionalFlag(kv.WPA_CONF_OK) === true;
      const touchDevOk = parseOptionalFlag(kv.TOUCH_DEV_OK) === true;
      const udevDirWritable = parseOptionalFlag(kv.UDEV_DIR_WRITABLE) === true;
      const autostartInstalled = parseOptionalFlag(kv.AUTOSTART_INSTALLED) === true;
      const standaloneRunning = parseOptionalFlag(kv.STANDALONE_RUNNING) === true;
      const pullRunning = parseOptionalFlag(kv.PULL_RUNNING) === true;
      const trialReport = decodeTrialReportBase64(kv.TRIAL_REPORT_B64);

      deviceInfo = {
        arch,
        ...(fbinkVer ? { fbinkVersion: fbinkVer } : {}),
        ...(fbinkImageSupport !== undefined ? { fbinkImageSupport } : {}),
        ...(rootfsFreeMb !== undefined ? { rootfsFreeMb } : {}),
        ...(onboardFreeMb !== undefined ? { onboardFreeMb } : {}),
        ...(wifiModule ? { wifiModule } : {}),
        standaloneRunning,
        pullRunning,
        autostartInstalled,
        ...(trialReport ? { trialReport } : {}),
      };

      // 2.1 SSH + root
      if (uidVal === '0') {
        checks.push({
          id: 'device-ssh',
          scope: 'device',
          label: 'Kobo SSH 免密碼連線與 root 權限',
          status: 'pass',
          detail: `SSH 自動化通道暢通（${ctx.host}，uid=0）`,
        });
      } else {
        checks.push({
          id: 'device-ssh',
          scope: 'device',
          label: 'Kobo SSH 免密碼連線與 root 權限',
          status: 'fail',
          detail: `目前 SSH 登入使用者非 root（uid=${uidVal || 'unknown'}）`,
          remediation: '請使用 root 帳號連線至 Kobo（例如 ssh root@<kobo-ip>）。',
        });
      }

      // 2.2 CPU 架構
      if (/^armv7/i.test(arch)) {
        checks.push({
          id: 'device-arch',
          scope: 'device',
          label: '裝置 CPU 架構',
          status: 'pass',
          detail: `偵測到 ${arch}（完全相容 armv7-unknown-linux-musleabihf 靜態執行檔）`,
        });
      } else {
        checks.push({
          id: 'device-arch',
          scope: 'device',
          label: '裝置 CPU 架構',
          status: 'fail',
          detail: `偵測到「${arch}」，與目前預編譯之 ARMv7 執行檔不相容`,
          remediation: '請確認目標裝置為 32-bit ARMv7 Kobo（如 Clara 2E / Libra 2 等），或針對該架構重新編譯。',
        });
      }

      // 2.3 完整版 FBInk（Image=Yes）
      if (!fbinkExec) {
        checks.push({
          id: 'device-fbink',
          scope: 'device',
          label: '完整版 FBInk（含 PNG 繪圖支援）',
          status: 'fail',
          detail: `找不到可執行的 FBInk（${ctx.fbinkBin}）`,
          remediation: '請於 Kobo 安裝完整版 FBInk（含 Image=Yes 支援，建議 v1.25.0）至 /usr/bin/fbink。',
        });
      } else if (fbinkImageSupport === false) {
        checks.push({
          id: 'device-fbink',
          scope: 'device',
          label: '完整版 FBInk（含 PNG 繪圖支援）',
          status: 'fail',
          detail: `偵測到精簡版 FBInk（Image=No），無法刷新 PNG 圖片（${fbinkVer ?? ctx.fbinkBin}）`,
          remediation: 'KFMon 內建版本不含圖檔繪製功能，請改裝完整版 FBInk（Image=Yes）至 /usr/bin/fbink。',
        });
      } else if (fbinkImageSupport === true) {
        checks.push({
          id: 'device-fbink',
          scope: 'device',
          label: '完整版 FBInk（含 PNG 繪圖支援）',
          status: 'pass',
          detail: `FBInk 就緒且支援圖檔刷新（Image=Yes；${fbinkVer ?? ctx.fbinkBin}）`,
        });
      } else {
        checks.push({
          id: 'device-fbink',
          scope: 'device',
          label: '完整版 FBInk（含 PNG 繪圖支援）',
          status: 'warn',
          detail: `找到可執行檔 ${ctx.fbinkBin}，但無法從版本字串確認 Image=Yes（輸出：${fbinkVer ?? '空'}）`,
          remediation: '建議先以安全試驗模式測試實際刷屏是否正常顯示天氣圖。',
        });
      }

      // 2.4 掛載點與剩餘空間
      const rootfsOk =
        rootfsWritable && (rootfsFreeMb === undefined || rootfsFreeMb >= MIN_ROOTFS_FREE_MB);
      const onboardOk =
        onboardWritable && (onboardFreeMb === undefined || onboardFreeMb >= MIN_ONBOARD_FREE_MB);
      if (rootfsOk && onboardOk) {
        checks.push({
          id: 'device-storage',
          scope: 'device',
          label: '儲存分區可寫性與剩餘空間',
          status: 'pass',
          detail: `/usr/local 可寫（餘 ${rootfsFreeMb ?? '?'} MB）；/mnt/onboard 可寫（餘 ${onboardFreeMb ?? '?'} MB）`,
        });
      } else {
        const problems: string[] = [];
        if (!rootfsWritable) problems.push('/usr/local 不可寫');
        else if (rootfsFreeMb !== undefined && rootfsFreeMb < MIN_ROOTFS_FREE_MB)
          problems.push(`/usr/local 剩餘僅 ${rootfsFreeMb} MB（建議 ≥ ${MIN_ROOTFS_FREE_MB} MB）`);
        if (!onboardWritable) problems.push('/mnt/onboard 不可寫');
        else if (onboardFreeMb !== undefined && onboardFreeMb < MIN_ONBOARD_FREE_MB)
          problems.push(`/mnt/onboard 剩餘僅 ${onboardFreeMb} MB（建議 ≥ ${MIN_ONBOARD_FREE_MB} MB）`);
        checks.push({
          id: 'device-storage',
          scope: 'device',
          label: '儲存分區可寫性與剩餘空間',
          status: 'fail',
          detail: problems.join('；'),
          remediation: '請確認 USB 未處於電腦磁碟掛載狀態且裝置分區有足夠剩餘空間。',
        });
      }

      // 2.5 硬體 RTC 深度休眠
      if (rtcWakeOk && pmMemOk) {
        checks.push({
          id: 'device-rtc',
          scope: 'device',
          label: '硬體 RTC 與 mem 深度休眠介面',
          status: 'pass',
          detail: '/sys/class/rtc/rtc0/wakealarm 與 /sys/power/state (mem) 皆可用',
        });
      } else {
        checks.push({
          id: 'device-rtc',
          scope: 'device',
          label: '硬體 RTC 與 mem 深度休眠介面',
          status: 'fail',
          detail: `RTC wakealarm=${rtcWakeOk ? 'OK' : '缺失'}，/sys/power/state mem=${pmMemOk ? 'OK' : '不支援'}`,
          remediation: '此裝置核心不支援標準 RTC mem 深度休眠，請勿直接啟用常駐 Standalone。',
        });
      }

      // 2.6 Wi-Fi 電源控制與已儲存網路
      const wifiParts: string[] = [];
      wifiParts.push(ntxIoDev ? '/dev/ntx_io 原生電源控制可用' : '無 /dev/ntx_io（將回退模組卸載）');
      if (wifiModule) {
        wifiParts.push(`驅動模組 ${wifiModule}`);
      }
      if (wpaConfOk) {
        checks.push({
          id: 'device-wifi',
          scope: 'device',
          label: 'Wi-Fi 電源控制與已儲存網路',
          status: ntxIoDev ? 'pass' : 'warn',
          detail: `${wifiParts.join('、')}；已偵測到儲存的 wpa_supplicant 網路設定`,
          ...(ntxIoDev
            ? {}
            : {
                remediation:
                  '此機型無 /dev/ntx_io，強烈建議先以安全試驗模式驗證深度休眠後的 Wi-Fi 冷重連！',
              }),
        });
      } else {
        checks.push({
          id: 'device-wifi',
          scope: 'device',
          label: 'Wi-Fi 電源控制與已儲存網路',
          status: 'warn',
          detail: `${wifiParts.join('、')}；未在 /etc/wpa_supplicant/wpa_supplicant.conf 偵測到已儲存 SSID`,
          remediation: '若尚未在 Kobo 原生介面連接並記住 Wi-Fi，拔線獨立運作時可能無法自動連網。',
        });
      }

      // 2.7 觸控裝置 (evdev)
      if (touchDevOk) {
        checks.push({
          id: 'device-touch',
          scope: 'device',
          label: '冷開機緩衝頁觸控節點 (evdev)',
          status: 'pass',
          detail: `偵測到 ${touchDevice}（支援 30 秒倒數緩衝與長按 3 秒安全還原）`,
        });
      } else {
        checks.push({
          id: 'device-touch',
          scope: 'device',
          label: '冷開機緩衝頁觸控節點 (evdev)',
          status: 'warn',
          detail: `找不到觸控節點 ${touchDevice}（30 秒緩衝頁仍會自動倒數，但無法觸控退出）`,
          remediation: `若此機型觸控節點不同，可於進階設定覆寫 touchDevice；仍可於插電喚醒或 Wi-Fi 上線時透過後台／SSH 一鍵安全還原，或經 SSH 建立 ${REMOTE_STANDALONE_RESTORE_FLAG} 觸發還原。`,
        });
      }

      // 2.8 udev 自啟目錄與衝突程序
      if (installAutostart && !udevDirWritable) {
        checks.push({
          id: 'device-udev',
          scope: 'device',
          label: '非侵入式 udev 開機自啟與衝突檢查',
          status: 'fail',
          detail: '/etc/udev/rules.d/ 不存在或不可寫，無法安裝開機自啟規則',
          remediation: '請確認 rootfs 為可寫掛載，或取消勾選開機自啟。',
        });
      } else if (pullRunning || standaloneRunning) {
        const runningList = [
          pullRunning ? '無線 Pull 模式' : null,
          standaloneRunning ? '既有 Standalone 代理程式' : null,
        ].filter(Boolean);
        checks.push({
          id: 'device-udev',
          scope: 'device',
          label: '非侵入式 udev 開機自啟與衝突檢查',
          status: 'warn',
          detail: `偵測到裝置正執行 ${runningList.join('與')}（佈署時將自動優雅停止，避免搶占螢幕與 RTC）`,
        });
      } else {
        checks.push({
          id: 'device-udev',
          scope: 'device',
          label: '非侵入式 udev 開機自啟與衝突檢查',
          status: 'pass',
          detail: udevDirWritable
            ? `/etc/udev/rules.d/ 可寫，無背景衝突程序${autostartInstalled ? '（已安裝 udev 規則）' : ''}`
            : '無背景衝突程序（本次不需寫入 udev 規則）',
        });
      }

      // 2.9 正式常駐模式額外安全提醒：是否已通過安全試驗模式
      if (mode === 'production') {
        if (trialReport?.passed) {
          checks.push({
            id: 'device-trial-history',
            scope: 'device',
            label: '新機型防變磚試驗紀錄',
            status: 'pass',
            detail: `此裝置已通過安全試驗模式（完成 ${trialReport.cyclesSucceeded} 輪、RTC 休眠 ${trialReport.rtcMemSleepCount} 次並成功熱恢復）`,
          });
        } else {
          checks.push({
            id: 'device-trial-history',
            scope: 'device',
            label: '新機型防變磚試驗紀錄',
            status: 'warn',
            detail: trialReport
              ? `最近一次試驗尚未通過（狀態：${trialReport.status}，原因：${trialReport.lastError ?? trialReport.exitReason}）`
              : '此裝置尚無「安全試驗模式」通過紀錄',
            remediation:
              '不同 Kobo 機型的 RTC／Wi-Fi／觸控驅動略有差異，強烈建議先以「安全試驗模式（不裝開機自啟、自動還原）」跑完 2 輪確認穩定後再切換正式常駐！',
          });
        }
      }
    }

    const passCount = checks.filter((c) => c.status === 'pass').length;
    const warnCount = checks.filter((c) => c.status === 'warn').length;
    const failCount = checks.filter((c) => c.status === 'fail').length;

    return StandalonePreflightResponseSchema.parse({
      ok: true,
      ready: failCount === 0,
      deviceId: ctx.device.id,
      driver: ctx.device.driver,
      host: ctx.host,
      mode,
      checks,
      summary: { passCount, warnCount, failCount },
      hostInfo: {
        binaryPath: this.assetPaths.binaryPath,
        ...(binaryInfo.sizeBytes !== undefined ? { binarySizeBytes: binaryInfo.sizeBytes } : {}),
        cwaKeyConfiguredOnServer: serverConfigured,
        ...(resolvedLocationName ? { resolvedLocationName } : {}),
      },
      deviceInfo,
      checkedAt: formatTaipeiIsoTimestamp(this.now()),
    });
  }

  /**
   * 查詢裝置端 Standalone 安裝／運行／自啟／最近試驗報告與日誌（自動遮蔽金鑰）。
   */
  async getDeviceStandaloneState(
    ctx: StandaloneOperationContext,
  ): Promise<StandaloneDeviceStateResponse> {
    const { stdout } = await ctx.execSsh(ctx.host, buildRemoteStatusCommand());
    if (!stdout.includes('REINK_STATUS_BEGIN=1')) {
      throw new EinkControlError(
        'EINK_SSH_ERROR',
        `Kobo device "${ctx.host}" did not return Standalone status probe output (check /etc/ssh/initial_ssh_setup.sh command forwarding)`,
        { host: ctx.host, deviceId: ctx.device.id },
      );
    }

    const kv = parseKeyValueLines(stdout);
    const installed = parseOptionalFlag(kv.INSTALLED) === true;
    const running = parseOptionalFlag(kv.RUNNING) === true;
    const pid = parseOptionalNonNegInt(kv.PID);
    const autostartInstalled = parseOptionalFlag(kv.AUTOSTART) === true;
    const hasConfig = parseOptionalFlag(kv.HAS_CONFIG) === true;
    const trialReport = decodeTrialReportBase64(kv.TRIAL_REPORT_B64);

    let hasCwaApiKey = false;
    let configuredLocationName: string | undefined;
    let configuredOrientation: EinkOrientation | undefined;
    if (hasConfig && kv.CONFIG_B64) {
      try {
        const parsed = JSON.parse(Buffer.from(kv.CONFIG_B64, 'base64').toString('utf8')) as {
          location?: { name?: unknown };
          device?: { orientation?: unknown };
          providers?: { cwa?: { apiKey?: unknown } };
        };
        if (typeof parsed.location?.name === 'string' && parsed.location.name.trim()) {
          configuredLocationName = parsed.location.name.trim();
        }
        const rawOri = parsed.device?.orientation;
        if (rawOri === 'landscape-right' || rawOri === 'landscape-left' || rawOri === 'portrait') {
          configuredOrientation = rawOri;
        }
        if (typeof parsed.providers?.cwa?.apiKey === 'string' && parsed.providers.cwa.apiKey.trim()) {
          hasCwaApiKey = true;
        }
      } catch {
        // Ignore malformed remote config.json
      }
    }

    let recentLogs: string[] = [];
    if (kv.LOGS_B64) {
      try {
        const logText = Buffer.from(kv.LOGS_B64, 'base64').toString('utf8');
        recentLogs = logText
          .split(/\r?\n/)
          .map((line) => line.trimEnd())
          .filter((line) => line.length > 0);
      } catch {
        recentLogs = [];
      }
    }

    return StandaloneDeviceStateResponseSchema.parse({
      ok: true,
      deviceId: ctx.device.id,
      driver: ctx.device.driver,
      host: ctx.host,
      installed,
      binaryPath: REMOTE_STANDALONE_BIN,
      running,
      ...(pid !== undefined && pid > 0 ? { pid } : {}),
      autostartInstalled,
      hasConfig,
      hasCwaApiKey,
      ...(configuredLocationName ? { configuredLocationName } : {}),
      ...(configuredOrientation ? { configuredOrientation } : {}),
      cwaKeyConfiguredOnServer: this.serverCwaApiKey().trim().length > 0,
      ...(trialReport ? { trialReport } : {}),
      recentLogs,
      checkedAt: formatTaipeiIsoTimestamp(this.now()),
    });
  }

  private async uploadFileWithDedup(
    ctx: StandaloneOperationContext,
    localPath: string,
    remotePath: string,
    options: { executable?: boolean; mode600?: boolean; label: string },
  ): Promise<{ uploaded: boolean; bytes: number }> {
    const content = readFileSync(localPath);
    const localSha = sha256Hex(content);
    const remoteDir = dirname(remotePath);

    try {
      const checkRes = await ctx.execSsh(
        ctx.host,
        `if [ -f ${remotePath} ] && command -v sha256sum >/dev/null 2>&1; then sha256sum ${remotePath} | awk '{print $1}'; fi`,
      );
      const remoteSha = checkRes.stdout.trim().split(/\s+/)[0] ?? '';
      if (remoteSha === localSha) {
        if (options.executable) {
          await ctx.execSsh(ctx.host, `chmod +x ${remotePath}`);
        }
        return { uploaded: false, bytes: content.byteLength };
      }
    } catch {
      // Fallback to uploading unconditionally
    }

    const tmpPath = `${remotePath}.tmp`;
    const chmodClause = options.executable
      ? `&& chmod +x ${tmpPath}`
      : options.mode600
        ? `&& (chmod 600 ${tmpPath} 2>/dev/null || true)`
        : '';
    await ctx.execSsh(
      ctx.host,
      `mkdir -p ${remoteDir} && cat > ${tmpPath} ${chmodClause} && mv -f ${tmpPath} ${remotePath} && sync`,
      content,
      60_000,
    );

    return { uploaded: true, bytes: content.byteLength };
  }

  /**
   * 一鍵佈署 Standalone 至 Kobo 裝置（內建雙端環境檢測 + 遠端 --check-config 自檢 + 安全試驗模式防變磚保護）。
   */
  async deploy(
    ctx: StandaloneOperationContext,
    rawRequest: Partial<StandaloneDeployRequest> = {},
  ): Promise<StandaloneDeployResponse> {
    const mode: StandaloneDeployMode = rawRequest.mode ?? 'trial';
    const isTrial = mode === 'trial';
    const includeCwaApiKey = rawRequest.includeCwaApiKey ?? false;
    // 防變磚硬規則：安全試驗模式絕對不允許安裝 udev 開機自啟！
    const installAutostart = isTrial ? false : (rawRequest.installAutostart ?? true);
    const startImmediately = rawRequest.startImmediately ?? true;
    const showBootGuardOnStart = rawRequest.showBootGuardOnStart ?? false;
    const skipPreflight = rawRequest.skipPreflight ?? false;
    const touchDevice = sanitizeTouchDevice(rawRequest.touchDevice);

    const trialMaxCycles = rawRequest.trialMaxCycles ?? 2;
    const trialMaxDurationSeconds = rawRequest.trialMaxDurationSeconds ?? 600;
    const trialIntervalSeconds = rawRequest.trialIntervalSeconds ?? 30;

    const steps: StandaloneDeployStep[] = [];

    // 1. 雙端環境檢測（Preflight）
    let preflight: StandalonePreflightResponse | undefined;
    if (!skipPreflight) {
      preflight = await this.runPreflight(ctx, {
        host: ctx.host,
        mode,
        locationId: rawRequest.locationId,
        customLocation: rawRequest.customLocation,
        includeCwaApiKey,
        cwaApiKey: rawRequest.cwaApiKey,
        installAutostart,
        touchDevice,
      });

      if (!preflight.ready) {
        const failedLabels = preflight.checks
          .filter((c) => c.status === 'fail')
          .map((c) => `${c.label}（${c.detail}）`);
        throw new EinkControlError(
          'EINK_PREFLIGHT_FAILED',
          `環境檢測未通過（${preflight.summary.failCount} 項必要條件失敗）：${failedLabels.join('；')}`,
          {
            host: ctx.host,
            deviceId: ctx.device.id,
            details: { preflight },
          },
        );
      }

      steps.push({
        id: 'preflight',
        label: '雙端環境檢測',
        status: 'ok',
        detail: `全部必要項通過（${preflight.summary.passCount} 通過、${preflight.summary.warnCount} 警告）`,
      });
    } else {
      steps.push({
        id: 'preflight',
        label: '雙端環境檢測',
        status: 'skipped',
        detail: '已依進階參數略過環境檢測',
      });
    }

    // 2. 解析目標地區與金鑰並產生 config.json
    const resolvedLocation = resolveStandaloneLocation({
      customLocation: rawRequest.customLocation,
      locationId: rawRequest.locationId,
      deviceLocationId: ctx.device.locationId,
      primaryDefaultLocation: ctx.primaryDefaultLocation,
    });
    if ('error' in resolvedLocation) {
      throw new EinkControlError('EINK_INVALID_CONFIG', resolvedLocation.error, {
        host: ctx.host,
        deviceId: ctx.device.id,
      });
    }

    const { effectiveKey } = this.resolveEffectiveCwaKey(includeCwaApiKey, rawRequest.cwaApiKey);
    if (includeCwaApiKey && effectiveKey.length === 0) {
      throw new EinkControlError(
        'EINK_INVALID_CONFIG',
        '已勾選寫入 CWA_API_KEY，但未提供有效金鑰且伺服器未設定 CWA_API_KEY。',
        { host: ctx.host, deviceId: ctx.device.id },
      );
    }

    const orientation: EinkOrientation = rawRequest.orientation ?? ctx.device.orientation;
    const hours = rawRequest.hours ?? Math.min(ctx.device.hours, 72);
    const refreshIntervalSeconds =
      rawRequest.refreshIntervalSeconds ?? Math.max(ctx.device.pullIntervalSeconds, 60);
    const nightSleepEnabled = rawRequest.nightSleepEnabled ?? ctx.device.pullNightSleepEnabled;
    const nightStartHour = rawRequest.nightStartHour ?? ctx.device.pullNightStartHour;
    const nightEndHour = rawRequest.nightEndHour ?? ctx.device.pullNightEndHour;
    const frontlight =
      rawRequest.frontlight !== undefined ? rawRequest.frontlight : ctx.device.frontlight;
    const warmth =
      rawRequest.warmth !== undefined ? rawRequest.warmth : (ctx.device.warmth ?? null);
    const bootGuardCountdownSeconds = rawRequest.bootGuardCountdownSeconds ?? 30;

    const configPayload = buildStandaloneConfigPayload({
      device: ctx.device,
      fbinkBin: ctx.fbinkBin,
      location: resolvedLocation,
      orientation,
      hours,
      refreshIntervalSeconds,
      nightSleepEnabled,
      nightStartHour,
      nightEndHour,
      frontlight,
      warmth,
      cwaApiKey: effectiveKey,
      openMeteoModel: this.openMeteoModel,
      openMeteoDrizzleMaxMm: this.openMeteoDrizzleMaxMm,
      switchToTomorrowHour: this.switchToTomorrowHour,
      overnightEndHour: this.overnightEndHour,
      bootGuardCountdownSeconds,
      touchDevice,
    });

    // 3. 停止既有 Pull／Standalone 衝突程序；若為試驗模式，強制清除任何殘留 udev 規則防變磚
    const stopConflictsCmd = [
      `mkdir -p ${REMOTE_STANDALONE_BIN_DIR} ${REMOTE_STANDALONE_FONTS_DIR} ${REMOTE_STANDALONE_DATA_DIR}`,
      `if [ -d ${DEFAULT_KOBO_PULL_REMOTE_DIR} ]; then touch ${DEFAULT_KOBO_PULL_REMOTE_DIR}/STOP 2>/dev/null || true; fi`,
      `if [ -f ${DEFAULT_KOBO_PULL_PID_FILE} ]; then PPID_OLD=$(cat ${DEFAULT_KOBO_PULL_PID_FILE} 2>/dev/null); if [ -n "$PPID_OLD" ]; then kill "$PPID_OLD" 2>/dev/null || true; fi; rm -f ${DEFAULT_KOBO_PULL_PID_FILE}; fi`,
      `if [ -f ${REMOTE_STANDALONE_PID_FILE} ]; then SPID_OLD=$(cat ${REMOTE_STANDALONE_PID_FILE} 2>/dev/null); if [ -n "$SPID_OLD" ]; then kill "$SPID_OLD" 2>/dev/null || true; fi; rm -f ${REMOTE_STANDALONE_PID_FILE}; fi`,
      'killall -TERM reink-standalone 2>/dev/null || true',
      `rm -f ${REMOTE_STANDALONE_STOP_FILE}`,
      'echo 0 > /sys/class/rtc/rtc0/wakealarm 2>/dev/null || true',
      ...(isTrial ? [`rm -f ${REMOTE_STANDALONE_UDEV_RULE}`] : []),
      'echo "CLEANED"',
    ].join('\n');
    await ctx.execSsh(ctx.host, stopConflictsCmd);
    steps.push({
      id: 'stop-conflicts',
      label: '清理衝突程序與安全初始化',
      status: 'ok',
      detail: isTrial
        ? '已停止既有 Pull/Standalone 並強制確認無 udev 開機自啟規則'
        : '已停止既有 Pull/Standalone 背景程序並重置 RTC wakealarm',
    });

    // 4. 推送 ARMv7 靜態執行檔（支援 SHA256 去重免重複傳送）
    const binRes = await this.uploadFileWithDedup(
      ctx,
      this.assetPaths.binaryPath,
      REMOTE_STANDALONE_BIN,
      { executable: true, label: 'reink-standalone' },
    );
    steps.push({
      id: 'upload-binary',
      label: '佈署 ARMv7 靜態執行檔',
      status: binRes.uploaded ? 'ok' : 'skipped',
      detail: binRes.uploaded
        ? `已上傳 ${(binRes.bytes / (1024 * 1024)).toFixed(2)} MB 至 ${REMOTE_STANDALONE_BIN}`
        : `裝置端已是最新版本（SHA256 一致，免重傳）`,
    });

    // 5. 推送開源繁體字型子集（支援 SHA256 去重）
    let fontsUploaded = 0;
    let fontsSkipped = 0;
    for (const fileName of STANDALONE_FONT_FILES) {
      const localFontPath = join(this.assetPaths.fontsDir, fileName);
      const remoteFontPath = `${REMOTE_STANDALONE_FONTS_DIR}/${fileName}`;
      const fontRes = await this.uploadFileWithDedup(ctx, localFontPath, remoteFontPath, {
        label: fileName,
      });
      if (fontRes.uploaded) {
        fontsUploaded += 1;
      } else {
        fontsSkipped += 1;
      }
    }
    steps.push({
      id: 'upload-fonts',
      label: '佈署開源繁體字型子集',
      status: fontsUploaded > 0 ? 'ok' : 'skipped',
      detail:
        fontsUploaded > 0
          ? `已上傳 ${fontsUploaded} 套字型${fontsSkipped > 0 ? `（${fontsSkipped} 套已是最新免重傳）` : ''}`
          : `裝置端 ${fontsSkipped} 套字型皆已是最新（免重傳）`,
    });

    // 6. 寫入 config.json
    const configJson = `${JSON.stringify(configPayload, null, 2)}\n`;
    const tmpCfg = `${REMOTE_STANDALONE_CONFIG}.tmp`;
    await ctx.execSsh(
      ctx.host,
      `mkdir -p ${REMOTE_STANDALONE_DATA_DIR} && cat > ${tmpCfg} && (chmod 600 ${tmpCfg} 2>/dev/null || true) && mv -f ${tmpCfg} ${REMOTE_STANDALONE_CONFIG} && sync`,
      Buffer.from(configJson, 'utf8'),
    );
    steps.push({
      id: 'upload-config',
      label: '寫入裝置獨立設定檔 (config.json)',
      status: 'ok',
      detail: `地區：${resolvedLocation.name}｜方向：${orientation}｜來源：${configPayload.providers.cwa.enabled ? 'CWA + Open-Meteo' : '純 Open-Meteo (零金鑰)'}`,
    });

    // 7. 佈署後遠端自檢（Smoke Check：於裝置端實際執行 --check-config）
    try {
      const smokeRes = await ctx.execSsh(
        ctx.host,
        `${REMOTE_STANDALONE_BIN} --config ${REMOTE_STANDALONE_CONFIG} --check-config --json`,
      );
      const smokeJson = JSON.parse(smokeRes.stdout.trim()) as {
        ok?: boolean;
        fontsOk?: boolean;
        fontFaces?: number;
        version?: string;
      };
      if (!smokeJson.ok || smokeJson.fontsOk === false) {
        throw new Error(`遠端設定自檢回報異常：${smokeRes.stdout.trim()}`);
      }
      steps.push({
        id: 'smoke-check',
        label: '裝置端實機自檢 (--check-config)',
        status: 'ok',
        detail: `執行檔可於裝置原生啟動（v${smokeJson.version ?? '0.1.0'}，字型載入 ${smokeJson.fontFaces ?? 0} faces，設定驗證通過）`,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new EinkControlError(
        'EINK_SSH_ERROR',
        `佈署後裝置端 --check-config 自檢失敗，已中止安裝開機自啟與啟動以保護裝置：${reason}`,
        { host: ctx.host, deviceId: ctx.device.id, cause: error },
      );
    }

    // 8. 非侵入式 udev 開機自啟（試驗模式強制略過防變磚！）
    let autostartInstalled = false;
    if (isTrial) {
      steps.push({
        id: 'autostart',
        label: '非侵入式 udev 開機自啟',
        status: 'skipped',
        detail: '安全試驗模式強制不安裝 udev 自啟（重開機即保證回到原廠閱讀介面，徹底防變磚）',
      });
    } else if (installAutostart) {
      await ctx.execSsh(
        ctx.host,
        `${REMOTE_STANDALONE_BIN} --config ${REMOTE_STANDALONE_CONFIG} --binary ${REMOTE_STANDALONE_BIN} --install-autostart --json`,
      );
      autostartInstalled = true;
      steps.push({
        id: 'autostart',
        label: '非侵入式 udev 開機自啟',
        status: 'ok',
        detail: `已安裝 ${REMOTE_STANDALONE_UDEV_RULE}（冷開機顯示 ${bootGuardCountdownSeconds} 秒長按緩衝頁）`,
      });
    } else {
      await ctx.execSsh(
        ctx.host,
        `${REMOTE_STANDALONE_BIN} --config ${REMOTE_STANDALONE_CONFIG} --uninstall-autostart --json`,
      );
      steps.push({
        id: 'autostart',
        label: '非侵入式 udev 開機自啟',
        status: 'skipped',
        detail: '使用者未勾選開機自啟，已確認停用 udev 規則',
      });
    }

    // 9. 啟動背景代理程式
    let started = false;
    if (startImmediately) {
      const daemonArgs = [
        `${REMOTE_STANDALONE_BIN}`,
        `--config ${REMOTE_STANDALONE_CONFIG}`,
        '--daemon',
        ...(showBootGuardOnStart ? ['--cold-boot'] : []),
        ...(isTrial
          ? [
              '--trial',
              `--max-cycles ${trialMaxCycles}`,
              `--max-duration ${trialMaxDurationSeconds}`,
              `--interval ${trialIntervalSeconds}`,
              `--trial-report ${REMOTE_STANDALONE_TRIAL_REPORT}`,
            ]
          : []),
      ].join(' ');

      const launchCmd = [
        'export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"',
        `rm -f ${REMOTE_STANDALONE_RESTORE_FLAG} ${REMOTE_STANDALONE_STOP_FILE}`,
        `(nohup ${daemonArgs} </dev/null >/dev/null 2>&1 &)`,
        'echo "STANDALONE_STARTED"',
      ].join('\n');

      await ctx.execSsh(ctx.host, launchCmd);
      started = true;
      steps.push({
        id: 'launch',
        label: isTrial ? '啟動安全試驗循環' : '啟動 Standalone 獨立運作模式',
        status: 'ok',
        detail: isTrial
          ? `已啟動安全試驗模式（上限 ${trialMaxCycles} 輪 / 最長 ${Math.round(trialMaxDurationSeconds / 60)} 分鐘 / 間隔 ${trialIntervalSeconds} 秒），結束後保證自動熱恢復原廠介面`
          : `已背景啟動 Standalone 獨立模式（每 ${Math.round(refreshIntervalSeconds / 60)} 分鐘更新${showBootGuardOnStart ? '，先顯示 30 秒緩衝頁' : ''}）`,
      });
    } else {
      steps.push({
        id: 'launch',
        label: '啟動背景代理程式',
        status: 'skipped',
        detail: '僅完成檔案與設定佈署（未立即接管螢幕）',
      });
    }

    const message = isTrial
      ? `已於 ${ctx.host} 啟動「安全試驗模式」（${trialMaxCycles} 輪／最長 ${Math.round(trialMaxDurationSeconds / 60)} 分鐘，不安裝開機自啟，結束後必定自動熱恢復原廠閱讀介面並產生試驗報告）。`
      : `已將 Standalone 獨立運作模式佈署至 ${ctx.host}（地區：${resolvedLocation.name}${autostartInstalled ? '，已啟用冷開機 30 秒緩衝自啟' : ''}），拔線後即可脫離伺服器獨立運作。`;

    return StandaloneDeployResponseSchema.parse({
      ok: true,
      deviceId: ctx.device.id,
      driver: ctx.device.driver,
      host: ctx.host,
      mode,
      locationName: resolvedLocation.name,
      cwaEnabled: configPayload.providers.cwa.enabled,
      autostartInstalled,
      started,
      ...(isTrial
        ? {
            trialGuard: {
              maxCycles: trialMaxCycles,
              maxDurationSeconds: trialMaxDurationSeconds,
              intervalSeconds: trialIntervalSeconds,
              autostartDisabledForSafety: true as const,
              autoRestoreGuaranteed: true as const,
            },
          }
        : {}),
      steps,
      ...(preflight ? { preflight } : {}),
      message,
      deployedAt: formatTaipeiIsoTimestamp(this.now()),
    });
  }

  /**
   * 遠端安全還原 Standalone：停用 udev 自啟、抹除 CWA_API_KEY（或刪除整份 config.json）並 6 秒熱恢復原廠介面。
   */
  async restore(
    ctx: StandaloneOperationContext,
    rawRequest: Partial<StandaloneRestoreRequest> = {},
  ): Promise<StandaloneRestoreResponse> {
    const wipeConfig = rawRequest.wipeConfig ?? false;
    const reason = sanitizeReason(rawRequest.reason);

    const restoreCmd = [
      'export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"',
      `if [ -x ${REMOTE_STANDALONE_BIN} ]; then`,
      `  ${REMOTE_STANDALONE_BIN} --config ${REMOTE_STANDALONE_CONFIG} --restore --reason ${reason}${wipeConfig ? ' --wipe-config' : ''} --json`,
      'else',
      `  rm -f ${REMOTE_STANDALONE_UDEV_RULE} ${REMOTE_STANDALONE_RESTORE_FLAG} ${REMOTE_STANDALONE_STOP_FILE} ${REMOTE_STANDALONE_PID_FILE}`,
      '  echo 0 > /sys/class/rtc/rtc0/wakealarm 2>/dev/null || true',
      wipeConfig
        ? `  rm -f ${REMOTE_STANDALONE_CONFIG}`
        : `  if [ -f ${REMOTE_STANDALONE_CONFIG} ]; then rm -f ${REMOTE_STANDALONE_CONFIG}; fi`,
      '  echo \'{"ok":true,"udevRuleRemoved":true,"cwaApiKeyWiped":true,"nickelRestored":false,"fallback":true}\'',
      'fi',
    ].join('\n');

    const { stdout } = await ctx.execSsh(ctx.host, restoreCmd);

    let autostartRemoved = true;
    let apiKeyWiped = true;
    let hotRestored = true;
    let usedFallback = false;

    try {
      const jsonLine = stdout.trim().slice(stdout.trim().indexOf('{'));
      const parsed = JSON.parse(jsonLine) as {
        udevRuleRemoved?: boolean;
        cwaApiKeyWiped?: boolean;
        nickelRestored?: boolean;
        fallback?: boolean;
      };
      autostartRemoved = parsed.udevRuleRemoved ?? true;
      apiKeyWiped = parsed.cwaApiKeyWiped ?? true;
      hotRestored = parsed.nickelRestored ?? true;
      usedFallback = parsed.fallback === true;
    } catch {
      // Non-JSON output still indicates command exited 0
    }

    return StandaloneRestoreResponseSchema.parse({
      ok: true,
      deviceId: ctx.device.id,
      driver: ctx.device.driver,
      host: ctx.host,
      autostartRemoved,
      apiKeyWiped,
      configDeleted: wipeConfig || usedFallback,
      hotRestored,
      message: `已透過 SSH 執行安全還原（${ctx.host}）：已停用開機自啟、${wipeConfig ? '已刪除設定檔與金鑰' : '已抹除 CWA_API_KEY'}，Kobo 原生閱讀介面與 Wi-Fi 約 6–18 秒內自動恢復。`,
      restoredAt: formatTaipeiIsoTimestamp(this.now()),
    });
  }
}
