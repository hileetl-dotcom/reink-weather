import type { WeatherProvider } from '@weather/core';
import {
  findTaiwanCountyById,
  type LocationRef,
  type NormalizedForecastSlot,
  type SynthesizedForecastResponse,
} from '@weather/shared';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createWeatherDatabase } from '../src/db/index.js';
import {
  KINDLE_LANDSCAPE_HEIGHT,
  KINDLE_LANDSCAPE_WIDTH,
  KINDLE_PORTRAIT_HEIGHT,
  KINDLE_PORTRAIT_WIDTH,
  consolidateKindleDisplaySegments,
  renderEinkWeatherPng,
  renderEinkWeatherSvg,
  renderKindleWeatherPng,
  renderKindleWeatherSvg,
} from '../src/render/index.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeSampleForecast(
  overrides: Partial<SynthesizedForecastResponse> = {},
): SynthesizedForecastResponse {
  const taipei: LocationRef = {
    id: 'tw-taipei-datong',
    name: '臺北市大同區',
    countryCode: 'TW',
    county: '臺北市',
    township: '大同區',
  };

  return {
    generatedAt: '2026-12-12T19:30:00+08:00',
    dateRange: {
      start: '2026-12-12T19:00:00+08:00',
      end: '2026-12-14T07:00:00+08:00',
    },
    resolvedBy: 'mixed',
    summary: {
      headline: '臺北市大同區｜18–25°C｜局部陣雨，最高降雨機率 70%',
      locationLabel: '臺北市大同區',
      tempMinC: 18,
      tempMaxC: 25,
      maxRainProbability: 70,
      primaryCondition: 'rain',
      umbrellaRecommended: true,
      advisories: ['降雨機率偏高（70%），建議攜帶雨具', '早晚溫差較大，建議洋蔥式穿搭'],
    },
    segments: [
      {
        location: taipei,
        sourceType: 'schedule',
        matchedEventTitle: '客戶會議 <A&B>',
        startTime: '2026-12-12T19:00:00+08:00',
        endTime: '2026-12-12T22:00:00+08:00',
        sources: ['cwa'],
        temperature: { minC: 19, maxC: 21 },
        precipitation: { probability: 70 },
        condition: 'rain',
        weatherText: '陰短暫雨',
        confidence: 'high',
      },
      {
        location: taipei,
        sourceType: 'default',
        startTime: '2026-12-13T00:00:00+08:00',
        endTime: '2026-12-13T06:00:00+08:00',
        sources: ['cwa'],
        temperature: { minC: 18, maxC: 20 },
        precipitation: { probability: 20 },
        condition: 'cloudy',
        weatherText: '多雲',
        confidence: 'high',
      },
    ],
    ...overrides,
  };
}

function createStaticProvider(slots: NormalizedForecastSlot[]): WeatherProvider {
  return {
    id: 'cwa',
    name: 'CWA Mock',
    defaultFetchIntervalMinutes: 30,
    supportsLocation: () => true,
    fetchForecast: async () => slots,
  };
}

describe('Kindle SVG/PNG renderer', () => {
  it('renders landscape-right rotated 90 deg into 1236x1648 by default and escapes XML', () => {
    const forecast = makeSampleForecast();
    const rendered = renderKindleWeatherSvg(forecast);

    expect(rendered.orientation).toBe('landscape-right');
    expect(rendered.rotatedForDevice).toBe(true);
    expect(rendered.width).toBe(KINDLE_PORTRAIT_WIDTH);
    expect(rendered.height).toBe(KINDLE_PORTRAIT_HEIGHT);
    expect(rendered.svg).toContain('transform="translate(1236, 0) rotate(90)"');
    expect(rendered.svg).toContain('建議攜帶雨具');
    expect(rendered.svg).toContain('客戶會議 &lt;A&amp;B&gt;');
    expect(rendered.svg).not.toContain('客戶會議 <A&B>');
  });

  it('renders landscape-left rotated -90 deg and supports unrotated preview mode', () => {
    const forecast = makeSampleForecast();

    const left = renderKindleWeatherSvg(forecast, { orientation: 'landscape-left' });
    expect(left.rotatedForDevice).toBe(true);
    expect(left.width).toBe(KINDLE_PORTRAIT_WIDTH);
    expect(left.height).toBe(KINDLE_PORTRAIT_HEIGHT);
    expect(left.svg).toContain('transform="translate(0, 1648) rotate(-90)"');

    const preview = renderKindleWeatherSvg(forecast, {
      orientation: 'landscape-right',
      preview: true,
    });
    expect(preview.rotatedForDevice).toBe(false);
    expect(preview.width).toBe(KINDLE_LANDSCAPE_WIDTH);
    expect(preview.height).toBe(KINDLE_LANDSCAPE_HEIGHT);
    expect(preview.svg).not.toContain('rotate(90)');
  });

  it('renders portrait and empty segments gracefully', () => {
    const forecast = makeSampleForecast({ segments: [] });
    const portrait = renderKindleWeatherSvg(forecast, { orientation: 'portrait' });

    expect(portrait.rotatedForDevice).toBe(false);
    expect(portrait.width).toBe(KINDLE_PORTRAIT_WIDTH);
    expect(portrait.height).toBe(KINDLE_PORTRAIT_HEIGHT);
    expect(portrait.svg).toContain('臺北市大同區');

    const landscapeEmpty = renderKindleWeatherSvg(forecast, { orientation: 'landscape-right' });
    expect(landscapeEmpty.svg).toContain('目前查詢區間尚無分時段預報資料');
    expect(landscapeEmpty.svg).not.toContain('體感 ');
  });

  it('renders subtle apparent temperature in landscape and portrait when available', () => {
    const base = makeSampleForecast();
    const withApparent = makeSampleForecast({
      summary: {
        ...base.summary,
        apparentTempMinC: 16.4,
        apparentTempMaxC: 23.6,
      },
      segments: base.segments.map((seg, idx) => ({
        ...seg,
        temperature: {
          ...seg.temperature,
          apparentC: idx === 0 ? 19.2 : 16.4,
        },
      })),
    });

    const landscape = renderKindleWeatherSvg(withApparent, {
      orientation: 'landscape-right',
      preview: true,
    });
    expect(landscape.svg).toContain('體感 16°–24°C');
    expect(landscape.svg).toContain('體感 19°');
    expect(landscape.svg).toContain('體感 16°');

    const portrait = renderKindleWeatherSvg(withApparent, { orientation: 'portrait' });
    expect(portrait.svg).toContain('體感 16°–24°C');
    expect(portrait.svg).toContain('體感 19°');
    expect(portrait.svg).toContain('體感 16°');
  });

  it('merges contiguous default overnight segments (00:00-03:00 + 03:00-06:00) to show an extra daytime slot', () => {
    const daan: LocationRef = {
      id: 'tw-taipei-daan',
      name: '臺北市大安區',
      countryCode: 'TW',
      county: '臺北市',
      township: '大安區',
    };
    const makeSeg = (
      startTime: string,
      endTime: string,
      opts: {
        minC: number;
        maxC: number;
        apparentC?: number;
        probability: number;
        condition: SynthesizedForecastResponse['segments'][number]['condition'];
        weatherText: string;
        sourceType?: 'default' | 'schedule';
        matchedEventTitle?: string;
        confidence?: 'high' | 'medium' | 'low';
      },
    ): SynthesizedForecastResponse['segments'][number] => ({
      location: daan,
      sourceType: opts.sourceType ?? 'default',
      ...(opts.matchedEventTitle ? { matchedEventTitle: opts.matchedEventTitle } : {}),
      startTime,
      endTime,
      sources: ['cwa'],
      temperature: {
        minC: opts.minC,
        maxC: opts.maxC,
        ...(opts.apparentC !== undefined ? { apparentC: opts.apparentC } : {}),
      },
      precipitation: { probability: opts.probability },
      condition: opts.condition,
      weatherText: opts.weatherText,
      confidence: opts.confidence ?? 'medium',
    });

    const sevenSegments = [
      makeSeg('2026-12-12T18:00:00+08:00', '2026-12-12T21:00:00+08:00', {
        minC: 20,
        maxC: 21,
        apparentC: 19,
        probability: 20,
        condition: 'cloudy',
        weatherText: '多雲',
      }),
      makeSeg('2026-12-12T21:00:00+08:00', '2026-12-13T00:00:00+08:00', {
        minC: 18,
        maxC: 20,
        apparentC: 17,
        probability: 30,
        condition: 'cloudy',
        weatherText: '陰天',
      }),
      makeSeg('2026-12-13T00:00:00+08:00', '2026-12-13T03:00:00+08:00', {
        minC: 17,
        maxC: 18,
        apparentC: 16,
        probability: 20,
        condition: 'cloudy',
        weatherText: '多雲',
        confidence: 'high',
      }),
      makeSeg('2026-12-13T03:00:00+08:00', '2026-12-13T06:00:00+08:00', {
        minC: 16,
        maxC: 17,
        apparentC: 14,
        probability: 50,
        condition: 'rain',
        weatherText: '短暫陣雨',
        confidence: 'medium',
      }),
      makeSeg('2026-12-13T06:00:00+08:00', '2026-12-13T09:00:00+08:00', {
        minC: 18,
        maxC: 20,
        apparentC: 18,
        probability: 40,
        condition: 'rain',
        weatherText: '短暫雨',
      }),
      makeSeg('2026-12-13T09:00:00+08:00', '2026-12-13T12:00:00+08:00', {
        minC: 21,
        maxC: 23,
        apparentC: 22,
        probability: 20,
        condition: 'partly_cloudy',
        weatherText: '晴時多雲',
      }),
      makeSeg('2026-12-13T12:00:00+08:00', '2026-12-13T15:00:00+08:00', {
        minC: 23,
        maxC: 25,
        apparentC: 24,
        probability: 10,
        condition: 'clear',
        weatherText: '晴朗',
      }),
    ];

    const consolidated = consolidateKindleDisplaySegments(sevenSegments);
    expect(consolidated).toHaveLength(6);
    const overnight = consolidated[2]!;
    expect(overnight.isOvernightMerged).toBe(true);
    expect(overnight.startTime).toBe('2026-12-13T00:00:00+08:00');
    expect(overnight.endTime).toBe('2026-12-13T06:00:00+08:00');
    expect(overnight.temperature).toEqual({ minC: 16, maxC: 18, apparentC: 15 });
    expect(overnight.precipitation.probability).toBe(50);
    expect(overnight.condition).toBe('rain');
    expect(overnight.weatherText).toBe('短暫陣雨');
    expect(overnight.confidence).toBe('medium');

    // Landscape and portrait both render the merged overnight slot AND the 7th slot (12:00–15:00)
    const forecast = makeSampleForecast({
      generatedAt: '2026-12-12T18:30:00+08:00',
      segments: sevenSegments,
    });
    const landscape = renderKindleWeatherSvg(forecast, { preview: true });
    expect(landscape.svg).toContain('明天 · 深夜');
    expect(landscape.svg).toContain('00:00–06:00');
    expect(landscape.svg).toContain('12:00–15:00');
    expect(landscape.svg).toContain('深夜合併');

    const portrait = renderKindleWeatherSvg(forecast, { orientation: 'portrait' });
    expect(portrait.svg).toContain('明天 · 深夜');
    expect(portrait.svg).toContain('00:00–06:00');
    expect(portrait.svg).toContain('12:00–15:00');
    expect(portrait.svg).toContain('深夜 00:00–06:00 已合併');
  });

  it('does not merge overnight segments when any slot is schedule-driven or standalone', () => {
    const daan: LocationRef = {
      id: 'tw-taipei-daan',
      name: '臺北市大安區',
      countryCode: 'TW',
      county: '臺北市',
      township: '大安區',
    };
    const withScheduleOvernight: SynthesizedForecastResponse['segments'] = [
      {
        location: daan,
        sourceType: 'default',
        startTime: '2026-12-13T00:00:00+08:00',
        endTime: '2026-12-13T03:00:00+08:00',
        sources: ['cwa'],
        temperature: { minC: 17, maxC: 18 },
        precipitation: { probability: 20 },
        condition: 'cloudy',
        weatherText: '多雲',
        confidence: 'medium',
      },
      {
        location: daan,
        sourceType: 'schedule',
        matchedEventTitle: '紅眼班機出發',
        startTime: '2026-12-13T03:00:00+08:00',
        endTime: '2026-12-13T06:00:00+08:00',
        sources: ['cwa'],
        temperature: { minC: 16, maxC: 17 },
        precipitation: { probability: 40 },
        condition: 'rain',
        weatherText: '短暫陣雨',
        confidence: 'medium',
      },
    ];

    const kept = consolidateKindleDisplaySegments(withScheduleOvernight);
    expect(kept).toHaveLength(2);
    expect(kept[0]?.isOvernightMerged).toBeUndefined();
    expect(kept[1]?.isOvernightMerged).toBeUndefined();
    expect(kept[1]?.matchedEventTitle).toBe('紅眼班機出發');
  });

  it('keeps high-confidence multi-source layout clean and shows concise divergence hint only on low confidence', () => {
    const base = makeSampleForecast();
    const multiSourceForecast = makeSampleForecast({
      summary: {
        ...base.summary,
        confidence: 'low',
        hasDivergence: true,
      },
      segments: [
        {
          ...base.segments[0]!,
          sources: ['cwa', 'open-meteo'],
          precipitation: { probability: 20, probabilitySpread: [20, 65] },
          confidence: 'low',
        },
        {
          ...base.segments[1]!,
          sources: ['cwa', 'open-meteo'],
          precipitation: { probability: 10, probabilitySpread: [10, 20] },
          confidence: 'high',
        },
      ],
    });

    const landscape = renderKindleWeatherSvg(multiSourceForecast, { preview: true });
    expect(landscape.svg).toContain('資料來源：CWA / Open-Meteo');
    expect(landscape.svg).toContain('⚠ 分歧 20–65%');
    // High-confidence segment must not trigger divergence noise
    expect(landscape.svg).not.toContain('⚠ 分歧 10–20%');

    const portrait = renderKindleWeatherSvg(multiSourceForecast, { orientation: 'portrait' });
    expect(portrait.svg).toContain('來源：CWA / Open-Meteo');
    expect(portrait.svg).toContain('⚠ 分歧 20–65%');
    expect(portrait.svg).not.toContain('⚠ 分歧 10–20%');

    // Pure high-confidence forecast should contain no warning symbol at all
    const cleanForecast = makeSampleForecast({
      summary: {
        ...base.summary,
        confidence: 'high',
        hasDivergence: false,
      },
      segments: base.segments.map((seg) => ({
        ...seg,
        sources: ['cwa', 'open-meteo'],
        confidence: 'high',
      })),
    });
    const cleanLandscape = renderKindleWeatherSvg(cleanForecast, { preview: true });
    expect(cleanLandscape.svg).not.toContain('⚠');
  });

  it('renders smart_day tomorrow focus badge in Hero and Mode B header while using tomorrow subtitle', () => {
    const base = makeSampleForecast();
    const tomorrowFocused = makeSampleForecast({
      generatedAt: '2026-12-13T21:30:00+08:00',
      summary: {
        ...base.summary,
        primaryCondition: 'clear',
        tempMinC: 19,
        tempMaxC: 25,
        maxRainProbability: 10,
        umbrellaRecommended: false,
        focus: {
          mode: 'smart_day',
          targetDay: 'tomorrow',
          label: '明日預報',
          startTime: '2026-12-14T06:00:00+08:00',
          endTime: '2026-12-15T00:00:00+08:00',
          excludedOvernight: true,
          segmentCount: 2,
        },
      },
      segments: [
        {
          ...base.segments[0]!,
          sourceType: 'default',
          matchedEventTitle: undefined,
          startTime: '2026-12-13T21:00:00+08:00',
          endTime: '2026-12-14T00:00:00+08:00',
          condition: 'rain',
          weatherText: '今晚短暫雨',
        },
        {
          ...base.segments[1]!,
          startTime: '2026-12-14T06:00:00+08:00',
          endTime: '2026-12-14T12:00:00+08:00',
          condition: 'clear',
          weatherText: '晴朗無雲',
        },
      ],
    });

    const landscape = renderKindleWeatherSvg(tomorrowFocused, { preview: true });
    expect(landscape.svg).toContain('明日預報 · 06:00–24:00');
    expect(landscape.svg).toContain('近期分時段預報');
    expect(landscape.svg).toContain('從現在起');
    expect(landscape.svg).toContain('晴朗 · 晴朗無雲');

    const portrait = renderKindleWeatherSvg(tomorrowFocused, { orientation: 'portrait' });
    expect(portrait.svg).toContain('明日預報 · 06:00–24:00');
    expect(portrait.svg).toContain('近期分時段預報');
    expect(portrait.svg).toContain('晴朗 · 晴朗無雲');
  });

  it('renders valid PNG buffers with exact dimensions', () => {
    const forecast = makeSampleForecast();

    const devicePng = renderKindleWeatherPng(forecast, {
      orientation: 'landscape-right',
      fontFiles: [],
      loadSystemFonts: false,
    });
    expect(devicePng.width).toBe(KINDLE_PORTRAIT_WIDTH);
    expect(devicePng.height).toBe(KINDLE_PORTRAIT_HEIGHT);
    expect(devicePng.png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);

    const previewPng = renderKindleWeatherPng(forecast, {
      orientation: 'landscape-right',
      preview: true,
      fontFiles: [],
      loadSystemFonts: false,
    });
    expect(previewPng.width).toBe(KINDLE_LANDSCAPE_WIDTH);
    expect(previewPng.height).toBe(KINDLE_LANDSCAPE_HEIGHT);
    expect(previewPng.deviceProfileId).toBe('kindle-pw5');
    expect(previewPng.png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  });

  it('scales vector SVG cleanly for Kobo Clara 2E (1072x1448) and custom resolutions', () => {
    const forecast = makeSampleForecast();

    // Default Kindle PW5 has zero extra canvas scale wrapper at root
    const pw5 = renderEinkWeatherSvg(forecast, { orientation: 'portrait' });
    expect(pw5.deviceProfileId).toBe('kindle-pw5');
    expect(pw5.svg).toMatch(
      /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1236" height="1648" viewBox="0 0 1236 1648">\n<rect x="0" y="0" width="1236" height="1648" fill="#FFFFFF"\/>\n<text /,
    );

    // Kobo Clara 2E portrait (1072×1448)
    const claraPortrait = renderEinkWeatherSvg(forecast, {
      deviceProfileId: 'kobo-clara-2e',
      orientation: 'portrait',
    });
    expect(claraPortrait.width).toBe(1072);
    expect(claraPortrait.height).toBe(1448);
    expect(claraPortrait.rotatedForDevice).toBe(false);
    expect(claraPortrait.deviceProfileId).toBe('kobo-clara-2e');
    expect(claraPortrait.svg).toContain('width="1072" height="1448" viewBox="0 0 1072 1448"');
    expect(claraPortrait.svg).toContain('Kobo Clara 2E · 1072×1448');
    expect(claraPortrait.svg).toContain('scale(0.867314)');

    // Kobo Clara 2E landscape-right rotated for native portrait framebuffer (1072×1448)
    const claraRotatedRight = renderEinkWeatherSvg(forecast, {
      deviceProfileId: 'kobo-clara-2e',
      orientation: 'landscape-right',
    });
    expect(claraRotatedRight.width).toBe(1072);
    expect(claraRotatedRight.height).toBe(1448);
    expect(claraRotatedRight.rotatedForDevice).toBe(true);
    expect(claraRotatedRight.svg).toContain('translate(1072, 0) rotate(90)');
    expect(claraRotatedRight.svg).toContain('Kobo Clara 2E · 1448×1072');

    // Kobo Clara 2E landscape-left rotated
    const claraRotatedLeft = renderEinkWeatherSvg(forecast, {
      deviceProfileId: 'kobo-clara-2e',
      orientation: 'landscape-left',
    });
    expect(claraRotatedLeft.svg).toContain('translate(0, 1448) rotate(-90)');

    // Kobo Clara 2E landscape preview (1448×1072)
    const claraPreview = renderEinkWeatherSvg(forecast, {
      deviceProfileId: 'kobo-clara-2e',
      orientation: 'landscape-right',
      preview: true,
    });
    expect(claraPreview.width).toBe(1448);
    expect(claraPreview.height).toBe(1072);
    expect(claraPreview.rotatedForDevice).toBe(false);

    // Custom dimensions given in landscape order (800×600) normalize cleanly
    const customPreview = renderEinkWeatherSvg(forecast, {
      width: 800,
      height: 600,
      orientation: 'landscape-right',
      preview: true,
    });
    expect(customPreview.deviceProfileId).toBe('custom');
    expect(customPreview.width).toBe(800);
    expect(customPreview.height).toBe(600);
    expect(customPreview.svg).toContain('Custom E-Ink · 800×600');

    const customRotated = renderEinkWeatherSvg(forecast, {
      width: 800,
      height: 600,
      orientation: 'landscape-right',
      preview: false,
    });
    expect(customRotated.width).toBe(600);
    expect(customRotated.height).toBe(800);
    expect(customRotated.rotatedForDevice).toBe(true);

    expect(() => renderEinkWeatherSvg(forecast, { width: 800 })).toThrow(RangeError);
    expect(() => renderEinkWeatherSvg(forecast, { width: 200, height: 300 })).toThrow(RangeError);

    // Rasterize Kobo Clara 2E PNG at native target pixels
    const claraPng = renderEinkWeatherPng(forecast, {
      deviceProfileId: 'kobo-clara-2e',
      orientation: 'landscape-right',
      preview: true,
      fontFiles: [],
      loadSystemFonts: false,
    });
    expect(claraPng.width).toBe(1448);
    expect(claraPng.height).toBe(1072);
    expect(claraPng.deviceProfileId).toBe('kobo-clara-2e');
    expect(claraPng.png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  });
});

describe('GET /api/render/kindle.png', () => {
  it('returns PNG image with expected headers and validates query params', async () => {
    const taipei = findTaiwanCountyById('tw-taipei')!;
    const now = () => new Date('2026-12-12T12:00:00+08:00');
    const db = createWeatherDatabase({ path: ':memory:', now });
    db.defaultLocations.create({ location: taipei, isPrimary: true });

    const provider = createStaticProvider([
      {
        provider: 'cwa',
        locationId: taipei.id,
        startTime: '2026-12-12T12:00:00+08:00',
        endTime: '2026-12-12T18:00:00+08:00',
        temperature: { minC: 20, maxC: 25 },
        precipitation: { probability: 30 },
        weatherCode: 'partly_cloudy',
        weatherText: '多雲時晴',
        fetchedAt: '2026-12-12T12:00:00+08:00',
      },
    ]);

    const app = createApp({ db, providers: [provider], now });

    const resDefault = await app.request('/api/render/kindle.png');
    expect(resDefault.status).toBe(200);
    expect(resDefault.headers.get('content-type')).toBe('image/png');
    expect(resDefault.headers.get('x-kindle-orientation')).toBe('landscape-right');
    expect(resDefault.headers.get('x-kindle-dimensions')).toBe('1236x1648');
    const buf = Buffer.from(await resDefault.arrayBuffer());
    expect(buf.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);

    const resPreview = await app.request('/api/render/kindle.png?preview=true&hours=12');
    expect(resPreview.status).toBe(200);
    expect(resPreview.headers.get('x-kindle-dimensions')).toBe('1648x1236');

    const resPortrait = await app.request('/api/render/kindle.png?orientation=portrait');
    expect(resPortrait.status).toBe(200);
    expect(resPortrait.headers.get('x-kindle-orientation')).toBe('portrait');
    expect(resPortrait.headers.get('x-kindle-dimensions')).toBe('1236x1648');

    const resBadOrient = await app.request('/api/render/kindle.png?orientation=upside-down');
    expect(resBadOrient.status).toBe(400);

    const resBadHours = await app.request('/api/render/kindle.png?hours=0');
    expect(resBadHours.status).toBe(400);

    db.close();
  }, 20_000);
});

describe('Multi-resolution E-Ink render endpoints (/api/render/profiles & /api/render/eink.png)', () => {
  it('lists profiles, renders Kobo Clara 2E and custom sizes, validates params, and isolates Kindle heartbeat', async () => {
    const taipei = findTaiwanCountyById('tw-taipei')!;
    const now = () => new Date('2026-12-12T12:00:00+08:00');
    const db = createWeatherDatabase({ path: ':memory:', now });
    db.defaultLocations.create({ location: taipei, isPrimary: true });

    const provider = createStaticProvider([
      {
        provider: 'cwa',
        locationId: taipei.id,
        startTime: '2026-12-12T12:00:00+08:00',
        endTime: '2026-12-12T18:00:00+08:00',
        temperature: { minC: 20, maxC: 25 },
        precipitation: { probability: 30 },
        weatherCode: 'partly_cloudy',
        weatherText: '多雲時晴',
        fetchedAt: '2026-12-12T12:00:00+08:00',
      },
    ]);

    const app = createApp({
      db,
      providers: [provider],
      now,
      kindle: {
        renderPngOptions: { fontFiles: [], loadSystemFonts: false },
      },
    });

    // 1. Profiles catalog
    const profilesRes = await app.request('/api/render/profiles');
    expect(profilesRes.status).toBe(200);
    const profilesJson = (await profilesRes.json()) as {
      defaultProfileId: string;
      items: Array<{ id: string; portraitWidth: number; portraitHeight: number }>;
    };
    expect(profilesJson.defaultProfileId).toBe('kindle-pw5');
    expect(profilesJson.items).toContainEqual(
      expect.objectContaining({
        id: 'kobo-clara-2e',
        portraitWidth: 1072,
        portraitHeight: 1448,
      }),
    );

    // 2. Kobo Clara 2E rotated device PNG via /api/render/eink.png
    const claraDeviceRes = await app.request('/api/render/eink.png?device=kobo-clara-2e');
    expect(claraDeviceRes.status).toBe(200);
    expect(claraDeviceRes.headers.get('x-eink-device')).toBe('kobo-clara-2e');
    expect(claraDeviceRes.headers.get('x-eink-orientation')).toBe('landscape-right');
    expect(claraDeviceRes.headers.get('x-eink-dimensions')).toBe('1072x1448');
    expect(claraDeviceRes.headers.get('x-kindle-dimensions')).toBe('1072x1448');
    const claraDeviceBuf = Buffer.from(await claraDeviceRes.arrayBuffer());
    expect(claraDeviceBuf.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);

    // 3. Kobo Clara 2E landscape preview PNG
    const claraPreviewRes = await app.request(
      '/api/render/eink.png?device=kobo-clara-2e&preview=true',
    );
    expect(claraPreviewRes.status).toBe(200);
    expect(claraPreviewRes.headers.get('x-eink-dimensions')).toBe('1448x1072');

    // 4. Custom dimensions
    const customRes = await app.request(
      '/api/render/eink.png?width=800&height=600&orientation=landscape-right&preview=true',
    );
    expect(customRes.status).toBe(200);
    expect(customRes.headers.get('x-eink-device')).toBe('custom');
    expect(customRes.headers.get('x-eink-dimensions')).toBe('800x600');

    // 5. Legacy /api/render/kindle.png also supports ?device=kobo-clara-2e
    const legacyClaraRes = await app.request(
      '/api/render/kindle.png?device=kobo-clara-2e&orientation=portrait',
    );
    expect(legacyClaraRes.status).toBe(200);
    expect(legacyClaraRes.headers.get('x-eink-device')).toBe('kobo-clara-2e');
    expect(legacyClaraRes.headers.get('x-eink-dimensions')).toBe('1072x1448');

    // 6. Heartbeat isolation: Kobo pull request must NOT mutate Kindle PW5 pullHeartbeat
    const koboPullRes = await app.request(
      '/api/render/eink.png?device=kobo-clara-2e&mode=pull&battery=42',
    );
    expect(koboPullRes.status).toBe(200);
    expect(koboPullRes.headers.get('x-kindle-pull-action')).toBeNull();
    const kindleSettings = db.kindleSettings.get();
    expect(kindleSettings.pullHeartbeat.lastHeartbeatAt).toBeUndefined();
    expect(kindleSettings.pullHeartbeat.batteryLevel).toBeUndefined();

    // 7. Query param validation (400)
    expect((await app.request('/api/render/eink.png?device=unknown-reader')).status).toBe(400);
    expect((await app.request('/api/render/eink.png?width=1072')).status).toBe(400);
    expect((await app.request('/api/render/eink.png?height=1448')).status).toBe(400);
    expect((await app.request('/api/render/eink.png?width=100&height=1448')).status).toBe(400);
    expect((await app.request('/api/render/eink.png?width=1072.5&height=1448')).status).toBe(400);

    db.close();
  }, 20_000);
});
