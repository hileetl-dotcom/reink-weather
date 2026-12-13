import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WeatherProvider } from '@weather/core';
import {
  findTaiwanCountyById,
  type KindlePullStartResponse,
  type KindlePullStopResponse,
  type KindleSettingsResponse,
  type NormalizedForecastSlot,
} from '@weather/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createWeatherDatabase, type WeatherDatabase } from '../src/db/index.js';
import { renderKindleWeatherSvg } from '../src/render/index.js';
import {
  type KindleSshExecOptions,
  type KindleSshRunner,
} from '../src/services/kindle-controller.js';
import {
  computeNextPullRefreshSeconds,
  isPullHeartbeatOverdue,
} from '../src/services/kindle-pull-schedule.js';
import {
  buildKindlePullConfigScript,
  buildKindlePullLoopScript,
} from '../src/services/kindle-pull-script.js';

const TAIPEI = findTaiwanCountyById('tw-taipei')!;

function createSampleSlots(): NormalizedForecastSlot[] {
  return [
    {
      provider: 'cwa',
      locationId: TAIPEI.id,
      startTime: '2026-12-12T12:00:00+08:00',
      endTime: '2026-12-12T18:00:00+08:00',
      temperature: { minC: 19, maxC: 23 },
      precipitation: { probability: 40 },
      weatherCode: 'partly_cloudy',
      weatherText: '多雲時晴',
      fetchedAt: '2026-12-12T12:00:00+08:00',
    },
  ];
}

function createStaticProvider(slots: NormalizedForecastSlot[]): WeatherProvider {
  return {
    id: 'cwa',
    name: 'Mock CWA',
    defaultFetchIntervalMinutes: 30,
    supportsLocation: () => true,
    fetchForecast: async () => slots,
  };
}

interface SshCall {
  host: string;
  command: string;
  options?: KindleSshExecOptions;
}

function createMockSshRunner() {
  const calls: SshCall[] = [];
  const runner: KindleSshRunner = async (host, command, options) => {
    calls.push({ host, command, options });
    return { stdout: 'OK\n', stderr: '' };
  };
  return { runner, calls };
}

describe('Kindle wireless Pull mode (schedule, script, state machine, SVG footer)', () => {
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

  it('computes dynamic refresh intervals with Taipei night sleep windows and overdue detection', () => {
    // Daytime (14:00 Taipei) -> regular 1800s interval
    const daytime = computeNextPullRefreshSeconds(new Date('2026-12-12T14:00:00+08:00'), {
      pullIntervalSeconds: 1800,
      pullNightSleepEnabled: true,
      pullNightStartHour: 23,
      pullNightEndHour: 7,
    });
    expect(daytime.inNightSleep).toBe(false);
    expect(daytime.seconds).toBe(1800);
    expect(daytime.expectedNextWakeAt).toBe('2026-12-12T14:30:00+08:00');

    // Night (23:30 Taipei, cross-midnight 23 -> 7) -> sleeps 7.5 hours until 07:00
    const lateNight = computeNextPullRefreshSeconds(new Date('2026-12-12T23:30:00+08:00'), {
      pullIntervalSeconds: 1800,
      pullNightSleepEnabled: true,
      pullNightStartHour: 23,
      pullNightEndHour: 7,
    });
    expect(lateNight.inNightSleep).toBe(true);
    expect(lateNight.seconds).toBe(7.5 * 3600);
    expect(lateNight.expectedNextWakeAt).toBe('2026-12-13T07:00:00+08:00');

    // Early morning (02:00 Taipei) -> sleeps 5 hours until 07:00
    const earlyMorning = computeNextPullRefreshSeconds(new Date('2026-12-13T02:00:00+08:00'), {
      pullIntervalSeconds: 1800,
      pullNightSleepEnabled: true,
      pullNightStartHour: 23,
      pullNightEndHour: 7,
    });
    expect(earlyMorning.inNightSleep).toBe(true);
    expect(earlyMorning.seconds).toBe(5 * 3600);
    expect(earlyMorning.expectedNextWakeAt).toBe('2026-12-13T07:00:00+08:00');

    // Night sleep disabled -> regular interval even at 02:00
    const disabledNight = computeNextPullRefreshSeconds(new Date('2026-12-13T02:00:00+08:00'), {
      pullIntervalSeconds: 30,
      pullNightSleepEnabled: false,
      pullNightStartHour: 23,
      pullNightEndHour: 7,
    });
    expect(disabledNight.inNightSleep).toBe(false);
    expect(disabledNight.seconds).toBe(30);

    // Same-day night window (01:00 -> 06:00)
    const sameDayNight = computeNextPullRefreshSeconds(new Date('2026-12-13T01:30:00+08:00'), {
      pullIntervalSeconds: 1800,
      pullNightSleepEnabled: true,
      pullNightStartHour: 1,
      pullNightEndHour: 6,
    });
    expect(sameDayNight.inNightSleep).toBe(true);
    expect(sameDayNight.seconds).toBe(4.5 * 3600);

    // Overdue detection
    expect(
      isPullHeartbeatOverdue(
        {
          pullState: 'idle',
          pullIntervalSeconds: 60,
          pullHeartbeat: {
            expectedNextWakeAt: '2026-12-12T12:00:00+08:00',
            consecutiveSuccesses: 1,
            consecutiveFailures: 0,
          },
        },
        new Date('2026-12-12T14:00:00+08:00'),
      ),
    ).toBe(false);

    expect(
      isPullHeartbeatOverdue(
        {
          pullState: 'active',
          pullIntervalSeconds: 60,
          pullHeartbeat: {
            expectedNextWakeAt: '2026-12-12T12:01:00+08:00',
            consecutiveSuccesses: 1,
            consecutiveFailures: 0,
          },
        },
        new Date('2026-12-12T12:02:00+08:00'), // within 90s grace
      ),
    ).toBe(false);

    expect(
      isPullHeartbeatOverdue(
        {
          pullState: 'active',
          pullIntervalSeconds: 60,
          pullHeartbeat: {
            expectedNextWakeAt: '2026-12-12T12:01:00+08:00',
            consecutiveSuccesses: 1,
            consecutiveFailures: 0,
          },
        },
        new Date('2026-12-12T12:03:00+08:00'), // > 90s past expected wake
      ),
    ).toBe(true);
  });

  it('generates valid POSIX /bin/sh config and pull loop scripts passing sh -n syntax check', () => {
    const config = buildKindlePullConfigScript({
      serverUrls: ['http://192.168.50.10:3000/', 'http://weather.local:3000'],
      defaultIntervalSeconds: 30,
      frontlight: 0,
      maxCycles: 3,
      maxFailures: 5,
      stopOnUsbReplug: true,
      fbinkBin: '/var/local/kmc/kindlehf/bin/fbink',
    });

    expect(config).toContain("SERVER_URLS='http://192.168.50.10:3000 http://weather.local:3000'");
    expect(config).toContain('DEFAULT_INTERVAL_SECONDS=30');
    expect(config).toContain('MAX_CYCLES=3');
    expect(config).toContain('STOP_ON_USB_REPLUG=1');

    const loop = buildKindlePullLoopScript('/mnt/us/weather-kiosk');
    expect(loop).toContain('/sys/class/rtc/rtc0/wakealarm');
    expect(loop).toContain('echo mem > /sys/power/state');
    expect(loop).toContain('x-kindle-pull-action');
    expect(loop).toContain('x-next-refresh-seconds');
    expect(loop).toContain('usb_replug');
    expect(loop).toContain('stop_file');
    // Wi-Fi readiness hardening (LOWER_UP + IPv4 + wlan0 route + wifid cmState)
    expect(loop).toContain('is_wifi_ready()');
    expect(loop).toContain('*LOWER_UP*');
    expect(loop).toContain("ip route show 2>/dev/null | grep -q ' dev wlan0'");
    expect(loop).toContain('lipc-get-prop com.lab126.wifid cmState');
    // Fetch retry (initial + 2 retries = 3 attempts) with exponential backoff (2s, 4s)
    expect(loop).toContain('MAX_FETCH_ATTEMPTS=3');
    expect(loop).toContain('RETRY_DELAY=$((ATTEMPT * 2))');
    expect(loop).toContain('ATTEMPT=$ATTEMPT/$MAX_FETCH_ATTEMPTS FAILED');
    expect(loop).toContain('4[0-9][0-9]');

    const dir = mkdtempSync(join(tmpdir(), 'weather-kindle-sh-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.sh');
    const loopPath = join(dir, 'pull-loop.sh');
    writeFileSync(configPath, config, 'utf8');
    writeFileSync(loopPath, loop, 'utf8');

    // POSIX sh syntax check (will throw if syntax error)
    execFileSync('/bin/sh', ['-n', configPath]);
    execFileSync('/bin/sh', ['-n', loopPath]);
  });

  it('executes full Pull state machine (start -> continue -> stopping -> stop -> idle) and records heartbeats', async () => {
    let currentTime = new Date('2026-12-12T14:00:00+08:00');
    const now = () => currentTime;
    const db = createWeatherDatabase({ path: ':memory:', now });
    openDbs.push(db);
    db.defaultLocations.create({ location: TAIPEI, isPrimary: true });

    const { runner, calls } = createMockSshRunner();
    const app = createApp({
      db,
      providers: [createStaticProvider(createSampleSlots())],
      now,
      kindle: {
        sshRunner: runner,
        renderPngOptions: { fontFiles: [], loadSystemFonts: false },
        discoverServerUrls: () => ['http://192.168.50.10:3000'],
      },
    });

    // 1. Start wireless pull mode via SSH deploy
    const startRes = await app.request('/api/kindle/pull/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverUrls: ['http://192.168.50.10:3000'],
        intervalSeconds: 30,
        maxCycles: 3,
      }),
    });
    expect(startRes.status).toBe(200);
    const startBody = (await startRes.json()) as KindlePullStartResponse;
    expect(startBody.pullState).toBe('active');
    expect(startBody.intervalSeconds).toBe(30);
    expect(startBody.maxCycles).toBe(3);
    expect(calls).toHaveLength(3);
    expect(calls[0]!.command).toContain('/mnt/us/weather-kiosk/config.sh');
    expect(calls[0]!.options?.stdin?.toString('utf8')).toContain('SERVER_URLS=');
    expect(calls[1]!.command).toContain('/mnt/us/weather-kiosk/pull-loop.sh');
    expect(calls[1]!.options?.stdin?.toString('utf8')).toContain('/sys/class/rtc/rtc0/wakealarm');
    expect(calls[2]!.command).toContain('nohup /bin/sh /mnt/us/weather-kiosk/pull-loop.sh');

    // 2. Kindle pulls PNG -> receives continue + next refresh headers & records heartbeat
    currentTime = new Date('2026-12-12T14:00:10+08:00');
    const pull1 = await app.request(
      '/api/render/kindle.png?mode=pull&battery=94&charging=0&usb=0&cycle=1&wifiSec=4',
    );
    expect(pull1.status).toBe(200);
    expect(pull1.headers.get('content-type')).toBe('image/png');
    expect(pull1.headers.get('x-kindle-pull-action')).toBe('continue');
    expect(pull1.headers.get('x-next-refresh-seconds')).toBe('30');
    expect(pull1.headers.get('x-kindle-next-wake-at')).toBe('2026-12-12T14:00:40+08:00');

    const settingsAfterPull1 = (await (
      await app.request('/api/kindle/settings')
    ).json()) as KindleSettingsResponse;
    expect(settingsAfterPull1.pullState).toBe('active');
    expect(settingsAfterPull1.pullOverdue).toBe(false);
    expect(settingsAfterPull1.pullHeartbeat.batteryLevel).toBe(94);
    expect(settingsAfterPull1.pullHeartbeat.isCharging).toBe(false);
    expect(settingsAfterPull1.pullHeartbeat.usbOnline).toBe(false);
    expect(settingsAfterPull1.pullHeartbeat.cycleCount).toBe(1);
    expect(settingsAfterPull1.pullHeartbeat.wifiReconnectSeconds).toBe(4);
    expect(settingsAfterPull1.pullHeartbeat.consecutiveSuccesses).toBe(1);

    // 3. Dashboard requests wireless stop (no SSH call required!) -> state becomes 'stopping'
    const stopRes = await app.request('/api/kindle/pull/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ immediateSsh: false }),
    });
    expect(stopRes.status).toBe(200);
    const stopBody = (await stopRes.json()) as KindlePullStopResponse;
    expect(stopBody.pullState).toBe('stopping');
    expect(stopBody.immediateSshExecuted).toBe(false);
    expect(calls).toHaveLength(3); // no extra SSH call for wireless stop!

    // 4. Kindle wakes up and pulls again -> receives X-Kindle-Pull-Action: stop and transitions to idle
    currentTime = new Date('2026-12-12T14:00:40+08:00');
    const pull2 = await app.request(
      '/api/render/kindle.png?mode=pull&battery=93&charging=0&usb=0&cycle=2&wifiSec=5',
    );
    expect(pull2.status).toBe(200);
    expect(pull2.headers.get('x-kindle-pull-action')).toBe('stop');

    const settingsAfterStop = (await (
      await app.request('/api/kindle/settings')
    ).json()) as KindleSettingsResponse;
    expect(settingsAfterStop.pullState).toBe('idle');
    expect(settingsAfterStop.pullHeartbeat.lastAction).toBe('stop');
    expect(settingsAfterStop.pullHeartbeat.lastStopReason).toBe('server_stop');

    // 5. Device error / stopped report endpoint
    const errReport = await app.request('/api/kindle/pull/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'error', batteryLevel: 92, error: 'http=502 timeout' }),
    });
    expect(errReport.status).toBe(200);
    const settingsAfterErr = (await (
      await app.request('/api/kindle/settings')
    ).json()) as KindleSettingsResponse;
    expect(settingsAfterErr.pullHeartbeat.consecutiveFailures).toBe(1);
    expect(settingsAfterErr.pullHeartbeat.lastError).toBe('http=502 timeout');

    // 6. Immediate SSH stop resets to idle & invokes SSH restore
    const sshStopRes = await app.request('/api/kindle/pull/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ immediateSsh: true }),
    });
    expect(sshStopRes.status).toBe(200);
    const sshStopBody = (await sshStopRes.json()) as KindlePullStopResponse;
    expect(sshStopBody.immediateSshExecuted).toBe(true);
    expect(sshStopBody.pullState).toBe('idle');
    expect(calls).toHaveLength(4);
    expect(calls[3]!.command).toContain('initctl start lab126_gui');
    expect(calls[3]!.command).toContain('/sys/class/rtc/rtc0/wakealarm');
  });

  it('rejects pull start without any reachable server URLs', async () => {
    const db = createWeatherDatabase({ path: ':memory:' });
    openDbs.push(db);
    db.defaultLocations.create({ location: TAIPEI, isPrimary: true });

    const { runner } = createMockSshRunner();
    const app = createApp({
      db,
      providers: [createStaticProvider(createSampleSlots())],
      kindle: {
        sshRunner: runner,
        discoverServerUrls: () => [],
      },
    });

    const res = await app.request('/api/kindle/pull/start', { method: 'POST' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'KINDLE_INVALID_CONFIG',
    );
  });

  it('renders device mode, battery, and next wake time in Kindle SVG footer for landscape and portrait', () => {
    const sampleForecast = {
      generatedAt: '2026-12-12T14:00:00+08:00',
      dateRange: {
        start: '2026-12-12T12:00:00+08:00',
        end: '2026-12-12T18:00:00+08:00',
      },
      resolvedBy: 'default' as const,
      summary: {
        headline: '臺北市｜19–23°C｜多雲時晴',
        locationLabel: '臺北市',
        tempMinC: 19,
        tempMaxC: 23,
        maxRainProbability: 40,
        primaryCondition: 'partly_cloudy' as const,
        umbrellaRecommended: false,
        advisories: [],
      },
      segments: [
        {
          location: TAIPEI,
          sourceType: 'default' as const,
          startTime: '2026-12-12T12:00:00+08:00',
          endTime: '2026-12-12T18:00:00+08:00',
          sources: ['cwa'],
          temperature: { minC: 19, maxC: 23 },
          precipitation: { probability: 40 },
          condition: 'partly_cloudy' as const,
          weatherText: '多雲時晴',
          confidence: 'high' as const,
        },
      ],
    };

    const landscape = renderKindleWeatherSvg(sampleForecast, {
      orientation: 'landscape-right',
      preview: true,
      deviceFooter: {
        mode: 'pull',
        pullState: 'active',
        batteryLevel: 92,
        isCharging: false,
        nextWakeAt: '2026-12-12T14:30:00+08:00',
        nextRefreshSeconds: 1800,
      },
    });
    expect(landscape.svg).toContain('無線 Pull · 電量 92% · 下次 14:30');

    const portraitStopping = renderKindleWeatherSvg(sampleForecast, {
      orientation: 'portrait',
      deviceFooter: {
        mode: 'pull',
        pullState: 'stopping',
        batteryLevel: 88,
        isCharging: true,
      },
    });
    expect(portraitStopping.svg).toContain('無線 Pull（待停止） · 電量 88%⚡');
  });
});
