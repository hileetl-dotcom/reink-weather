import { formatTaipeiIsoTimestamp } from '@weather/core';
import {
  EinkDeviceStatusSchema,
  getEinkDriverCapabilities,
  type EinkDeviceStatus,
} from '@weather/shared';
import {
  DEFAULT_KINDLE_FBINK_BIN,
  parseKindleStatusOutput,
} from '../kindle-controller.js';
import {
  DEFAULT_KINDLE_PULL_PID_FILE,
  DEFAULT_KINDLE_PULL_REMOTE_DIR,
  buildKindlePullConfigScript,
  buildKindlePullLoopScript,
} from '../kindle-pull-script.js';
import {
  parseKeyValueLines,
  type EinkDeviceDriver,
  type EinkDriverContext,
  type EinkDriverPullStartConfig,
} from './eink-driver.js';

export class KindleDriver implements EinkDeviceDriver {
  readonly type = 'kindle' as const;
  readonly capabilities = getEinkDriverCapabilities('kindle');
  readonly defaultFbinkBin = DEFAULT_KINDLE_FBINK_BIN;
  readonly defaultRemoteDir = DEFAULT_KINDLE_PULL_REMOTE_DIR;

  async getStatus(ctx: EinkDriverContext): Promise<EinkDeviceStatus> {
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

    const { stdout } = await ctx.execSsh(ctx.host, cmd);
    const parsed = parseKindleStatusOutput(
      ctx.host,
      stdout,
      formatTaipeiIsoTimestamp(ctx.now()),
    );

    return EinkDeviceStatusSchema.parse({
      deviceId: ctx.device.id,
      driver: 'kindle',
      host: parsed.host,
      connected: parsed.connected,
      checkedAt: parsed.checkedAt,
      ...(parsed.firmwareVersion !== undefined ? { firmwareVersion: parsed.firmwareVersion } : {}),
      ...(parsed.powerdState !== undefined ? { powerdState: parsed.powerdState } : {}),
      ...(parsed.batteryLevel !== undefined ? { batteryLevel: parsed.batteryLevel } : {}),
      ...(parsed.isCharging !== undefined ? { isCharging: parsed.isCharging } : {}),
      ...(parsed.preventScreenSaver !== undefined
        ? { preventScreenSaver: parsed.preventScreenSaver }
        : {}),
      ...(parsed.disableScreenOff !== undefined
        ? { disableScreenOff: parsed.disableScreenOff }
        : {}),
      ...(parsed.frontlight !== undefined ? { frontlight: parsed.frontlight } : {}),
      frontlightMax: this.capabilities.frontlightMax,
      ...(parsed.lab126GuiRunning !== undefined ? { nativeUiRunning: parsed.lab126GuiRunning } : {}),
      nativeUiLabel: 'lab126_gui',
      ...(parsed.lab126GuiRaw !== undefined ? { nativeUiRaw: parsed.lab126GuiRaw } : {}),
      mode: parsed.mode,
    });
  }

  private async wakeIfSleeping(
    ctx: EinkDriverContext,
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

    const { stdout } = await ctx.execSsh(ctx.host, remoteLines.join('\n'));
    const kv = parseKeyValueLines(stdout);
    if (kv.POWERD_WOKEN) {
      return kv.POWERD_STATE || 'unknown';
    }
    return undefined;
  }

  async pushPng(
    ctx: EinkDriverContext,
    png: Buffer,
    options: { preventSleep: boolean },
  ): Promise<{ wokeFromState?: string }> {
    const wokeFromState = await this.wakeIfSleeping(ctx, options.preventSleep);
    await ctx.execSsh(ctx.host, `${ctx.fbinkBin} -q -c -f -a -W GC16 -g file=-`, png);
    return wokeFromState !== undefined ? { wokeFromState } : {};
  }

  async enterKiosk(ctx: EinkDriverContext, options: { light: number }): Promise<void> {
    const cmd = [
      'lipc-set-prop com.lab126.powerd abortSuspend 1 2>/dev/null || true',
      'lipc-set-prop com.lab126.powerd wakeUp 1 2>/dev/null || true',
      'lipc-set-prop com.lab126.powerd preventScreenSaver 1',
      'lipc-set-prop com.lab126.powerd disableScreenOff 1',
      `lipc-set-prop com.lab126.powerd flIntensity ${options.light}`,
      'if initctl status lab126_gui 2>/dev/null | grep -q "running"; then initctl stop lab126_gui; fi',
      'echo "OK"',
    ].join(' && ');

    await ctx.execSsh(ctx.host, cmd);
  }

  async restore(ctx: EinkDriverContext): Promise<{ hotRestored: boolean; message: string }> {
    const cmd = [
      'lipc-set-prop com.lab126.powerd preventScreenSaver 0',
      'lipc-set-prop com.lab126.powerd disableScreenOff 0',
      `(${ctx.fbinkBin} -q -c -f -m -M -p "Restoring Kindle UI... (30-60s)" 2>/dev/null || true)`,
      'if ! initctl status lab126_gui 2>/dev/null | grep -q "running"; then initctl start lab126_gui; fi',
      'echo "OK"',
    ].join(' && ');

    await ctx.execSsh(ctx.host, cmd);
    return {
      hotRestored: false,
      message: `已送出恢復指令至 ${ctx.host}，Kindle 原生介面重啟約需 30–60 秒`,
    };
  }

  async setLight(ctx: EinkDriverContext, options: { light?: number }): Promise<void> {
    if (options.light !== undefined) {
      await ctx.execSsh(ctx.host, `lipc-set-prop com.lab126.powerd flIntensity ${options.light}`);
    }
  }

  async startPullMode(ctx: EinkDriverContext, config: EinkDriverPullStartConfig): Promise<void> {
    const configContent = buildKindlePullConfigScript({
      deviceId: ctx.device.id,
      serverUrls: config.serverUrls,
      defaultIntervalSeconds: config.defaultIntervalSeconds,
      frontlight: config.frontlight,
      maxCycles: config.maxCycles,
      maxFailures: config.maxFailures,
      stopOnUsbReplug: config.stopOnUsbReplug,
      fbinkBin: ctx.fbinkBin,
    });
    const loopScriptContent = buildKindlePullLoopScript(ctx.remoteDir);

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
      `if [ -f ${DEFAULT_KINDLE_PULL_PID_FILE} ]; then OLD_PID=$(cat ${DEFAULT_KINDLE_PULL_PID_FILE} 2>/dev/null); if [ -n "$OLD_PID" ]; then kill "$OLD_PID" 2>/dev/null || true; fi; rm -f ${DEFAULT_KINDLE_PULL_PID_FILE}; fi`,
      `(nohup /bin/sh ${ctx.remoteDir}/pull-loop.sh </dev/null >/dev/null 2>&1 &); echo "PULL_STARTED"`,
    ].join(' && ');

    await ctx.execSsh(ctx.host, launchCmd);
  }

  async stopPullModeImmediate(ctx: EinkDriverContext): Promise<{ message: string }> {
    const stopCmd = [
      `mkdir -p ${ctx.remoteDir}`,
      `touch ${ctx.remoteDir}/STOP`,
      `if [ -f ${DEFAULT_KINDLE_PULL_PID_FILE} ]; then OLD_PID=$(cat ${DEFAULT_KINDLE_PULL_PID_FILE} 2>/dev/null); if [ -n "$OLD_PID" ]; then kill "$OLD_PID" 2>/dev/null || true; fi; rm -f ${DEFAULT_KINDLE_PULL_PID_FILE}; fi`,
      'echo 0 > /sys/class/rtc/rtc0/wakealarm 2>/dev/null || true',
      'lipc-set-prop com.lab126.cmd wirelessEnable 1 2>/dev/null || true',
      'lipc-set-prop com.lab126.powerd preventScreenSaver 0 2>/dev/null || true',
      'lipc-set-prop com.lab126.powerd disableScreenOff 0 2>/dev/null || true',
      `(${ctx.fbinkBin} -q -c -f -m -M -p "Pull Mode Stopped. Restoring Kindle UI (30-60s)..." 2>/dev/null || true)`,
      'if ! initctl status lab126_gui 2>/dev/null | grep -q "running"; then initctl start lab126_gui; fi',
      'echo "PULL_STOPPED_SSH"',
    ].join(' && ');

    await ctx.execSsh(ctx.host, stopCmd);
    return {
      message: `已透過 SSH 立即停止 ${ctx.host} 無線 Pull 模式並恢復正常閱讀（原生介面重啟約需 30–60 秒）`,
    };
  }
}
