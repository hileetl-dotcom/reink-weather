import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { WeatherProvider } from '@weather/core';
import {
  DEFAULT_EINK_KINDLE_DEVICE_ID,
  findTaiwanCountyById,
  type EinkDeviceKioskResponse,
  type EinkDeviceLightResponse,
  type EinkDevicePullStartResponse,
  type EinkDevicePullStopResponse,
  type EinkDevicePushResponse,
  type EinkDeviceResponse,
  type EinkDeviceRestoreResponse,
  type EinkDeviceStatus,
  type EinkDevicesListResponse,
  type NormalizedForecastSlot,
} from '@weather/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  DATABASE_MIGRATIONS,
  createWeatherDatabase,
  runMigrations,
  type WeatherDatabase,
} from '../src/db/index.js';
import {
  buildKoboPullConfigScript,
  buildKoboPullLoopScript,
  discoverSshConfigHosts,
  isExplicitHostAllowlistConfigured,
  parseAllowedEinkHosts,
  parseKoboStatusOutput,
  parseSshConfigHosts,
  type EinkSshExecOptions,
  type EinkSshRunner,
} from '../src/services/eink/index.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TAIPEI = findTaiwanCountyById('tw-taipei')!;

function createStaticProvider(slots: NormalizedForecastSlot[]): WeatherProvider {
  return {
    id: 'cwa',
    name: 'Mock CWA',
    defaultFetchIntervalMinutes: 30,
    supportsLocation: () => true,
    fetchForecast: async () => slots,
  };
}

function createSampleSlots(): NormalizedForecastSlot[] {
  return [
    {
      provider: 'cwa',
      locationId: TAIPEI.id,
      startTime: '2026-12-14T12:00:00+08:00',
      endTime: '2026-12-14T18:00:00+08:00',
      temperature: { minC: 18, maxC: 23 },
      precipitation: { probability: 50 },
      weatherCode: 'rain',
      weatherText: '多雲短暫陣雨',
      fetchedAt: '2026-12-14T12:00:00+08:00',
    },
  ];
}

interface RecordedSshCall {
  host: string;
  command: string;
  stdin?: Buffer;
}

function createMockMultiDeviceSshRunner(options?: {
  koboFbinkOk?: boolean;
  koboNtxIoOk?: boolean;
  koboWifiModule?: string;
  koboNickelRunning?: boolean;
}) {
  const calls: RecordedSshCall[] = [];
  let nickelRunning = options?.koboNickelRunning ?? true;
  let koboFrontlight = 12;
  let koboWarmth = 9;

  const runner: EinkSshRunner = async (host, command, execOpts?: EinkSshExecOptions) => {
    calls.push({ host, command, stdin: execOpts?.stdin });

    if (command.includes('KOBO_VERSION=')) {
      return {
        stdout: [
          'KOBO_VERSION=N506TEST00000,4.1.15,4.38.23852,4.1.15,4.1.15,00000000-0000-0000-0000-000000000386',
          'KOBO_PRODUCT=goldfinch',
          'BATT_LEVEL=87',
          'BATT_STATUS=Discharging',
          'USB_ONLINE=0',
          'AC_ONLINE=0',
          `FL_BRIGHTNESS=${koboFrontlight}`,
          `FL_WARMTH=${koboWarmth}`,
          `NICKEL_RUNNING=${nickelRunning ? 1 : 0}`,
          `SICKEL_RUNNING=${nickelRunning ? 1 : 0}`,
          `FBINK_OK=${options?.koboFbinkOk === false ? 0 : 1}`,
          `NTX_IO_OK=${options?.koboNtxIoOk === false ? 0 : 1}`,
          `WIFI_MODULE=${options?.koboWifiModule ?? 'moal'}`,
        ].join('\n'),
        stderr: '',
      };
    }

    if (command.includes('FBINK_OK=') && !command.includes('KOBO_VERSION=')) {
      return {
        stdout: [
          `FBINK_OK=${options?.koboFbinkOk === false ? 0 : 1}`,
          `NTX_IO_OK=${options?.koboNtxIoOk === false ? 0 : 1}`,
          `WIFI_MODULE=${options?.koboWifiModule ?? 'moal'}`,
        ].join('\n'),
        stderr: '',
      };
    }

    if (command.includes('killall -TERM sickel')) {
      nickelRunning = false;
    }
    if (command.includes('/usr/local/Kobo/nickel')) {
      nickelRunning = true;
    }
    const flMatch = command.match(/echo (\d+) > \/sys\/class\/backlight\/mxc_msp430\.0\/brightness/);
    if (flMatch) {
      koboFrontlight = Number(flMatch[1]);
    }
    const warmthMatch = command.match(/echo (\d+) > \/sys\/class\/leds\/aw99703-bl_FL1\/color/);
    if (warmthMatch) {
      koboWarmth = Number(warmthMatch[1]);
    }

    return { stdout: 'OK\n', stderr: '' };
  };

  return { runner, calls };
}

describe('Migration 004_eink_devices and Kobo pull script generation', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('painlessly migrates existing v3 kindle_settings row into eink_devices as kindle-default', () => {
    const rawDb = new DatabaseSync(':memory:');
    try {
      rawDb.exec(`
        CREATE TABLE schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);

      // Apply migrations 1..3 manually to simulate an existing production database
      for (const m of DATABASE_MIGRATIONS.filter((item) => item.version <= 3)) {
        rawDb.exec(m.sql);
        rawDb
          .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
          .run(m.version, m.name, '2026-12-13T10:00:00+08:00');
      }

      rawDb
        .prepare(
          `INSERT INTO kindle_settings (
             id, host, orientation, frontlight, hours,
             auto_push_enabled, auto_push_interval_minutes, prevent_sleep_on_push,
             pull_state, pull_server_urls_json, pull_interval_seconds,
             pull_battery_level, pull_consecutive_successes, updated_at
           ) VALUES (1, 'kindle', 'portrait', 10, 48, 1, 20, 1, 'active', '["http://192.168.50.10:3000"]', 900, 88, 12, '2026-12-14T10:00:00+08:00')`,
        )
        .run();

      const applied = runMigrations(rawDb, () => new Date('2026-12-14T19:00:00+08:00'));
      expect(applied).toEqual([4, 5, 6]);

      const migrated = rawDb
        .prepare('SELECT * FROM eink_devices WHERE id = ?')
        .get(DEFAULT_EINK_KINDLE_DEVICE_ID) as Record<string, unknown>;
      expect(migrated).toBeDefined();
      expect(migrated.driver).toBe('kindle');
      expect(migrated.device_profile_id).toBe('kindle-pw5');
      expect(migrated.ssh_host).toBe('kindle');
      expect(migrated.ssh_wifi_host).toBe('kindle');
      expect(migrated.ssh_usb_host).toBeNull();
      expect(migrated.orientation).toBe('portrait');
      expect(migrated.frontlight).toBe(10);
      expect(migrated.hours).toBe(48);
      expect(migrated.operation_mode).toBe('pull');
      expect(migrated.pull_state).toBe('active');
      expect(migrated.pull_interval_seconds).toBe(900);
      expect(migrated.pull_battery_level).toBe(88);
      expect(migrated.pull_consecutive_successes).toBe(12);
    } finally {
      rawDb.close();
    }
  });

  it('merges EINK_ALLOWED_HOSTS with KINDLE_ALLOWED_HOSTS safely and detects explicit allowlist mode', () => {
    expect(isExplicitHostAllowlistConfigured(undefined, undefined)).toBe(false);
    expect(isExplicitHostAllowlistConfigured('*', undefined)).toBe(false);
    expect(isExplicitHostAllowlistConfigured('kobo', undefined)).toBe(true);
    expect(isExplicitHostAllowlistConfigured(undefined, 'kindle-usb')).toBe(true);

    expect(parseAllowedEinkHosts(undefined, undefined)).toEqual([
      'kindle-usb',
      'kindle',
      'kobo',
      'kobo-clara2e',
      'kobo-clara-2e',
    ]);
    expect(parseAllowedEinkHosts('kobo, ;evil', 'kindle-usb, kobo')).toEqual([
      'kobo',
      'kindle-usb',
    ]);
  });

  it('parses ~/.ssh/config Host aliases safely while ignoring wildcards, comments, and unsafe tokens', () => {
    const sample = `
      # My e-ink readers
      Host kindle-usb kindle-wifi # inline comment
        HostName 192.168.15.244
        User root

      Host "kobo-desk" 192.168.50.88
        User root

      Host *.internal !excluded-host ?wild -bad-flag user@host
        User root

      Host kindle-usb
        Port 22
    `;
    expect(parseSshConfigHosts(sample)).toEqual([
      'kindle-usb',
      'kindle-wifi',
      'kobo-desk',
      '192.168.50.88',
    ]);

    const dir = mkdtempSync(join(tmpdir(), 'weather-ssh-cfg-'));
    tempDirs.push(dir);
    const cfgPath = join(dir, 'config');
    writeFileSync(cfgPath, sample, 'utf8');
    expect(discoverSshConfigHosts(cfgPath)).toEqual([
      'kindle-usb',
      'kindle-wifi',
      'kobo-desk',
      '192.168.50.88',
    ]);
    expect(discoverSshConfigHosts(join(dir, 'nonexistent'))).toEqual([]);
  });

  it('generates valid POSIX /bin/sh Kobo pull config & loop scripts (wget, ntx-io, sickel-first, hot restore)', () => {
    const config = buildKoboPullConfigScript({
      deviceId: 'kobo-clara',
      serverUrls: ['http://192.168.50.10:3000/'],
      defaultIntervalSeconds: 30,
      frontlight: 15,
      warmth: 8,
      maxCycles: 3,
      maxFailures: 5,
      stopOnUsbReplug: true,
      fbinkBin: '/usr/bin/fbink',
    });

    expect(config).toContain("DEVICE_ID='kobo-clara'");
    expect(config).toContain("SERVER_URLS='http://192.168.50.10:3000'");
    expect(config).toContain('FRONTLIGHT=15');
    expect(config).toContain("WARMTH='8'");
    expect(config).toContain("NTX_IO_BIN='/usr/local/reink-weather/bin/ntx-io'");

    const loop = buildKoboPullLoopScript('/mnt/onboard/.adds/reink-weather');
    expect(loop).not.toContain('curl ');
    expect(loop).toContain('wget -S -T 25');
    expect(loop).toContain('x-eink-pull-action');
    expect(loop).toContain('x-next-refresh-seconds');
    expect(loop).toContain('killall -TERM sickel');
    expect(loop).toContain('/usr/local/Kobo/hindenburg');
    expect(loop).toContain('/usr/local/Kobo/nickel -platform kobo -skipFontLoad');
    expect(loop).toContain('rmmod moal');
    expect(loop).toContain('sdio_wifi_pwr.ko');
    expect(loop).toContain('"$NTX_IO_BIN" 208 0');
    expect(loop).toContain('"$NTX_IO_BIN" 208 1');
    expect(loop).toContain('/sys/class/rtc/rtc0/wakealarm');
    expect(loop).toContain('echo mem > /sys/power/state');

    const dir = mkdtempSync(join(tmpdir(), 'weather-kobo-sh-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.sh');
    const loopPath = join(dir, 'pull-loop.sh');
    writeFileSync(configPath, config, 'utf8');
    writeFileSync(loopPath, loop, 'utf8');

    // POSIX sh syntax check
    execFileSync('/bin/sh', ['-n', configPath]);
    execFileSync('/bin/sh', ['-n', loopPath]);
  });

  it('parses Kobo Clara 2E hardware status output accurately', () => {
    const status = parseKoboStatusOutput(
      'kobo-clara',
      'kobo',
      [
        'KOBO_VERSION=N506TEST,4.1.15,4.38.23852,4.1.15,4.1.15,00000000-0000-0000-0000-000000000386',
        'KOBO_PRODUCT=goldfinch',
        'BATT_LEVEL=86',
        'BATT_STATUS=Discharging',
        'USB_ONLINE=0',
        'AC_ONLINE=0',
        'FL_BRIGHTNESS=25',
        'FL_WARMTH=9',
        'NICKEL_RUNNING=0',
        'SICKEL_RUNNING=0',
        'FBINK_OK=1',
        'NTX_IO_OK=1',
        'WIFI_MODULE=moal',
      ].join('\n'),
      '2026-12-14T19:00:00+08:00',
    );

    expect(status).toMatchObject({
      deviceId: 'kobo-clara',
      driver: 'kobo',
      firmwareVersion: 'Kobo 4.38.23852',
      model: 'goldfinch',
      batteryLevel: 86,
      isCharging: false,
      usbOnline: false,
      frontlight: 25,
      frontlightMax: 100,
      warmth: 9,
      warmthMax: 10,
      nativeUiRunning: false,
      fbinkAvailable: true,
      ntxIoAvailable: true,
      wifiModule: 'moal',
      mode: 'kiosk',
    });
  });
});

describe('Multi-device REST API (/api/eink/devices/*) and per-device /api/render/eink.png', () => {
  const openDbs: WeatherDatabase[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  function setupMultiDeviceApp(sshOptions?: Parameters<typeof createMockMultiDeviceSshRunner>[0]) {
    let currentTime = new Date('2026-12-14T14:00:00+08:00');
    const now = () => currentTime;
    const setNow = (next: Date) => {
      currentTime = next;
    };

    const db = createWeatherDatabase({ path: ':memory:', now });
    openDbs.push(db);
    db.defaultLocations.create({ location: TAIPEI, isPrimary: true });

    const { runner, calls } = createMockMultiDeviceSshRunner(sshOptions);
    const app = createApp({
      db,
      providers: [createStaticProvider(createSampleSlots())],
      now,
      eink: {
        sshRunner: runner,
        allowedHosts: ['kindle-usb', 'kindle', 'kobo'],
        renderPngOptions: { fontFiles: [], loadSystemFonts: false },
        discoverServerUrls: () => ['http://192.168.50.10:3000'],
      },
    });

    return { app, db, calls, setNow };
  }

  it('supports Kobo Clara 2E full lifecycle: CRUD, status, kiosk, light+warmth, push, hot restore, and isolated Pull state', async () => {
    const { app, calls, setNow } = setupMultiDeviceApp();

    // 1. Initial list auto-creates default Kindle device
    const list1 = (await (await app.request('/api/eink/devices')).json()) as EinkDevicesListResponse;
    expect(list1.items).toHaveLength(1);
    expect(list1.items[0]!.id).toBe(DEFAULT_EINK_KINDLE_DEVICE_ID);
    expect(list1.allowedHosts).toEqual(['kindle-usb', 'kindle', 'kobo']);

    // 2. Create Kobo Clara 2E
    const createRes = await app.request('/api/eink/devices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'kobo-clara',
        name: 'Kobo Clara 2E',
        driver: 'kobo',
        sshHost: 'kobo',
        frontlight: 15,
        warmth: 8,
      }),
    });
    expect(createRes.status).toBe(201);
    const kobo = (await createRes.json()) as EinkDeviceResponse;
    expect(kobo.deviceProfileId).toBe('kobo-clara-2e');
    expect(kobo.effectiveDimensions).toMatchObject({ portraitWidth: 1072, portraitHeight: 1448 });
    expect(kobo.capabilities).toMatchObject({
      canHotRestore: true,
      frontlightMax: 100,
      canWarmth: true,
      warmthMax: 10,
    });

    // 3. Status (both GET and POST alias)
    const statusRes = await app.request('/api/eink/devices/kobo-clara/status');
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as EinkDeviceStatus;
    expect(status.mode).toBe('normal');
    expect(status.firmwareVersion).toBe('Kobo 4.38.23852');
    expect(status.fbinkAvailable).toBe(true);
    expect(status.ntxIoAvailable).toBe(true);

    const statusPostRes = await app.request('/api/eink/devices/kobo-clara/status', {
      method: 'POST',
    });
    expect(statusPostRes.status).toBe(200);

    // 4. Enter Kiosk (sickel-first + frontlight + warmth)
    const kioskRes = await app.request('/api/eink/devices/kobo-clara/kiosk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ light: 20, warmth: 6, pushAfter: true }),
    });
    expect(kioskRes.status).toBe(200);
    const kioskBody = (await kioskRes.json()) as EinkDeviceKioskResponse;
    expect(kioskBody.mode).toBe('kiosk');
    expect(kioskBody.frontlight).toBe(20);
    expect(kioskBody.warmth).toBe(6);
    expect(kioskBody.pushResult?.dimensions).toBe('1072x1448');

    const kioskCmd = calls.find((c) => c.command.includes('killall -TERM sickel'));
    expect(kioskCmd).toBeDefined();
    expect(kioskCmd!.command).toContain('echo 20 > /sys/class/backlight/mxc_msp430.0/brightness');
    expect(kioskCmd!.command).toContain('echo 6 > /sys/class/leds/aw99703-bl_FL1/color');

    const pushCall = calls.find((c) => c.command.includes('/usr/bin/fbink -q -c -f -g'));
    expect(pushCall?.stdin?.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);

    // 5. Independent frontlight + warmth adjustment
    const lightRes = await app.request('/api/eink/devices/kobo-clara/light', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ light: 45, warmth: 4 }),
    });
    expect(lightRes.status).toBe(200);
    const lightBody = (await lightRes.json()) as EinkDeviceLightResponse;
    expect(lightBody.frontlight).toBe(45);
    expect(lightBody.warmth).toBe(4);

    // 6. Hot Restore (~6s without reboot)
    const restoreRes = await app.request('/api/eink/devices/kobo-clara/restore', {
      method: 'POST',
    });
    expect(restoreRes.status).toBe(200);
    const restoreBody = (await restoreRes.json()) as EinkDeviceRestoreResponse;
    expect(restoreBody.hotRestored).toBe(true);
    expect(calls.at(-1)?.command).toContain('/usr/local/Kobo/hindenburg');
    expect(calls.at(-1)?.command).toContain('/usr/local/Kobo/nickel -platform kobo -skipFontLoad');

    // 7. Start Kobo Wireless Pull & verify per-device render + isolated heartbeat
    const pullStartRes = await app.request('/api/eink/devices/kobo-clara/pull/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverUrls: ['http://192.168.50.10:3000'],
        intervalSeconds: 30,
        maxCycles: 3,
      }),
    });
    expect(pullStartRes.status).toBe(200);
    const pullStartBody = (await pullStartRes.json()) as EinkDevicePullStartResponse;
    expect(pullStartBody.remoteDir).toBe('/mnt/onboard/.adds/reink-weather');
    expect(pullStartBody.pullState).toBe('active');

    setNow(new Date('2026-12-14T14:00:10+08:00'));
    const pullRenderRes = await app.request(
      '/api/render/eink.png?deviceId=kobo-clara&mode=pull&battery=85&charging=0&usb=0&cycle=1&wifiSec=7',
    );
    expect(pullRenderRes.status).toBe(200);
    expect(pullRenderRes.headers.get('x-eink-device-id')).toBe('kobo-clara');
    expect(pullRenderRes.headers.get('x-eink-device')).toBe('kobo-clara-2e');
    expect(pullRenderRes.headers.get('x-eink-dimensions')).toBe('1072x1448');
    expect(pullRenderRes.headers.get('x-eink-pull-action')).toBe('continue');
    expect(pullRenderRes.headers.get('x-next-refresh-seconds')).toBe('30');

    // Verify Kobo heartbeat updated while Kindle default remained idle & untouched!
    const listAfterPull = (await (
      await app.request('/api/eink/devices')
    ).json()) as EinkDevicesListResponse;
    const koboUpdated = listAfterPull.items.find((d) => d.id === 'kobo-clara')!;
    const kindleUntouched = listAfterPull.items.find((d) => d.id === DEFAULT_EINK_KINDLE_DEVICE_ID)!;
    expect(koboUpdated.pullHeartbeat.batteryLevel).toBe(85);
    expect(koboUpdated.pullHeartbeat.wifiReconnectSeconds).toBe(7);
    expect(kindleUntouched.pullState).toBe('idle');
    expect(kindleUntouched.pullHeartbeat.consecutiveSuccesses).toBe(0);

    // 8. Schedule wireless stop -> next pull returns stop -> GET fallback report works
    const stopRes = await app.request('/api/eink/devices/kobo-clara/pull/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ immediateSsh: false }),
    });
    expect(stopRes.status).toBe(200);
    expect(((await stopRes.json()) as EinkDevicePullStopResponse).pullState).toBe('stopping');

    setNow(new Date('2026-12-14T14:00:40+08:00'));
    const pullStopRender = await app.request(
      '/api/render/eink.png?deviceId=kobo-clara&mode=pull&battery=84&cycle=2',
    );
    expect(pullStopRender.headers.get('x-eink-pull-action')).toBe('stop');

    const getReportRes = await app.request(
      '/api/eink/devices/kobo-clara/pull/report?event=stopped&reason=server_stop&battery=84&cycle=2',
    );
    expect(getReportRes.status).toBe(200);

    // 9. Explicit Push also works standalone
    const pushRes = await app.request('/api/eink/devices/kobo-clara/push', { method: 'POST' });
    expect(pushRes.status).toBe(200);
    expect(((await pushRes.json()) as EinkDevicePushResponse).driver).toBe('kobo');
  });

  it('rejects Kobo pull start when FBInk or ntx-io (on moal) is missing on device', async () => {
    const { app } = setupMultiDeviceApp({ koboNtxIoOk: false, koboWifiModule: 'moal' });

    await app.request('/api/eink/devices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'kobo-no-ntx', name: 'Kobo Missing Tool', driver: 'kobo', sshHost: 'kobo' }),
    });

    const res = await app.request('/api/eink/devices/kobo-no-ntx/pull/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrls: ['http://192.168.50.10:3000'] }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('EINK_INVALID_CONFIG');
    expect(body.error.message).toContain('ntx-io');
  });

  it('supports GenericPullDriver without SSH, blocks SSH ops with 400, and tracks custom-resolution passive pull heartbeats', async () => {
    const { app, calls } = setupMultiDeviceApp();

    const createRes = await app.request('/api/eink/devices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'esp32-desk',
        name: 'ESP32 桌面電子紙',
        driver: 'generic-pull',
        deviceProfileId: 'custom',
        customWidth: 800,
        customHeight: 1200,
        orientation: 'portrait',
        pullIntervalSeconds: 600,
      }),
    });
    expect(createRes.status).toBe(201);
    const generic = (await createRes.json()) as EinkDeviceResponse;
    expect(generic.capabilities.canSshControl).toBe(false);
    expect(generic.pullUrlPath).toBe('/api/render/eink.png?deviceId=esp32-desk&mode=pull');

    // All SSH control endpoints return 400 EINK_OPERATION_NOT_SUPPORTED without spawning SSH
    for (const [method, path, body] of [
      ['GET', '/api/eink/devices/esp32-desk/status', undefined],
      ['POST', '/api/eink/devices/esp32-desk/push', undefined],
      ['POST', '/api/eink/devices/esp32-desk/kiosk', undefined],
      ['POST', '/api/eink/devices/esp32-desk/restore', undefined],
      ['PATCH', '/api/eink/devices/esp32-desk/light', JSON.stringify({ light: 10 })],
      ['POST', '/api/eink/devices/esp32-desk/pull/start', undefined],
    ] as const) {
      const res = await app.request(path, {
        method,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body } : {}),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'EINK_OPERATION_NOT_SUPPORTED',
      );
    }
    expect(calls).toHaveLength(0);

    // Passive Pull URL renders custom 800x1200 portrait PNG and records heartbeat
    const renderRes = await app.request(
      '/api/render/eink.png?deviceId=esp32-desk&mode=pull&battery=76&charging=0',
    );
    expect(renderRes.status).toBe(200);
    expect(renderRes.headers.get('x-eink-device-id')).toBe('esp32-desk');
    expect(renderRes.headers.get('x-eink-dimensions')).toBe('800x1200');
    expect(renderRes.headers.get('x-next-refresh-seconds')).toBe('600');

    const fetched = (await (
      await app.request('/api/eink/devices/esp32-desk')
    ).json()) as EinkDeviceResponse;
    expect(fetched.pullState).toBe('active');
    expect(fetched.pullHeartbeat.batteryLevel).toBe(76);
    expect(fetched.pullHeartbeat.consecutiveSuccesses).toBe(1);

    // Delete device -> subsequent render returns 404
    const delRes = await app.request('/api/eink/devices/esp32-desk', { method: 'DELETE' });
    expect(delRes.status).toBe(204);
    const missingRender = await app.request('/api/render/eink.png?deviceId=esp32-desk');
    expect(missingRender.status).toBe(404);
  });

  it('allows custom SSH aliases/IPs, per-device Wi-Fi + USB SSH endpoints, and ~/.ssh/config suggestions when allowlist is unrestricted', async () => {
    const now = () => new Date('2026-12-14T19:30:00+08:00');
    const db = createWeatherDatabase({ path: ':memory:', now });
    openDbs.push(db);
    db.defaultLocations.create({ location: TAIPEI, isPrimary: true });

    const { runner, calls } = createMockMultiDeviceSshRunner();
    const prevEinkAllowed = process.env.EINK_ALLOWED_HOSTS;
    const prevKindleAllowed = process.env.KINDLE_ALLOWED_HOSTS;
    delete process.env.EINK_ALLOWED_HOSTS;
    delete process.env.KINDLE_ALLOWED_HOSTS;

    try {
      const app = createApp({
        db,
        providers: [createStaticProvider(createSampleSlots())],
        now,
        eink: {
          sshRunner: runner,
          enabled: true,
          discoverSshHosts: () => ['my-kobo-desk', 'kindle-study-usb', 'kindle-study-wifi'],
          discoverServerUrls: () => ['http://192.168.50.10:3000'],
          renderPngOptions: { fontFiles: [], loadSystemFonts: false },
        },
      });

      // List returns hostAllowlistRestricted=false and discovered ~/.ssh/config suggestions
      const listRes = await app.request('/api/eink/devices');
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as EinkDevicesListResponse;
      expect(list.hostAllowlistRestricted).toBe(false);
      expect(list.suggestedSshHosts).toContain('my-kobo-desk');
      expect(list.suggestedSshHosts).toContain('kindle-study-usb');

      // Create Kobo with custom IP/alias not in default hardcoded list
      const createKoboRes = await app.request('/api/eink/devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'kobo-custom',
          name: '書桌 Kobo',
          driver: 'kobo',
          sshWifiHost: '192.168.50.88',
        }),
      });
      expect(createKoboRes.status).toBe(201);
      const kobo = (await createKoboRes.json()) as EinkDeviceResponse;
      expect(kobo.sshHost).toBe('192.168.50.88');
      expect(kobo.sshWifiHost).toBe('192.168.50.88');
      expect(kobo.sshUsbHost).toBeUndefined();

      const koboStatusRes = await app.request('/api/eink/devices/kobo-custom/status');
      expect(koboStatusRes.status).toBe(200);
      expect(calls.at(-1)?.host).toBe('192.168.50.88');

      // Create Kindle with BOTH USB and Wi-Fi SSH endpoints
      const createKindleRes = await app.request('/api/eink/devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'kindle-study',
          name: '書房 Kindle',
          driver: 'kindle',
          sshUsbHost: 'kindle-study-usb',
          sshWifiHost: 'kindle-study-wifi',
        }),
      });
      expect(createKindleRes.status).toBe(201);
      const kindle = (await createKindleRes.json()) as EinkDeviceResponse;
      expect(kindle.sshUsbHost).toBe('kindle-study-usb');
      expect(kindle.sshWifiHost).toBe('kindle-study-wifi');
      expect(kindle.sshHost).toBe('kindle-study-usb');

      // Removing USB endpoint shifts active sshHost to remaining Wi-Fi host
      const removeUsbRes = await app.request('/api/eink/devices/kindle-study', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sshUsbHost: null }),
      });
      expect(removeUsbRes.status).toBe(200);
      const updatedKindle = (await removeUsbRes.json()) as EinkDeviceResponse;
      expect(updatedKindle.sshUsbHost).toBeUndefined();
      expect(updatedKindle.sshWifiHost).toBe('kindle-study-wifi');
      expect(updatedKindle.sshHost).toBe('kindle-study-wifi');

      // Clearing all SSH endpoints on an SSH device is rejected -> 400
      const clearAllRes = await app.request('/api/eink/devices/kindle-study', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sshWifiHost: null, sshUsbHost: null }),
      });
      expect(clearAllRes.status).toBe(400);
      expect(((await clearAllRes.json()) as { error: { code: string } }).error.code).toBe(
        'EINK_INVALID_CONFIG',
      );

      // Shell injection attempts remain blocked even in unrestricted mode -> 400
      for (const badHost of ['kobo;whoami', '-oProxyCommand=sh', 'root@192.168.1.5']) {
        const badRes = await app.request('/api/eink/devices', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Bad Host',
            driver: 'kobo',
            sshWifiHost: badHost,
          }),
        });
        expect(badRes.status).toBe(400);
        expect(((await badRes.json()) as { error: { code: string } }).error.code).toBe(
          'EINK_HOST_NOT_ALLOWED',
        );
      }
    } finally {
      if (prevEinkAllowed !== undefined) {
        process.env.EINK_ALLOWED_HOSTS = prevEinkAllowed;
      }
      if (prevKindleAllowed !== undefined) {
        process.env.KINDLE_ALLOWED_HOSTS = prevKindleAllowed;
      }
    }
  });
});
