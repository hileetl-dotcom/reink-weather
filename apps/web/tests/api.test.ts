import {
  findTaiwanCountyById,
  findTaiwanTownshipById,
  getEinkDriverCapabilities,
  resolveEinkDeviceDimensions,
} from '@weather/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  buildEinkPreviewUrl,
  buildKindlePreviewUrl,
  createDefaultLocation,
  createEinkDevice,
  createScheduleEvent,
  deleteDefaultLocation,
  deleteEinkDevice,
  deleteScheduleEvent,
  enterKindleKiosk,
  fetchApiHealth,
  fetchDefaultLocations,
  fetchEinkDevices,
  fetchForecast,
  fetchKindleSettings,
  fetchKindleStatus,
  fetchLocations,
  fetchProviders,
  fetchScheduleEvents,
  fetchTownshipsByCounty,
  pushKindleDisplay,
  restoreKindleNormal,
  setEinkDeviceLight,
  setKindleFrontlight,
  startKindlePullMode,
  stopKindlePullMode,
  updateDefaultLocation,
  updateKindleSettings,
  updateProviderConfig,
  updateScheduleEvent,
} from '../src/api.js';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('@weather/web - API client', () => {
  it('parses valid health response', async () => {
    const mockFetch: typeof fetch = async () =>
      jsonResponse({
        status: 'ok',
        service: '@weather/api',
        timestamp: '2026-12-11T14:00:00.000Z',
      });

    const data = await fetchApiHealth(mockFetch);
    expect(data.status).toBe('ok');
    expect(data.service).toBe('@weather/api');
  });

  it('throws ApiClientError with structured code or HTTP status fallback on error', async () => {
    const plainErrorFetch: typeof fetch = async () =>
      new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' });

    await expect(fetchApiHealth(plainErrorFetch)).rejects.toThrow('HTTP 503 Service Unavailable');

    const jsonErrorFetch: typeof fetch = async () =>
      jsonResponse(
        {
          error: {
            code: 'NO_DEFAULT_LOCATION',
            message: 'No default location configured',
          },
        },
        400,
      );

    try {
      await fetchForecast({}, jsonErrorFetch);
      expect.unreachable('Expected fetchForecast to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiClientError);
      const clientErr = error as ApiClientError;
      expect(clientErr.status).toBe(400);
      expect(clientErr.code).toBe('NO_DEFAULT_LOCATION');
      expect(clientErr.message).toBe('No default location configured');
    }
  });

  it('fetches locations and performs default location CRUD', async () => {
    const taipei = findTaiwanCountyById('tw-taipei')!;
    const defaultLoc = {
      id: 'dl-1',
      location: taipei,
      sortOrder: 0,
      isPrimary: true,
      createdAt: '2026-12-11T10:00:00+08:00',
      updatedAt: '2026-12-11T10:00:00+08:00',
    };

    const locationsFetch = vi.fn<typeof fetch>(async () => jsonResponse({ items: [taipei] }));
    const locations = await fetchLocations(locationsFetch);
    expect(locations).toHaveLength(1);
    expect(locationsFetch).toHaveBeenCalledWith('/api/locations', expect.any(Object));

    const daan = findTaiwanTownshipById('tw-taipei-daan')!;
    const townshipsFetch = vi.fn<typeof fetch>(async () => jsonResponse({ items: [daan] }));
    const townships = await fetchTownshipsByCounty('tw-taipei', townshipsFetch);
    expect(townships).toHaveLength(1);
    expect(townships[0]?.township).toBe('大安區');
    expect(townshipsFetch).toHaveBeenCalledWith(
      '/api/locations/tw-taipei/townships',
      expect.any(Object),
    );

    const listFetch = vi.fn<typeof fetch>(async () => jsonResponse({ items: [defaultLoc] }));
    const list = await fetchDefaultLocations(listFetch);
    expect(list[0]!.id).toBe('dl-1');

    const createFetch = vi.fn<typeof fetch>(async () => jsonResponse(defaultLoc, 201));
    const created = await createDefaultLocation(
      { locationId: 'tw-taipei', isPrimary: true },
      createFetch,
    );
    expect(created.location.id).toBe('tw-taipei');
    expect(createFetch).toHaveBeenCalledWith(
      '/api/default-locations',
      expect.objectContaining({ method: 'POST' }),
    );

    const updateFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({ ...defaultLoc, sortOrder: 2 }),
    );
    const updated = await updateDefaultLocation('dl-1', { sortOrder: 2 }, updateFetch);
    expect(updated.sortOrder).toBe(2);
    expect(updateFetch).toHaveBeenCalledWith(
      '/api/default-locations/dl-1',
      expect.objectContaining({ method: 'PATCH' }),
    );

    const deleteFetch = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    await deleteDefaultLocation('dl-1', deleteFetch);
    expect(deleteFetch).toHaveBeenCalledWith(
      '/api/default-locations/dl-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('performs schedule events CRUD and passes query filters', async () => {
    const sampleEvent = {
      id: 'evt-1',
      title: '台中會議',
      startTime: '2026-12-11T12:00:00+08:00',
      endTime: '2026-12-11T16:00:00+08:00',
      locationId: 'tw-taichung',
      source: 'manual' as const,
      updatedAt: '2026-12-11T10:00:00+08:00',
    };

    const listFetch = vi.fn<typeof fetch>(async () => jsonResponse({ items: [sampleEvent] }));
    const events = await fetchScheduleEvents(
      {
        startTime: '2026-12-11T00:00:00+08:00',
        endTime: '2026-12-12T00:00:00+08:00',
        source: 'manual',
      },
      listFetch,
    );
    expect(events).toHaveLength(1);
    const calledUrl = String(listFetch.mock.calls[0]![0]);
    expect(calledUrl).toContain('/api/schedule-events?');
    expect(calledUrl).toContain('source=manual');

    const createFetch = vi.fn<typeof fetch>(async () => jsonResponse(sampleEvent, 201));
    const created = await createScheduleEvent(
      {
        title: '台中會議',
        startTime: sampleEvent.startTime,
        endTime: sampleEvent.endTime,
        locationId: 'tw-taichung',
      },
      createFetch,
    );
    expect(created.title).toBe('台中會議');

    const patchFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({ ...sampleEvent, title: '台中簡報' }),
    );
    const patched = await updateScheduleEvent('evt-1', { title: '台中簡報' }, patchFetch);
    expect(patched.title).toBe('台中簡報');

    const deleteFetch = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    await deleteScheduleEvent('evt-1', deleteFetch);
    expect(deleteFetch).toHaveBeenCalledWith(
      '/api/schedule-events/evt-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('fetches/updates provider configs and queries synthesized forecast with options', async () => {
    const providerConfig = {
      providerId: 'cwa',
      enabled: true,
      fetchIntervalMinutes: 30,
      weight: 1,
    };

    const listProvidersFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({ items: [providerConfig] }),
    );
    const providers = await fetchProviders(listProvidersFetch);
    expect(providers).toHaveLength(1);

    const patchProviderFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({ ...providerConfig, enabled: false }),
    );
    const updatedProvider = await updateProviderConfig('cwa', { enabled: false }, patchProviderFetch);
    expect(updatedProvider.enabled).toBe(false);

    const taipei = findTaiwanCountyById('tw-taipei')!;
    const forecastPayload = {
      generatedAt: '2026-12-11T10:00:00+08:00',
      dateRange: {
        start: '2026-12-11T12:00:00+08:00',
        end: '2026-12-11T18:00:00+08:00',
      },
      resolvedBy: 'default',
      summary: {
        headline: '臺北市｜18–24°C｜降雨機率 70%，建議攜帶雨具',
        locationLabel: '臺北市',
        tempMinC: 18,
        tempMaxC: 24,
        maxRainProbability: 70,
        primaryCondition: 'rain',
        umbrellaRecommended: true,
        advisories: ['降雨機率偏高，外出建議攜帶雨具'],
      },
      segments: [
        {
          location: taipei,
          sourceType: 'default',
          startTime: '2026-12-11T12:00:00+08:00',
          endTime: '2026-12-11T18:00:00+08:00',
          sources: ['cwa'],
          temperature: { minC: 18, maxC: 24 },
          precipitation: { probability: 70 },
          condition: 'rain',
          weatherText: '多雲短暫陣雨',
          confidence: 'medium',
        },
      ],
    };

    const forecastFetch = vi.fn<typeof fetch>(async () => jsonResponse(forecastPayload));
    const forecast = await fetchForecast(
      { locationId: 'tw-taipei', refresh: true },
      forecastFetch,
    );
    expect(forecast.summary.umbrellaRecommended).toBe(true);
    const forecastUrl = String(forecastFetch.mock.calls[0]![0]);
    expect(forecastUrl).toBe('/api/forecast?locationId=tw-taipei&refresh=true');
  });

  it('calls Kindle settings, status, push, kiosk, restore, frontlight endpoints and builds preview URL', async () => {
    const sampleSettings = {
      host: 'kindle-usb',
      orientation: 'landscape-right' as const,
      frontlight: 0,
      hours: 36,
      autoPushEnabled: false,
      autoPushIntervalMinutes: 15,
      preventSleepOnPush: false,
      updatedAt: '2026-12-12T20:00:00+08:00',
      allowedHosts: ['kindle-usb', 'kindle'],
      controlEnabled: true,
    };

    const getSettingsFetch = vi.fn<typeof fetch>(async () => jsonResponse(sampleSettings));
    const settings = await fetchKindleSettings(getSettingsFetch);
    expect(settings.orientation).toBe('landscape-right');

    const patchSettingsFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({ ...sampleSettings, orientation: 'portrait', autoPushEnabled: true }),
    );
    const updatedSettings = await updateKindleSettings(
      { orientation: 'portrait', autoPushEnabled: true },
      patchSettingsFetch,
    );
    expect(updatedSettings.orientation).toBe('portrait');
    expect(patchSettingsFetch).toHaveBeenCalledWith(
      '/api/kindle/settings',
      expect.objectContaining({ method: 'PATCH' }),
    );

    const statusFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        host: 'kindle-usb',
        connected: true,
        checkedAt: '2026-12-12T20:00:00+08:00',
        firmwareVersion: 'Kindle 5.19.2',
        powerdState: 'active',
        batteryLevel: 95,
        isCharging: true,
        preventScreenSaver: true,
        disableScreenOff: true,
        frontlight: 0,
        lab126GuiRunning: false,
        mode: 'kiosk',
      }),
    );
    const status = await fetchKindleStatus('kindle-usb', statusFetch);
    expect(status.mode).toBe('kiosk');
    expect(statusFetch).toHaveBeenCalledWith(
      '/api/kindle/status?host=kindle-usb',
      expect.any(Object),
    );

    const pushFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        ok: true,
        host: 'kindle-usb',
        orientation: 'portrait',
        dimensions: '1236x1648',
        bytes: 204800,
        forecastGeneratedAt: '2026-12-12T20:00:00+08:00',
        pushedAt: '2026-12-12T20:01:00+08:00',
      }),
    );
    const pushed = await pushKindleDisplay({ orientation: 'portrait' }, pushFetch);
    expect(pushed.dimensions).toBe('1236x1648');

    const kioskFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        ok: true,
        host: 'kindle-usb',
        frontlight: 0,
        mode: 'kiosk',
        updatedAt: '2026-12-12T20:01:00+08:00',
      }),
    );
    const kiosk = await enterKindleKiosk({ light: 0, pushAfter: false }, kioskFetch);
    expect(kiosk.mode).toBe('kiosk');

    const restoreFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        ok: true,
        host: 'kindle-usb',
        mode: 'normal',
        updatedAt: '2026-12-12T20:02:00+08:00',
      }),
    );
    const restored = await restoreKindleNormal({ host: 'kindle-usb' }, restoreFetch);
    expect(restored.mode).toBe('normal');

    const lightFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        ok: true,
        host: 'kindle-usb',
        frontlight: 8,
        updatedAt: '2026-12-12T20:03:00+08:00',
      }),
    );
    const light = await setKindleFrontlight({ light: 8 }, lightFetch);
    expect(light.frontlight).toBe(8);

    const previewUrl = buildKindlePreviewUrl({
      orientation: 'landscape-left',
      hours: 24,
      cacheBuster: 123,
    });
    expect(previewUrl).toBe('/api/render/kindle.png?preview=true&orientation=landscape-left&hours=24&t=123');

    const pullStartFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        ok: true,
        host: 'kindle-usb',
        pullState: 'active',
        serverUrls: ['http://192.168.50.10:3000'],
        intervalSeconds: 30,
        frontlight: 0,
        maxCycles: 3,
        remoteDir: '/mnt/us/weather-kiosk',
        startedAt: '2026-12-12T20:04:00+08:00',
      }),
    );
    const pullStart = await startKindlePullMode(
      { serverUrls: ['http://192.168.50.10:3000'], intervalSeconds: 30, maxCycles: 3 },
      pullStartFetch,
    );
    expect(pullStart.pullState).toBe('active');
    expect(pullStartFetch).toHaveBeenCalledWith(
      '/api/kindle/pull/start',
      expect.objectContaining({ method: 'POST' }),
    );

    const pullStopFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        ok: true,
        pullState: 'stopping',
        immediateSshExecuted: false,
        message: '已預約停止',
        updatedAt: '2026-12-12T20:05:00+08:00',
      }),
    );
    const pullStop = await stopKindlePullMode({ immediateSsh: false }, pullStopFetch);
    expect(pullStop.pullState).toBe('stopping');
  });

  it('calls multi-brand e-ink device CRUD, light+warmth, and builds /api/render/eink.png preview URL', async () => {
    const sampleKobo = {
      id: 'kobo-clara',
      name: 'Kobo Clara 2E',
      driver: 'kobo' as const,
      deviceProfileId: 'kobo-clara-2e' as const,
      sshHost: 'kobo',
      orientation: 'landscape-right' as const,
      hours: 36,
      frontlight: 20,
      warmth: 8,
      operationMode: 'push' as const,
      autoPushEnabled: false,
      autoPushIntervalMinutes: 15,
      preventSleepOnPush: false,
      pullState: 'idle' as const,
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
      capabilities: getEinkDriverCapabilities('kobo'),
      effectiveDimensions: resolveEinkDeviceDimensions({ deviceProfileId: 'kobo-clara-2e' }),
      pullOverdue: false,
      pullUrlPath: '/api/render/eink.png?deviceId=kobo-clara&mode=pull',
    };

    const listFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        items: [sampleKobo],
        allowedHosts: ['kindle-usb', 'kindle', 'kobo'],
        controlEnabled: true,
        suggestedServerUrls: ['http://192.168.50.10:3000'],
        defaultDeviceId: 'kobo-clara',
      }),
    );
    const list = await fetchEinkDevices(listFetch);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]!.capabilities.canWarmth).toBe(true);

    const createFetch = vi.fn<typeof fetch>(async () => jsonResponse(sampleKobo, 201));
    const created = await createEinkDevice(
      { name: 'Kobo Clara 2E', driver: 'kobo', sshHost: 'kobo' },
      createFetch,
    );
    expect(created.id).toBe('kobo-clara');

    const lightFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        ok: true,
        deviceId: 'kobo-clara',
        driver: 'kobo',
        host: 'kobo',
        frontlight: 35,
        warmth: 6,
        updatedAt: '2026-12-14T19:01:00+08:00',
      }),
    );
    const light = await setEinkDeviceLight('kobo-clara', { light: 35, warmth: 6 }, lightFetch);
    expect(light.warmth).toBe(6);

    const deleteFetch = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    await deleteEinkDevice('kobo-clara', deleteFetch);
    expect(deleteFetch).toHaveBeenCalledWith(
      '/api/eink/devices/kobo-clara',
      expect.objectContaining({ method: 'DELETE' }),
    );

    expect(
      buildEinkPreviewUrl({
        deviceId: 'kobo-clara',
        orientation: 'landscape-right',
        hours: 36,
        cacheBuster: 99,
      }),
    ).toBe('/api/render/eink.png?deviceId=kobo-clara&preview=true&orientation=landscape-right&hours=36&t=99');
  });
});
