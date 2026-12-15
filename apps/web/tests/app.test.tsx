// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  findTaiwanCountyById,
  findTaiwanTownshipById,
  getDefaultProfileForDriver,
  getEinkDriverCapabilities,
  resolveEinkDeviceDimensions,
  type EinkDeviceDriverType,
  type EinkDeviceProfileRef,
  type EinkDeviceResponse,
} from '@weather/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const taipei = findTaiwanCountyById('tw-taipei')!;
const taichung = findTaiwanCountyById('tw-taichung')!;
const daan = findTaiwanTownshipById('tw-taipei-daan')!;
const beitou = findTaiwanTownshipById('tw-taipei-beitou')!;

function createMockBackend(options?: { cwaApiKeyConfigured?: boolean }) {
  let defaultLocations = [
    {
      id: 'dl-daan',
      location: daan,
      sortOrder: 0,
      isPrimary: true,
      createdAt: '2026-12-11T08:00:00+08:00',
      updatedAt: '2026-12-11T08:00:00+08:00',
    },
    {
      id: 'dl-beitou',
      location: beitou,
      sortOrder: 1,
      isPrimary: false,
      createdAt: '2026-12-11T08:05:00+08:00',
      updatedAt: '2026-12-11T08:05:00+08:00',
    },
  ];

  let scheduleEvents = [
    {
      id: 'evt-1',
      title: '北投客戶簡報',
      startTime: '2026-12-11T14:00:00+08:00',
      endTime: '2026-12-11T17:00:00+08:00',
      locationId: 'tw-taipei-beitou',
      rawLocationText: '北投溫泉路',
      source: 'manual' as const,
      updatedAt: '2026-12-11T09:00:00+08:00',
    },
  ];

  const initialCwaConfigured = options?.cwaApiKeyConfigured ?? true;
  let providers: Array<{
    providerId: string;
    enabled: boolean;
    fetchIntervalMinutes: number;
    weight: number;
    lastFetchedAt?: string;
    lastError?: string;
    requiresApiKey?: boolean;
    apiKeyConfigured?: boolean;
    apiKeySource?: 'none' | 'env' | 'database';
    apiKeyHint?: string;
    hasStoredApiKey?: boolean;
    envApiKeyConfigured?: boolean;
  }> = [
    {
      providerId: 'cwa',
      enabled: true,
      fetchIntervalMinutes: 30,
      weight: 1,
      lastFetchedAt: initialCwaConfigured ? '2026-12-11T10:00:00+08:00' : undefined,
      requiresApiKey: true,
      apiKeyConfigured: initialCwaConfigured,
      apiKeySource: initialCwaConfigured ? 'env' : 'none',
      ...(initialCwaConfigured ? { apiKeyHint: 'CWA-****0000' } : {}),
      hasStoredApiKey: false,
      envApiKeyConfigured: initialCwaConfigured,
    },
  ];

  let kindleSettings = {
    host: 'kindle-usb',
    orientation: 'landscape-right' as 'landscape-right' | 'landscape-left' | 'portrait',
    frontlight: 0,
    hours: 36,
    autoPushEnabled: false,
    autoPushIntervalMinutes: 15,
    preventSleepOnPush: false,
    pullState: 'idle' as 'idle' | 'active' | 'stopping',
    pullServerUrls: [] as string[],
    pullIntervalSeconds: 1800,
    pullNightSleepEnabled: true,
    pullNightStartHour: 23,
    pullNightEndHour: 7,
    pullShowFooterStatus: true,
    pullMaxFailures: 5,
    pullStopOnUsbReplug: true,
    pullHeartbeat: {
      consecutiveSuccesses: 0,
      consecutiveFailures: 0,
    } as Record<string, unknown>,
    updatedAt: '2026-12-12T20:00:00+08:00',
    allowedHosts: ['kindle-usb', 'kindle'],
    controlEnabled: true,
    suggestedServerUrls: ['http://192.168.50.10:3000'],
    pullOverdue: false,
  };

  let kindleMode: 'kiosk' | 'normal' = 'normal';
  let kindleLight = 0;

  let einkDevices: EinkDeviceResponse[] = [
    {
      id: 'kindle-default',
      name: 'Kindle Paperwhite 5',
      driver: 'kindle',
      deviceProfileId: 'kindle-pw5',
      sshHost: 'kindle-usb',
      sshUsbHost: 'kindle-usb',
      sshWifiHost: 'kindle',
      orientation: 'landscape-right',
      hours: 36,
      frontlight: 0,
      operationMode: 'push',
      autoPushEnabled: false,
      autoPushIntervalMinutes: 15,
      preventSleepOnPush: false,
      pullState: 'idle',
      pullServerUrls: [],
      pullIntervalSeconds: 1800,
      pullNightSleepEnabled: true,
      pullNightStartHour: 23,
      pullNightEndHour: 7,
      pullShowFooterStatus: true,
      pullMaxFailures: 5,
      pullStopOnUsbReplug: true,
      pullHeartbeat: {
        consecutiveSuccesses: 0,
        consecutiveFailures: 0,
      },
      createdAt: '2026-12-12T20:00:00+08:00',
      updatedAt: '2026-12-12T20:00:00+08:00',
      capabilities: getEinkDriverCapabilities('kindle'),
      effectiveDimensions: resolveEinkDeviceDimensions({ deviceProfileId: 'kindle-pw5' }),
      pullOverdue: false,
      pullUrlPath: '/api/render/eink.png?deviceId=kindle-default&mode=pull',
    },
  ];
  const deviceModes: Record<string, 'kiosk' | 'normal'> = { 'kindle-default': 'normal' };
  const deviceLights: Record<string, { frontlight: number; warmth?: number }> = {
    'kindle-default': { frontlight: 0 },
  };

  const requests: Array<{ method: string; url: string; body?: unknown }> = [];

  const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    const parsedUrl = new URL(urlStr, 'http://localhost');
    const body =
      typeof init?.body === 'string' && init.body.length > 0
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    requests.push({ method, url: `${parsedUrl.pathname}${parsedUrl.search}`, body });

    if (parsedUrl.pathname === '/api/health') {
      return jsonResponse({
        status: 'ok',
        service: '@weather/api',
        timestamp: '2026-12-11T10:00:00+08:00',
      });
    }

    if (parsedUrl.pathname === '/api/locations') {
      return jsonResponse({ items: [taipei, taichung] });
    }

    if (parsedUrl.pathname === '/api/locations/tw-taipei/townships') {
      return jsonResponse({ items: [daan, beitou] });
    }

    if (parsedUrl.pathname === '/api/locations/tw-taichung/townships') {
      return jsonResponse({ items: [] });
    }

    if (parsedUrl.pathname === '/api/default-locations' && method === 'GET') {
      return jsonResponse({ items: defaultLocations });
    }

    if (parsedUrl.pathname.startsWith('/api/default-locations/') && method === 'PATCH') {
      const id = parsedUrl.pathname.split('/').pop()!;
      defaultLocations = defaultLocations.map((item) => {
        if (item.id !== id) {
          return body?.isPrimary === true ? { ...item, isPrimary: false } : item;
        }
        return {
          ...item,
          ...(typeof body?.isPrimary === 'boolean' ? { isPrimary: body.isPrimary } : {}),
          ...(typeof body?.sortOrder === 'number' ? { sortOrder: body.sortOrder } : {}),
        };
      });
      defaultLocations.sort((a, b) => a.sortOrder - b.sortOrder);
      const updated = defaultLocations.find((item) => item.id === id)!;
      return jsonResponse(updated);
    }

    if (parsedUrl.pathname.startsWith('/api/default-locations/') && method === 'DELETE') {
      const id = parsedUrl.pathname.split('/').pop()!;
      defaultLocations = defaultLocations.filter((item) => item.id !== id);
      return new Response(null, { status: 204 });
    }

    if (parsedUrl.pathname === '/api/schedule-events' && method === 'GET') {
      const source = parsedUrl.searchParams.get('source');
      const items = source ? scheduleEvents.filter((ev) => ev.source === source) : scheduleEvents;
      return jsonResponse({ items });
    }

    if (parsedUrl.pathname.startsWith('/api/schedule-events/') && method === 'PATCH') {
      const id = parsedUrl.pathname.split('/').pop()!;
      scheduleEvents = scheduleEvents.map((ev) =>
        ev.id === id
          ? {
              ...ev,
              ...(typeof body?.title === 'string' ? { title: body.title } : {}),
            }
          : ev,
      );
      return jsonResponse(scheduleEvents.find((ev) => ev.id === id)!);
    }

    if (parsedUrl.pathname === '/api/providers' && method === 'GET') {
      return jsonResponse({ items: providers });
    }

    if (parsedUrl.pathname.startsWith('/api/providers/') && method === 'PATCH') {
      const providerId = parsedUrl.pathname.split('/').pop()!;
      providers = providers.map((p) => {
        if (p.providerId !== providerId) {
          return p;
        }
        const next = {
          ...p,
          ...(typeof body?.enabled === 'boolean' ? { enabled: body.enabled } : {}),
          ...(typeof body?.fetchIntervalMinutes === 'number'
            ? { fetchIntervalMinutes: body.fetchIntervalMinutes }
            : {}),
          ...(typeof body?.weight === 'number' ? { weight: body.weight } : {}),
        };
        if (body && 'apiKey' in body) {
          const rawKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
          if (rawKey) {
            next.apiKeyConfigured = true;
            next.apiKeySource = 'database';
            next.apiKeyHint = `CWA-****${rawKey.slice(-4)}`;
            next.hasStoredApiKey = true;
            next.lastError = undefined;
          } else {
            next.hasStoredApiKey = false;
            next.apiKeyConfigured = Boolean(next.envApiKeyConfigured);
            next.apiKeySource = next.envApiKeyConfigured ? 'env' : 'none';
            next.apiKeyHint = next.envApiKeyConfigured ? 'CWA-****0000' : undefined;
          }
        }
        return next;
      });
      return jsonResponse(providers.find((p) => p.providerId === providerId)!);
    }

    if (parsedUrl.pathname === '/api/forecast') {
      const locationId = parsedUrl.searchParams.get('locationId');
      const isBeitouOverride = locationId === 'tw-taipei-beitou';
      const targetLoc = isBeitouOverride ? beitou : daan;
      return jsonResponse({
        generatedAt: '2026-12-11T10:00:00+08:00',
        dateRange: {
          start: '2026-12-11T12:00:00+08:00',
          end: '2026-12-11T18:00:00+08:00',
        },
        resolvedBy: isBeitouOverride ? 'default' : 'mixed',
        summary: {
          headline: isBeitouOverride
            ? '臺北市北投區｜18–20°C｜降雨機率 70%，建議攜帶雨具'
            : '臺北市大安區・北投區｜19–22°C｜降雨機率 60%，建議攜帶雨具',
          locationLabel: targetLoc.name,
          tempMinC: isBeitouOverride ? 18 : 19,
          tempMaxC: isBeitouOverride ? 20 : 22,
          apparentTempMinC: isBeitouOverride ? 16 : 17,
          apparentTempMaxC: isBeitouOverride ? 19 : 21,
          maxRainProbability: isBeitouOverride ? 70 : 60,
          primaryCondition: 'rain',
          umbrellaRecommended: true,
          advisories: [
            '氣象來源對降雨看法分歧（CWA 20% / Open-Meteo 65%），天氣變數較大，建議備用雨具',
          ],
          confidence: 'low',
          hasDivergence: true,
        },
        segments: [
          {
            location: targetLoc,
            sourceType: isBeitouOverride ? 'default' : 'schedule',
            ...(isBeitouOverride ? {} : { matchedEventTitle: '北投客戶簡報' }),
            startTime: '2026-12-11T14:00:00+08:00',
            endTime: '2026-12-11T17:00:00+08:00',
            sources: ['cwa', 'open-meteo'],
            sourceDetails: [
              {
                provider: 'cwa',
                temperature: { minC: 18, maxC: 20, apparentC: 17.5 },
                precipitation: { probability: 20 },
                condition: 'cloudy',
                weatherText: '多雲',
              },
              {
                provider: 'open-meteo',
                temperature: { minC: 17, maxC: 21, apparentC: 17 },
                precipitation: { probability: 65, amountMm: 1.4 },
                condition: 'rain',
                weatherText: '短暫陣雨',
              },
            ],
            temperature: { minC: 18, maxC: 20, apparentC: 17.5, spreadMinMaxC: [17, 21] },
            precipitation: { probability: isBeitouOverride ? 70 : 60, probabilitySpread: [20, 65] },
            condition: 'rain',
            weatherText: '短暫陣雨',
            confidence: 'low',
          },
        ],
      });
    }

    if (parsedUrl.pathname === '/api/eink/devices' && method === 'GET') {
      return jsonResponse({
        items: einkDevices,
        allowedHosts: ['kindle-usb', 'kindle', 'kobo'],
        suggestedSshHosts: ['kindle-usb', 'kindle', 'kobo-clara2e'],
        hostAllowlistRestricted: false,
        controlEnabled: true,
        suggestedServerUrls: ['http://192.168.50.10:3000'],
        defaultDeviceId: einkDevices[0]?.id ?? 'kindle-default',
      });
    }

    if (parsedUrl.pathname === '/api/eink/devices' && method === 'POST') {
      const driver = (body?.driver ?? 'kobo') as EinkDeviceDriverType;
      const profileId = (body?.deviceProfileId ??
        getDefaultProfileForDriver(driver)) as EinkDeviceProfileRef;
      const newId =
        typeof body?.id === 'string'
          ? body.id
          : `${driver}-${einkDevices.length + 1}`;
      const customWidth = typeof body?.customWidth === 'number' ? body.customWidth : undefined;
      const customHeight = typeof body?.customHeight === 'number' ? body.customHeight : undefined;
      const createdWifi = typeof body?.sshWifiHost === 'string' ? body.sshWifiHost : undefined;
      const createdUsb = typeof body?.sshUsbHost === 'string' ? body.sshUsbHost : undefined;
      const createdActive =
        typeof body?.sshHost === 'string' ? body.sshHost : (createdWifi ?? createdUsb);
      const created: EinkDeviceResponse = {
        id: newId,
        name: String(body?.name ?? 'New Device'),
        driver,
        deviceProfileId: profileId,
        ...(customWidth !== undefined ? { customWidth } : {}),
        ...(customHeight !== undefined ? { customHeight } : {}),
        ...(createdActive ? { sshHost: createdActive } : {}),
        ...(createdWifi ? { sshWifiHost: createdWifi } : {}),
        ...(createdUsb ? { sshUsbHost: createdUsb } : {}),
        orientation:
          (body?.orientation as 'landscape-right' | 'landscape-left' | 'portrait') ??
          'landscape-right',
        hours: typeof body?.hours === 'number' ? body.hours : 36,
        frontlight: typeof body?.frontlight === 'number' ? body.frontlight : 0,
        ...(driver === 'kobo' ? { warmth: typeof body?.warmth === 'number' ? body.warmth : 9 } : {}),
        operationMode: driver === 'generic-pull' ? 'pull' : 'push',
        autoPushEnabled: false,
        autoPushIntervalMinutes: 15,
        preventSleepOnPush: false,
        pullState: 'idle',
        pullServerUrls: [],
        pullIntervalSeconds: 1800,
        pullNightSleepEnabled: true,
        pullNightStartHour: 23,
        pullNightEndHour: 7,
        pullShowFooterStatus: true,
        pullMaxFailures: 5,
        pullStopOnUsbReplug: true,
        pullHeartbeat: { consecutiveSuccesses: 0, consecutiveFailures: 0 },
        createdAt: '2026-12-14T19:00:00+08:00',
        updatedAt: '2026-12-14T19:00:00+08:00',
        capabilities: getEinkDriverCapabilities(driver),
        effectiveDimensions: resolveEinkDeviceDimensions({
          deviceProfileId: profileId,
          customWidth,
          customHeight,
        }),
        pullOverdue: false,
        pullUrlPath: `/api/render/eink.png?deviceId=${encodeURIComponent(newId)}&mode=pull`,
      };
      einkDevices = [...einkDevices, created];
      deviceModes[newId] = 'normal';
      deviceLights[newId] = { frontlight: created.frontlight, warmth: created.warmth };
      return jsonResponse(created, 201);
    }

    const einkMatch = parsedUrl.pathname.match(/^\/api\/eink\/devices\/([^/]+)(?:\/(.*))?$/);
    if (einkMatch) {
      const devId = decodeURIComponent(einkMatch[1]!);
      const subPath = einkMatch[2] ?? '';
      const target = einkDevices.find((d) => d.id === devId);
      if (!target) {
        return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Device not found' } }, 404);
      }

      if (subPath === '' && method === 'PATCH') {
        const nextWifi =
          body?.sshWifiHost === null
            ? undefined
            : typeof body?.sshWifiHost === 'string'
              ? body.sshWifiHost
              : target.sshWifiHost;
        const nextUsb =
          body?.sshUsbHost === null
            ? undefined
            : typeof body?.sshUsbHost === 'string'
              ? body.sshUsbHost
              : target.sshUsbHost;
        const updated: EinkDeviceResponse = {
          ...target,
          ...(typeof body?.name === 'string' ? { name: body.name } : {}),
          ...(typeof body?.sshHost === 'string' ? { sshHost: body.sshHost } : {}),
          sshWifiHost: nextWifi,
          sshUsbHost: nextUsb,
          ...(typeof body?.orientation === 'string'
            ? { orientation: body.orientation as 'landscape-right' | 'landscape-left' | 'portrait' }
            : {}),
          ...(typeof body?.hours === 'number' ? { hours: body.hours } : {}),
          ...(typeof body?.frontlight === 'number' ? { frontlight: body.frontlight } : {}),
          ...(typeof body?.warmth === 'number' ? { warmth: body.warmth } : {}),
          ...(Array.isArray(body?.pullServerUrls)
            ? { pullServerUrls: body.pullServerUrls as string[] }
            : {}),
          ...(typeof body?.pullIntervalSeconds === 'number'
            ? { pullIntervalSeconds: body.pullIntervalSeconds }
            : {}),
        };
        einkDevices = einkDevices.map((d) => (d.id === devId ? updated : d));
        return jsonResponse(updated);
      }

      if (subPath === '' && method === 'DELETE') {
        einkDevices = einkDevices.filter((d) => d.id !== devId);
        return new Response(null, { status: 204 });
      }

      if (subPath === 'status') {
        const mode = deviceModes[devId] ?? 'normal';
        const lightState = deviceLights[devId] ?? { frontlight: target.frontlight, warmth: target.warmth };
        return jsonResponse({
          deviceId: target.id,
          driver: target.driver,
          host: parsedUrl.searchParams.get('host') ?? target.sshHost ?? 'kindle-usb',
          connected: true,
          checkedAt: '2026-12-14T19:00:00+08:00',
          firmwareVersion: target.driver === 'kobo' ? 'Kobo 4.38.23852' : 'Kindle 5.19.2',
          powerdState: target.driver === 'kindle' ? 'active' : undefined,
          batteryLevel: target.driver === 'kobo' ? 87 : 89,
          isCharging: false,
          frontlight: lightState.frontlight,
          frontlightMax: target.capabilities.frontlightMax,
          ...(target.driver === 'kobo'
            ? {
                warmth: lightState.warmth ?? 9,
                warmthMax: 10,
                fbinkAvailable: true,
                ntxIoAvailable: true,
                wifiModule: 'moal',
                nativeUiLabel: 'nickel / sickel',
              }
            : {
                preventScreenSaver: mode === 'kiosk',
                disableScreenOff: mode === 'kiosk',
                nativeUiLabel: 'lab126_gui',
              }),
          nativeUiRunning: mode === 'normal',
          mode,
        });
      }

      if (subPath === 'push' && method === 'POST') {
        const orient =
          (body?.orientation as 'landscape-right' | 'landscape-left' | 'portrait') ??
          target.orientation;
        return jsonResponse({
          ok: true,
          deviceId: target.id,
          driver: target.driver,
          host: String(body?.host ?? target.sshHost ?? 'kindle-usb'),
          orientation: orient,
          dimensions: `${target.effectiveDimensions.portraitWidth}x${target.effectiveDimensions.portraitHeight}`,
          bytes: 98765,
          forecastGeneratedAt: '2026-12-14T19:00:00+08:00',
          pushedAt: '2026-12-14T19:00:01+08:00',
        });
      }

      if (subPath === 'kiosk' && method === 'POST') {
        deviceModes[devId] = 'kiosk';
        const light = typeof body?.light === 'number' ? body.light : target.frontlight;
        const warmth = typeof body?.warmth === 'number' ? body.warmth : target.warmth;
        deviceLights[devId] = { frontlight: light, warmth };
        return jsonResponse({
          ok: true,
          deviceId: target.id,
          driver: target.driver,
          host: String(body?.host ?? target.sshHost ?? 'kindle-usb'),
          frontlight: light,
          ...(warmth !== undefined ? { warmth } : {}),
          mode: 'kiosk',
          updatedAt: '2026-12-14T19:00:02+08:00',
        });
      }

      if (subPath === 'restore' && method === 'POST') {
        deviceModes[devId] = 'normal';
        return jsonResponse({
          ok: true,
          deviceId: target.id,
          driver: target.driver,
          host: String(body?.host ?? target.sshHost ?? 'kindle-usb'),
          mode: 'normal',
          hotRestored: target.driver === 'kobo',
          updatedAt: '2026-12-14T19:00:03+08:00',
        });
      }

      if (subPath === 'light' && method === 'PATCH') {
        const light = typeof body?.light === 'number' ? body.light : target.frontlight;
        const warmth = typeof body?.warmth === 'number' ? body.warmth : target.warmth;
        deviceLights[devId] = { frontlight: light, warmth };
        return jsonResponse({
          ok: true,
          deviceId: target.id,
          driver: target.driver,
          host: String(body?.host ?? target.sshHost ?? 'kindle-usb'),
          frontlight: light,
          ...(warmth !== undefined ? { warmth } : {}),
          updatedAt: '2026-12-14T19:00:04+08:00',
        });
      }

      if (subPath === 'pull/start' && method === 'POST') {
        const urls = Array.isArray(body?.serverUrls)
          ? (body.serverUrls as string[])
          : ['http://192.168.50.10:3000'];
        const intervalSeconds =
          typeof body?.intervalSeconds === 'number' ? body.intervalSeconds : 1800;
        const maxCycles = typeof body?.maxCycles === 'number' ? body.maxCycles : 0;
        const updated: EinkDeviceResponse = {
          ...target,
          pullState: 'active',
          pullServerUrls: urls,
          pullIntervalSeconds: intervalSeconds,
          pullHeartbeat: {
            ...target.pullHeartbeat,
            lastHeartbeatAt: '2026-12-14T19:05:00+08:00',
            expectedNextWakeAt: '2026-12-14T19:35:00+08:00',
            batteryLevel: 96,
            isCharging: false,
            usbOnline: false,
            cycleCount: 1,
            wifiReconnectSeconds: 4,
            lastAction: 'continue',
            consecutiveSuccesses: 1,
          },
        };
        einkDevices = einkDevices.map((d) => (d.id === devId ? updated : d));
        return jsonResponse({
          ok: true,
          deviceId: target.id,
          driver: target.driver,
          host: String(body?.host ?? target.sshHost ?? 'kindle-usb'),
          pullState: 'active',
          serverUrls: urls,
          intervalSeconds,
          frontlight: typeof body?.light === 'number' ? body.light : target.frontlight,
          maxCycles,
          remoteDir:
            target.driver === 'kobo'
              ? '/mnt/onboard/.adds/reink-weather'
              : '/mnt/us/weather-kiosk',
          startedAt: '2026-12-14T19:05:00+08:00',
        });
      }

      if (subPath === 'pull/stop' && method === 'POST') {
        const immediate = Boolean(body?.immediateSsh);
        const nextState = immediate ? 'idle' : 'stopping';
        einkDevices = einkDevices.map((d) =>
          d.id === devId ? { ...d, pullState: nextState } : d,
        );
        return jsonResponse({
          ok: true,
          deviceId: target.id,
          driver: target.driver,
          pullState: nextState,
          immediateSshExecuted: immediate,
          message: immediate ? '已透過 SSH 立即停止' : '已預約停止',
          updatedAt: '2026-12-14T19:06:00+08:00',
        });
      }
    }

    if (parsedUrl.pathname === '/api/kindle/settings' && method === 'GET') {
      return jsonResponse(kindleSettings);
    }

    if (parsedUrl.pathname === '/api/kindle/settings' && method === 'PATCH') {
      kindleSettings = {
        ...kindleSettings,
        ...(typeof body?.host === 'string' ? { host: body.host } : {}),
        ...(typeof body?.orientation === 'string'
          ? { orientation: body.orientation as 'landscape-right' | 'landscape-left' | 'portrait' }
          : {}),
        ...(typeof body?.frontlight === 'number' ? { frontlight: body.frontlight } : {}),
        ...(typeof body?.hours === 'number' ? { hours: body.hours } : {}),
        ...(typeof body?.autoPushEnabled === 'boolean'
          ? { autoPushEnabled: body.autoPushEnabled }
          : {}),
        ...(typeof body?.autoPushIntervalMinutes === 'number'
          ? { autoPushIntervalMinutes: body.autoPushIntervalMinutes }
          : {}),
        ...(typeof body?.preventSleepOnPush === 'boolean'
          ? { preventSleepOnPush: body.preventSleepOnPush }
          : {}),
        ...(Array.isArray(body?.pullServerUrls)
          ? { pullServerUrls: body.pullServerUrls as string[] }
          : {}),
        ...(typeof body?.pullIntervalSeconds === 'number'
          ? { pullIntervalSeconds: body.pullIntervalSeconds }
          : {}),
        ...(typeof body?.pullNightSleepEnabled === 'boolean'
          ? { pullNightSleepEnabled: body.pullNightSleepEnabled }
          : {}),
        ...(typeof body?.pullNightStartHour === 'number'
          ? { pullNightStartHour: body.pullNightStartHour }
          : {}),
        ...(typeof body?.pullNightEndHour === 'number'
          ? { pullNightEndHour: body.pullNightEndHour }
          : {}),
        ...(typeof body?.pullShowFooterStatus === 'boolean'
          ? { pullShowFooterStatus: body.pullShowFooterStatus }
          : {}),
      };
      return jsonResponse(kindleSettings);
    }

    if (parsedUrl.pathname === '/api/kindle/pull/start' && method === 'POST') {
      const serverUrls = (body?.serverUrls as string[] | undefined) ?? ['http://192.168.50.10:3000'];
      const intervalSeconds = (body?.intervalSeconds as number | undefined) ?? 1800;
      const maxCycles = (body?.maxCycles as number | undefined) ?? 0;
      kindleSettings = {
        ...kindleSettings,
        pullState: 'active',
        pullServerUrls: serverUrls,
        pullIntervalSeconds: intervalSeconds,
        pullHeartbeat: {
          ...kindleSettings.pullHeartbeat,
          lastHeartbeatAt: '2026-12-12T20:04:00+08:00',
          batteryLevel: 96,
          isCharging: false,
          usbOnline: false,
          cycleCount: 1,
          wifiReconnectSeconds: 4,
          expectedNextWakeAt: '2026-12-12T20:34:00+08:00',
          lastAction: 'continue',
          consecutiveSuccesses: 1,
          consecutiveFailures: 0,
        },
      };
      return jsonResponse({
        ok: true,
        host: (body?.host as string | undefined) ?? kindleSettings.host,
        pullState: 'active',
        serverUrls,
        intervalSeconds,
        frontlight: kindleLight,
        maxCycles,
        remoteDir: '/mnt/us/weather-kiosk',
        startedAt: '2026-12-12T20:04:00+08:00',
      });
    }

    if (parsedUrl.pathname === '/api/kindle/pull/stop' && method === 'POST') {
      const immediateSsh = Boolean(body?.immediateSsh);
      kindleSettings = {
        ...kindleSettings,
        pullState: immediateSsh ? 'idle' : 'stopping',
      };
      return jsonResponse({
        ok: true,
        pullState: kindleSettings.pullState,
        immediateSshExecuted: immediateSsh,
        message: immediateSsh ? '已立即停止' : '已預約下次喚醒停止',
        updatedAt: '2026-12-12T20:05:00+08:00',
      });
    }

    if (parsedUrl.pathname === '/api/kindle/status' && method === 'GET') {
      const host = parsedUrl.searchParams.get('host') ?? kindleSettings.host;
      return jsonResponse({
        host,
        connected: true,
        checkedAt: '2026-12-12T20:00:00+08:00',
        firmwareVersion: 'Kindle 5.19.2',
        powerdState: 'active',
        batteryLevel: 89,
        isCharging: true,
        preventScreenSaver: kindleMode === 'kiosk',
        disableScreenOff: kindleMode === 'kiosk',
        frontlight: kindleLight,
        lab126GuiRunning: kindleMode === 'normal',
        mode: kindleMode,
      });
    }

    if (parsedUrl.pathname === '/api/kindle/push' && method === 'POST') {
      const orientation = (body?.orientation as string | undefined) ?? kindleSettings.orientation;
      return jsonResponse({
        ok: true,
        host: (body?.host as string | undefined) ?? kindleSettings.host,
        orientation,
        dimensions: orientation === 'portrait' ? '1236x1648' : '1648x1236',
        bytes: 254000,
        forecastGeneratedAt: '2026-12-12T20:00:00+08:00',
        pushedAt: '2026-12-12T20:01:00+08:00',
      });
    }

    if (parsedUrl.pathname === '/api/kindle/kiosk' && method === 'POST') {
      kindleMode = 'kiosk';
      if (typeof body?.light === 'number') {
        kindleLight = body.light;
      }
      return jsonResponse({
        ok: true,
        host: (body?.host as string | undefined) ?? kindleSettings.host,
        frontlight: kindleLight,
        mode: 'kiosk',
        updatedAt: '2026-12-12T20:01:00+08:00',
      });
    }

    if (parsedUrl.pathname === '/api/kindle/restore' && method === 'POST') {
      kindleMode = 'normal';
      return jsonResponse({
        ok: true,
        host: (body?.host as string | undefined) ?? kindleSettings.host,
        mode: 'normal',
        updatedAt: '2026-12-12T20:02:00+08:00',
      });
    }

    if (parsedUrl.pathname === '/api/kindle/light' && method === 'PATCH') {
      if (typeof body?.light === 'number') {
        kindleLight = body.light;
        kindleSettings = { ...kindleSettings, frontlight: body.light };
      }
      return jsonResponse({
        ok: true,
        host: (body?.host as string | undefined) ?? kindleSettings.host,
        frontlight: kindleLight,
        updatedAt: '2026-12-12T20:03:00+08:00',
      });
    }

    return jsonResponse({ error: { code: 'NOT_FOUND', message: `Unhandled ${urlStr}` } }, 404);
  });

  return { mockFetch, requests };
}

describe('@weather/web - MUI Admin App', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('renders MUI dashboard with summary, segment details, and quick township comparison', async () => {
    const { mockFetch, requests } = createMockBackend();
    globalThis.fetch = mockFetch;

    render(<App />);

    expect(
      await screen.findByText('臺北市大安區・北投區｜19–22°C｜降雨機率 60%，建議攜帶雨具'),
    ).toBeInTheDocument();
    expect(screen.getByText('API 連線正常')).toBeInTheDocument();
    expect(screen.getByText('建議攜帶雨具')).toBeInTheDocument();
    expect(screen.getByText('行程：北投客戶簡報')).toBeInTheDocument();
    expect(screen.getByText('體感 17–21°C')).toBeInTheDocument();
    expect(screen.getByText('體感 17.5°C')).toBeInTheDocument();
    expect(screen.getByText('來源分歧')).toBeInTheDocument();
    expect(screen.getByText('CWA 20% · Open-Meteo 65% (1.4mm)')).toBeInTheDocument();
    expect(screen.getByText('CWA 18–20° · Open-Meteo 17–21°')).toBeInTheDocument();

    // Switch timeline -> table mode
    fireEvent.click(screen.getByRole('button', { name: '明細表格' }));
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByText('體感 17.5°C')).toBeInTheDocument();
    expect(screen.getByText('CWA 20% · Open-Meteo 65% (1.4mm)')).toBeInTheDocument();

    // Quick-compare another township in the same county (臺北市北投區)
    fireEvent.click(screen.getByRole('button', { name: '臺北市北投區' }));
    expect(
      await screen.findByText('臺北市北投區｜18–20°C｜降雨機率 70%，建議攜帶雨具'),
    ).toBeInTheDocument();
    expect(requests.some((req) => req.url === '/api/forecast?locationId=tw-taipei-beitou')).toBe(
      true,
    );
  });

  it('manages default locations, edits schedule events, and updates provider config across MUI views', async () => {
    const { mockFetch, requests } = createMockBackend();
    globalThis.fetch = mockFetch;

    render(<App />);
    await screen.findByText('API 連線正常');

    // 1. Navigate to 預設地區 view and reorder / delete
    const nav = screen.getByRole('navigation', { name: '後台導覽選單' });
    fireEvent.click(within(nav).getAllByText('預設地區')[0]!);
    expect(await screen.findByText('已設定預設地區')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '上移 臺北市北投區' }));
    await waitFor(() => {
      expect(
        requests.some(
          (req) => req.method === 'PATCH' && req.url === '/api/default-locations/dl-beitou',
        ),
      ).toBe(true);
    });

    // 2. Navigate to 日曆行程 view and edit an existing event
    fireEvent.click(within(nav).getAllByText('日曆行程')[0]!);
    expect(await screen.findByText('北投客戶簡報')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '編輯行程 北投客戶簡報' }));
    const dialog = await screen.findByRole('dialog');
    const titleInput = within(dialog).getByLabelText(/行程標題/);
    fireEvent.change(titleInput, { target: { value: '北投高階簡報' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '儲存變更' }));

    expect(await screen.findByText('北投高階簡報')).toBeInTheDocument();
    expect(
      requests.some(
        (req) =>
          req.method === 'PATCH' &&
          req.url === '/api/schedule-events/evt-1' &&
          (req.body as { title?: string })?.title === '北投高階簡報',
      ),
    ).toBe(true);

    // 3. Navigate to 氣象來源 view and update fetchIntervalMinutes & weight
    fireEvent.click(within(nav).getAllByText('氣象來源')[0]!);
    expect(await screen.findByText('中央氣象署 CWA Open Data')).toBeInTheDocument();

    const intervalInput = screen.getByLabelText('快取更新頻率（分鐘）');
    const weightInput = screen.getByLabelText('綜合評估權重 (weight)');
    fireEvent.change(intervalInput, { target: { value: '45' } });
    fireEvent.change(weightInput, { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存設定' }));

    await waitFor(() => {
      expect(
        requests.some(
          (req) =>
            req.method === 'PATCH' &&
            req.url === '/api/providers/cwa' &&
            (req.body as { fetchIntervalMinutes?: number; weight?: number })
              ?.fetchIntervalMinutes === 45 &&
            (req.body as { weight?: number })?.weight === 1.5,
        ),
      ).toBe(true);
    });
  });

  it('manages multi-brand e-ink devices: Kindle controls, adding Kobo (0-100 light + warmth + hot restore), and Generic Pull URL device', async () => {
    const { mockFetch, requests } = createMockBackend();
    globalThis.fetch = mockFetch;

    render(<App />);
    await screen.findByText('API 連線正常');

    const nav = screen.getByRole('navigation', { name: '後台導覽選單' });
    fireEvent.click(within(nav).getAllByText('電子紙裝置')[0]!);

    // Default Kindle device status loaded with per-device USB + Wi-Fi SSH switcher
    expect(await screen.findByText('已連線')).toBeInTheDocument();
    expect(screen.getByText('89%')).toBeInTheDocument();
    expect(screen.getByText('正常閱讀模式')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /USB · kindle-usb/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Wi-Fi · kindle/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /kobo/i })).not.toBeInTheDocument();

    // Preview defaults to landscape-right for kindle-default
    const previewImg = screen.getByRole('img', { name: /Kindle Paperwhite 5 電子紙畫面預覽/ });
    expect(previewImg.getAttribute('src')).toContain('deviceId=kindle-default');
    expect(previewImg.getAttribute('src')).toContain('orientation=landscape-right');

    // Switch orientation to portrait -> save settings
    fireEvent.click(screen.getByRole('button', { name: '直式' }));
    expect(previewImg.getAttribute('src')).toContain('orientation=portrait');

    fireEvent.click(screen.getByRole('button', { name: '儲存顯示設定' }));
    await waitFor(() => {
      expect(
        requests.some(
          (req) =>
            req.method === 'PATCH' &&
            req.url === '/api/eink/devices/kindle-default' &&
            (req.body as { orientation?: string })?.orientation === 'portrait',
        ),
      ).toBe(true);
    });

    // Push display
    fireEvent.click(screen.getByRole('button', { name: '立即推送畫面' }));
    await waitFor(() => {
      expect(
        requests.some(
          (req) =>
            req.method === 'POST' &&
            req.url === '/api/eink/devices/kindle-default/push' &&
            (req.body as { orientation?: string })?.orientation === 'portrait',
        ),
      ).toBe(true);
    });

    // Enter Kiosk mode -> Apply frontlight -> Restore normal mode
    fireEvent.click(screen.getByRole('button', { name: '進入純顯示模式（Kiosk）' }));
    expect(await screen.findByText('純顯示模式 (Kiosk)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '套用前光' }));
    await waitFor(() => {
      expect(
        requests.some((req) => req.method === 'PATCH' && req.url === '/api/eink/devices/kindle-default/light'),
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: '恢復正常閱讀（Restore）' }));
    expect(await screen.findByText('正常閱讀模式')).toBeInTheDocument();

    // Wireless Pull mode start & scheduled stop lifecycle
    expect(screen.getByText('超省電無線 Pull 模式（RTC 深度休眠）')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '啟動無線 Pull 模式' }));
    expect(await screen.findByText('無線 Pull 運作中')).toBeInTheDocument();
    expect(screen.getByText(/96%/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '預約下次喚醒停止' }));
    expect(await screen.findByText('等待下次喚醒停止')).toBeInTheDocument();

    // Add a Kobo Clara 2E device with a custom user-typed SSH alias -> shows ONLY that device's SSH target
    fireEvent.click(screen.getByRole('button', { name: '新增裝置' }));
    const addDialog = await screen.findByRole('dialog');
    const wifiHostInput = within(addDialog).getByLabelText('Wi-Fi SSH 主機');
    fireEvent.change(wifiHostInput, { target: { value: 'kobo-desk' } });
    fireEvent.click(within(addDialog).getByRole('button', { name: '建立裝置' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    expect(
      requests.some(
        (req) =>
          req.method === 'POST' &&
          req.url === '/api/eink/devices' &&
          (req.body as { sshWifiHost?: string; sshHost?: string })?.sshWifiHost === 'kobo-desk' &&
          (req.body as { sshWifiHost?: string; sshHost?: string })?.sshHost === 'kobo-desk',
      ),
    ).toBe(true);
    expect(await screen.findByText('Wi-Fi · kobo-desk')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /USB · kindle-usb/ })).not.toBeInTheDocument();
    expect(await screen.findByText('前光亮度（0–100）')).toBeInTheDocument();
    expect(screen.getByText(/ComfortLight 色溫/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '恢復正常閱讀（熱恢復 ~6s）' })).toBeInTheDocument();
    expect(await screen.findByText('FBInk 就緒')).toBeInTheDocument();
    expect(screen.getByText('ntx-io 就緒')).toBeInTheDocument();

    // Add a Generic Pull device -> SSH controls hidden, dedicated Pull URL card shown
    fireEvent.click(screen.getByRole('button', { name: '新增裝置' }));
    const genericDialog = await screen.findByRole('dialog');
    fireEvent.click(within(genericDialog).getByRole('button', { name: '通用純網址拉圖' }));
    fireEvent.click(within(genericDialog).getByRole('button', { name: '建立裝置' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    expect(await screen.findByText('專屬被動拉圖網址與心跳監控')).toBeInTheDocument();
    expect(screen.getByText(/\/api\/render\/eink\.png\?deviceId=generic-pull-3&mode=pull/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '立即推送畫面' })).not.toBeInTheDocument();
  }, 15_000);

  it('guides beginners to configure CWA API key from dashboard and allows saving/clearing key in ProvidersView', async () => {
    const { mockFetch, requests } = createMockBackend({ cwaApiKeyConfigured: false });
    globalThis.fetch = mockFetch;

    render(<App />);
    await screen.findByText('API 連線正常');

    // Dashboard shows beginner-friendly banner when CWA API key is missing
    const setupButton = await screen.findByRole('button', { name: '前往設定 CWA 授權碼' });
    fireEvent.click(setupButton);

    // Navigates to ProvidersView with API key input and registration link
    expect(await screen.findByText('API 授權碼設定（免重啟即生效）')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /前往氣象資料開放平臺免費申請/ })).toHaveAttribute(
      'href',
      'https://opendata.cwa.gov.tw/',
    );

    const keyInput = screen.getByLabelText('中央氣象署授權碼 (CWA_API_KEY)');
    fireEvent.change(keyInput, { target: { value: 'CWA-DEMO-KEY-9876' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存金鑰' }));

    await waitFor(() => {
      expect(
        requests.some(
          (req) =>
            req.method === 'PATCH' &&
            req.url === '/api/providers/cwa' &&
            (req.body as { apiKey?: string })?.apiKey === 'CWA-DEMO-KEY-9876',
        ),
      ).toBe(true);
    });

    expect(await screen.findByText('授權碼已設定（網頁後台 · CWA-****9876）')).toBeInTheDocument();
    expect(requests.some((req) => req.url.includes('/api/forecast') && req.url.includes('refresh=true'))).toBe(
      true,
    );

    // Clearing the stored key calls PATCH with apiKey: null
    fireEvent.click(screen.getByRole('button', { name: '清除金鑰' }));
    await waitFor(() => {
      expect(
        requests.some(
          (req) =>
            req.method === 'PATCH' &&
            req.url === '/api/providers/cwa' &&
            (req.body as { apiKey?: string | null })?.apiKey === null,
        ),
      ).toBe(true);
    });
    expect(await screen.findByText('尚未設定授權碼')).toBeInTheDocument();
  });
});
