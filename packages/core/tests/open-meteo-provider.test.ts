import { readFileSync } from 'node:fs';
import {
  NormalizedForecastSlotSchema,
  findTaiwanCountyById,
  findTaiwanTownshipById,
  type LocationRef,
} from '@weather/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  OPEN_METEO_DEFAULT_DRIZZLE_MAX_MM,
  OPEN_METEO_DEFAULT_MODEL,
  OPEN_METEO_PROVIDER_ID,
  OpenMeteoProvider,
  OpenMeteoProviderError,
  mapWmoWeatherCode,
  parseOpenMeteoForecast,
} from '../src/index.js';

const FIXTURE_PATH = new URL('./fixtures/open-meteo-taipei.json', import.meta.url);
const OPEN_METEO_FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as unknown;

const DAAN = findTaiwanTownshipById('tw-taipei-daan')!;
const TAIPEI = findTaiwanCountyById('tw-taipei')!;

describe('@weather/core - OpenMeteoProvider', () => {
  it('maps WMO weather codes cleanly', () => {
    expect(mapWmoWeatherCode(0)).toEqual({ condition: 'clear', text: '晴朗' });
    expect(mapWmoWeatherCode(2)).toEqual({ condition: 'partly_cloudy', text: '晴時多雲' });
    expect(mapWmoWeatherCode(3)).toEqual({ condition: 'cloudy', text: '陰天' });
    expect(mapWmoWeatherCode(45)).toEqual({ condition: 'fog', text: '有霧' });
    expect(mapWmoWeatherCode(51)).toEqual({ condition: 'rain', text: '毛毛雨' });
    expect(mapWmoWeatherCode(65)).toEqual({ condition: 'heavy_rain', text: '大雨' });
    expect(mapWmoWeatherCode(80)).toEqual({ condition: 'rain', text: '短暫陣雨' });
    expect(mapWmoWeatherCode(95)).toEqual({ condition: 'thunderstorm', text: '雷雨' });
    expect(mapWmoWeatherCode(null)).toEqual({ condition: 'unknown', text: '天氣變化' });
    expect(mapWmoWeatherCode(999)).toEqual({ condition: 'unknown', text: '天氣變化' });
  });

  it('aggregates hourly forecast into 3-hour aligned slots, applies drizzle filter, and preserves amountMm', () => {
    const slots = parseOpenMeteoForecast(
      OPEN_METEO_FIXTURE,
      DAAN,
      '2026-12-13T00:00:00+08:00',
      { drizzleMaxMm: OPEN_METEO_DEFAULT_DRIZZLE_MAX_MM },
    );

    expect(slots).toHaveLength(6);
    for (const slot of slots) {
      expect(NormalizedForecastSlotSchema.safeParse(slot).success).toBe(true);
      expect(slot.provider).toBe(OPEN_METEO_PROVIDER_ID);
      expect(slot.locationId).toBe(DAAN.id);
    }

    // 00:00-03:00: cloudy (WMO 2,2,3), temps 16.5-17.2, apparent avg 15.6, max PoP 20%, 0mm
    expect(slots[0]).toMatchObject({
      startTime: '2026-12-13T00:00:00+08:00',
      endTime: '2026-12-13T03:00:00+08:00',
      temperature: { minC: 16.5, maxC: 17.2, apparentC: 15.6 },
      precipitation: { probability: 20, amountMm: 0 },
      weatherCode: 'cloudy',
      weatherText: '陰天',
    });

    // 03:00-06:00: WMO 51 drizzle with amountMm=0.2 (<0.3) and PoP=25% (<30%) => downgraded to cloudy
    expect(slots[1]).toMatchObject({
      startTime: '2026-12-13T03:00:00+08:00',
      endTime: '2026-12-13T06:00:00+08:00',
      temperature: { minC: 16, maxC: 16.4, apparentC: 14.9 },
      precipitation: { probability: 25, amountMm: 0.2 },
      weatherCode: 'cloudy',
    });

    // 06:00-09:00: coarse-grid PoP=82% with precipitation=0mm => preserves raw probability & amountMm=0 for synthesis check
    expect(slots[2]).toMatchObject({
      startTime: '2026-12-13T06:00:00+08:00',
      endTime: '2026-12-13T09:00:00+08:00',
      precipitation: { probability: 82, amountMm: 0 },
      weatherCode: 'cloudy',
    });

    // 09:00-12:00: real rain (amountMm=2.4mm, PoP=90%, WMO 51/61/80 => 短暫陣雨)
    expect(slots[3]).toMatchObject({
      startTime: '2026-12-13T09:00:00+08:00',
      endTime: '2026-12-13T12:00:00+08:00',
      temperature: { minC: 20.4, maxC: 22.3, apparentC: 21 },
      precipitation: { probability: 90, amountMm: 2.4 },
      weatherCode: 'rain',
      weatherText: '短暫陣雨',
    });

    // 12:00-15:00: clear
    expect(slots[4]).toMatchObject({
      startTime: '2026-12-13T12:00:00+08:00',
      endTime: '2026-12-13T15:00:00+08:00',
      weatherCode: 'clear',
    });

    // 21:00-00:00 next day: thunderstorm (WMO 95 wins over 82 & 63)
    expect(slots[5]).toMatchObject({
      startTime: '2026-12-13T21:00:00+08:00',
      endTime: '2026-12-14T00:00:00+08:00',
      precipitation: { probability: 95, amountMm: 6.7 },
      weatherCode: 'thunderstorm',
      weatherText: '雷雨',
    });
  });

  it('gracefully handles models without precipitation_probability (e.g. jma_seamless)', () => {
    const jmaPayload = {
      latitude: 25.033,
      longitude: 121.5654,
      utc_offset_seconds: 28800,
      timezone: 'Asia/Taipei',
      hourly: {
        time: [
          '2026-12-13T06:00',
          '2026-12-13T07:00',
          '2026-12-13T08:00',
          '2026-12-13T09:00',
          '2026-12-13T10:00',
          '2026-12-13T11:00',
        ],
        temperature_2m: [18.0, 19.0, 20.0, 20.5, 21.0, 20.8],
        apparent_temperature: [17.0, 18.0, 19.0, 19.5, 20.0, 19.8],
        precipitation_probability: [null, null, null, null, null, null],
        precipitation: [0.0, 0.0, 0.0, 0.8, 0.6, 0.2],
        weather_code: [3, 51, 3, 61, 61, 3],
      },
    };

    const slots = parseOpenMeteoForecast(jmaPayload, TAIPEI, '2026-12-13T05:00:00+08:00');
    expect(slots).toHaveLength(2);

    // Bucket 1: 0mm, null PoP => probabilityAvailable=false, fallback prob 0, drizzle 51 filtered to cloudy
    expect(slots[0]?.precipitation).toEqual({
      probability: 0,
      amountMm: 0,
      probabilityAvailable: false,
    });
    expect(slots[0]?.weatherCode).toBe('cloudy');

    // Bucket 2: 1.6mm, null PoP => probabilityAvailable=false, fallback prob estimated from amountMm (65)
    expect(slots[1]?.precipitation).toEqual({
      probability: 65,
      amountMm: 1.6,
      probabilityAvailable: false,
    });
    expect(slots[1]?.weatherCode).toBe('rain');
  });

  it('checks coordinates for supportsLocation and supports overseas locations with lat/lon', () => {
    const provider = new OpenMeteoProvider();
    expect(provider.id).toBe('open-meteo');
    expect(provider.getDatasetKey()).toBe(`open-meteo:${OPEN_METEO_DEFAULT_MODEL}`);
    expect(provider.supportsLocation(DAAN)).toBe(true);
    expect(provider.supportsLocation(TAIPEI)).toBe(true);

    const tokyo: LocationRef = {
      id: 'jp-tokyo',
      name: '東京都',
      countryCode: 'JP',
      county: '東京都',
      lat: 35.6762,
      lon: 139.6503,
    };
    expect(provider.supportsLocation(tokyo)).toBe(true);

    const noCoords: LocationRef = {
      id: 'custom-no-coords',
      name: '未定座標',
      countryCode: 'TW',
      county: '臺北市',
    };
    expect(provider.supportsLocation(noCoords)).toBe(false);
    expect(() => provider.buildRequestUrl(noCoords)).toThrow(OpenMeteoProviderError);
  });

  it('builds URL with or without models param and fetches via injected fetchFn', async () => {
    const mockFetch = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify(OPEN_METEO_FIXTURE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const defaultProvider = new OpenMeteoProvider({
      fetchFn: mockFetch,
      now: () => new Date('2026-12-13T00:00:00Z'),
    });

    const defaultUrl = new URL(defaultProvider.buildRequestUrl(DAAN));
    expect(defaultUrl.searchParams.get('latitude')).toBe(String(DAAN.lat));
    expect(defaultUrl.searchParams.get('longitude')).toBe(String(DAAN.lon));
    expect(defaultUrl.searchParams.get('timezone')).toBe('Asia/Taipei');
    expect(defaultUrl.searchParams.get('forecast_days')).toBe('4');
    expect(defaultUrl.searchParams.get('models')).toBeNull();

    const ecmwfProvider = new OpenMeteoProvider({
      model: 'ecmwf_ifs025',
      fetchFn: mockFetch,
      now: () => new Date('2026-12-13T00:00:00Z'),
    });
    expect(ecmwfProvider.getDatasetKey()).toBe('open-meteo:ecmwf_ifs025');
    const ecmwfUrl = new URL(ecmwfProvider.buildRequestUrl(DAAN));
    expect(ecmwfUrl.searchParams.get('models')).toBe('ecmwf_ifs025');

    const slots = await ecmwfProvider.fetchForecast(DAAN);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(slots).toHaveLength(6);
    expect(slots[0]?.fetchedAt).toBe('2026-12-13T08:00:00+08:00');
  });

  it('handles HTTP, invalid JSON, schema mismatch, API error, and abort errors', async () => {
    const httpErrProvider = new OpenMeteoProvider({
      fetchFn: async () => new Response('Rate limited', { status: 429, statusText: 'Too Many Requests' }),
    });
    await expect(httpErrProvider.fetchForecast(DAAN)).rejects.toMatchObject({
      name: 'OpenMeteoProviderError',
      code: 'HTTP_ERROR',
      statusCode: 429,
    });

    const invalidJsonProvider = new OpenMeteoProvider({
      fetchFn: async () => new Response('not-json', { status: 200 }),
    });
    await expect(invalidJsonProvider.fetchForecast(DAAN)).rejects.toMatchObject({
      code: 'INVALID_JSON',
    });

    const apiErrProvider = new OpenMeteoProvider({
      fetchFn: async () =>
        new Response(JSON.stringify({ error: true, reason: 'Invalid model name' }), { status: 200 }),
    });
    await expect(apiErrProvider.fetchForecast(DAAN)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });

    const badLenProvider = new OpenMeteoProvider({
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            latitude: 25,
            longitude: 121.5,
            hourly: {
              time: ['2026-12-13T00:00', '2026-12-13T01:00'],
              temperature_2m: [20],
              weather_code: [0, 1],
            },
          }),
          { status: 200 },
        ),
    });
    await expect(badLenProvider.fetchForecast(DAAN)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });

    const abortController = new AbortController();
    abortController.abort();
    const abortProvider = new OpenMeteoProvider({ fetchFn: vi.fn() });
    await expect(abortProvider.fetchForecast(DAAN, abortController.signal)).rejects.toMatchObject({
      code: 'ABORTED',
    });
  });
});
