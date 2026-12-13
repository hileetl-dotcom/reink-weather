import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WeatherProvider } from '@weather/core';
import {
  findTaiwanCountyById,
  type NormalizedForecastSlot,
} from '@weather/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createWeatherDatabase, type WeatherDatabase } from '../src/db/index.js';
import { ForecastService } from '../src/services/forecast-service.js';
import {
  KindleControlError,
  KindleController,
  parseAllowedKindleHosts,
  parseKindleControlEnabled,
  parseKindleStatusOutput,
  type KindleSshExecOptions,
  type KindleSshRunner,
} from '../src/services/kindle-controller.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TAIPEI = findTaiwanCountyById('tw-taipei')!;

function createStaticProvider(slots: NormalizedForecastSlot[]): WeatherProvider {
  return {
    id: 'cwa',
    name: 'CWA Mock',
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
      startTime: '2026-12-12T12:00:00+08:00',
      endTime: '2026-12-12T18:00:00+08:00',
      temperature: { minC: 20, maxC: 25 },
      precipitation: { probability: 40 },
      weatherCode: 'partly_cloudy',
      weatherText: '多雲時晴',
      fetchedAt: '2026-12-12T12:00:00+08:00',
    },
  ];
}

interface RecordedSshCall {
  host: string;
  command: string;
  stdin?: Buffer;
}

function createMockSshRunner(
  handler?: (
    host: string,
    command: string,
    options?: KindleSshExecOptions,
  ) => Promise<{ stdout: string; stderr: string }>,
) {
  const calls: RecordedSshCall[] = [];

  const runner: KindleSshRunner = async (host, command, options) => {
    calls.push({ host, command, stdin: options?.stdin });
    if (handler) {
      return handler(host, command, options);
    }

    if (command.includes('KINDLE_VERSION=')) {
      return {
        stdout: [
          'KINDLE_VERSION=Kindle 5.19.2 (4572190020)',
          'POWERD_STATE=active',
          'BATT_LEVEL=92',
          'IS_CHARGING=1',
          'PREVENT_SCREENSAVER=1',
          'DISABLE_SCREEN_OFF=1',
          'FL_INTENSITY=4',
          'LAB126_GUI=lab126_gui stop/waiting',
        ].join('\n'),
        stderr: '',
      };
    }

    if (command.includes('POWERD_STATE=$STATE')) {
      return {
        stdout: 'POWERD_STATE=screenSaver\nPOWERD_WOKEN=active\n',
        stderr: '',
      };
    }

    return { stdout: 'OK\n', stderr: '' };
  };

  return { runner, calls };
}

describe('Kindle settings persistence and helper parsers', () => {
  const tempDirs: string[] = [];
  const openDbs: WeatherDatabase[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('persists kindle_settings across SQLite reopens and tracks push timestamps/errors', () => {
    const dir = mkdtempSync(join(tmpdir(), 'weather-kindle-db-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'weather.sqlite');
    const now = () => new Date('2026-12-12T20:00:00+08:00');

    const db1 = createWeatherDatabase({ path: dbPath, now });
    const initial = db1.kindleSettings.get();
    expect(initial.host).toBe('kindle-usb');
    expect(initial.orientation).toBe('landscape-right');
    expect(initial.frontlight).toBe(0);
    expect(initial.hours).toBe(36);
    expect(initial.autoPushEnabled).toBe(false);
    expect(initial.autoPushIntervalMinutes).toBe(15);

    db1.kindleSettings.update({
      host: 'kindle',
      orientation: 'portrait',
      frontlight: 8,
      hours: 24,
      autoPushEnabled: true,
      autoPushIntervalMinutes: 30,
      preventSleepOnPush: true,
    });
    db1.kindleSettings.recordPushError('SSH timed out');
    expect(db1.kindleSettings.get().lastPushError).toBe('SSH timed out');

    db1.kindleSettings.recordPushSuccess('2026-12-12T20:05:00+08:00');
    db1.close();

    const db2 = createWeatherDatabase({ path: dbPath, now });
    openDbs.push(db2);
    const reloaded = db2.kindleSettings.get();
    expect(reloaded.host).toBe('kindle');
    expect(reloaded.orientation).toBe('portrait');
    expect(reloaded.frontlight).toBe(8);
    expect(reloaded.hours).toBe(24);
    expect(reloaded.autoPushEnabled).toBe(true);
    expect(reloaded.autoPushIntervalMinutes).toBe(30);
    expect(reloaded.preventSleepOnPush).toBe(true);
    expect(reloaded.lastPushedAt).toBe('2026-12-12T20:05:00+08:00');
    expect(reloaded.lastPushError).toBeUndefined();
  });

  it('parses allowed hosts, enabled flags, and Kindle device status output', () => {
    expect(parseAllowedKindleHosts(undefined)).toEqual(['kindle-usb', 'kindle']);
    expect(parseAllowedKindleHosts('kindle-usb, kindle, ;bad-host, -oProxy')).toEqual([
      'kindle-usb',
      'kindle',
    ]);
    expect(parseKindleControlEnabled('false')).toBe(false);
    expect(parseKindleControlEnabled('0')).toBe(false);
    expect(parseKindleControlEnabled('true')).toBe(true);
    expect(parseKindleControlEnabled(undefined)).toBe(true);

    const normalStatus = parseKindleStatusOutput(
      'kindle-usb',
      [
        'KINDLE_VERSION=Kindle 5.19.2',
        'POWERD_STATE=active',
        'BATT_LEVEL=75',
        'IS_CHARGING=0',
        'PREVENT_SCREENSAVER=0',
        'DISABLE_SCREEN_OFF=0',
        'FL_INTENSITY=10',
        'LAB126_GUI=lab126_gui start/running, process 1234',
      ].join('\n'),
      '2026-12-12T20:00:00+08:00',
    );
    expect(normalStatus.mode).toBe('normal');
    expect(normalStatus.lab126GuiRunning).toBe(true);
    expect(normalStatus.batteryLevel).toBe(75);
    expect(normalStatus.isCharging).toBe(false);
    expect(normalStatus.frontlight).toBe(10);
  });
});

describe('Kindle REST API & controller integration', () => {
  const openDbs: WeatherDatabase[] = [];

  afterEach(() => {
    vi.useRealTimers();
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  function setupTestApp(options?: {
    sshHandler?: Parameters<typeof createMockSshRunner>[0];
    enabled?: boolean;
    allowedHosts?: string[];
  }) {
    const now = () => new Date('2026-12-12T12:00:00+08:00');
    const db = createWeatherDatabase({ path: ':memory:', now });
    openDbs.push(db);
    db.defaultLocations.create({ location: TAIPEI, isPrimary: true });

    const { runner, calls } = createMockSshRunner(options?.sshHandler);
    const provider = createStaticProvider(createSampleSlots());
    const app = createApp({
      db,
      providers: [provider],
      now,
      kindle: {
        sshRunner: runner,
        enabled: options?.enabled ?? true,
        allowedHosts: options?.allowedHosts ?? ['kindle-usb', 'kindle'],
        renderPngOptions: { fontFiles: [], loadSystemFonts: false },
      },
    });

    return { app, db, calls, now, provider };
  }

  it('persists orientation in settings and applies it to /api/render/kindle.png and /api/kindle/push', async () => {
    const { app, calls } = setupTestApp();

    // 1. Default settings
    const initialRes = await app.request('/api/kindle/settings');
    expect(initialRes.status).toBe(200);
    const initialBody = (await initialRes.json()) as Record<string, unknown>;
    expect(initialBody.orientation).toBe('landscape-right');
    expect(initialBody.allowedHosts).toEqual(['kindle-usb', 'kindle']);
    expect(initialBody.controlEnabled).toBe(true);

    // 2. Persist orientation = portrait & host = kindle
    const patchRes = await app.request('/api/kindle/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        host: 'kindle',
        orientation: 'portrait',
        hours: 24,
        preventSleepOnPush: true,
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as Record<string, unknown>;
    expect(patched.orientation).toBe('portrait');
    expect(patched.host).toBe('kindle');
    expect(patched.hours).toBe(24);

    // 3. GET /api/render/kindle.png without ?orientation= uses saved portrait setting
    const renderRes = await app.request('/api/render/kindle.png?preview=true');
    expect(renderRes.status).toBe(200);
    expect(renderRes.headers.get('x-kindle-orientation')).toBe('portrait');
    expect(renderRes.headers.get('x-kindle-dimensions')).toBe('1236x1648');

    // 4. POST /api/kindle/push with empty body uses saved host, orientation, and preventSleepOnPush
    const pushRes = await app.request('/api/kindle/push', { method: 'POST' });
    expect(pushRes.status).toBe(200);
    const pushBody = (await pushRes.json()) as Record<string, unknown>;
    expect(pushBody.ok).toBe(true);
    expect(pushBody.host).toBe('kindle');
    expect(pushBody.orientation).toBe('portrait');
    expect(pushBody.dimensions).toBe('1236x1648');
    expect(pushBody.wokeFromState).toBe('screenSaver');

    // Verify SSH wake + fbink stdin PNG calls
    expect(calls).toHaveLength(2);
    expect(calls[0]!.host).toBe('kindle');
    expect(calls[0]!.command).toContain('preventScreenSaver 1');
    expect(calls[1]!.host).toBe('kindle');
    expect(calls[1]!.command).toContain('fbink -q -c -f -a -W GC16 -g file=-');
    expect(calls[1]!.stdin?.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);

    // Verify lastPushedAt persisted
    const afterPushSettings = (await (await app.request('/api/kindle/settings')).json()) as Record<
      string,
      unknown
    >;
    expect(afterPushSettings.lastPushedAt).toBeTruthy();
    expect(afterPushSettings.lastPushError).toBeUndefined();
  });

  it('supports status, kiosk (with pushAfter), restore, and frontlight control endpoints', async () => {
    const { app, calls } = setupTestApp();

    // Status
    const statusRes = await app.request('/api/kindle/status?host=kindle-usb');
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as Record<string, unknown>;
    expect(status.connected).toBe(true);
    expect(status.mode).toBe('kiosk');
    expect(status.batteryLevel).toBe(92);
    expect(status.isCharging).toBe(true);
    expect(status.frontlight).toBe(4);
    expect(status.lab126GuiRunning).toBe(false);

    // Kiosk with pushAfter
    const kioskRes = await app.request('/api/kindle/kiosk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ light: 2, pushAfter: true, orientation: 'landscape-left' }),
    });
    expect(kioskRes.status).toBe(200);
    const kioskBody = (await kioskRes.json()) as {
      mode: string;
      frontlight: number;
      pushResult?: { orientation: string };
    };
    expect(kioskBody.mode).toBe('kiosk');
    expect(kioskBody.frontlight).toBe(2);
    expect(kioskBody.pushResult?.orientation).toBe('landscape-left');
    expect(calls.some((c) => c.command.includes('initctl stop lab126_gui'))).toBe(true);
    expect(calls.some((c) => c.command.includes('flIntensity 2'))).toBe(true);

    // Frontlight adjustment
    const lightRes = await app.request('/api/kindle/light', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ light: 12 }),
    });
    expect(lightRes.status).toBe(200);
    expect(((await lightRes.json()) as { frontlight: number }).frontlight).toBe(12);
    expect(calls.at(-1)?.command).toBe('lipc-set-prop com.lab126.powerd flIntensity 12');

    // Out-of-range frontlight -> 400
    const badLightRes = await app.request('/api/kindle/light', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ light: 30 }),
    });
    expect(badLightRes.status).toBe(400);

    // Restore normal mode
    const restoreRes = await app.request('/api/kindle/restore', { method: 'POST' });
    expect(restoreRes.status).toBe(200);
    expect(((await restoreRes.json()) as { mode: string }).mode).toBe('normal');
    expect(calls.at(-1)?.command).toContain('initctl start lab126_gui');
  });

  it('enforces SSH host whitelist, handles SSH timeout/disconnect, and respects control disabled flag', async () => {
    const { app, calls } = setupTestApp();

    // Non-whitelisted host & injection attempts -> 400
    for (const badHost of ['evil.example.com', 'kindle-usb;whoami', '-oProxyCommand=sh']) {
      const res = await app.request(`/api/kindle/status?host=${encodeURIComponent(badHost)}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('KINDLE_HOST_NOT_ALLOWED');
    }

    const badSettingsPatch = await app.request('/api/kindle/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: 'unknown-host' }),
    });
    expect(badSettingsPatch.status).toBe(400);
    expect(calls).toHaveLength(0);

    // SSH timeout -> 503
    const timeoutApp = setupTestApp({
      sshHandler: async (host) => {
        throw new KindleControlError('KINDLE_SSH_TIMEOUT', `Timed out on ${host}`, { host });
      },
    });
    const timeoutRes = await timeoutApp.app.request('/api/kindle/status');
    expect(timeoutRes.status).toBe(503);
    expect(((await timeoutRes.json()) as { error: { code: string } }).error.code).toBe(
      'KINDLE_SSH_TIMEOUT',
    );

    // SSH connection failure -> 502
    const disconnectApp = setupTestApp({
      sshHandler: async () => {
        throw new Error('ssh: connect to host kindle-usb port 22: Connection refused');
      },
    });
    const disconnectRes = await disconnectApp.app.request('/api/kindle/push', { method: 'POST' });
    expect(disconnectRes.status).toBe(502);
    expect(((await disconnectRes.json()) as { error: { code: string } }).error.code).toBe(
      'KINDLE_SSH_ERROR',
    );
    const settingsAfterErr = (await (
      await disconnectApp.app.request('/api/kindle/settings')
    ).json()) as { lastPushError?: string };
    expect(settingsAfterErr.lastPushError).toContain('Connection refused');

    // Control disabled -> 503 on SSH endpoints, 200 on settings with controlEnabled: false
    const disabledApp = setupTestApp({ enabled: false });
    const disabledSettings = (await (
      await disabledApp.app.request('/api/kindle/settings')
    ).json()) as { controlEnabled: boolean };
    expect(disabledSettings.controlEnabled).toBe(false);

    const disabledStatus = await disabledApp.app.request('/api/kindle/status');
    expect(disabledStatus.status).toBe(503);
    expect(((await disabledStatus.json()) as { error: { code: string } }).error.code).toBe(
      'KINDLE_CONTROL_DISABLED',
    );
  });

  it('schedules and cancels periodic auto-push when settings toggle autoPushEnabled', async () => {
    vi.useFakeTimers();
    const now = () => new Date('2026-12-12T12:00:00+08:00');
    const db = createWeatherDatabase({ path: ':memory:', now });
    openDbs.push(db);
    db.defaultLocations.create({ location: TAIPEI, isPrimary: true });

    const { runner, calls } = createMockSshRunner();
    const forecastService = new ForecastService({
      db,
      providers: [createStaticProvider(createSampleSlots())],
      now,
    });
    const controller = new KindleController({
      db,
      forecastService,
      now,
      sshRunner: runner,
      renderPngOptions: { fontFiles: [], loadSystemFonts: false },
      logger: { log: () => {}, warn: () => {}, error: () => {} },
    });

    controller.startScheduler();
    controller.updateSettings({ autoPushEnabled: true, autoPushIntervalMinutes: 5 });

    await vi.advanceTimersByTimeAsync(5 * 60_000 + 50);
    expect(calls.some((c) => c.command.includes('fbink'))).toBe(true);
    const countAfterFirst = calls.length;

    controller.updateSettings({ autoPushEnabled: false });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls.length).toBe(countAfterFirst);

    controller.stopScheduler();
  });
});
