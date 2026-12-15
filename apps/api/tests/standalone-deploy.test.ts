import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_EINK_KINDLE_DEVICE_ID,
  findTaiwanTownshipById,
  type StandaloneDeployResponse,
  type StandaloneDeviceStateResponse,
  type StandalonePreflightResponse,
  type StandaloneRestoreResponse,
} from '@weather/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createWeatherDatabase, type WeatherDatabase } from '../src/db/index.js';
import {
  REMOTE_KINDLE_STANDALONE_BIN,
  REMOTE_KINDLE_STANDALONE_CONFIG,
  REMOTE_KINDLE_STANDALONE_FONTS_DIR,
  REMOTE_STANDALONE_UDEV_RULE,
  STANDALONE_FONT_FILES,
  inspectArmv7ElfBinary,
  type EinkSshExecOptions,
  type EinkSshRunner,
} from '../src/services/eink/index.js';

const DAAN = findTaiwanTownshipById('tw-taipei-daan')!;

function makeFakeArmv7ElfBuffer(): Buffer {
  const buf = Buffer.alloc(64, 0);
  buf[0] = 0x7f;
  buf[1] = 0x45; // 'E'
  buf[2] = 0x4c; // 'L'
  buf[3] = 0x46; // 'F'
  buf[4] = 1; // ELFCLASS32
  buf[5] = 1; // ELFDATA2LSB
  buf.writeUInt16LE(40, 18); // EM_ARM
  return buf;
}

function createFakeStandaloneAssets(options: { armv7?: boolean; includeFonts?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'reink-standalone-test-'));
  const binaryPath = join(root, 'reink-standalone');
  const fontsDir = join(root, 'fonts');
  const udevDir = join(root, 'udev');
  mkdirSync(fontsDir, { recursive: true });
  mkdirSync(udevDir, { recursive: true });

  if (options.armv7 !== false) {
    writeFileSync(binaryPath, makeFakeArmv7ElfBuffer());
  } else {
    writeFileSync(binaryPath, Buffer.from('#!/bin/sh\necho not-an-elf\n'));
  }

  if (options.includeFonts !== false) {
    for (const fileName of STANDALONE_FONT_FILES) {
      writeFileSync(join(fontsDir, fileName), Buffer.from(`fake-font-${fileName}`));
    }
  }

  writeFileSync(join(udevDir, '99-reink-standalone.rules'), 'KERNEL=="loop0"\n');
  writeFileSync(join(udevDir, 'reink-standalone-boot.sh'), '#!/bin/sh\n');

  return { root, binaryPath, fontsDir, udevDir };
}

function buildHealthyKoboProbeOutput(overrides: Record<string, string> = {}): string {
  const kv: Record<string, string> = {
    REINK_PROBE_BEGIN: '1',
    UID_VAL: '0',
    ARCH: 'armv7l',
    FBINK_EXEC: '1',
    FBINK_VER: 'FBInk v1.25.0 (Image=Yes, OpenType=Yes)',
    ROOTFS_WRITABLE: '1',
    ROOTFS_FREE_MB: '120',
    ONBOARD_WRITABLE: '1',
    ONBOARD_FREE_MB: '12000',
    RTC_WAKE_OK: '1',
    PM_MEM_OK: '1',
    NTX_IO_DEV: '1',
    WIFI_MODULE: 'moal',
    WPA_CONF_OK: '1',
    TOUCH_DEV_OK: '1',
    UDEV_DIR_WRITABLE: '1',
    AUTOSTART_INSTALLED: '0',
    STANDALONE_INSTALLED: '0',
    STANDALONE_RUNNING: '0',
    STANDALONE_PID: '',
    PULL_RUNNING: '0',
    TRIAL_REPORT_B64: '',
    REINK_PROBE_END: '1',
    ...overrides,
  };
  return Object.entries(kv)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function buildHealthyKindleProbeOutput(overrides: Record<string, string> = {}): string {
  const kv: Record<string, string> = {
    REINK_PROBE_BEGIN: '1',
    UID_VAL: '0',
    ARCH: 'armv7l',
    FBINK_EXEC: '1',
    FBINK_VER: 'FBInk 1.25.0 for Kindle (Image=Yes)',
    ROOTFS_WRITABLE: '1',
    ROOTFS_FREE_MB: '869',
    ONBOARD_WRITABLE: '1',
    ONBOARD_FREE_MB: '25000',
    RTC_WAKE_OK: '1',
    PM_MEM_OK: '1',
    LIPC_OK: '1',
    INITCTL_OK: '1',
    KINDLE_USB_SENSE: '1',
    AUTOSTART_INSTALLED: '0',
    STANDALONE_INSTALLED: '0',
    STANDALONE_RUNNING: '0',
    STANDALONE_PID: '',
    PULL_RUNNING: '0',
    TRIAL_REPORT_B64: '',
    REINK_PROBE_END: '1',
    ...overrides,
  };
  return Object.entries(kv)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

interface RecordedCall {
  host: string;
  cmd: string;
  stdin?: Buffer;
}

describe('Standalone Deploy Service & REST API (ADR-012 / SESSION-020)', () => {
  const openDbs: WeatherDatabase[] = [];
  const tempDirs: string[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function setupTestApp(options: {
    sshHandler: (host: string, cmd: string, opts?: EinkSshExecOptions) => Promise<{ stdout: string; stderr: string }>;
    armv7?: boolean;
    includeFonts?: boolean;
    serverCwaApiKey?: string;
  }) {
    const assets = createFakeStandaloneAssets({
      armv7: options.armv7,
      includeFonts: options.includeFonts,
    });
    tempDirs.push(assets.root);

    const db = createWeatherDatabase({ path: ':memory:' });
    openDbs.push(db);
    db.defaultLocations.create({ location: DAAN, isPrimary: true });

    const kobo = db.einkDevices.create({
      id: 'kobo-clara',
      name: 'Kobo Clara 2E',
      driver: 'kobo',
      deviceProfileId: 'kobo-clara-2e',
      sshHost: 'kobo',
      sshWifiHost: 'kobo',
      orientation: 'landscape-right',
      hours: 24,
      frontlight: 0,
      warmth: 9,
    });

    const calls: RecordedCall[] = [];
    const sshRunner: EinkSshRunner = async (host, cmd, opts) => {
      calls.push({ host, cmd, stdin: opts?.stdin });
      return options.sshHandler(host, cmd, opts);
    };

    const app = createApp({
      db,
      eink: {
        sshRunner,
        allowedHosts: ['kobo', 'kindle-usb'],
        standalone: {
          assetPaths: {
            repoRoot: assets.root,
            binaryPath: assets.binaryPath,
            fontsDir: assets.fontsDir,
            udevDir: assets.udevDir,
          },
          serverCwaApiKey: () => options.serverCwaApiKey ?? '',
        },
      },
    });

    return { app, db, kobo, calls };
  }

  it('validates 32-bit ARMv7 ELF binary headers accurately', () => {
    const assets = createFakeStandaloneAssets({ armv7: true });
    tempDirs.push(assets.root);
    const okInfo = inspectArmv7ElfBinary(assets.binaryPath);
    expect(okInfo.exists).toBe(true);
    expect(okInfo.validArmv7Elf).toBe(true);

    const badAssets = createFakeStandaloneAssets({ armv7: false });
    tempDirs.push(badAssets.root);
    const badInfo = inspectArmv7ElfBinary(badAssets.binaryPath);
    expect(badInfo.exists).toBe(true);
    expect(badInfo.validArmv7Elf).toBe(false);
  });

  it('rejects Standalone endpoints for generic-pull devices that do not support Standalone', async () => {
    const { app, db } = setupTestApp({
      sshHandler: async () => ({ stdout: '', stderr: '' }),
    });
    const generic = db.einkDevices.create({
      id: 'generic-eink',
      name: 'Generic Pull Panel',
      driver: 'generic-pull',
      deviceProfileId: 'eink-6in-300',
    });

    const res = await app.request(`/api/eink/devices/${generic.id}/standalone/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('EINK_OPERATION_NOT_SUPPORTED');
  });

  it('passes full dual-side preflight on a healthy Kobo Clara 2E', async () => {
    const { app, kobo } = setupTestApp({
      sshHandler: async () => ({
        stdout: buildHealthyKoboProbeOutput(),
        stderr: '',
      }),
    });

    const res = await app.request(`/api/eink/devices/${kobo.id}/standalone/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'trial' }),
    });
    expect(res.status).toBe(200);
    const report = (await res.json()) as StandalonePreflightResponse;
    expect(report.ready).toBe(true);
    expect(report.summary.failCount).toBe(0);
    expect(report.deviceInfo.arch).toBe('armv7l');
    expect(report.deviceInfo.fbinkImageSupport).toBe(true);
    expect(report.hostInfo.resolvedLocationName).toBe('臺北市大安區');
  });

  it('fails preflight when Kobo has stripped FBInk (Image=No) or swallowed SSH command forwarding', async () => {
    const { app: app1, kobo: kobo1 } = setupTestApp({
      sshHandler: async () => ({
        stdout: buildHealthyKoboProbeOutput({
          FBINK_VER: 'FBInk v1.24.0 (Image=No, OpenType=No)',
        }),
        stderr: '',
      }),
    });

    const res1 = await app1.request(`/api/eink/devices/${kobo1.id}/standalone/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'trial' }),
    });
    expect(res1.status).toBe(200);
    const report1 = (await res1.json()) as StandalonePreflightResponse;
    expect(report1.ready).toBe(false);
    const fbinkCheck = report1.checks.find((c) => c.id === 'device-fbink');
    expect(fbinkCheck?.status).toBe('fail');
    expect(fbinkCheck?.detail).toContain('Image=No');

    // Swallowed $SSH_ORIGINAL_COMMAND
    const { app: app2, kobo: kobo2 } = setupTestApp({
      sshHandler: async () => ({
        stdout: 'Welcome to Kobo SSH setup\n',
        stderr: '',
      }),
    });
    const res2 = await app2.request(`/api/eink/devices/${kobo2.id}/standalone/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'trial' }),
    });
    expect(res2.status).toBe(200);
    const report2 = (await res2.json()) as StandalonePreflightResponse;
    expect(report2.ready).toBe(false);
    const sshCheck = report2.checks.find((c) => c.id === 'device-ssh');
    expect(sshCheck?.status).toBe('fail');
    expect(sshCheck?.detail).toContain('initial_ssh_setup.sh');
  });

  it('deploys in anti-brick trial mode: never installs udev, forces --trial with max-cycles & max-duration', async () => {
    const { app, kobo, calls } = setupTestApp({
      sshHandler: async (_host, cmd) => {
        if (cmd.includes('REINK_PROBE_BEGIN=1')) {
          return { stdout: buildHealthyKoboProbeOutput(), stderr: '' };
        }
        if (cmd.includes('--check-config')) {
          return {
            stdout: JSON.stringify({ ok: true, version: '0.1.0', fontsOk: true, fontFaces: 2 }),
            stderr: '',
          };
        }
        return { stdout: 'OK', stderr: '' };
      },
    });

    const res = await app.request(`/api/eink/devices/${kobo.id}/standalone/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'trial',
        installAutostart: true, // Even if client requests true, trial MUST force false!
        trialMaxCycles: 2,
        trialMaxDurationSeconds: 600,
        trialIntervalSeconds: 30,
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as StandaloneDeployResponse;
    expect(body.mode).toBe('trial');
    expect(body.autostartInstalled).toBe(false);
    expect(body.started).toBe(true);
    expect(body.trialGuard).toEqual({
      maxCycles: 2,
      maxDurationSeconds: 600,
      intervalSeconds: 30,
      autostartDisabledForSafety: true,
      autoRestoreGuaranteed: true,
    });

    // Ensure udev rule was explicitly removed and --install-autostart was NEVER called
    expect(calls.some((c) => c.cmd.includes(`rm -f ${REMOTE_STANDALONE_UDEV_RULE}`))).toBe(true);
    expect(calls.some((c) => c.cmd.includes('--install-autostart'))).toBe(false);

    // Ensure daemon launched with --trial, --max-cycles 2, --max-duration 600, --interval 30
    const launchCall = calls.find((c) => c.cmd.includes('STANDALONE_STARTED'));
    expect(launchCall?.cmd).toContain('--trial');
    expect(launchCall?.cmd).toContain('--max-cycles 2');
    expect(launchCall?.cmd).toContain('--max-duration 600');
    expect(launchCall?.cmd).toContain('--interval 30');
  });

  it('aborts production deploy before installing udev if remote --check-config smoke check fails', async () => {
    const { app, kobo, calls } = setupTestApp({
      sshHandler: async (_host, cmd) => {
        if (cmd.includes('REINK_PROBE_BEGIN=1')) {
          return { stdout: buildHealthyKoboProbeOutput(), stderr: '' };
        }
        if (cmd.includes('--check-config')) {
          throw new Error('Exec format error');
        }
        return { stdout: 'OK', stderr: '' };
      },
    });

    const res = await app.request(`/api/eink/devices/${kobo.id}/standalone/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'production', installAutostart: true }),
    });

    expect(res.status).toBe(502);
    expect(calls.some((c) => c.cmd.includes('--install-autostart'))).toBe(false);
    expect(calls.some((c) => c.cmd.includes('STANDALONE_STARTED'))).toBe(false);
  });

  it('deploys production mode with CWA key, installs udev autostart, reads status & restores cleanly', async () => {
    const fakeTrialReport = {
      status: 'passed',
      passed: true,
      startedAt: '2026-12-14T12:00:00Z',
      finishedAt: '2026-12-14T12:02:10Z',
      cyclesCompleted: 2,
      cyclesSucceeded: 2,
      cyclesTarget: 2,
      maxDurationSeconds: 600,
      rtcMemSleepCount: 1,
      wifiReconnectSeconds: [0, 8],
      peakRssKb: 19800,
      exitReason: 'max_cycles',
      lastError: null,
      restored: true,
      profileId: 'kobo-clara-2e',
    };
    const trialB64 = Buffer.from(JSON.stringify(fakeTrialReport)).toString('base64');
    let uploadedConfigJson = '';

    const { app, db, kobo, calls } = setupTestApp({
      serverCwaApiKey: 'CWA-SECRET-FOR-TEST-1234',
      sshHandler: async (_host, cmd, opts) => {
        if (cmd.includes('REINK_PROBE_BEGIN=1')) {
          return {
            stdout: buildHealthyKoboProbeOutput({ TRIAL_REPORT_B64: trialB64 }),
            stderr: '',
          };
        }
        if (cmd.includes('config.json.tmp') && opts?.stdin) {
          uploadedConfigJson = opts.stdin.toString('utf8');
          return { stdout: 'OK', stderr: '' };
        }
        if (cmd.includes('--check-config')) {
          return {
            stdout: JSON.stringify({ ok: true, version: '0.1.0', fontsOk: true, fontFaces: 2 }),
            stderr: '',
          };
        }
        if (cmd.includes('REINK_STATUS_BEGIN=1')) {
          const cfgB64 = Buffer.from(uploadedConfigJson).toString('base64');
          const logsB64 = Buffer.from('[2026-12-14] CYCLE=1 OK\n').toString('base64');
          return {
            stdout: [
              'REINK_STATUS_BEGIN=1',
              'INSTALLED=1',
              'RUNNING=1',
              'PID=4321',
              'AUTOSTART=1',
              'HAS_CONFIG=1',
              `CONFIG_B64=${cfgB64}`,
              `TRIAL_REPORT_B64=${trialB64}`,
              `LOGS_B64=${logsB64}`,
              'REINK_STATUS_END=1',
            ].join('\n'),
            stderr: '',
          };
        }
        if (cmd.includes('--restore')) {
          return {
            stdout: JSON.stringify({
              ok: true,
              udevRuleRemoved: true,
              cwaApiKeyWiped: true,
              nickelRestored: true,
            }),
            stderr: '',
          };
        }
        return { stdout: 'OK', stderr: '' };
      },
    });

    // 1. Deploy production with CWA key
    const deployRes = await app.request(`/api/eink/devices/${kobo.id}/standalone/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'production',
        includeCwaApiKey: true,
        installAutostart: true,
        refreshIntervalSeconds: 1800,
      }),
    });
    expect(deployRes.status).toBe(200);
    const deployed = (await deployRes.json()) as StandaloneDeployResponse;
    expect(deployed.mode).toBe('production');
    expect(deployed.cwaEnabled).toBe(true);
    expect(deployed.autostartInstalled).toBe(true);
    expect(calls.some((c) => c.cmd.includes('--install-autostart'))).toBe(true);

    // Verify config.json has pre-resolved CWA dataset and key
    const parsedCfg = JSON.parse(uploadedConfigJson) as {
      location: { cwaDataset3Day: string };
      providers: { cwa: { enabled: boolean; apiKey: string } };
    };
    expect(parsedCfg.location.cwaDataset3Day).toBe('F-D0047-061');
    expect(parsedCfg.providers.cwa.enabled).toBe(true);
    expect(parsedCfg.providers.cwa.apiKey).toBe('CWA-SECRET-FOR-TEST-1234');
    expect(db.einkDevices.getById(kobo.id)?.operationMode).toBe('standalone');

    // 2. Query remote status (never exposes raw API key!)
    const statusRes = await app.request(`/api/eink/devices/${kobo.id}/standalone/status`);
    expect(statusRes.status).toBe(200);
    const statusText = await statusRes.text();
    expect(statusText).not.toContain('CWA-SECRET-FOR-TEST-1234');
    const status = JSON.parse(statusText) as StandaloneDeviceStateResponse;
    expect(status.installed).toBe(true);
    expect(status.running).toBe(true);
    expect(status.pid).toBe(4321);
    expect(status.autostartInstalled).toBe(true);
    expect(status.hasCwaApiKey).toBe(true);
    expect(status.trialReport?.passed).toBe(true);

    // 3. Safe restore
    const restoreRes = await app.request(`/api/eink/devices/${kobo.id}/standalone/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wipeConfig: false, reason: 'dashboard_restore' }),
    });
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as StandaloneRestoreResponse;
    expect(restored.autostartRemoved).toBe(true);
    expect(restored.apiKeyWiped).toBe(true);
    expect(restored.hotRestored).toBe(true);
    expect(db.einkDevices.getById(kobo.id)?.operationMode).toBe('push');
  });

  it('defaults Kobo production deploy to safe-persistent mode (installAutostart: false)', async () => {
    const { app, kobo, calls } = setupTestApp({
      sshHandler: async (_host, cmd) => {
        if (cmd.includes('REINK_PROBE_BEGIN=1')) {
          return { stdout: buildHealthyKoboProbeOutput(), stderr: '' };
        }
        if (cmd.includes('--check-config')) {
          return {
            stdout: JSON.stringify({ ok: true, version: '0.1.0', fontsOk: true, fontFaces: 2 }),
            stderr: '',
          };
        }
        return { stdout: 'OK', stderr: '' };
      },
    });

    const res = await app.request(`/api/eink/devices/${kobo.id}/standalone/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const deployed = (await res.json()) as StandaloneDeployResponse;
    expect(deployed.mode).toBe('production');
    expect(deployed.autostartInstalled).toBe(false);
    expect(calls.some((c) => c.cmd.includes('--install-autostart'))).toBe(false);
    expect(calls.some((c) => c.cmd.includes('--uninstall-autostart'))).toBe(true);
  });

  it('passes Kindle dual-side preflight without calling fbink -e or Kobo-only checks', async () => {
    const { app, calls } = setupTestApp({
      sshHandler: async () => ({
        stdout: buildHealthyKindleProbeOutput(),
        stderr: '',
      }),
    });

    const res = await app.request(
      `/api/eink/devices/${DEFAULT_EINK_KINDLE_DEVICE_ID}/standalone/preflight`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: 'kindle-usb', mode: 'production' }),
      },
    );
    expect(res.status).toBe(200);
    const report = (await res.json()) as StandalonePreflightResponse;
    expect(report.ready).toBe(true);
    expect(report.driver).toBe('kindle');
    expect(report.summary.failCount).toBe(0);
    expect(report.deviceInfo.fbinkImageSupport).toBe(true);

    // Must never run fbink -e (segfault on PW5) or check Kobo-only subsystems
    const probeCmd = calls[0]?.cmd ?? '';
    expect(probeCmd).toContain('--help');
    expect(probeCmd).not.toContain('fbink -e');
    expect(probeCmd).toContain('/var/local');
    expect(probeCmd).toContain('/mnt/us');
    expect(probeCmd).toContain('lipc-get-prop');
    expect(probeCmd).not.toContain('/dev/ntx_io');
    expect(probeCmd).not.toContain('/etc/udev/rules.d');

    const checkIds = report.checks.map((c) => c.id);
    expect(checkIds).toContain('device-kindle-tools');
    expect(checkIds).toContain('device-conflicts');
    expect(checkIds).not.toContain('host-udev-templates');
    expect(checkIds).not.toContain('device-wifi');
    expect(checkIds).not.toContain('device-touch');
    expect(checkIds).not.toContain('device-udev');
  });

  it('deploys Kindle Standalone to /var/local + /mnt/us, enforces no autostart, reads status & restores cleanly', async () => {
    let uploadedConfigJson = '';

    const { app, db, calls } = setupTestApp({
      serverCwaApiKey: 'CWA-KINDLE-SECRET-9999',
      sshHandler: async (_host, cmd, opts) => {
        if (cmd.includes('REINK_PROBE_BEGIN=1')) {
          return { stdout: buildHealthyKindleProbeOutput(), stderr: '' };
        }
        if (cmd.includes(`${REMOTE_KINDLE_STANDALONE_CONFIG}.tmp`) && opts?.stdin) {
          uploadedConfigJson = opts.stdin.toString('utf8');
          return { stdout: 'OK', stderr: '' };
        }
        if (cmd.includes('--check-config')) {
          return {
            stdout: JSON.stringify({
              ok: true,
              platform: 'kindle',
              supportsAutostart: false,
              version: '0.1.0',
              fontsOk: true,
              fontFaces: 2,
            }),
            stderr: '',
          };
        }
        if (cmd.includes('REINK_STATUS_BEGIN=1')) {
          const cfgB64 = Buffer.from(uploadedConfigJson).toString('base64');
          const logsB64 = Buffer.from('[2026-12-15] KINDLE CYCLE=1 OK\n').toString('base64');
          return {
            stdout: [
              'REINK_STATUS_BEGIN=1',
              'INSTALLED=1',
              'RUNNING=1',
              'PID=8765',
              'AUTOSTART=0',
              'HAS_CONFIG=1',
              `CONFIG_B64=${cfgB64}`,
              'TRIAL_REPORT_B64=',
              `LOGS_B64=${logsB64}`,
              'REINK_STATUS_END=1',
            ].join('\n'),
            stderr: '',
          };
        }
        if (cmd.includes('--restore')) {
          return {
            stdout: JSON.stringify({
              ok: true,
              platform: 'kindle',
              autostartRemoved: false,
              udevRuleRemoved: false,
              cwaApiKeyWiped: true,
              uiRestored: true,
              nickelRestored: true,
            }),
            stderr: '',
          };
        }
        return { stdout: 'OK', stderr: '' };
      },
    });

    // 1. Deploy Kindle even when client attempts installAutostart: true & showBootGuardOnStart: true
    const deployRes = await app.request(
      `/api/eink/devices/${DEFAULT_EINK_KINDLE_DEVICE_ID}/standalone/deploy`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          host: 'kindle-usb',
          mode: 'production',
          includeCwaApiKey: true,
          installAutostart: true, // MUST be hard-forced to false on Kindle!
          showBootGuardOnStart: true, // MUST be suppressed on Kindle!
          refreshIntervalSeconds: 1800,
        }),
      },
    );
    expect(deployRes.status).toBe(200);
    const deployed = (await deployRes.json()) as StandaloneDeployResponse;
    expect(deployed.driver).toBe('kindle');
    expect(deployed.mode).toBe('production');
    expect(deployed.autostartInstalled).toBe(false);
    expect(deployed.cwaEnabled).toBe(true);
    expect(deployed.started).toBe(true);

    // Ensure binary & config uploaded to /var/local/reink-weather, never touched rootfs udev
    expect(calls.some((c) => c.cmd.includes(REMOTE_KINDLE_STANDALONE_BIN))).toBe(true);
    expect(calls.some((c) => c.cmd.includes(REMOTE_KINDLE_STANDALONE_FONTS_DIR))).toBe(true);
    expect(calls.some((c) => c.cmd.includes('--install-autostart'))).toBe(false);
    expect(calls.some((c) => c.cmd.includes('--uninstall-autostart'))).toBe(false);
    const launchCall = calls.find((c) => c.cmd.includes('STANDALONE_STARTED'));
    expect(launchCall?.cmd).not.toContain('--cold-boot');

    // Verify generated config.json matches Kindle schema with sync hook
    const parsedCfg = JSON.parse(uploadedConfigJson) as {
      device: { platform: string; fontPaths: string[]; ntxIoBin?: string };
      bootGuard: { restoreFlagPath: string };
      sync: { reloadOnConfigChange: boolean };
    };
    expect(parsedCfg.device.platform).toBe('kindle');
    expect(parsedCfg.device.ntxIoBin).toBeUndefined();
    expect(parsedCfg.device.fontPaths[0]).toContain('/var/local/reink-weather/fonts/');
    expect(parsedCfg.bootGuard.restoreFlagPath).toBe('/mnt/us/reink-weather/reink-restore');
    expect(parsedCfg.sync.reloadOnConfigChange).toBe(true);
    expect(db.einkDevices.getById(DEFAULT_EINK_KINDLE_DEVICE_ID)?.operationMode).toBe('standalone');

    // 2. Status never leaks API key and returns Kindle binary path
    const statusRes = await app.request(
      `/api/eink/devices/${DEFAULT_EINK_KINDLE_DEVICE_ID}/standalone/status?host=kindle-usb`,
    );
    expect(statusRes.status).toBe(200);
    const statusText = await statusRes.text();
    expect(statusText).not.toContain('CWA-KINDLE-SECRET-9999');
    const status = JSON.parse(statusText) as StandaloneDeviceStateResponse;
    expect(status.driver).toBe('kindle');
    expect(status.binaryPath).toBe(REMOTE_KINDLE_STANDALONE_BIN);
    expect(status.autostartInstalled).toBe(false);
    expect(status.hasCwaApiKey).toBe(true);
    expect(status.running).toBe(true);
    expect(status.pid).toBe(8765);

    // 3. Safe restore
    const restoreRes = await app.request(
      `/api/eink/devices/${DEFAULT_EINK_KINDLE_DEVICE_ID}/standalone/restore`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: 'kindle-usb', wipeConfig: false }),
      },
    );
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as StandaloneRestoreResponse;
    expect(restored.driver).toBe('kindle');
    expect(restored.autostartRemoved).toBe(false);
    expect(restored.apiKeyWiped).toBe(true);
    expect(restored.hotRestored).toBe(true);
    expect(restored.message).toContain('lab126_gui');
    expect(db.einkDevices.getById(DEFAULT_EINK_KINDLE_DEVICE_ID)?.operationMode).toBe('push');
  });
});
