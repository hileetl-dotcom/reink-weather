import { formatTaipeiIsoTimestamp } from '@weather/core';
import {
  EinkDeviceStatusSchema,
  getEinkDriverCapabilities,
  type EinkDeviceStatus,
  type KindleDeviceMode,
} from '@weather/shared';
import {
  EinkControlError,
  parseKeyValueLines,
  parseOptionalFlag,
  parseOptionalIntInRange,
  type EinkDeviceDriver,
  type EinkDriverContext,
  type EinkDriverPullStartConfig,
} from './eink-driver.js';
import {
  DEFAULT_KOBO_FBINK_BIN,
  DEFAULT_KOBO_NICKEL_ENV_FILE,
  DEFAULT_KOBO_NTX_IO_BIN,
  DEFAULT_KOBO_PULL_PID_FILE,
  DEFAULT_KOBO_PULL_REMOTE_DIR,
  buildKoboPullConfigScript,
  buildKoboPullLoopScript,
} from './kobo-pull-script.js';

const KOBO_FRONTLIGHT_SYSFS = '/sys/class/backlight/mxc_msp430.0/brightness';
const KOBO_WARMTH_SYSFS = '/sys/class/leds/aw99703-bl_FL1/color';

function parseKoboPowerOnline(raw: string | undefined): boolean | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) > 0;
  }
  return parseOptionalFlag(trimmed);
}

/**
 * 解析 Kobo 裝置狀態指令輸出（相容 Clara 2E / Libra 2 等 Kobo 機型）。
 */
export function parseKoboStatusOutput(
  deviceId: string,
  host: string,
  stdout: string,
  checkedAt: string,
): EinkDeviceStatus {
  const kv = parseKeyValueLines(stdout);
  const rawVersionLine = kv.KOBO_VERSION || '';
  // /mnt/onboard/.kobo/version 格式：<serial>,<kernel>,<firmware>,<kernel2>,<uboot>,<model_id>
  const versionParts = rawVersionLine.split(',').map((s) => s.trim());
  const firmwareVersion =
    versionParts.length >= 3 && versionParts[2] ? `Kobo ${versionParts[2]}` : rawVersionLine || undefined;
  const modelId = versionParts.length >= 6 && versionParts[5] ? versionParts[5] : undefined;
  const model = kv.KOBO_PRODUCT || (modelId ? `Kobo (${modelId})` : undefined);

  const batteryLevel = parseOptionalIntInRange(kv.BATT_LEVEL, 0, 100);
  const usbOnline = parseKoboPowerOnline(kv.USB_ONLINE);
  const acOnline = parseKoboPowerOnline(kv.AC_ONLINE);
  const anyPowerOnline = usbOnline === true || acOnline === true ? true : usbOnline === false && acOnline === false ? false : usbOnline;
  const battStatus = (kv.BATT_STATUS || '').trim().toLowerCase();
  const isCharging =
    battStatus === 'charging'
      ? true
      : battStatus === 'full' && anyPowerOnline === true
        ? true
        : battStatus !== ''
          ? false
          : undefined;

  const frontlight = parseOptionalIntInRange(kv.FL_BRIGHTNESS, 0, 100);
  const warmth = parseOptionalIntInRange(kv.FL_WARMTH, 0, 10);

  const nickelRunning = parseOptionalFlag(kv.NICKEL_RUNNING);
  const sickelRunning = parseOptionalFlag(kv.SICKEL_RUNNING);
  const fbinkAvailable = parseOptionalFlag(kv.FBINK_OK);
  const ntxIoAvailable = parseOptionalFlag(kv.NTX_IO_OK);
  const wifiModule = kv.WIFI_MODULE || undefined;

  let mode: KindleDeviceMode = 'unknown';
  if (nickelRunning === false) {
    mode = 'kiosk';
  } else if (nickelRunning === true) {
    mode = 'normal';
  }

  const nativeUiRaw =
    nickelRunning !== undefined
      ? `nickel=${nickelRunning ? 'running' : 'stopped'}, sickel=${sickelRunning ? 'running' : 'stopped'}`
      : undefined;

  return EinkDeviceStatusSchema.parse({
    deviceId,
    driver: 'kobo',
    host,
    connected: true,
    checkedAt,
    ...(firmwareVersion !== undefined ? { firmwareVersion } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(batteryLevel !== undefined ? { batteryLevel } : {}),
    ...(isCharging !== undefined ? { isCharging } : {}),
    ...(anyPowerOnline !== undefined ? { usbOnline: anyPowerOnline } : {}),
    ...(frontlight !== undefined ? { frontlight } : {}),
    frontlightMax: 100,
    ...(warmth !== undefined ? { warmth } : {}),
    warmthMax: 10,
    ...(nickelRunning !== undefined ? { nativeUiRunning: nickelRunning } : {}),
    nativeUiLabel: 'nickel / sickel',
    ...(nativeUiRaw !== undefined ? { nativeUiRaw } : {}),
    ...(fbinkAvailable !== undefined ? { fbinkAvailable } : {}),
    ...(ntxIoAvailable !== undefined ? { ntxIoAvailable } : {}),
    ...(wifiModule !== undefined ? { wifiModule } : {}),
    mode,
  });
}

function buildBackupNickelEnvSnippet(): string {
  return [
    `NPID=$(pidof nickel 2>/dev/null | awk '{print $1}')`,
    `if [ -n "$NPID" ] && [ -r "/proc/$NPID/environ" ]; then`,
    `  tr '\\0' '\\n' < "/proc/$NPID/environ" | awk -F'=' '/^[A-Za-z_][A-Za-z0-9_]*=/{k=$1;v=substr($0,length(k)+2);gsub(/\\047/,"\\047\\\\\\047\\047",v);printf "export %s=\\047%s\\047\\n",k,v}' > ${DEFAULT_KOBO_NICKEL_ENV_FILE}`,
    `fi`,
  ].join('\n');
}

function buildHotRestoreNickelSnippet(fbinkBin: string, bannerMsg: string): string {
  return [
    `(${fbinkBin} -q -c -f -m -M "${bannerMsg}" 2>/dev/null || true)`,
    `if ! pidof nickel >/dev/null 2>&1; then`,
    `  (`,
    `    sleep 1`,
    `    if [ -f ${DEFAULT_KOBO_NICKEL_ENV_FILE} ]; then`,
    `      . ${DEFAULT_KOBO_NICKEL_ENV_FILE} 2>/dev/null || true`,
    `    else`,
    `      export NICKEL_HOME="/mnt/onboard/.kobo"`,
    `      export LD_LIBRARY_PATH="/usr/local/Kobo"`,
    `    fi`,
    `    WIFACE="\${INTERFACE:-mlan0}"`,
    `    WMOD="\${WIFI_MODULE:-moal}"`,
    `    dhcpcd -d -k "$WIFACE" 2>/dev/null || true`,
    `    wpa_cli -i "$WIFACE" terminate 2>/dev/null || true`,
    `    killall wpa_supplicant dhcpcd dhcpcd-dbus udhcpc 2>/dev/null || true`,
    `    ifconfig "$WIFACE" down 2>/dev/null || true`,
    `    if [ "$WMOD" = "moal" ]; then`,
    `      rmmod moal 2>/dev/null || true`,
    `      rmmod mlan 2>/dev/null || true`,
    `    else`,
    `      rmmod "$WMOD" 2>/dev/null || true`,
    `      rmmod sdio_wifi_pwr 2>/dev/null || true`,
    `    fi`,
    `    if [ -x ${DEFAULT_KOBO_NTX_IO_BIN} ]; then ${DEFAULT_KOBO_NTX_IO_BIN} 208 0 2>/dev/null || true; fi`,
    `    sleep 1`,
    `    rm -f /mnt/onboard/.kobo/sickel_frozen 2>/dev/null || true`,
    `    (nohup /usr/local/Kobo/hindenburg </dev/null >/dev/null 2>&1 &)`,
    `    sleep 1`,
    `    (nohup /usr/local/Kobo/nickel -platform kobo -skipFontLoad </dev/null >/dev/null 2>&1 &)`,
    `  ) </dev/null >/dev/null 2>&1 &`,
    `fi`,
    `echo "OK"`,
  ].join('\n');
}

export class KoboDriver implements EinkDeviceDriver {
  readonly type = 'kobo' as const;
  readonly capabilities = getEinkDriverCapabilities('kobo');
  readonly defaultFbinkBin = DEFAULT_KOBO_FBINK_BIN;
  readonly defaultRemoteDir = DEFAULT_KOBO_PULL_REMOTE_DIR;

  async getStatus(ctx: EinkDriverContext): Promise<EinkDeviceStatus> {
    const cmd = [
      'echo "KOBO_VERSION=$(cat /mnt/onboard/.kobo/version 2>/dev/null)"',
      'echo "KOBO_PRODUCT=${PRODUCT:-}"',
      'echo "BATT_LEVEL=$(cat /sys/class/power_supply/battery/capacity 2>/dev/null)"',
      'echo "BATT_STATUS=$(cat /sys/class/power_supply/battery/status 2>/dev/null)"',
      'echo "USB_ONLINE=$(cat /sys/class/power_supply/usb/online 2>/dev/null || echo 0)"',
      'echo "AC_ONLINE=$(cat /sys/class/power_supply/ac/online 2>/dev/null || echo 0)"',
      `echo "FL_BRIGHTNESS=$(cat ${KOBO_FRONTLIGHT_SYSFS} 2>/dev/null)"`,
      `echo "FL_WARMTH=$(cat ${KOBO_WARMTH_SYSFS} 2>/dev/null)"`,
      'if pidof nickel >/dev/null 2>&1; then echo "NICKEL_RUNNING=1"; else echo "NICKEL_RUNNING=0"; fi',
      'if pidof sickel >/dev/null 2>&1; then echo "SICKEL_RUNNING=1"; else echo "SICKEL_RUNNING=0"; fi',
      `if [ -x ${ctx.fbinkBin} ]; then echo "FBINK_OK=1"; else echo "FBINK_OK=0"; fi`,
      `if [ -x ${DEFAULT_KOBO_NTX_IO_BIN} ]; then echo "NTX_IO_OK=1"; else echo "NTX_IO_OK=0"; fi`,
      'WMOD=$(lsmod 2>/dev/null | awk \'$1=="moal"||$1=="dhd"||$1=="8189fs"||$1=="8723ds"{print $1; exit}\'); echo "WIFI_MODULE=$WMOD"',
    ].join('; ');

    const { stdout } = await ctx.execSsh(ctx.host, cmd);
    return parseKoboStatusOutput(
      ctx.device.id,
      ctx.host,
      stdout,
      formatTaipeiIsoTimestamp(ctx.now()),
    );
  }

  async pushPng(ctx: EinkDriverContext, png: Buffer): Promise<{ wokeFromState?: string }> {
    const tmpPng = '/tmp/reink-weather-push.png';
    const cmd = `cat > ${tmpPng} && ${ctx.fbinkBin} -q -c -f -g file=${tmpPng}`;
    await ctx.execSsh(ctx.host, cmd, png);
    return {};
  }

  async enterKiosk(
    ctx: EinkDriverContext,
    options: { light: number; warmth?: number },
  ): Promise<void> {
    const lines = [
      buildBackupNickelEnvSnippet(),
      'killall -TERM sickel 2>/dev/null || true',
      'sleep 1',
      'killall -TERM nickel hindenburg fontickel strickel 2>/dev/null || true',
      'sleep 1',
      'killall -KILL sickel nickel hindenburg fontickel strickel 2>/dev/null || true',
      `if [ -w ${KOBO_FRONTLIGHT_SYSFS} ]; then echo ${options.light} > ${KOBO_FRONTLIGHT_SYSFS}; fi`,
    ];

    if (options.warmth !== undefined) {
      lines.push(
        `if [ -w ${KOBO_WARMTH_SYSFS} ]; then echo ${options.warmth} > ${KOBO_WARMTH_SYSFS}; fi`,
      );
    }

    lines.push('echo "OK"');
    await ctx.execSsh(ctx.host, lines.join('\n'));
  }

  async restore(ctx: EinkDriverContext): Promise<{ hotRestored: boolean; message: string }> {
    const cmd = buildHotRestoreNickelSnippet(ctx.fbinkBin, 'Restoring Kobo UI...');
    await ctx.execSsh(ctx.host, cmd);
    return {
      hotRestored: true,
      message: `已送出熱恢復指令至 ${ctx.host}，Kobo 原生閱讀介面約 6 秒內恢復（免重開機）`,
    };
  }

  async setLight(
    ctx: EinkDriverContext,
    options: { light?: number; warmth?: number },
  ): Promise<void> {
    const lines: string[] = [];
    if (options.light !== undefined) {
      lines.push(
        `if [ -w ${KOBO_FRONTLIGHT_SYSFS} ]; then echo ${options.light} > ${KOBO_FRONTLIGHT_SYSFS}; fi`,
      );
    }
    if (options.warmth !== undefined) {
      lines.push(
        `if [ -w ${KOBO_WARMTH_SYSFS} ]; then echo ${options.warmth} > ${KOBO_WARMTH_SYSFS}; fi`,
      );
    }
    if (lines.length === 0) {
      return;
    }
    lines.push('echo "OK"');
    await ctx.execSsh(ctx.host, lines.join('\n'));
  }

  async startPullMode(ctx: EinkDriverContext, config: EinkDriverPullStartConfig): Promise<void> {
    // 預檢必要工具：FBInk 與（moal 機型時）ntx-io
    const preflightCmd = [
      `if [ -x ${ctx.fbinkBin} ]; then echo "FBINK_OK=1"; else echo "FBINK_OK=0"; fi`,
      `if [ -x ${DEFAULT_KOBO_NTX_IO_BIN} ]; then echo "NTX_IO_OK=1"; else echo "NTX_IO_OK=0"; fi`,
      'WMOD=$(lsmod 2>/dev/null | awk \'$1=="moal"||$1=="dhd"||$1=="8189fs"||$1=="8723ds"{print $1; exit}\'); echo "WIFI_MODULE=$WMOD"',
    ].join('; ');
    const preflightRes = await ctx.execSsh(ctx.host, preflightCmd);
    const kv = parseKeyValueLines(preflightRes.stdout);
    if (kv.FBINK_OK === '0') {
      throw new EinkControlError(
        'EINK_INVALID_CONFIG',
        `Kobo device "${ctx.host}" is missing executable FBInk at ${ctx.fbinkBin} (install full FBInk v1.25.0 with image support first)`,
        { host: ctx.host, deviceId: ctx.device.id },
      );
    }
    if (kv.WIFI_MODULE === 'moal' && kv.NTX_IO_OK === '0') {
      throw new EinkControlError(
        'EINK_INVALID_CONFIG',
        `Kobo device "${ctx.host}" uses NXP moal Wi-Fi and requires ${DEFAULT_KOBO_NTX_IO_BIN} for mem deep sleep power control`,
        { host: ctx.host, deviceId: ctx.device.id },
      );
    }

    const configContent = buildKoboPullConfigScript({
      deviceId: ctx.device.id,
      serverUrls: config.serverUrls,
      defaultIntervalSeconds: config.defaultIntervalSeconds,
      frontlight: config.frontlight,
      warmth: config.warmth,
      maxCycles: config.maxCycles,
      maxFailures: config.maxFailures,
      stopOnUsbReplug: config.stopOnUsbReplug,
      fbinkBin: ctx.fbinkBin,
      ntxIoBin: DEFAULT_KOBO_NTX_IO_BIN,
    });
    const loopScriptContent = buildKoboPullLoopScript(ctx.remoteDir);

    await ctx.execSsh(
      ctx.host,
      `mkdir -p ${ctx.remoteDir} && cat > ${ctx.remoteDir}/config.sh`,
      Buffer.from(configContent, 'utf8'),
    );
    await ctx.execSsh(
      ctx.host,
      `cat > ${ctx.remoteDir}/pull-loop.sh && chmod +x ${ctx.remoteDir}/config.sh ${ctx.remoteDir}/pull-loop.sh`,
      Buffer.from(loopScriptContent, 'utf8'),
    );

    const launchCmd = [
      `rm -f ${ctx.remoteDir}/STOP`,
      `if [ -f ${DEFAULT_KOBO_PULL_PID_FILE} ]; then OLD_PID=$(cat ${DEFAULT_KOBO_PULL_PID_FILE} 2>/dev/null); if [ -n "$OLD_PID" ]; then kill "$OLD_PID" 2>/dev/null || true; fi; rm -f ${DEFAULT_KOBO_PULL_PID_FILE}; fi`,
      `(nohup /bin/sh ${ctx.remoteDir}/pull-loop.sh </dev/null >/dev/null 2>&1 &); echo "PULL_STARTED"`,
    ].join(' && ');

    await ctx.execSsh(ctx.host, launchCmd);
  }

  async stopPullModeImmediate(ctx: EinkDriverContext): Promise<{ message: string }> {
    const stopCmd = [
      `mkdir -p ${ctx.remoteDir}`,
      `touch ${ctx.remoteDir}/STOP`,
      `if [ -f ${DEFAULT_KOBO_PULL_PID_FILE} ]; then OLD_PID=$(cat ${DEFAULT_KOBO_PULL_PID_FILE} 2>/dev/null); if [ -n "$OLD_PID" ]; then kill "$OLD_PID" 2>/dev/null || true; fi; rm -f ${DEFAULT_KOBO_PULL_PID_FILE}; fi`,
      'echo 0 > /sys/class/rtc/rtc0/wakealarm 2>/dev/null || true',
      buildHotRestoreNickelSnippet(ctx.fbinkBin, 'Pull Mode Stopped. Restoring Kobo UI...'),
      'echo "PULL_STOPPED_SSH"',
    ].join('\n');

    await ctx.execSsh(ctx.host, stopCmd);
    return {
      message: `已透過 SSH 立即停止 ${ctx.host} Kobo 無線 Pull 模式並熱恢復原廠閱讀介面（約 6 秒）`,
    };
  }
}
