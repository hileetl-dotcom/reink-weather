import type { WeatherProvider } from '@weather/core';
import {
  ApiErrorResponseSchema,
  DefaultLocationSchema,
  DefaultLocationsListResponseSchema,
  LocationsListResponseSchema,
  ProviderConfigSchema,
  ProviderConfigsListResponseSchema,
  ScheduleEventSchema,
  ScheduleEventsListResponseSchema,
  SynthesizedForecastResponseSchema,
  findCwaCountyDatasets,
  findTaiwanCountyById,
  type LocationRef,
  type NormalizedForecastSlot,
} from '@weather/shared';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createSynthesisEngineFromConfig, loadWeatherAppConfig } from '../src/config.js';
import { createWeatherDatabase } from '../src/db/index.js';
import { resolveEffectiveCwaApiKey } from '../src/services/provider-secrets.js';

interface MockProviderController {
  provider: WeatherProvider;
  fetchMock: ReturnType<typeof vi.fn>;
  setFail(message: string | null): void;
}

function createMockProvider(options: {
  id: string;
  name?: string;
  defaultFetchIntervalMinutes?: number;
  slotsByLocationId: Record<string, NormalizedForecastSlot[]>;
  initialFailure?: string | null;
}): MockProviderController {
  let failureMessage: string | null = options.initialFailure ?? null;

  const fetchMock = vi.fn(async (location: LocationRef): Promise<NormalizedForecastSlot[]> => {
    if (failureMessage !== null) {
      throw new Error(failureMessage);
    }
    return options.slotsByLocationId[location.id] ?? [];
  });

  const provider: WeatherProvider = {
    id: options.id,
    name: options.name ?? options.id.toUpperCase(),
    defaultFetchIntervalMinutes: options.defaultFetchIntervalMinutes ?? 30,
    supportsLocation(location: LocationRef): boolean {
      return location.countryCode.toUpperCase() === 'TW';
    },
    getDatasetKey(location: LocationRef): string {
      if (options.id === 'cwa') {
        if (location.township) {
          return findCwaCountyDatasets(location.county)?.threeDay ?? 'F-D0047';
        }
        return 'F-C0032-001';
      }
      return 'default';
    },
    fetchForecast: fetchMock,
  };

  return {
    provider,
    fetchMock,
    setFail(message: string | null) {
      failureMessage = message;
    },
  };
}

function makeSlot(overrides: Partial<NormalizedForecastSlot> & {
  provider: string;
  locationId: string;
  startTime: string;
  endTime: string;
}): NormalizedForecastSlot {
  return {
    temperature: { minC: 18, maxC: 24 },
    precipitation: { probability: 20 },
    weatherCode: 'partly_cloudy',
    weatherText: '晴時多雲',
    fetchedAt: '2026-12-11T10:00:00+08:00',
    ...overrides,
  };
}

const TAIPEI_SLOTS: NormalizedForecastSlot[] = [
  makeSlot({
    provider: 'cwa',
    locationId: 'tw-taipei',
    startTime: '2026-12-11T06:00:00+08:00',
    endTime: '2026-12-11T18:00:00+08:00',
    temperature: { minC: 17, maxC: 22 },
    precipitation: { probability: 70 },
    weatherCode: 'rain',
    weatherText: '陰短暫雨',
  }),
  makeSlot({
    provider: 'cwa',
    locationId: 'tw-taipei',
    startTime: '2026-12-11T18:00:00+08:00',
    endTime: '2026-12-12T06:00:00+08:00',
    temperature: { minC: 15, maxC: 18 },
    precipitation: { probability: 40 },
    weatherCode: 'cloudy',
    weatherText: '多雲',
  }),
];

const TAICHUNG_SLOTS: NormalizedForecastSlot[] = [
  makeSlot({
    provider: 'cwa',
    locationId: 'tw-taichung',
    startTime: '2026-12-11T06:00:00+08:00',
    endTime: '2026-12-11T18:00:00+08:00',
    temperature: { minC: 20, maxC: 28 },
    precipitation: { probability: 10 },
    weatherCode: 'clear',
    weatherText: '晴朗',
  }),
  makeSlot({
    provider: 'cwa',
    locationId: 'tw-taichung',
    startTime: '2026-12-11T18:00:00+08:00',
    endTime: '2026-12-12T06:00:00+08:00',
    temperature: { minC: 18, maxC: 22 },
    precipitation: { probability: 10 },
    weatherCode: 'partly_cloudy',
    weatherText: '晴時多雲',
  }),
];

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

describe('@weather/api - REST API integration (offline)', () => {
  it('GET /api/locations returns all 22 Taiwan counties', async () => {
    const db = createWeatherDatabase({ path: ':memory:' });
    const app = createApp({ db });

    const res = await app.request('/api/locations');
    expect(res.status).toBe(200);

    const body = LocationsListResponseSchema.parse(await res.json());
    expect(body.items).toHaveLength(22);
    expect(body.items.some((loc) => loc.id === 'tw-taipei')).toBe(true);

    db.close();
  });

  it('supports full CRUD, primary switch, auto-promotion, and error mapping on /api/default-locations', async () => {
    const db = createWeatherDatabase({ path: ':memory:' });
    const app = createApp({ db });

    // Create first default location via locationId -> auto-becomes primary
    const createRes1 = await app.request(
      '/api/default-locations',
      jsonInit('POST', { locationId: 'tw-taipei' }),
    );
    expect(createRes1.status).toBe(201);
    const loc1 = DefaultLocationSchema.parse(await createRes1.json());
    expect(loc1.location.id).toBe('tw-taipei');
    expect(loc1.isPrimary).toBe(true);

    // Duplicate locationId -> 409 Conflict
    const dupRes = await app.request(
      '/api/default-locations',
      jsonInit('POST', { locationId: 'tw-taipei' }),
    );
    expect(dupRes.status).toBe(409);
    const dupErr = ApiErrorResponseSchema.parse(await dupRes.json());
    expect(dupErr.error.code).toBe('DUPLICATE_RECORD');

    // Unknown locationId -> 404
    const unknownLocRes = await app.request(
      '/api/default-locations',
      jsonInit('POST', { locationId: 'tw-atlantis' }),
    );
    expect(unknownLocRes.status).toBe(404);

    // Create second location via full LocationRef
    const taichung = findTaiwanCountyById('tw-taichung')!;
    const createRes2 = await app.request(
      '/api/default-locations',
      jsonInit('POST', { location: taichung, isPrimary: false, sortOrder: 5 }),
    );
    expect(createRes2.status).toBe(201);
    const loc2 = DefaultLocationSchema.parse(await createRes2.json());
    expect(loc2.isPrimary).toBe(false);
    expect(loc2.sortOrder).toBe(5);

    // List default locations (primary first)
    const listRes = await app.request('/api/default-locations');
    expect(listRes.status).toBe(200);
    const listed = DefaultLocationsListResponseSchema.parse(await listRes.json());
    expect(listed.items.map((item) => item.location.id)).toEqual(['tw-taipei', 'tw-taichung']);

    // PATCH to switch primary to Taichung
    const patchRes = await app.request(
      `/api/default-locations/${loc2.id}`,
      jsonInit('PATCH', { isPrimary: true, sortOrder: 1 }),
    );
    expect(patchRes.status).toBe(200);
    const patched = DefaultLocationSchema.parse(await patchRes.json());
    expect(patched.isPrimary).toBe(true);
    expect(patched.sortOrder).toBe(1);

    const listAfterPatch = DefaultLocationsListResponseSchema.parse(
      await (await app.request('/api/default-locations')).json(),
    );
    expect(listAfterPatch.items[0]!.location.id).toBe('tw-taichung');
    expect(listAfterPatch.items[0]!.isPrimary).toBe(true);
    expect(listAfterPatch.items[1]!.isPrimary).toBe(false);

    // DELETE current primary -> auto-promotes Taipei back to primary
    const delRes = await app.request(`/api/default-locations/${loc2.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(204);

    const listAfterDelete = DefaultLocationsListResponseSchema.parse(
      await (await app.request('/api/default-locations')).json(),
    );
    expect(listAfterDelete.items).toHaveLength(1);
    expect(listAfterDelete.items[0]!.location.id).toBe('tw-taipei');
    expect(listAfterDelete.items[0]!.isPrimary).toBe(true);

    // DELETE non-existent -> 404
    const delMissing = await app.request('/api/default-locations/non-existent', {
      method: 'DELETE',
    });
    expect(delMissing.status).toBe(404);

    // Invalid JSON -> 400
    const badJson = await app.request('/api/default-locations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    expect(badJson.status).toBe(400);
    expect(ApiErrorResponseSchema.parse(await badJson.json()).error.code).toBe('INVALID_JSON');

    db.close();
  });

  it('supports full CRUD and range/source filtering on /api/schedule-events', async () => {
    const db = createWeatherDatabase({ path: ':memory:' });
    const app = createApp({ db });

    const createManualRes = await app.request(
      '/api/schedule-events',
      jsonInit('POST', {
        title: '台中客戶會議',
        startTime: '2026-12-11T12:00:00+08:00',
        endTime: '2026-12-11T16:00:00+08:00',
        locationId: 'tw-taichung',
        rawLocationText: '台中高鐵站',
      }),
    );
    expect(createManualRes.status).toBe(201);
    const manualEvent = ScheduleEventSchema.parse(await createManualRes.json());
    expect(manualEvent.source).toBe('manual');

    const createGcalRes = await app.request(
      '/api/schedule-events',
      jsonInit('POST', {
        title: '高雄出差',
        startTime: '2026-12-13T09:00:00+08:00',
        endTime: '2026-12-13T18:00:00+08:00',
        locationId: 'tw-kaohsiung',
        source: 'google_calendar',
        externalEventId: 'gcal-evt-001',
      }),
    );
    expect(createGcalRes.status).toBe(201);

    // Duplicate externalEventId -> 409
    const dupGcalRes = await app.request(
      '/api/schedule-events',
      jsonInit('POST', {
        title: '重複匯入',
        startTime: '2026-12-13T09:00:00+08:00',
        endTime: '2026-12-13T18:00:00+08:00',
        source: 'google_calendar',
        externalEventId: 'gcal-evt-001',
      }),
    );
    expect(dupGcalRes.status).toBe(409);

    // Invalid time range -> 400
    const badRangeRes = await app.request(
      '/api/schedule-events',
      jsonInit('POST', {
        title: '時間顛倒',
        startTime: '2026-12-11T16:00:00+08:00',
        endTime: '2026-12-11T12:00:00+08:00',
      }),
    );
    expect(badRangeRes.status).toBe(400);

    // Filter by range
    const rangeRes = await app.request(
      '/api/schedule-events?startTime=2026-12-11T00:00:00%2B08:00&endTime=2026-12-12T00:00:00%2B08:00',
    );
    expect(rangeRes.status).toBe(200);
    const rangeList = ScheduleEventsListResponseSchema.parse(await rangeRes.json());
    expect(rangeList.items).toHaveLength(1);
    expect(rangeList.items[0]!.id).toBe(manualEvent.id);

    // Filter by source
    const gcalListRes = await app.request('/api/schedule-events?source=google_calendar');
    expect(gcalListRes.status).toBe(200);
    const gcalList = ScheduleEventsListResponseSchema.parse(await gcalListRes.json());
    expect(gcalList.items).toHaveLength(1);
    expect(gcalList.items[0]!.title).toBe('高雄出差');

    // Invalid source query -> 400
    const badSourceRes = await app.request('/api/schedule-events?source=outlook');
    expect(badSourceRes.status).toBe(400);

    // PATCH update including clearing locationId with null
    const patchRes = await app.request(
      `/api/schedule-events/${manualEvent.id}`,
      jsonInit('PATCH', {
        title: '台中高鐵會談',
        locationId: null,
      }),
    );
    expect(patchRes.status).toBe(200);
    const patched = ScheduleEventSchema.parse(await patchRes.json());
    expect(patched.title).toBe('台中高鐵會談');
    expect(patched.locationId).toBeUndefined();
    expect(patched.rawLocationText).toBe('台中高鐵站');

    // DELETE
    const deleteRes = await app.request(`/api/schedule-events/${manualEvent.id}`, {
      method: 'DELETE',
    });
    expect(deleteRes.status).toBe(204);

    const deleteAgainRes = await app.request(`/api/schedule-events/${manualEvent.id}`, {
      method: 'DELETE',
    });
    expect(deleteAgainRes.status).toBe(404);

    db.close();
  });

  it('lists seeded provider configs and updates them via PATCH /api/providers/:providerId', async () => {
    const db = createWeatherDatabase({ path: ':memory:' });
    const mockCwa = createMockProvider({
      id: 'cwa',
      slotsByLocationId: { 'tw-taipei': TAIPEI_SLOTS },
    });
    const app = createApp({ db, providers: [mockCwa.provider] });

    const listRes = await app.request('/api/providers');
    expect(listRes.status).toBe(200);
    const listed = ProviderConfigsListResponseSchema.parse(await listRes.json());
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      providerId: 'cwa',
      enabled: true,
      fetchIntervalMinutes: 30,
      weight: 1,
    });

    const patchRes = await app.request(
      '/api/providers/cwa',
      jsonInit('PATCH', { enabled: false, fetchIntervalMinutes: 60, weight: 1.5 }),
    );
    expect(patchRes.status).toBe(200);
    const updated = ProviderConfigSchema.parse(await patchRes.json());
    expect(updated).toMatchObject({
      providerId: 'cwa',
      enabled: false,
      fetchIntervalMinutes: 60,
      weight: 1.5,
    });

    const missingRes = await app.request('/api/providers/unknown', jsonInit('PATCH', { enabled: true }));
    expect(missingRes.status).toBe(404);

    const invalidRes = await app.request(
      '/api/providers/cwa',
      jsonInit('PATCH', { fetchIntervalMinutes: 0 }),
    );
    expect(invalidRes.status).toBe(400);

    db.close();
  });

  it('GET /api/forecast handles missing default, default fallback, and cross-county schedule segmentation', async () => {
    const fixedNow = new Date('2026-12-11T06:00:00+08:00');
    const now = () => fixedNow;
    const db = createWeatherDatabase({ path: ':memory:', now });
    const mockCwa = createMockProvider({
      id: 'cwa',
      slotsByLocationId: {
        'tw-taipei': TAIPEI_SLOTS,
        'tw-taichung': TAICHUNG_SLOTS,
      },
    });
    const app = createApp({ db, providers: [mockCwa.provider], now });

    // No default location yet -> 400 NO_DEFAULT_LOCATION
    const noDefaultRes = await app.request('/api/forecast');
    expect(noDefaultRes.status).toBe(400);
    expect(ApiErrorResponseSchema.parse(await noDefaultRes.json()).error.code).toBe(
      'NO_DEFAULT_LOCATION',
    );

    // Unknown locationId override -> 404
    const unknownOverrideRes = await app.request('/api/forecast?locationId=tw-unknown');
    expect(unknownOverrideRes.status).toBe(404);

    // Add Taipei as primary default
    await app.request('/api/default-locations', jsonInit('POST', { locationId: 'tw-taipei' }));

    // Query without schedule events -> default fallback
    const defaultRes = await app.request(
      '/api/forecast?startTime=2026-12-11T06:00:00%2B08:00&endTime=2026-12-12T06:00:00%2B08:00',
    );
    expect(defaultRes.status).toBe(200);
    const defaultForecast = SynthesizedForecastResponseSchema.parse(await defaultRes.json());
    expect(defaultForecast.resolvedBy).toBe('default');
    expect(defaultForecast.summary.locationLabel).toBe('臺北市');
    expect(defaultForecast.summary.umbrellaRecommended).toBe(true);
    expect(defaultForecast.summary.maxRainProbability).toBe(70);
    expect(defaultForecast.segments).toHaveLength(2);
    expect(mockCwa.fetchMock).toHaveBeenCalledTimes(1);

    // Add a Taichung schedule event using rawLocationText only ("台中高鐵站")
    await app.request(
      '/api/schedule-events',
      jsonInit('POST', {
        title: '台中高鐵會議',
        startTime: '2026-12-11T12:00:00+08:00',
        endTime: '2026-12-11T18:00:00+08:00',
        rawLocationText: '台中高鐵站',
      }),
    );

    // Query same window -> Taipei morning (cache hit!), Taichung afternoon (fetched once!), Taipei night (cache hit!)
    const mixedRes = await app.request(
      '/api/forecast?startTime=2026-12-11T06:00:00%2B08:00&endTime=2026-12-12T06:00:00%2B08:00',
    );
    expect(mixedRes.status).toBe(200);
    const mixedForecast = SynthesizedForecastResponseSchema.parse(await mixedRes.json());
    expect(mixedForecast.resolvedBy).toBe('mixed');
    expect(mixedForecast.summary.locationLabel).toBe('臺北市 → 臺中市');
    expect(mixedForecast.segments).toHaveLength(3);
    expect(mixedForecast.segments[0]).toMatchObject({
      sourceType: 'default',
      location: { id: 'tw-taipei' },
    });
    expect(mixedForecast.segments[1]).toMatchObject({
      sourceType: 'schedule',
      matchedEventTitle: '台中高鐵會議',
      location: { id: 'tw-taichung' },
    });
    expect(mixedForecast.segments[2]).toMatchObject({
      sourceType: 'default',
      location: { id: 'tw-taipei' },
    });

    // Taipei was served from cache; only Taichung triggered a second provider call
    expect(mockCwa.fetchMock).toHaveBeenCalledTimes(2);

    db.close();
  });

  it('respects forecast cache TTL, supports refresh=true, and falls back to stale cache on upstream error', async () => {
    let currentTime = new Date('2026-12-11T06:00:00+08:00');
    const now = () => currentTime;
    const db = createWeatherDatabase({ path: ':memory:', now });
    const mockCwa = createMockProvider({
      id: 'cwa',
      defaultFetchIntervalMinutes: 30,
      slotsByLocationId: { 'tw-taipei': TAIPEI_SLOTS },
    });
    const app = createApp({ db, providers: [mockCwa.provider], now });

    await app.request('/api/default-locations', jsonInit('POST', { locationId: 'tw-taipei' }));

    const queryUrl =
      '/api/forecast?startTime=2026-12-11T06:00:00%2B08:00&endTime=2026-12-12T06:00:00%2B08:00';

    // 1st call -> fetches from provider and caches
    const res1 = await app.request(queryUrl);
    expect(res1.status).toBe(200);
    expect(mockCwa.fetchMock).toHaveBeenCalledTimes(1);

    const providerAfterFirst = db.providerConfigs.getById('cwa')!;
    expect(providerAfterFirst.lastFetchedAt).toBe('2026-12-11T06:00:00+08:00');
    expect(providerAfterFirst.lastError).toBeUndefined();

    // 2nd call 10 minutes later -> cache hit, NO upstream call
    currentTime = new Date('2026-12-11T06:10:00+08:00');
    const res2 = await app.request(queryUrl);
    expect(res2.status).toBe(200);
    expect(mockCwa.fetchMock).toHaveBeenCalledTimes(1);

    // 3rd call with refresh=true -> bypasses cache and fetches again
    const res3 = await app.request(`${queryUrl}&refresh=true`);
    expect(res3.status).toBe(200);
    expect(mockCwa.fetchMock).toHaveBeenCalledTimes(2);

    // Advance clock past 30-minute TTL and simulate upstream failure -> stale-while-error fallback!
    currentTime = new Date('2026-12-11T07:00:00+08:00');
    mockCwa.setFail('CWA API returned HTTP 503');

    const res4 = await app.request(queryUrl);
    expect(res4.status).toBe(200);
    const staleForecast = SynthesizedForecastResponseSchema.parse(await res4.json());
    expect(staleForecast.segments).toHaveLength(2);
    expect(mockCwa.fetchMock).toHaveBeenCalledTimes(3);

    // Provider status preserves lastFetchedAt and records lastError
    const providerAfterFail = db.providerConfigs.getById('cwa')!;
    expect(providerAfterFail.lastFetchedAt).toBe('2026-12-11T06:10:00+08:00');
    expect(providerAfterFail.lastError).toContain('CWA API returned HTTP 503');

    db.close();
  });

  it('maps upstream failures (502), multi-provider degradation (200), disabled providers (503), and invalid query (400)', async () => {
    const fixedNow = new Date('2026-12-11T06:00:00+08:00');
    const now = () => fixedNow;
    const db = createWeatherDatabase({ path: ':memory:', now });

    const failingCwa = createMockProvider({
      id: 'cwa',
      slotsByLocationId: {},
      initialFailure: 'CWA upstream timeout',
    });
    const backupProvider = createMockProvider({
      id: 'open-meteo',
      slotsByLocationId: {
        'tw-taipei': [
          makeSlot({
            provider: 'open-meteo',
            locationId: 'tw-taipei',
            startTime: '2026-12-11T06:00:00+08:00',
            endTime: '2026-12-11T18:00:00+08:00',
            temperature: { minC: 19, maxC: 25 },
            precipitation: { probability: 30 },
            weatherCode: 'cloudy',
            weatherText: '多雲',
          }),
        ],
      },
    });

    const app = createApp({
      db,
      providers: [failingCwa.provider, backupProvider.provider],
      now,
    });

    await app.request('/api/default-locations', jsonInit('POST', { locationId: 'tw-taipei' }));

    const queryUrl =
      '/api/forecast?startTime=2026-12-11T06:00:00%2B08:00&endTime=2026-12-11T18:00:00%2B08:00';

    // 1. Multi-provider graceful degradation: cwa fails, open-meteo succeeds -> 200
    const degradedRes = await app.request(queryUrl);
    expect(degradedRes.status).toBe(200);
    const degradedForecast = SynthesizedForecastResponseSchema.parse(await degradedRes.json());
    expect(degradedForecast.segments[0]!.sources).toEqual(['open-meteo']);
    expect(db.providerConfigs.getById('cwa')?.lastError).toBe('CWA upstream timeout');
    expect(db.providerConfigs.getById('open-meteo')?.lastFetchedAt).toBe(
      '2026-12-11T06:00:00+08:00',
    );

    // 2. Disable open-meteo -> only failing cwa remains with no cache -> 502 UPSTREAM_PROVIDER_ERROR
    await app.request('/api/providers/open-meteo', jsonInit('PATCH', { enabled: false }));
    const failedRes = await app.request(queryUrl);
    expect(failedRes.status).toBe(502);
    const failedErr = ApiErrorResponseSchema.parse(await failedRes.json());
    expect(failedErr.error.code).toBe('UPSTREAM_PROVIDER_ERROR');

    // 3. Disable cwa too -> all providers disabled -> 503 NO_AVAILABLE_PROVIDERS
    await app.request('/api/providers/cwa', jsonInit('PATCH', { enabled: false }));
    const unavailableRes = await app.request(queryUrl);
    expect(unavailableRes.status).toBe(503);
    expect(ApiErrorResponseSchema.parse(await unavailableRes.json()).error.code).toBe(
      'NO_AVAILABLE_PROVIDERS',
    );

    // 4. Invalid time range -> 400 INVALID_TIME_RANGE
    const invalidTimeRes = await app.request(
      '/api/forecast?startTime=2026-12-12T00:00:00%2B08:00&endTime=2026-12-11T00:00:00%2B08:00',
    );
    expect(invalidTimeRes.status).toBe(400);
    expect(ApiErrorResponseSchema.parse(await invalidTimeRes.json()).error.code).toBe(
      'INVALID_TIME_RANGE',
    );

    // 5. Unknown route -> 404 structured JSON
    const notFoundRes = await app.request('/api/does-not-exist');
    expect(notFoundRes.status).toBe(404);
    expect(ApiErrorResponseSchema.parse(await notFoundRes.json()).error.code).toBe('NOT_FOUND');

    db.close();
  });

  it('supports township location catalog endpoints, township CRUD/forecast, and separate county/township cache datasets', async () => {
    const fixedNow = new Date('2026-12-11T12:00:00+08:00');
    const now = () => fixedNow;
    const db = createWeatherDatabase({ path: ':memory:', now });

    const daanSlots: NormalizedForecastSlot[] = [
      makeSlot({
        provider: 'cwa',
        locationId: 'tw-taipei-daan',
        startTime: '2026-12-11T12:00:00+08:00',
        endTime: '2026-12-11T15:00:00+08:00',
        temperature: { minC: 20, maxC: 20, apparentC: 20 },
        precipitation: { probability: 60 },
        weatherCode: 'rain',
        weatherText: '短暫陣雨',
      }),
      makeSlot({
        provider: 'cwa',
        locationId: 'tw-taipei-daan',
        startTime: '2026-12-11T15:00:00+08:00',
        endTime: '2026-12-11T18:00:00+08:00',
        temperature: { minC: 20, maxC: 20, apparentC: 20 },
        precipitation: { probability: 20 },
        weatherCode: 'cloudy',
        weatherText: '陰',
      }),
    ];
    const beitouSlots: NormalizedForecastSlot[] = [
      makeSlot({
        provider: 'cwa',
        locationId: 'tw-taipei-beitou',
        startTime: '2026-12-11T12:00:00+08:00',
        endTime: '2026-12-11T15:00:00+08:00',
        temperature: { minC: 19, maxC: 19, apparentC: 19 },
        precipitation: { probability: 60 },
        weatherCode: 'rain',
        weatherText: '短暫陣雨',
      }),
      makeSlot({
        provider: 'cwa',
        locationId: 'tw-taipei-beitou',
        startTime: '2026-12-11T15:00:00+08:00',
        endTime: '2026-12-11T18:00:00+08:00',
        temperature: { minC: 19, maxC: 19, apparentC: 19 },
        precipitation: { probability: 30 },
        weatherCode: 'rain',
        weatherText: '短暫陣雨',
      }),
    ];

    const mockCwa = createMockProvider({
      id: 'cwa',
      slotsByLocationId: {
        'tw-taipei': TAIPEI_SLOTS,
        'tw-taipei-daan': daanSlots,
        'tw-taipei-beitou': beitouSlots,
      },
    });
    const app = createApp({ db, providers: [mockCwa.provider], now });

    // 1. Location catalog endpoints
    const taipeiTownshipsRes = await app.request('/api/locations/tw-taipei/townships');
    expect(taipeiTownshipsRes.status).toBe(200);
    const taipeiTownships = LocationsListResponseSchema.parse(await taipeiTownshipsRes.json());
    expect(taipeiTownships.items).toHaveLength(12);
    expect(taipeiTownships.items.some((t) => t.id === 'tw-taipei-daan')).toBe(true);

    const allTownshipsRes = await app.request('/api/locations?level=township');
    expect(allTownshipsRes.status).toBe(200);
    expect(LocationsListResponseSchema.parse(await allTownshipsRes.json()).items).toHaveLength(368);

    const filteredTownshipsRes = await app.request(
      '/api/locations?level=township&countyId=tw-taipei',
    );
    expect(filteredTownshipsRes.status).toBe(200);
    expect(
      LocationsListResponseSchema.parse(await filteredTownshipsRes.json()).items,
    ).toHaveLength(12);

    const allLocsRes = await app.request('/api/locations?level=all');
    expect(allLocsRes.status).toBe(200);
    expect(LocationsListResponseSchema.parse(await allLocsRes.json()).items).toHaveLength(390);

    expect((await app.request('/api/locations/tw-unknown/townships')).status).toBe(404);
    expect((await app.request('/api/locations?level=invalid')).status).toBe(400);

    // 2. Add township default location (臺北市大安區)
    const createDefaultRes = await app.request(
      '/api/default-locations',
      jsonInit('POST', { locationId: 'tw-taipei-daan', isPrimary: true }),
    );
    expect(createDefaultRes.status).toBe(201);
    const createdDefault = DefaultLocationSchema.parse(await createDefaultRes.json());
    expect(createdDefault.location.id).toBe('tw-taipei-daan');
    expect(createdDefault.location.township).toBe('大安區');

    // 3. Add same-county schedule event in 北投區 via free-text address
    const createEventRes = await app.request(
      '/api/schedule-events',
      jsonInit('POST', {
        title: '北投泡湯會議',
        startTime: '2026-12-11T15:00:00+08:00',
        endTime: '2026-12-11T18:00:00+08:00',
        rawLocationText: '台北市北投區光明路',
      }),
    );
    expect(createEventRes.status).toBe(201);

    // 4. Query forecast -> 大安區 (12:00-15:00) + 北投區 (15:00-18:00)
    const forecastRes = await app.request(
      '/api/forecast?startTime=2026-12-11T12:00:00%2B08:00&endTime=2026-12-11T18:00:00%2B08:00',
    );
    expect(forecastRes.status).toBe(200);
    const forecast = SynthesizedForecastResponseSchema.parse(await forecastRes.json());
    expect(forecast.resolvedBy).toBe('mixed');
    expect(forecast.summary.locationLabel).toBe('臺北市大安區 → 臺北市北投區');
    expect(forecast.segments).toHaveLength(2);
    expect(forecast.segments[0]?.location.id).toBe('tw-taipei-daan');
    expect(forecast.segments[1]?.location.id).toBe('tw-taipei-beitou');
    expect(forecast.segments[1]?.precipitation.probability).toBe(30);

    // 5. Query county-level override (?locationId=tw-taipei) and verify distinct dataset keys in forecast_cache
    const countyRes = await app.request(
      '/api/forecast?locationId=tw-taipei&startTime=2026-12-11T12:00:00%2B08:00&endTime=2026-12-11T15:00:00%2B08:00',
    );
    expect(countyRes.status).toBe(200);

    const daanCache = db.forecastCache.getValid(
      { provider: 'cwa', dataset: 'F-D0047-061', locationKey: 'tw-taipei-daan' },
      fixedNow,
    );
    const beitouCache = db.forecastCache.getValid(
      { provider: 'cwa', dataset: 'F-D0047-061', locationKey: 'tw-taipei-beitou' },
      fixedNow,
    );
    const countyCache = db.forecastCache.getValid(
      { provider: 'cwa', dataset: 'F-C0032-001', locationKey: 'tw-taipei' },
      fixedNow,
    );
    expect(daanCache?.slots).toHaveLength(2);
    expect(beitouCache?.slots).toHaveLength(2);
    expect(countyCache?.slots).toHaveLength(2);

    db.close();
  });

  it('parses optional SYNTHESIS_* and OPEN_METEO_* env vars with safe defaults and fallbacks', () => {
    const defaults = loadWeatherAppConfig({});
    expect(defaults.cwaTownshipMode).toBe('3d');
    expect(defaults.openMeteo).toEqual({ model: 'best_match', drizzleMaxMm: 0.3 });
    expect(defaults.synthesis.primaryProviderId).toBe('cwa');
    expect(defaults.synthesis.confidenceThresholds).toMatchObject({
      mediumTempSpreadC: 3,
      lowTempSpreadC: 5,
      mediumProbabilitySpread: 25,
      lowProbabilitySpread: 40,
      conflictDryMaxPop: 30,
      conflictWetMinPop: 60,
      effectiveRainMinMm: 0.3,
    });
    expect(defaults.synthesis.advisoryThresholds).toMatchObject({
      corroboratorUmbrellaProbabilityThreshold: 50,
      effectiveRainMinMm: 0.3,
    });
    expect(defaults.synthesis.smartDayFocus).toEqual({
      switchToTomorrowHour: 21,
      overnightEndHour: 6,
    });
    expect(defaults.maintenance).toEqual({
      scheduleEventRetentionDays: 7,
    });

    const custom = loadWeatherAppConfig({
      CWA_TOWNSHIP_MODE: '3d+7d',
      OPEN_METEO_MODEL: 'ecmwf_ifs025',
      OPEN_METEO_DRIZZLE_MAX_MM: '0.5',
      SYNTHESIS_PRIMARY_PROVIDER: 'none',
      SYNTHESIS_CONFIDENCE_MEDIUM_TEMP_C: '2.5',
      SYNTHESIS_CONFIDENCE_LOW_TEMP_C: '6',
      SYNTHESIS_CONFIDENCE_MEDIUM_POP: '20',
      SYNTHESIS_CONFIDENCE_LOW_POP: '45',
      SYNTHESIS_CONFIDENCE_CONFLICT_DRY_POP: '25',
      SYNTHESIS_CONFIDENCE_CONFLICT_WET_POP: '55',
      SYNTHESIS_CORROBORATOR_UMBRELLA_POP: '45',
      SYNTHESIS_TOMORROW_SWITCH_HOUR: '20',
      SYNTHESIS_OVERNIGHT_END_HOUR: '7',
      SCHEDULE_EVENT_RETENTION_DAYS: '14',
    });
    expect(custom.cwaTownshipMode).toBe('3d+7d');
    expect(custom.openMeteo).toEqual({ model: 'ecmwf_ifs025', drizzleMaxMm: 0.5 });
    expect(custom.synthesis.primaryProviderId).toBeNull();
    expect(custom.synthesis.confidenceThresholds.effectiveRainMinMm).toBe(0.5);
    expect(custom.synthesis.advisoryThresholds.corroboratorUmbrellaProbabilityThreshold).toBe(45);
    expect(custom.synthesis.smartDayFocus).toEqual({
      switchToTomorrowHour: 20,
      overnightEndHour: 7,
    });
    expect(custom.maintenance.scheduleEventRetentionDays).toBe(14);

    const disabledRetention = loadWeatherAppConfig({
      SCHEDULE_EVENT_RETENTION_DAYS: '0',
    });
    expect(disabledRetention.maintenance.scheduleEventRetentionDays).toBe(0);

    const invalidFallback = loadWeatherAppConfig({
      OPEN_METEO_DRIZZLE_MAX_MM: '-5',
      SYNTHESIS_PRIMARY_PROVIDER: '',
      SYNTHESIS_CONFIDENCE_MEDIUM_TEMP_C: 'not-a-number',
      SYNTHESIS_CONFIDENCE_LOW_POP: '150',
      SYNTHESIS_CORROBORATOR_UMBRELLA_POP: 'NaN',
      SYNTHESIS_TOMORROW_SWITCH_HOUR: '99',
      SYNTHESIS_OVERNIGHT_END_HOUR: '-1',
      SCHEDULE_EVENT_RETENTION_DAYS: '3.5',
    });
    expect(invalidFallback.openMeteo.drizzleMaxMm).toBe(0.3);
    expect(invalidFallback.synthesis.primaryProviderId).toBeNull();
    expect(invalidFallback.synthesis.confidenceThresholds.mediumTempSpreadC).toBe(3);
    expect(invalidFallback.synthesis.confidenceThresholds.lowProbabilitySpread).toBe(40);
    expect(invalidFallback.synthesis.advisoryThresholds.corroboratorUmbrellaProbabilityThreshold).toBe(50);
    expect(invalidFallback.synthesis.smartDayFocus).toEqual({
      switchToTomorrowHour: 21,
      overnightEndHour: 6,
    });
    expect(invalidFallback.maintenance.scheduleEventRetentionDays).toBe(7);
    expect(
      loadWeatherAppConfig({ SCHEDULE_EVENT_RETENTION_DAYS: '-2' }).maintenance
        .scheduleEventRetentionDays,
    ).toBe(7);
    expect(
      loadWeatherAppConfig({ SCHEDULE_EVENT_RETENTION_DAYS: 'abc' }).maintenance
        .scheduleEventRetentionDays,
    ).toBe(7);
  });

  it('supports dual-provider A+B corroboration fusion and single-provider disable fallback via /api/providers', async () => {
    const fixedNow = new Date('2026-12-13T08:00:00+08:00');
    const now = () => fixedNow;
    const db = createWeatherDatabase({ path: ':memory:', now });

    const cwaSlots: NormalizedForecastSlot[] = [
      makeSlot({
        provider: 'cwa',
        locationId: 'tw-taipei-daan',
        startTime: '2026-12-13T09:00:00+08:00',
        endTime: '2026-12-13T12:00:00+08:00',
        temperature: { minC: 20, maxC: 22, apparentC: 21 },
        precipitation: { probability: 20 },
        weatherCode: 'cloudy',
        weatherText: '多雲',
      }),
    ];

    const openMeteoSlots: NormalizedForecastSlot[] = [
      makeSlot({
        provider: 'open-meteo',
        locationId: 'tw-taipei-daan',
        startTime: '2026-12-13T09:00:00+08:00',
        endTime: '2026-12-13T12:00:00+08:00',
        temperature: { minC: 19, maxC: 21, apparentC: 19.5 },
        precipitation: { probability: 65, amountMm: 1.4 },
        weatherCode: 'rain',
        weatherText: '短暫陣雨',
      }),
    ];

    const mockCwa = createMockProvider({
      id: 'cwa',
      slotsByLocationId: { 'tw-taipei-daan': cwaSlots },
    });
    const mockOpenMeteo = createMockProvider({
      id: 'open-meteo',
      name: 'Open-Meteo',
      slotsByLocationId: { 'tw-taipei-daan': openMeteoSlots },
    });

    const config = loadWeatherAppConfig({});
    const synthesisEngine = createSynthesisEngineFromConfig(config, now);
    const app = createApp({
      db,
      providers: [mockCwa.provider, mockOpenMeteo.provider],
      synthesisEngine,
      now,
    });

    // Both providers auto-seeded into SQLite provider_configs
    const providersRes = await app.request('/api/providers');
    expect(providersRes.status).toBe(200);
    const providerList = ProviderConfigsListResponseSchema.parse(await providersRes.json());
    expect(providerList.items.map((item) => item.providerId).sort()).toEqual(['cwa', 'open-meteo']);

    await app.request(
      '/api/default-locations',
      jsonInit('POST', { locationId: 'tw-taipei-daan', isPrimary: true }),
    );

    // 1. Dual-provider A+B fusion: CWA anchor 20% preserved, Open-Meteo 65% (1.4mm) triggers low confidence + asymmetric umbrella
    const dualRes = await app.request(
      '/api/forecast?startTime=2026-12-13T09:00:00%2B08:00&endTime=2026-12-13T12:00:00%2B08:00',
    );
    expect(dualRes.status).toBe(200);
    const dualForecast = SynthesizedForecastResponseSchema.parse(await dualRes.json());
    expect(dualForecast.summary.maxRainProbability).toBe(20);
    expect(dualForecast.summary.umbrellaRecommended).toBe(true);
    expect(dualForecast.summary.confidence).toBe('low');
    expect(dualForecast.summary.hasDivergence).toBe(true);
    expect(
      dualForecast.summary.advisories.some((tip) => tip.includes('CWA 20% / Open-Meteo 65%')),
    ).toBe(true);
    expect(dualForecast.segments[0]?.sources).toEqual(['cwa', 'open-meteo']);
    expect(dualForecast.segments[0]?.sourceDetails).toHaveLength(2);
    expect(dualForecast.segments[0]?.confidence).toBe('low');

    // 2. Disable CWA via PATCH /api/providers/cwa -> seamlessly falls back to Open-Meteo
    const disableRes = await app.request(
      '/api/providers/cwa',
      jsonInit('PATCH', { enabled: false }),
    );
    expect(disableRes.status).toBe(200);

    const fallbackRes = await app.request(
      '/api/forecast?startTime=2026-12-13T09:00:00%2B08:00&endTime=2026-12-13T12:00:00%2B08:00',
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackForecast = SynthesizedForecastResponseSchema.parse(await fallbackRes.json());
    expect(fallbackForecast.segments[0]?.sources).toEqual(['open-meteo']);
    expect(fallbackForecast.segments[0]?.precipitation.probability).toBe(65);
    expect(fallbackForecast.segments[0]?.confidence).toBe('medium');
    expect(fallbackForecast.summary.umbrellaRecommended).toBe(true);
    expect(fallbackForecast.summary.hasDivergence).toBe(false);

    db.close();
  });

  it('defaults /api/forecast without custom range to smart_day (21:00 -> tomorrow, excludes 00-06, preserves Mode B segments)', async () => {
    const fixedNow = new Date('2026-12-13T21:30:00+08:00');
    const now = () => fixedNow;
    const db = createWeatherDatabase({ path: ':memory:', now });

    const daanSlots: NormalizedForecastSlot[] = [
      makeSlot({
        provider: 'cwa',
        locationId: 'tw-taipei-daan',
        startTime: '2026-12-13T21:00:00+08:00',
        endTime: '2026-12-14T00:00:00+08:00',
        temperature: { minC: 17, maxC: 18 },
        precipitation: { probability: 80 },
        weatherCode: 'rain',
        weatherText: '陰短暫雨',
      }),
      makeSlot({
        provider: 'cwa',
        locationId: 'tw-taipei-daan',
        startTime: '2026-12-14T00:00:00+08:00',
        endTime: '2026-12-14T06:00:00+08:00',
        temperature: { minC: 13, maxC: 14 },
        precipitation: { probability: 70 },
        weatherCode: 'rain',
        weatherText: '深夜陣雨',
      }),
      makeSlot({
        provider: 'cwa',
        locationId: 'tw-taipei-daan',
        startTime: '2026-12-14T06:00:00+08:00',
        endTime: '2026-12-14T18:00:00+08:00',
        temperature: { minC: 20, maxC: 25 },
        precipitation: { probability: 10 },
        weatherCode: 'clear',
        weatherText: '晴朗',
      }),
      makeSlot({
        provider: 'cwa',
        locationId: 'tw-taipei-daan',
        startTime: '2026-12-14T18:00:00+08:00',
        endTime: '2026-12-15T00:00:00+08:00',
        temperature: { minC: 19, maxC: 21 },
        precipitation: { probability: 20 },
        weatherCode: 'partly_cloudy',
        weatherText: '晴時多雲',
      }),
    ];

    const mockCwa = createMockProvider({
      id: 'cwa',
      slotsByLocationId: { 'tw-taipei-daan': daanSlots },
    });
    const app = createApp({ db, providers: [mockCwa.provider], now });

    await app.request(
      '/api/default-locations',
      jsonInit('POST', { locationId: 'tw-taipei-daan', isPrimary: true }),
    );

    // 1. Default query (no startTime/endTime) -> smart_day switches to tomorrow, keeps tonight in segments
    const smartRes = await app.request('/api/forecast');
    expect(smartRes.status).toBe(200);
    const smartData = SynthesizedForecastResponseSchema.parse(await smartRes.json());
    expect(smartData.summary.focus).toMatchObject({
      mode: 'smart_day',
      targetDay: 'tomorrow',
      label: '明日預報',
      excludedOvernight: true,
      segmentCount: 2,
    });
    expect(smartData.summary.tempMinC).toBe(19);
    expect(smartData.summary.tempMaxC).toBe(25);
    expect(smartData.summary.maxRainProbability).toBe(20);
    expect(smartData.summary.umbrellaRecommended).toBe(false);
    expect(smartData.segments).toHaveLength(4);
    expect(smartData.segments[0]?.startTime).toBe('2026-12-13T21:30:00+08:00');

    // 2. Explicit summaryMode=full_range includes tonight & overnight
    const fullRes = await app.request('/api/forecast?summaryMode=full_range');
    expect(fullRes.status).toBe(200);
    const fullData = SynthesizedForecastResponseSchema.parse(await fullRes.json());
    expect(fullData.summary.focus?.mode).toBe('full_range');
    expect(fullData.summary.tempMinC).toBe(13);
    expect(fullData.summary.maxRainProbability).toBe(80);

    // 3. Invalid summaryMode -> 400
    const badRes = await app.request('/api/forecast?summaryMode=invalid');
    expect(badRes.status).toBe(400);

    db.close();
  });

  it('persists CWA API key in SQLite with database > env precedence, masks response, and hot-updates provider', async () => {
    const db = createWeatherDatabase({ path: ':memory:' });
    let envKey = 'CWA-ENV-SECRET-1111';
    const receivedKeys: string[] = [];

    const dynamicCwaProvider: WeatherProvider = {
      id: 'cwa',
      name: 'CWA Dynamic',
      defaultFetchIntervalMinutes: 30,
      supportsLocation: (loc) => loc.countryCode === 'TW',
      async fetchForecast(location) {
        const key = resolveEffectiveCwaApiKey(db, () => envKey);
        if (!key) {
          throw new Error('MISSING_API_KEY');
        }
        receivedKeys.push(key);
        return TAIPEI_SLOTS.map((slot) => ({ ...slot, locationId: location.id }));
      },
    };
    const mockOpenMeteo = createMockProvider({
      id: 'open-meteo',
      slotsByLocationId: { 'tw-taipei': TAIPEI_SLOTS },
    });

    const app = createApp({
      db,
      providers: [dynamicCwaProvider, mockOpenMeteo.provider],
      envCwaApiKey: () => envKey,
    });

    await app.request(
      '/api/default-locations',
      jsonInit('POST', { locationId: 'tw-taipei', isPrimary: true }),
    );

    // 1. Initially uses env key and never exposes plaintext key
    const initialListRes = await app.request('/api/providers');
    const initialBodyText = await initialListRes.text();
    expect(initialBodyText).not.toContain('CWA-ENV-SECRET-1111');
    const initialList = ProviderConfigsListResponseSchema.parse(JSON.parse(initialBodyText));
    const initialCwa = initialList.items.find((item) => item.providerId === 'cwa')!;
    const initialOm = initialList.items.find((item) => item.providerId === 'open-meteo')!;
    expect(initialCwa).toMatchObject({
      requiresApiKey: true,
      apiKeyConfigured: true,
      apiKeySource: 'env',
      apiKeyHint: 'CWA-****1111',
      hasStoredApiKey: false,
      envApiKeyConfigured: true,
    });
    expect(initialOm).toMatchObject({ requiresApiKey: false });

    // 2. Saving key via PATCH overrides env key (database > env) and clears stale cache
    const saveRes = await app.request(
      '/api/providers/cwa',
      jsonInit('PATCH', { apiKey: '  CWA-USER-NEWKEY-9876  ' }),
    );
    expect(saveRes.status).toBe(200);
    const saveText = await saveRes.text();
    expect(saveText).not.toContain('CWA-USER-NEWKEY-9876');
    const savedCwa = ProviderConfigSchema.parse(JSON.parse(saveText));
    expect(savedCwa).toMatchObject({
      requiresApiKey: true,
      apiKeyConfigured: true,
      apiKeySource: 'database',
      apiKeyHint: 'CWA-****9876',
      hasStoredApiKey: true,
      envApiKeyConfigured: true,
    });

    // Dynamic provider immediately picks up database key without restart
    const forecastRes = await app.request('/api/forecast?startTime=2026-12-11T06:00:00%2B08:00&endTime=2026-12-11T18:00:00%2B08:00');
    expect(forecastRes.status).toBe(200);
    expect(receivedKeys).toEqual(['CWA-USER-NEWKEY-9876']);

    // 3. Clearing database key via null falls back to env key
    const clearRes = await app.request('/api/providers/cwa', jsonInit('PATCH', { apiKey: null }));
    expect(clearRes.status).toBe(200);
    const clearedCwa = ProviderConfigSchema.parse(await clearRes.json());
    expect(clearedCwa).toMatchObject({
      apiKeyConfigured: true,
      apiKeySource: 'env',
      apiKeyHint: 'CWA-****1111',
      hasStoredApiKey: false,
      envApiKeyConfigured: true,
    });

    // 4. When env key is also absent, status becomes none
    envKey = '';
    const emptyListRes = await app.request('/api/providers');
    const emptyList = ProviderConfigsListResponseSchema.parse(await emptyListRes.json());
    expect(emptyList.items.find((item) => item.providerId === 'cwa')).toMatchObject({
      apiKeyConfigured: false,
      apiKeySource: 'none',
      hasStoredApiKey: false,
      envApiKeyConfigured: false,
    });

    // 5. Rejects apiKey on providers that do not require an API key
    const invalidProviderRes = await app.request(
      '/api/providers/open-meteo',
      jsonInit('PATCH', { apiKey: 'should-fail' }),
    );
    expect(invalidProviderRes.status).toBe(400);

    db.close();
  });
});
