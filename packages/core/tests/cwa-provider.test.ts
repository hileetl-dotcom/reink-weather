import { readFileSync } from 'node:fs';
import {
  findTaiwanCountyById,
  findTaiwanTownshipById,
  TAIWAN_COUNTIES,
  type LocationRef,
} from '@weather/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  CwaProvider,
  CwaProviderError,
  formatTaipeiIsoTimestamp,
  mapCwaWeatherCode,
  mergeTownship3DayAnd1WeekSlots,
  normalizeCwaTimestamp,
  parseCwa36HourForecast,
  parseCwaTownship1WeekForecast,
  parseCwaTownship3DayForecast,
  redactSecret,
} from '../src/index.js';

const FIXTURE_URL = new URL('./fixtures/cwa-f-c0032-001.json', import.meta.url);
const cwaFixture: unknown = JSON.parse(readFileSync(FIXTURE_URL, 'utf-8'));

const FIXTURE_061_URL = new URL('./fixtures/cwa-f-d0047-061-taipei.json', import.meta.url);
const cwa061Fixture: unknown = JSON.parse(readFileSync(FIXTURE_061_URL, 'utf-8'));

const FIXTURE_063_URL = new URL('./fixtures/cwa-f-d0047-063-taipei.json', import.meta.url);
const cwa063Fixture: unknown = JSON.parse(readFileSync(FIXTURE_063_URL, 'utf-8'));

const FIXED_NOW = new Date('2026-12-11T04:30:00.000Z'); // 2026-12-11T12:30:00+08:00
const TEST_FAKE_KEY = 'CWA-TEST-DUMMY-KEY-NOT-REAL';

function cloneFixture(): Record<string, unknown> {
  return structuredClone(cwaFixture) as Record<string, unknown>;
}

describe('@weather/core - CWA weather code mapping', () => {
  it('maps CWA Wx codes 01–42 to normalized WeatherCondition values', () => {
    expect(mapCwaWeatherCode('01')).toBe('clear');
    expect(mapCwaWeatherCode('1')).toBe('clear');
    expect(mapCwaWeatherCode(1)).toBe('clear');

    expect(mapCwaWeatherCode('02')).toBe('partly_cloudy');
    expect(mapCwaWeatherCode('03')).toBe('partly_cloudy');
    expect(mapCwaWeatherCode('04')).toBe('partly_cloudy');

    expect(mapCwaWeatherCode('05')).toBe('cloudy');
    expect(mapCwaWeatherCode('06')).toBe('cloudy');
    expect(mapCwaWeatherCode('07')).toBe('cloudy');

    for (const code of ['08', '09', '10', '11', '12', '13', '14', '19', '20', '21', '23', '29', '30', '31', '32', '38', '39']) {
      expect(mapCwaWeatherCode(code, '多雲短暫陣雨')).toBe('rain');
    }

    expect(mapCwaWeatherCode('14', '陰有大雨')).toBe('heavy_rain');
    expect(mapCwaWeatherCode('12', '多雲時陰有豪雨')).toBe('heavy_rain');
    expect(mapCwaWeatherCode('11', '陣雨並有局部暴雨')).toBe('heavy_rain');

    for (const code of ['15', '16', '17', '18', '22', '33', '34', '35', '36', '37', '40', '41']) {
      expect(mapCwaWeatherCode(code, '雷陣雨')).toBe('thunderstorm');
    }

    for (const code of ['24', '25', '26', '27', '28']) {
      expect(mapCwaWeatherCode(code, '晴有霧')).toBe('fog');
    }

    expect(mapCwaWeatherCode('42', '積冰')).toBe('unknown');
    expect(mapCwaWeatherCode('00')).toBe('unknown');
    expect(mapCwaWeatherCode('99')).toBe('unknown');
    expect(mapCwaWeatherCode('08abc')).toBe('unknown');
    expect(mapCwaWeatherCode('')).toBe('unknown');
    expect(mapCwaWeatherCode(undefined)).toBe('unknown');
  });
});

describe('@weather/core - CWA timestamp & secret helpers', () => {
  it('normalizes CWA local timestamps to ISO 8601 (+08:00)', () => {
    expect(normalizeCwaTimestamp('2026-12-11 12:00:00')).toBe('2026-12-11T12:00:00+08:00');
    expect(normalizeCwaTimestamp('2026-12-11T18:00:00+08:00')).toBe('2026-12-11T18:00:00+08:00');
    expect(formatTaipeiIsoTimestamp(FIXED_NOW)).toBe('2026-12-11T12:30:00+08:00');
  });

  it('rejects malformed or impossible CWA timestamps', () => {
    expect(() => normalizeCwaTimestamp('2026-02-30 12:00:00')).toThrowError(CwaProviderError);
    expect(() => normalizeCwaTimestamp('not-a-timestamp')).toThrowError(CwaProviderError);
  });

  it('redacts raw and URL-encoded secrets from error text', () => {
    const secret = 'CWA-SECRET/KEY+123';
    const raw = `failed with ${secret} and ${encodeURIComponent(secret)}`;
    const redacted = redactSecret(raw, secret);
    expect(redacted).not.toContain(secret);
    expect(redacted).not.toContain(encodeURIComponent(secret));
    expect(redacted).toBe('failed with [REDACTED] and [REDACTED]');
  });
});

describe('@weather/core - CwaProvider', () => {
  it('supports all 22 Taiwan counties including 台/臺 variants and rejects unsupported locations', () => {
    const provider = new CwaProvider({ apiKey: TEST_FAKE_KEY });

    for (const county of TAIWAN_COUNTIES) {
      expect(provider.supportsLocation(county)).toBe(true);
    }

    const taipeiVariant: LocationRef = {
      id: 'tw-taipei-daan',
      name: '台北市大安區',
      countryCode: 'tw',
      county: '台北市',
      township: '大安區',
    };
    const unknownTwTownship: LocationRef = {
      id: 'tw-taipei-mars',
      name: '臺北市火星區',
      countryCode: 'TW',
      county: '臺北市',
      township: '火星區',
    };
    const unknownTwCounty: LocationRef = {
      id: 'tw-mars',
      name: '火星市',
      countryCode: 'TW',
      county: '火星市',
    };
    const tokyo: LocationRef = {
      id: 'jp-tokyo',
      name: 'Tokyo',
      countryCode: 'JP',
      county: 'Tokyo',
    };

    expect(provider.supportsLocation(taipeiVariant)).toBe(true);
    expect(provider.supportsLocation(unknownTwTownship)).toBe(false);
    expect(provider.supportsLocation(unknownTwCounty)).toBe(false);
    expect(provider.supportsLocation(tokyo)).toBe(false);
  });

  it('fetches and normalizes multi-slot forecast for Taipei without leaking API key in URL', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify(cwaFixture), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const provider = new CwaProvider({
      apiKey: TEST_FAKE_KEY,
      fetchFn: fetchMock,
      now: () => FIXED_NOW,
    });

    const taipei = findTaiwanCountyById('tw-taipei')!;
    const slots = await provider.fetchForecast(taipei);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [requestUrl, requestInit] = fetchMock.mock.calls[0]!;
    expect(String(requestUrl)).toBe(
      'https://opendata.cwa.gov.tw/api/v1/rest/datastore/F-C0032-001?format=JSON&locationName=%E8%87%BA%E5%8C%97%E5%B8%82',
    );
    expect(String(requestUrl)).not.toContain(TEST_FAKE_KEY);
    expect(requestInit?.headers).toEqual({
      Authorization: TEST_FAKE_KEY,
      Accept: 'application/json',
    });

    expect(slots).toEqual([
      {
        provider: 'cwa',
        locationId: 'tw-taipei',
        startTime: '2026-12-11T12:00:00+08:00',
        endTime: '2026-12-11T18:00:00+08:00',
        temperature: { minC: 18, maxC: 22 },
        precipitation: { probability: 60 },
        weatherCode: 'rain',
        weatherText: '多雲短暫雨',
        fetchedAt: '2026-12-11T12:30:00+08:00',
      },
      {
        provider: 'cwa',
        locationId: 'tw-taipei',
        startTime: '2026-12-11T18:00:00+08:00',
        endTime: '2026-12-12T06:00:00+08:00',
        temperature: { minC: 16, maxC: 19 },
        precipitation: { probability: 80 },
        weatherCode: 'thunderstorm',
        weatherText: '多雲短暫陣雨或雷雨',
        fetchedAt: '2026-12-11T12:30:00+08:00',
      },
      {
        provider: 'cwa',
        locationId: 'tw-taipei',
        startTime: '2026-12-12T06:00:00+08:00',
        endTime: '2026-12-12T18:00:00+08:00',
        temperature: { minC: 17, maxC: 24 },
        precipitation: { probability: 10 },
        weatherCode: 'partly_cloudy',
        weatherText: '晴時多雲',
        fetchedAt: '2026-12-11T12:30:00+08:00',
      },
    ]);
  });

  it('normalizes variant county name (台北市 -> 臺北市) when querying CWA', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify(cwaFixture), { status: 200 });
    });

    const provider = new CwaProvider({
      apiKey: TEST_FAKE_KEY,
      fetchFn: fetchMock,
      now: () => FIXED_NOW,
    });

    const variantLocation: LocationRef = {
      id: 'tw-taipei-variant',
      name: '台北市',
      countryCode: 'TW',
      county: '台北市',
    };

    const slots = await provider.fetchForecast(variantLocation);
    const [requestUrl] = fetchMock.mock.calls[0]!;
    expect(new URL(String(requestUrl)).searchParams.get('locationName')).toBe('臺北市');
    expect(slots).toHaveLength(3);
    expect(slots[0]?.locationId).toBe('tw-taipei-variant');
  });

  it('matches out-of-order PoP time slots and handles clear, fog, and heavy_rain', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify(cwaFixture), { status: 200 });
    });

    const provider = new CwaProvider({
      apiKey: TEST_FAKE_KEY,
      fetchFn: fetchMock,
      now: () => FIXED_NOW,
    });

    const kaohsiung = findTaiwanCountyById('tw-kaohsiung')!;
    const slots = await provider.fetchForecast(kaohsiung);

    expect(slots.map((s) => ({ code: s.weatherCode, pop: s.precipitation.probability }))).toEqual([
      { code: 'clear', pop: 0 },
      { code: 'fog', pop: 10 },
      { code: 'heavy_rain', pop: 90 },
    ]);
  });

  it('throws UNSUPPORTED_LOCATION for non-TW or unknown counties without calling fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const provider = new CwaProvider({ apiKey: TEST_FAKE_KEY, fetchFn: fetchMock });

    const tokyo: LocationRef = {
      id: 'jp-tokyo',
      name: 'Tokyo',
      countryCode: 'JP',
      county: 'Tokyo',
    };

    await expect(provider.fetchForecast(tokyo)).rejects.toMatchObject({
      name: 'CwaProviderError',
      code: 'UNSUPPORTED_LOCATION',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws MISSING_API_KEY when apiKey is empty', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const provider = new CwaProvider({ apiKey: '   ', fetchFn: fetchMock });
    const taipei = findTaiwanCountyById('tw-taipei')!;

    await expect(provider.fetchForecast(taipei)).rejects.toMatchObject({
      name: 'CwaProviderError',
      code: 'MISSING_API_KEY',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('supports dynamic apiKey resolver for runtime hot-updates', async () => {
    let currentKey = '';
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('Authorization')).toBe(TEST_FAKE_KEY);
      return new Response(JSON.stringify(cloneFixture()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const provider = new CwaProvider({
      apiKey: () => currentKey,
      fetchFn: fetchMock,
      now: () => new Date('2026-12-11T05:00:00Z'),
    });
    const taipei = findTaiwanCountyById('tw-taipei')!;

    await expect(provider.fetchForecast(taipei)).rejects.toMatchObject({
      name: 'CwaProviderError',
      code: 'MISSING_API_KEY',
    });
    expect(fetchMock).not.toHaveBeenCalled();

    currentKey = `  ${TEST_FAKE_KEY}  `;
    const slots = await provider.fetchForecast(taipei);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(slots.length).toBeGreaterThan(0);
  });

  it('throws HTTP_ERROR on non-2xx responses and redacts API key', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response('Unauthorized', {
        status: 401,
        statusText: `Invalid key ${TEST_FAKE_KEY}`,
      });
    });

    const provider = new CwaProvider({ apiKey: TEST_FAKE_KEY, fetchFn: fetchMock });
    const taipei = findTaiwanCountyById('tw-taipei')!;

    try {
      await provider.fetchForecast(taipei);
      expect.unreachable('Expected fetchForecast to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(CwaProviderError);
      const cwaError = error as CwaProviderError;
      expect(cwaError.code).toBe('HTTP_ERROR');
      expect(cwaError.statusCode).toBe(401);
      expect(cwaError.message).not.toContain(TEST_FAKE_KEY);
      expect(cwaError.message).toContain('[REDACTED]');
    }
  });

  it('throws NETWORK_ERROR on fetch rejection and redacts API key', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError(`connect ECONNREFUSED using ${TEST_FAKE_KEY}`);
    });

    const provider = new CwaProvider({ apiKey: TEST_FAKE_KEY, fetchFn: fetchMock });
    const taipei = findTaiwanCountyById('tw-taipei')!;

    try {
      await provider.fetchForecast(taipei);
      expect.unreachable('Expected fetchForecast to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(CwaProviderError);
      const cwaError = error as CwaProviderError;
      expect(cwaError.code).toBe('NETWORK_ERROR');
      expect(cwaError.message).not.toContain(TEST_FAKE_KEY);
      expect(cwaError.message).toContain('[REDACTED]');
    }
  });

  it('propagates AbortSignal and throws ABORTED when cancelled', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
          return;
        }
        signal?.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });
    });

    const provider = new CwaProvider({
      apiKey: TEST_FAKE_KEY,
      fetchFn: fetchMock,
      timeoutMs: 0,
    });
    const taipei = findTaiwanCountyById('tw-taipei')!;

    const promise = provider.fetchForecast(taipei, controller.signal);
    controller.abort();

    await expect(promise).rejects.toMatchObject({
      name: 'CwaProviderError',
      code: 'ABORTED',
    });
  });

  it('aborts automatically when built-in timeoutMs elapses', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const timeoutErr = new Error('The operation timed out');
          timeoutErr.name = 'TimeoutError';
          reject(timeoutErr);
        });
      });
    });

    const provider = new CwaProvider({
      apiKey: TEST_FAKE_KEY,
      fetchFn: fetchMock,
      timeoutMs: 25,
    });
    const taipei = findTaiwanCountyById('tw-taipei')!;

    await expect(provider.fetchForecast(taipei)).rejects.toMatchObject({
      name: 'CwaProviderError',
      code: 'ABORTED',
    });
  });

  it('throws INVALID_JSON when response body is not valid JSON', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response('<html>gateway error</html>', { status: 200 });
    });

    const provider = new CwaProvider({ apiKey: TEST_FAKE_KEY, fetchFn: fetchMock });
    const taipei = findTaiwanCountyById('tw-taipei')!;

    await expect(provider.fetchForecast(taipei)).rejects.toMatchObject({
      name: 'CwaProviderError',
      code: 'INVALID_JSON',
    });
  });

  it('throws LOCATION_NOT_FOUND when requested county is missing from records', () => {
    const taipei = findTaiwanCountyById('tw-taipei')!;
    const payload = cloneFixture() as { records: { location: unknown[] } };
    payload.records.location = [];

    expect(() =>
      parseCwa36HourForecast(payload, taipei, '2026-12-11T12:30:00+08:00'),
    ).toThrowError(
      expect.objectContaining({
        name: 'CwaProviderError',
        code: 'LOCATION_NOT_FOUND',
      }),
    );
  });

  it('throws INVALID_RESPONSE on Zod schema violations and corrupted fields', () => {
    const taipei = findTaiwanCountyById('tw-taipei')!;
    const fetchedAt = '2026-12-11T12:30:00+08:00';

    // 1. success: "false"
    const failedSuccess = cloneFixture();
    failedSuccess.success = 'false';
    expect(() => parseCwa36HourForecast(failedSuccess, taipei, fetchedAt)).toThrowError(
      expect.objectContaining({ code: 'INVALID_RESPONSE' }),
    );

    // 2. Missing required element (MaxT)
    const missingElement = cloneFixture() as {
      records: { location: Array<{ weatherElement: Array<{ elementName: string }> }> };
    };
    missingElement.records.location[0]!.weatherElement =
      missingElement.records.location[0]!.weatherElement.filter((el) => el.elementName !== 'MaxT');
    expect(() => parseCwa36HourForecast(missingElement, taipei, fetchedAt)).toThrowError(
      expect.objectContaining({ code: 'INVALID_RESPONSE' }),
    );

    // 3. PoP out of 0-100 range
    const badPop = cloneFixture() as {
      records: {
        location: Array<{
          weatherElement: Array<{
            elementName: string;
            time: Array<{ parameter: { parameterName: string } }>;
          }>;
        }>;
      };
    };
    const popEl = badPop.records.location[0]!.weatherElement.find((el) => el.elementName === 'PoP')!;
    popEl.time[0]!.parameter.parameterName = '120';
    expect(() => parseCwa36HourForecast(badPop, taipei, fetchedAt)).toThrowError(
      expect.objectContaining({ code: 'INVALID_RESPONSE' }),
    );

    // 4. MinT > MaxT
    const invertedTemp = cloneFixture() as {
      records: {
        location: Array<{
          weatherElement: Array<{
            elementName: string;
            time: Array<{ parameter: { parameterName: string } }>;
          }>;
        }>;
      };
    };
    const minEl = invertedTemp.records.location[0]!.weatherElement.find(
      (el) => el.elementName === 'MinT',
    )!;
    minEl.time[0]!.parameter.parameterName = '35';
    expect(() => parseCwa36HourForecast(invertedTemp, taipei, fetchedAt)).toThrowError(
      expect.objectContaining({ code: 'INVALID_RESPONSE' }),
    );

    // 5. Non-numeric MinT
    const nonNumeric = cloneFixture() as {
      records: {
        location: Array<{
          weatherElement: Array<{
            elementName: string;
            time: Array<{ parameter: { parameterName: string } }>;
          }>;
        }>;
      };
    };
    const badMinEl = nonNumeric.records.location[0]!.weatherElement.find(
      (el) => el.elementName === 'MinT',
    )!;
    badMinEl.time[0]!.parameter.parameterName = 'N/A';
    expect(() => parseCwa36HourForecast(nonNumeric, taipei, fetchedAt)).toThrowError(
      expect.objectContaining({ code: 'INVALID_RESPONSE' }),
    );
  });
});

describe('@weather/core - CwaProvider F-D0047 township forecasts', () => {
  it('computes distinct dataset keys for county vs township across 3d, 7d, and 3d+7d modes', () => {
    const taipei = findTaiwanCountyById('tw-taipei')!;
    const daan = findTaiwanTownshipById('tw-taipei-daan')!;
    const banqiao = findTaiwanTownshipById('tw-new-taipei-banqiao')!;

    const p3d = new CwaProvider({ apiKey: TEST_FAKE_KEY });
    expect(p3d.getDatasetKey(taipei)).toBe('F-C0032-001');
    expect(p3d.getDatasetKey(daan)).toBe('F-D0047-061');
    expect(p3d.getDatasetKey(banqiao)).toBe('F-D0047-069');

    const p7d = new CwaProvider({ apiKey: TEST_FAKE_KEY, townshipForecastMode: '7d' });
    expect(p7d.getDatasetKey(daan)).toBe('F-D0047-063');

    const pMerged = new CwaProvider({ apiKey: TEST_FAKE_KEY, townshipForecastMode: '3d+7d' });
    expect(pMerged.getDatasetKey(daan)).toBe('F-D0047-061+F-D0047-063');
    expect(pMerged.getDatasetKey(taipei)).toBe('F-C0032-001');
  });

  it('fetches and parses F-D0047 3-day 3-hourly forecast and differentiates districts in the same county', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify(cwa061Fixture), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const provider = new CwaProvider({
      apiKey: TEST_FAKE_KEY,
      fetchFn: fetchMock,
      now: () => FIXED_NOW,
    });

    const daan = findTaiwanTownshipById('tw-taipei-daan')!;
    const beitou = findTaiwanTownshipById('tw-taipei-beitou')!;

    const daanSlots = await provider.fetchForecast(daan);
    const beitouSlots = await provider.fetchForecast(beitou);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstUrl = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(firstUrl.pathname).toMatch(/\/F-D0047-061$/);
    expect(firstUrl.searchParams.get('LocationName')).toBe('大安區');
    expect(firstUrl.toString()).not.toContain(TEST_FAKE_KEY);

    const secondUrl = new URL(String(fetchMock.mock.calls[1]![0]));
    expect(secondUrl.pathname).toMatch(/\/F-D0047-061$/);
    expect(secondUrl.searchParams.get('LocationName')).toBe('北投區');

    expect(daanSlots).toHaveLength(6);
    expect(beitouSlots).toHaveLength(6);

    // 15:00-18:00 slot clearly differs between 大安區 and 北投區
    const daanAfternoon = daanSlots[1]!;
    const beitouAfternoon = beitouSlots[1]!;
    expect(daanAfternoon.locationId).toBe('tw-taipei-daan');
    expect(daanAfternoon.startTime).toBe('2026-12-11T15:00:00+08:00');
    expect(daanAfternoon.endTime).toBe('2026-12-11T18:00:00+08:00');
    expect(daanAfternoon.temperature.minC).toBe(20);
    expect(daanAfternoon.temperature.maxC).toBe(20);
    expect(daanAfternoon.temperature.apparentC).toBeDefined();
    expect(daanAfternoon.precipitation.probability).toBe(20);
    expect(daanAfternoon.weatherCode).toBe('cloudy');
    expect(daanAfternoon.extras?.humidity).toBeGreaterThan(0);
    expect(daanAfternoon.extras?.windSpeedMs).toBeGreaterThanOrEqual(0);

    expect(beitouAfternoon.locationId).toBe('tw-taipei-beitou');
    expect(beitouAfternoon.temperature.minC).toBe(19);
    expect(beitouAfternoon.precipitation.probability).toBe(30);
    expect(beitouAfternoon.weatherCode).toBe('rain');
    expect(beitouAfternoon.weatherText).toBe('短暫陣雨');

    // Also verifies 3-hourly temperature transition slots (12-13T00:00~06:00) parsed cleanly
    expect(daanSlots[4]?.startTime).toBe('2026-12-13T00:00:00+08:00');
    expect(daanSlots[5]?.endTime).toBe('2026-12-13T06:00:00+08:00');
  });

  it('parses F-D0047 1-week forecast including "-" PoP fallback on days 4-7 and supports 3d+7d merging', async () => {
    const daan = findTaiwanTownshipById('tw-taipei-daan')!;
    const fetchedAt = '2026-12-11T12:30:00+08:00';

    const oneWeekSlots = parseCwaTownship1WeekForecast(cwa063Fixture, daan, fetchedAt);
    expect(oneWeekSlots).toHaveLength(4);
    expect(oneWeekSlots[0]?.precipitation.probability).toBe(60);
    expect(oneWeekSlots[0]?.extras?.uvIndex).toBe(2);
    // Day 4 slot has "-" in CWA ProbabilityOfPrecipitation and falls back based on weatherCode
    expect(oneWeekSlots[2]?.startTime).toBe('2026-12-14T06:00:00+08:00');
    expect(oneWeekSlots[2]?.precipitation.probability).toBeGreaterThanOrEqual(0);
    expect(oneWeekSlots[2]?.precipitation.probability).toBeLessThanOrEqual(100);

    const threeDaySlots = parseCwaTownship3DayForecast(cwa061Fixture, daan, fetchedAt);
    const merged = mergeTownship3DayAnd1WeekSlots(threeDaySlots, oneWeekSlots);
    // 6 three-day slots + 2 non-overlapping 1-week tail slots (2026-12-14)
    expect(merged).toHaveLength(8);
    expect(merged[5]?.endTime).toBe('2026-12-13T06:00:00+08:00');
    expect(merged[6]?.startTime).toBe('2026-12-14T06:00:00+08:00');

    // Boundary-spanning 1-week slot gets clipped seamlessly so there is no gap
    const spanningSlot = {
      ...oneWeekSlots[2]!,
      startTime: '2026-12-13T00:00:00+08:00',
      endTime: '2026-12-13T12:00:00+08:00',
    };
    const gapless = mergeTownship3DayAnd1WeekSlots(threeDaySlots, [spanningSlot]);
    expect(gapless).toHaveLength(7);
    expect(gapless[6]?.startTime).toBe('2026-12-13T06:00:00+08:00');
    expect(gapless[6]?.endTime).toBe('2026-12-13T12:00:00+08:00');

    // End-to-end 3d+7d fetch via CwaProvider
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('F-D0047-061')) {
        return new Response(JSON.stringify(cwa061Fixture), { status: 200 });
      }
      if (url.includes('F-D0047-063')) {
        return new Response(JSON.stringify(cwa063Fixture), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });

    const mergedProvider = new CwaProvider({
      apiKey: TEST_FAKE_KEY,
      townshipForecastMode: '3d+7d',
      fetchFn: fetchMock,
      now: () => FIXED_NOW,
    });
    const fetchedMerged = await mergedProvider.fetchForecast(daan);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchedMerged).toHaveLength(8);
  });

  it('gracefully falls back to 3-day slots when 1-week dataset fails in 3d+7d mode', async () => {
    const daan = findTaiwanTownshipById('tw-taipei-daan')!;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('F-D0047-061')) {
        return new Response(JSON.stringify(cwa061Fixture), { status: 200 });
      }
      return new Response('Service Unavailable', { status: 503 });
    });

    const provider = new CwaProvider({
      apiKey: TEST_FAKE_KEY,
      townshipForecastMode: '3d+7d',
      fetchFn: fetchMock,
      now: () => FIXED_NOW,
    });
    const slots = await provider.fetchForecast(daan);
    expect(slots).toHaveLength(6);
  });

  it('throws LOCATION_NOT_FOUND or INVALID_RESPONSE for malformed F-D0047 payloads', () => {
    const daan = findTaiwanTownshipById('tw-taipei-daan')!;
    const fetchedAt = '2026-12-11T12:30:00+08:00';

    const missingTownship = structuredClone(cwa061Fixture) as {
      records: { Locations: Array<{ Location: unknown[] }> };
    };
    missingTownship.records.Locations[0]!.Location = [];
    expect(() => parseCwaTownship3DayForecast(missingTownship, daan, fetchedAt)).toThrowError(
      expect.objectContaining({ code: 'LOCATION_NOT_FOUND' }),
    );

    const invalidSchema = { success: 'false', records: {} };
    expect(() => parseCwaTownship3DayForecast(invalidSchema, daan, fetchedAt)).toThrowError(
      expect.objectContaining({ code: 'INVALID_RESPONSE' }),
    );
  });
});
