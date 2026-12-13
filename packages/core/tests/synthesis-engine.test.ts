import { readFileSync } from 'node:fs';
import {
  SynthesizedForecastResponseSchema,
  findTaiwanCountyById,
  type NormalizedForecastSlot,
  type ProviderConfig,
  type WeatherCondition,
} from '@weather/shared';
import { describe, expect, it } from 'vitest';
import {
  SynthesisEngine,
  SynthesisError,
  fetchForecastFromProviders,
  parseCwa36HourForecast,
  synthesizeForecast,
  type ProviderFetchOutcome,
  type WeatherProvider,
} from '../src/index.js';

const FIXTURE_PATH = new URL('./fixtures/cwa-f-c0032-001.json', import.meta.url);
const CWA_FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as unknown;

const TAIPEI = findTaiwanCountyById('tw-taipei')!;
const TAICHUNG = findTaiwanCountyById('tw-taichung')!;
const KAOHSIUNG = findTaiwanCountyById('tw-kaohsiung')!;

const FIXED_GENERATED_AT = '2026-12-11T12:00:00+08:00';

function createSlot(overrides: {
  provider: string;
  locationId?: string;
  startTime?: string;
  endTime?: string;
  minC: number;
  maxC: number;
  apparentC?: number;
  probability: number;
  amountMm?: number;
  probabilityAvailable?: boolean;
  weatherCode: WeatherCondition;
  weatherText: string;
  fetchedAt?: string;
}): NormalizedForecastSlot {
  return {
    provider: overrides.provider,
    locationId: overrides.locationId ?? TAIPEI.id,
    startTime: overrides.startTime ?? '2026-12-11T12:00:00+08:00',
    endTime: overrides.endTime ?? '2026-12-11T18:00:00+08:00',
    temperature: {
      minC: overrides.minC,
      maxC: overrides.maxC,
      ...(overrides.apparentC !== undefined ? { apparentC: overrides.apparentC } : {}),
    },
    precipitation: {
      probability: overrides.probability,
      ...(overrides.amountMm !== undefined ? { amountMm: overrides.amountMm } : {}),
      ...(overrides.probabilityAvailable !== undefined
        ? { probabilityAvailable: overrides.probabilityAvailable }
        : {}),
    },
    weatherCode: overrides.weatherCode,
    weatherText: overrides.weatherText,
    fetchedAt: overrides.fetchedAt ?? '2026-12-11T11:30:00+08:00',
  };
}

describe('@weather/core - SynthesisEngine v1', () => {
  it('passes through single-source CWA fixture forecast and validates against response schema', () => {
    const cwaSlots = parseCwa36HourForecast(CWA_FIXTURE, TAIPEI, '2026-12-11T11:50:00+08:00');
    const outcomes: ProviderFetchOutcome[] = [{ providerId: 'cwa', ok: true, slots: cwaSlots }];

    const engine = new SynthesisEngine({
      now: () => new Date('2026-12-11T04:00:00Z'), // 12:00:00+08:00
    });

    const result = engine.synthesize({
      location: TAIPEI,
      outcomes,
    });

    expect(SynthesizedForecastResponseSchema.safeParse(result).success).toBe(true);
    expect(result.generatedAt).toBe(FIXED_GENERATED_AT);
    expect(result.resolvedBy).toBe('default');
    expect(result.dateRange).toEqual({
      start: '2026-12-11T12:00:00+08:00',
      end: '2026-12-12T18:00:00+08:00',
    });

    expect(result.segments).toHaveLength(3);
    for (const segment of result.segments) {
      expect(segment.sources).toEqual(['cwa']);
      expect(segment.confidence).toBe('medium');
      expect(segment.temperature.spreadMinMaxC).toBeUndefined();
      expect(segment.precipitation.probabilitySpread).toBeUndefined();
    }

    // 臺北市 Fixture：16–24°C（溫差 8°C）、最高降雨機率 80%、含雷雨時段
    expect(result.summary.locationLabel).toBe('臺北市');
    expect(result.summary.tempMinC).toBe(16);
    expect(result.summary.tempMaxC).toBe(24);
    expect(result.summary.apparentTempMinC).toBeUndefined();
    expect(result.summary.apparentTempMaxC).toBeUndefined();
    expect(result.summary.maxRainProbability).toBe(80);
    expect(result.summary.primaryCondition).toBe('thunderstorm');
    expect(result.summary.umbrellaRecommended).toBe(true);
    expect(result.summary.headline).toBe('臺北市｜16–24°C｜雷雨風險（降雨機率 80%），建議攜帶雨具');
    expect(result.summary.advisories.some((tip) => tip.includes('雷雨'))).toBe(true);
    expect(result.summary.advisories.some((tip) => tip.includes('溫差達 8°C'))).toBe(true);
  });

  it('handles Kaohsiung CWA fixture with heavy rain and fog advisories', () => {
    const kaohsiungSlots = parseCwa36HourForecast(
      CWA_FIXTURE,
      KAOHSIUNG,
      '2026-12-11T11:50:00+08:00',
    );
    const result = synthesizeForecast({
      location: KAOHSIUNG,
      outcomes: [{ providerId: 'cwa', ok: true, slots: kaohsiungSlots }],
      generatedAt: FIXED_GENERATED_AT,
    });

    expect(SynthesizedForecastResponseSchema.safeParse(result).success).toBe(true);
    expect(result.summary.tempMinC).toBe(20);
    expect(result.summary.tempMaxC).toBe(29);
    expect(result.summary.maxRainProbability).toBe(90);
    expect(result.summary.primaryCondition).toBe('heavy_rain');
    expect(result.summary.umbrellaRecommended).toBe(true);
    expect(result.summary.advisories.some((tip) => tip.includes('大雨'))).toBe(true);
    expect(result.summary.advisories.some((tip) => tip.includes('溫差達 9°C'))).toBe(true);
    expect(result.summary.advisories.some((tip) => tip.includes('有霧'))).toBe(true);
  });

  it('produces high confidence and preserves CWA primary anchor values on multi-source consensus', () => {
    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            minC: 18,
            maxC: 24,
            probability: 60,
            weatherCode: 'rain',
            weatherText: '多雲短暫陣雨',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            minC: 19,
            maxC: 24,
            probability: 70,
            amountMm: 1.5,
            weatherCode: 'rain',
            weatherText: '短暫雨',
          }),
        ],
      },
    ];

    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes,
      generatedAt: FIXED_GENERATED_AT,
    });

    expect(SynthesizedForecastResponseSchema.safeParse(result).success).toBe(true);
    expect(result.summary.confidence).toBe('high');
    expect(result.summary.hasDivergence).toBe(false);
    const segment = result.segments[0]!;
    expect(segment.sources).toEqual(['cwa', 'open-meteo']);
    expect(segment.confidence).toBe('high');
    // ADR-010 Anchor Mode: CWA primary values are NOT diluted by Open-Meteo
    expect(segment.temperature).toEqual({
      minC: 18,
      maxC: 24,
      spreadMinMaxC: [18, 24],
    });
    expect(segment.precipitation).toEqual({
      probability: 60,
      probabilitySpread: [60, 70],
    });
    expect(segment.condition).toBe('rain');
    expect(segment.weatherText).toBe('多雲短暫陣雨');
    expect(segment.sourceDetails).toHaveLength(2);
    expect(segment.sourceDetails?.[1]?.precipitation).toEqual({ probability: 70, amountMm: 1.5 });
  });

  it('omits spread fields when multiple sources agree identically', () => {
    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            minC: 21,
            maxC: 26,
            probability: 10,
            weatherCode: 'clear',
            weatherText: '晴天',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            minC: 21,
            maxC: 26,
            probability: 10,
            weatherCode: 'clear',
            weatherText: '晴朗',
          }),
        ],
      },
    ];

    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes,
      generatedAt: FIXED_GENERATED_AT,
    });

    const segment = result.segments[0]!;
    expect(segment.confidence).toBe('high');
    expect(segment.temperature.spreadMinMaxC).toBeUndefined();
    expect(segment.precipitation.probabilitySpread).toBeUndefined();
  });

  it('applies ProviderConfig weights and excludes disabled or zero-weight sources', () => {
    const configs: ProviderConfig[] = [
      { providerId: 'cwa', enabled: true, fetchIntervalMinutes: 30, weight: 2.0 },
      { providerId: 'open-meteo', enabled: true, fetchIntervalMinutes: 30, weight: 1.0 },
      { providerId: 'disabled-feed', enabled: false, fetchIntervalMinutes: 60, weight: 5.0 },
      { providerId: 'zero-weight', enabled: true, fetchIntervalMinutes: 60, weight: 0 },
    ];

    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            minC: 18,
            maxC: 24,
            probability: 60,
            weatherCode: 'rain',
            weatherText: '陰短暫陣雨',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            minC: 21,
            maxC: 27,
            probability: 30,
            weatherCode: 'cloudy',
            weatherText: '多雲',
          }),
        ],
      },
      {
        providerId: 'disabled-feed',
        ok: true,
        slots: [
          createSlot({
            provider: 'disabled-feed',
            minC: 5,
            maxC: 10,
            probability: 100,
            weatherCode: 'thunderstorm',
            weatherText: '雷雨',
          }),
        ],
      },
      {
        providerId: 'zero-weight',
        ok: true,
        slots: [
          createSlot({
            provider: 'zero-weight',
            minC: 35,
            maxC: 40,
            probability: 0,
            weatherCode: 'clear',
            weatherText: '晴天',
          }),
        ],
      },
    ];

    const result = synthesizeForecast(
      {
        location: TAIPEI,
        outcomes,
        providerConfigs: configs,
        generatedAt: FIXED_GENERATED_AT,
      },
      { primaryProviderId: null },
    );

    expect(SynthesizedForecastResponseSchema.safeParse(result).success).toBe(true);
    const segment = result.segments[0]!;
    expect(segment.sources).toEqual(['cwa', 'open-meteo']);
    // Pure weighted fallback (primaryProviderId: null): minC=(18*2+21*1)/3=19, maxC=25, prob=50
    expect(segment.temperature.minC).toBe(19);
    expect(segment.temperature.maxC).toBe(25);
    expect(segment.temperature.spreadMinMaxC).toEqual([18, 27]);
    expect(segment.precipitation.probability).toBe(50);
    expect(segment.precipitation.probabilitySpread).toEqual([30, 60]);
    // Moderate divergence (tempDiff=3, probDiff=30, maxEffPop=60 >= 40) => medium
    expect(segment.confidence).toBe('medium');
    expect(segment.condition).toBe('rain');
    expect(segment.weatherText).toBe('陰短暫陣雨');
  });

  it('produces low confidence on strong divergence, keeps anchor display, and triggers asymmetric umbrella', () => {
    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            minC: 17,
            maxC: 22,
            probability: 15,
            weatherCode: 'clear',
            weatherText: '晴天',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            minC: 23,
            maxC: 28,
            probability: 85,
            amountMm: 3.2,
            weatherCode: 'thunderstorm',
            weatherText: '雷陣雨',
          }),
        ],
      },
    ];

    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes,
      generatedAt: FIXED_GENERATED_AT,
    });

    expect(SynthesizedForecastResponseSchema.safeParse(result).success).toBe(true);
    const segment = result.segments[0]!;
    expect(segment.confidence).toBe('low');
    expect(segment.temperature.minC).toBe(17);
    expect(segment.temperature.maxC).toBe(22);
    expect(segment.temperature.spreadMinMaxC).toEqual([17, 28]);
    expect(segment.precipitation.probability).toBe(15);
    expect(segment.precipitation.probabilitySpread).toEqual([15, 85]);
    expect(segment.condition).toBe('clear');
    expect(segment.weatherText).toBe('晴天');
    expect(result.summary.confidence).toBe('low');
    expect(result.summary.hasDivergence).toBe(true);
    expect(result.summary.umbrellaRecommended).toBe(true);
    expect(
      result.summary.advisories.some((tip) => tip.includes('CWA 15% / Open-Meteo 85%')),
    ).toBe(true);
  });

  it('ignores Open-Meteo coarse-grid false high PoP when amountMm < 0.3mm (ADR-010 pitfall 1)', () => {
    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            minC: 18,
            maxC: 21,
            probability: 10,
            weatherCode: 'cloudy',
            weatherText: '多雲',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            minC: 17.5,
            maxC: 20.5,
            probability: 96,
            amountMm: 0,
            weatherCode: 'cloudy',
            weatherText: '陰天',
          }),
        ],
      },
    ];

    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes,
      generatedAt: FIXED_GENERATED_AT,
    });

    const segment = result.segments[0]!;
    expect(segment.confidence).toBe('high');
    expect(segment.precipitation.probability).toBe(10);
    expect(segment.precipitation.probabilitySpread).toBeUndefined();
    expect(result.summary.hasDivergence).toBe(false);
    expect(result.summary.umbrellaRecommended).toBe(false);
    // Raw Open-Meteo numbers remain transparently inspectable in sourceDetails
    expect(segment.sourceDetails?.[1]?.precipitation).toEqual({ probability: 96, amountMm: 0 });
  });

  it('preserves high confidence when wet primary agrees with light-drizzle corroborator (CWA 70% vs Open-Meteo 67% / 0.2mm)', () => {
    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            minC: 19,
            maxC: 20,
            probability: 70,
            weatherCode: 'rain',
            weatherText: '陰短暫雨',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            minC: 19.4,
            maxC: 19.7,
            probability: 67,
            amountMm: 0.2,
            weatherCode: 'rain',
            weatherText: '毛毛雨',
          }),
        ],
      },
    ];

    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes,
      generatedAt: FIXED_GENERATED_AT,
    });

    const segment = result.segments[0]!;
    expect(segment.confidence).toBe('high');
    expect(segment.precipitation).toEqual({
      probability: 70,
      probabilitySpread: [67, 70],
    });
    expect(result.summary.hasDivergence).toBe(false);
    expect(result.summary.umbrellaRecommended).toBe(true);

    // Conversely, when CWA is 70% wet and Open-Meteo is genuinely dry (10%, 0mm), it still flags low
    const genuineDryDisagreement = synthesizeForecast({
      location: TAIPEI,
      outcomes: [
        outcomes[0]!,
        {
          providerId: 'open-meteo',
          ok: true,
          slots: [
            createSlot({
              provider: 'open-meteo',
              minC: 19,
              maxC: 20,
              probability: 10,
              amountMm: 0,
              weatherCode: 'cloudy',
              weatherText: '陰天',
            }),
          ],
        },
      ],
      generatedAt: FIXED_GENERATED_AT,
    });
    expect(genuineDryDisagreement.segments[0]?.confidence).toBe('low');
    expect(genuineDryDisagreement.segments[0]?.precipitation.probabilitySpread).toEqual([10, 70]);
  });

  it('does not downgrade same-side high-rain consensus to low confidence (ADR-010 pitfall 2)', () => {
    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            minC: 17,
            maxC: 19,
            probability: 50,
            weatherCode: 'rain',
            weatherText: '陰短暫雨',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            minC: 16.5,
            maxC: 18.5,
            probability: 98,
            amountMm: 1.3,
            weatherCode: 'rain',
            weatherText: '小雨',
          }),
        ],
      },
    ];

    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes,
      generatedAt: FIXED_GENERATED_AT,
    });

    const segment = result.segments[0]!;
    expect(segment.confidence).toBe('high');
    expect(segment.precipitation.probability).toBe(50);
    expect(segment.precipitation.probabilitySpread).toEqual([50, 98]);
    expect(result.summary.hasDivergence).toBe(false);
    expect(result.summary.umbrellaRecommended).toBe(true);
  });

  it('flags cross-decision-line divergence (<30% vs >=60% with rain) and triggers asymmetric umbrella', () => {
    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            minC: 20,
            maxC: 24,
            probability: 25,
            weatherCode: 'cloudy',
            weatherText: '多雲',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            minC: 19.5,
            maxC: 23.5,
            probability: 60,
            amountMm: 0.9,
            weatherCode: 'rain',
            weatherText: '小雨',
          }),
        ],
      },
    ];

    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes,
      generatedAt: FIXED_GENERATED_AT,
    });

    const segment = result.segments[0]!;
    // Even though 60 - 25 = 35 < 40, crossing 30% vs 60% decision line marks low confidence
    expect(segment.confidence).toBe('low');
    expect(segment.precipitation.probability).toBe(25);
    expect(segment.precipitation.probabilitySpread).toEqual([25, 60]);
    expect(result.summary.confidence).toBe('low');
    expect(result.summary.hasDivergence).toBe(true);
    expect(result.summary.umbrellaRecommended).toBe(true);
    expect(result.summary.headline).toContain('來源分歧');
    expect(result.summary.headline).toContain('建議備用雨具');
    expect(result.summary.advisories).toContain(
      '氣象來源對降雨看法分歧（CWA 25% / Open-Meteo 60%），天氣變數較大，建議備用雨具',
    );
  });

  it('handles Open-Meteo models without native PoP gracefully (ADR-010 pitfall 3)', () => {
    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            minC: 19,
            maxC: 23,
            probability: 20,
            weatherCode: 'cloudy',
            weatherText: '多雲',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            minC: 18.5,
            maxC: 22.5,
            probability: 65,
            amountMm: 1.2,
            probabilityAvailable: false,
            weatherCode: 'rain',
            weatherText: '小雨',
          }),
        ],
      },
    ];

    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes,
      generatedAt: FIXED_GENERATED_AT,
    });

    const segment = result.segments[0]!;
    expect(segment.confidence).toBe('high');
    expect(segment.precipitation.probability).toBe(20);
    expect(segment.precipitation.probabilitySpread).toBeUndefined();
    expect(segment.sourceDetails?.[1]?.precipitation.probabilityAvailable).toBe(false);
    expect(result.summary.umbrellaRecommended).toBe(false);
  });

  it('falls back to other available provider seamlessly when primary anchor (CWA) is absent', () => {
    const outcomes: ProviderFetchOutcome[] = [
      { providerId: 'cwa', ok: false, error: 'HTTP 503' },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            minC: 19,
            maxC: 25,
            apparentC: 21,
            probability: 55,
            amountMm: 1.1,
            weatherCode: 'rain',
            weatherText: '短暫陣雨',
          }),
        ],
      },
    ];

    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes,
      generatedAt: FIXED_GENERATED_AT,
    });

    const segment = result.segments[0]!;
    expect(segment.sources).toEqual(['open-meteo']);
    expect(segment.confidence).toBe('medium');
    expect(segment.temperature).toEqual({ minC: 19, maxC: 25, apparentC: 21 });
    expect(segment.precipitation.probability).toBe(55);
    expect(segment.condition).toBe('rain');
    expect(result.summary.umbrellaRecommended).toBe(true);
  });

  it('aligns non-identical time boundaries across providers into non-overlapping segments', () => {
    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            startTime: '2026-12-11T12:00:00+08:00',
            endTime: '2026-12-12T00:00:00+08:00',
            minC: 18,
            maxC: 24,
            probability: 40,
            weatherCode: 'cloudy',
            weatherText: '多雲',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            startTime: '2026-12-11T12:00:00+08:00',
            endTime: '2026-12-11T18:00:00+08:00',
            minC: 20,
            maxC: 24,
            probability: 30,
            weatherCode: 'partly_cloudy',
            weatherText: '晴時多雲',
          }),
          createSlot({
            provider: 'open-meteo',
            startTime: '2026-12-11T18:00:00+08:00',
            endTime: '2026-12-12T00:00:00+08:00',
            minC: 18,
            maxC: 20,
            probability: 70,
            weatherCode: 'rain',
            weatherText: '陣雨',
          }),
        ],
      },
    ];

    const result = synthesizeForecast(
      {
        location: TAIPEI,
        outcomes,
        generatedAt: FIXED_GENERATED_AT,
      },
      { primaryProviderId: null },
    );

    expect(SynthesizedForecastResponseSchema.safeParse(result).success).toBe(true);
    expect(result.segments).toHaveLength(2);
    expect(result.segments[0]?.startTime).toBe('2026-12-11T12:00:00+08:00');
    expect(result.segments[0]?.endTime).toBe('2026-12-11T18:00:00+08:00');
    expect(result.segments[0]?.sources).toEqual(['cwa', 'open-meteo']);
    expect(result.segments[0]?.precipitation.probability).toBe(35);

    expect(result.segments[1]?.startTime).toBe('2026-12-11T18:00:00+08:00');
    expect(result.segments[1]?.endTime).toBe('2026-12-12T00:00:00+08:00');
    expect(result.segments[1]?.sources).toEqual(['cwa', 'open-meteo']);
    expect(result.segments[1]?.precipitation.probability).toBe(55);
    expect(result.segments[1]?.condition).toBe('rain');
  });

  it('gracefully degrades when one provider fails during multi-provider fetch', async () => {
    const cwaSlots = parseCwa36HourForecast(CWA_FIXTURE, TAIPEI, '2026-12-11T11:50:00+08:00');
    const healthyProvider: WeatherProvider = {
      id: 'cwa',
      name: 'CWA',
      defaultFetchIntervalMinutes: 30,
      supportsLocation: () => true,
      async fetchForecast() {
        return cwaSlots;
      },
    };
    const brokenProvider: WeatherProvider = {
      id: 'open-meteo',
      name: 'Open-Meteo',
      defaultFetchIntervalMinutes: 30,
      supportsLocation: () => true,
      async fetchForecast() {
        throw new Error('HTTP 503 Service Unavailable');
      },
    };

    const outcomes = await fetchForecastFromProviders([healthyProvider, brokenProvider], TAIPEI);
    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes,
      generatedAt: FIXED_GENERATED_AT,
    });

    expect(SynthesizedForecastResponseSchema.safeParse(result).success).toBe(true);
    expect(result.segments).toHaveLength(3);
    expect(result.segments.every((seg) => seg.sources.length === 1 && seg.sources[0] === 'cwa')).toBe(
      true,
    );
    expect(result.segments.every((seg) => seg.confidence === 'medium')).toBe(true);
  });

  it('throws SynthesisError(NO_FORECAST_DATA) with failure details when all providers fail', () => {
    const outcomes: ProviderFetchOutcome[] = [
      { providerId: 'cwa', ok: false, error: 'HTTP 401 Unauthorized' },
      { providerId: 'open-meteo', ok: false, error: 'Network timeout' },
    ];

    let caught: unknown;
    try {
      synthesizeForecast({ location: TAIPEI, outcomes, generatedAt: FIXED_GENERATED_AT });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(SynthesisError);
    const err = caught as SynthesisError;
    expect(err.code).toBe('NO_FORECAST_DATA');
    expect(err.failedProviders).toEqual([
      { providerId: 'cwa', error: 'HTTP 401 Unauthorized' },
      { providerId: 'open-meteo', error: 'Network timeout' },
    ]);
  });

  it('supports multi-target schedule + default mixed synthesis with time window clipping', () => {
    const engine = new SynthesisEngine();

    const result = engine.synthesizeTargets({
      generatedAt: FIXED_GENERATED_AT,
      targets: [
        {
          location: TAIPEI,
          sourceType: 'default',
          window: {
            startTime: '2026-12-11T08:00:00+08:00',
            endTime: '2026-12-11T12:00:00+08:00',
          },
          outcomes: [
            {
              providerId: 'cwa',
              ok: true,
              slots: [
                createSlot({
                  provider: 'cwa',
                  locationId: TAIPEI.id,
                  startTime: '2026-12-11T06:00:00+08:00',
                  endTime: '2026-12-11T18:00:00+08:00',
                  minC: 15,
                  maxC: 20,
                  probability: 20,
                  weatherCode: 'cloudy',
                  weatherText: '多雲',
                }),
              ],
            },
          ],
        },
        {
          location: TAICHUNG,
          sourceType: 'schedule',
          matchedEventTitle: '臺中客戶會議',
          window: {
            startTime: '2026-12-11T12:00:00+08:00',
            endTime: '2026-12-11T18:00:00+08:00',
          },
          outcomes: [
            {
              providerId: 'cwa',
              ok: true,
              slots: [
                createSlot({
                  provider: 'cwa',
                  locationId: TAICHUNG.id,
                  startTime: '2026-12-11T12:00:00+08:00',
                  endTime: '2026-12-11T18:00:00+08:00',
                  minC: 22,
                  maxC: 28,
                  probability: 10,
                  weatherCode: 'clear',
                  weatherText: '晴天',
                }),
              ],
            },
          ],
        },
      ],
    });

    expect(SynthesizedForecastResponseSchema.safeParse(result).success).toBe(true);
    expect(result.resolvedBy).toBe('mixed');
    expect(result.summary.locationLabel).toBe('臺北市 → 臺中市');
    expect(result.summary.tempMinC).toBe(15);
    expect(result.summary.tempMaxC).toBe(28);
    expect(result.summary.advisories.some((tip) => tip.includes('溫差達 13°C'))).toBe(true);
    expect(result.summary.advisories.some((tip) => tip.includes('低溫偏冷'))).toBe(true);
    expect(result.segments).toHaveLength(2);
    expect(result.segments[0]?.startTime).toBe('2026-12-11T08:00:00+08:00');
    expect(result.segments[0]?.endTime).toBe('2026-12-11T12:00:00+08:00');
    expect(result.segments[0]?.sourceType).toBe('default');
    expect(result.segments[1]?.sourceType).toBe('schedule');
    expect(result.segments[1]?.matchedEventTitle).toBe('臺中客戶會議');
  });

  it('aligns identical instants across different timezone offsets (Z vs +08:00) and handles all-zero weights safely', () => {
    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            startTime: '2026-12-11T12:00:00+08:00',
            endTime: '2026-12-11T18:00:00+08:00',
            minC: 20,
            maxC: 24,
            probability: 20,
            weatherCode: 'clear',
            weatherText: '晴天',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            startTime: '2026-12-11T04:00:00Z',
            endTime: '2026-12-11T10:00:00Z',
            minC: 20,
            maxC: 26,
            probability: 20,
            weatherCode: 'partly_cloudy',
            weatherText: '晴時多雲',
          }),
        ],
      },
    ];

    const result = synthesizeForecast(
      {
        location: TAIPEI,
        outcomes,
        sourceType: 'schedule',
        matchedEventTitle: '臺北行程',
        providerConfigs: [
          { providerId: 'cwa', enabled: true, fetchIntervalMinutes: 30, weight: 0 },
          { providerId: 'open-meteo', enabled: true, fetchIntervalMinutes: 30, weight: 0 },
        ],
        generatedAt: FIXED_GENERATED_AT,
      },
      { primaryProviderId: null },
    );

    expect(SynthesizedForecastResponseSchema.safeParse(result).success).toBe(true);
    expect(result.resolvedBy).toBe('schedule');
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0]?.sources).toEqual(['cwa', 'open-meteo']);
    expect(result.segments[0]?.temperature.minC).toBe(20);
    expect(result.segments[0]?.temperature.maxC).toBe(25);
    expect(result.segments[0]?.condition).toBe('partly_cloudy');
    expect(result.segments[0]?.confidence).toBe('high');
  });

  it('fuses apparentC with weighted average and computes summary apparent range without altering headline/advisories', () => {
    const configs: ProviderConfig[] = [
      { providerId: 'cwa', enabled: true, fetchIntervalMinutes: 30, weight: 2.0 },
      { providerId: 'open-meteo', enabled: true, fetchIntervalMinutes: 30, weight: 1.0 },
    ];

    const outcomes: ProviderFetchOutcome[] = [
      {
        providerId: 'cwa',
        ok: true,
        slots: [
          createSlot({
            provider: 'cwa',
            startTime: '2026-12-11T12:00:00+08:00',
            endTime: '2026-12-11T15:00:00+08:00',
            minC: 20,
            maxC: 22,
            apparentC: 19,
            probability: 20,
            weatherCode: 'cloudy',
            weatherText: '多雲',
          }),
          createSlot({
            provider: 'cwa',
            startTime: '2026-12-11T15:00:00+08:00',
            endTime: '2026-12-11T18:00:00+08:00',
            minC: 18,
            maxC: 20,
            apparentC: 16,
            probability: 20,
            weatherCode: 'cloudy',
            weatherText: '多雲',
          }),
        ],
      },
      {
        providerId: 'open-meteo',
        ok: true,
        slots: [
          createSlot({
            provider: 'open-meteo',
            startTime: '2026-12-11T12:00:00+08:00',
            endTime: '2026-12-11T15:00:00+08:00',
            minC: 20,
            maxC: 22,
            apparentC: 22,
            probability: 20,
            weatherCode: 'cloudy',
            weatherText: '陰',
          }),
          // Second slot omits apparentC to verify partial-provider fallback
          createSlot({
            provider: 'open-meteo',
            startTime: '2026-12-11T15:00:00+08:00',
            endTime: '2026-12-11T18:00:00+08:00',
            minC: 18,
            maxC: 20,
            probability: 20,
            weatherCode: 'cloudy',
            weatherText: '陰',
          }),
        ],
      },
    ];

    const result = synthesizeForecast(
      {
        location: TAIPEI,
        outcomes,
        providerConfigs: configs,
        generatedAt: FIXED_GENERATED_AT,
      },
      { primaryProviderId: null },
    );

    expect(SynthesizedForecastResponseSchema.safeParse(result).success).toBe(true);
    // Slot 1 weighted apparentC: (19*2 + 22*1) / 3 = 20
    expect(result.segments[0]?.temperature.apparentC).toBe(20);
    // Slot 2 only CWA has apparentC = 16
    expect(result.segments[1]?.temperature.apparentC).toBe(16);
    expect(result.summary.apparentTempMinC).toBe(16);
    expect(result.summary.apparentTempMaxC).toBe(20);
    // Headline remains based on actual temp range (18-22°C)
    expect(result.summary.headline).toBe('臺北市｜18–22°C｜多雲陰天，降雨機率 20%');
  });

  it('rejects invalid slot or window time ranges with SynthesisError(INVALID_TIME_RANGE)', () => {
    expect(() =>
      synthesizeForecast({
        location: TAIPEI,
        outcomes: [
          {
            providerId: 'cwa',
            ok: true,
            slots: [
              createSlot({
                provider: 'cwa',
                startTime: '2026-12-11T18:00:00+08:00',
                endTime: '2026-12-11T12:00:00+08:00',
                minC: 18,
                maxC: 22,
                probability: 20,
                weatherCode: 'cloudy',
                weatherText: '多雲',
              }),
            ],
          },
        ],
        generatedAt: FIXED_GENERATED_AT,
      }),
    ).toThrow(SynthesisError);

    expect(() =>
      synthesizeForecast({
        location: TAIPEI,
        window: {
          startTime: '2026-12-11T18:00:00+08:00',
          endTime: '2026-12-11T18:00:00+08:00',
        },
        outcomes: [],
        generatedAt: FIXED_GENERATED_AT,
      }),
    ).toThrow(SynthesisError);
  });

  it('smart_day focuses today remaining active hours before 21:00 while preserving full segments (Mode B)', () => {
    const slots: NormalizedForecastSlot[] = [
      createSlot({
        provider: 'cwa',
        startTime: '2026-12-13T09:00:00+08:00',
        endTime: '2026-12-13T15:00:00+08:00',
        minC: 21,
        maxC: 25,
        probability: 10,
        weatherCode: 'clear',
        weatherText: '晴朗',
      }),
      createSlot({
        provider: 'cwa',
        startTime: '2026-12-13T15:00:00+08:00',
        endTime: '2026-12-14T00:00:00+08:00',
        minC: 19,
        maxC: 22,
        probability: 20,
        weatherCode: 'partly_cloudy',
        weatherText: '晴時多雲',
      }),
      // Tomorrow overnight (cold & rainy) -> must NOT affect today's Hero summary
      createSlot({
        provider: 'cwa',
        startTime: '2026-12-14T00:00:00+08:00',
        endTime: '2026-12-14T06:00:00+08:00',
        minC: 12,
        maxC: 14,
        probability: 90,
        weatherCode: 'heavy_rain',
        weatherText: '大雨',
      }),
      createSlot({
        provider: 'cwa',
        startTime: '2026-12-14T06:00:00+08:00',
        endTime: '2026-12-14T18:00:00+08:00',
        minC: 16,
        maxC: 20,
        probability: 70,
        weatherCode: 'rain',
        weatherText: '短暫陣雨',
      }),
    ];

    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes: [{ providerId: 'cwa', ok: true, slots }],
      generatedAt: '2026-12-13T09:30:00+08:00',
      summaryFocus: {
        mode: 'smart_day',
        referenceTime: new Date('2026-12-13T09:30:00+08:00'),
      },
    });

    expect(result.summary.focus).toEqual({
      mode: 'smart_day',
      targetDay: 'today',
      label: '今日預報',
      startTime: '2026-12-13T09:00:00+08:00',
      endTime: '2026-12-14T00:00:00+08:00',
      excludedOvernight: false,
      segmentCount: 2,
    });
    expect(result.summary.tempMinC).toBe(19);
    expect(result.summary.tempMaxC).toBe(25);
    expect(result.summary.maxRainProbability).toBe(20);
    expect(result.summary.umbrellaRecommended).toBe(false);
    expect(result.summary.primaryCondition).toBe('partly_cloudy');
    // Mode B: all 4 segments remain intact
    expect(result.segments).toHaveLength(4);
  });

  it('smart_day switches to tomorrow (06:00-24:00) at 21:00 and excludes unscheduled 00:00-06:00', () => {
    const slots: NormalizedForecastSlot[] = [
      // Tonight 21:00-24:00 (rainy) -> kept in segments (Mode B), excluded from tomorrow Hero summary
      createSlot({
        provider: 'cwa',
        startTime: '2026-12-13T21:00:00+08:00',
        endTime: '2026-12-14T00:00:00+08:00',
        minC: 17,
        maxC: 18,
        probability: 80,
        weatherCode: 'rain',
        weatherText: '陰有雨',
      }),
      // Tomorrow overnight 00:00-06:00 (cold & rainy, unscheduled) -> excluded from tomorrow Hero summary
      createSlot({
        provider: 'cwa',
        startTime: '2026-12-14T00:00:00+08:00',
        endTime: '2026-12-14T03:00:00+08:00',
        minC: 13,
        maxC: 14,
        probability: 75,
        weatherCode: 'rain',
        weatherText: '短暫陣雨',
      }),
      createSlot({
        provider: 'cwa',
        startTime: '2026-12-14T03:00:00+08:00',
        endTime: '2026-12-14T06:00:00+08:00',
        minC: 12,
        maxC: 13,
        probability: 60,
        weatherCode: 'rain',
        weatherText: '短暫陣雨',
      }),
      // Tomorrow daytime 06:00-24:00 (warm & clear) -> included in tomorrow Hero summary
      createSlot({
        provider: 'cwa',
        startTime: '2026-12-14T06:00:00+08:00',
        endTime: '2026-12-14T15:00:00+08:00',
        minC: 20,
        maxC: 26,
        probability: 10,
        weatherCode: 'clear',
        weatherText: '晴朗',
      }),
      createSlot({
        provider: 'cwa',
        startTime: '2026-12-14T15:00:00+08:00',
        endTime: '2026-12-15T00:00:00+08:00',
        minC: 19,
        maxC: 23,
        probability: 20,
        weatherCode: 'partly_cloudy',
        weatherText: '晴時多雲',
      }),
    ];

    const result = synthesizeForecast({
      location: TAIPEI,
      outcomes: [{ providerId: 'cwa', ok: true, slots }],
      generatedAt: '2026-12-13T21:00:00+08:00',
      summaryFocus: {
        mode: 'smart_day',
        referenceTime: new Date('2026-12-13T21:00:00+08:00'),
      },
    });

    expect(result.summary.focus).toEqual({
      mode: 'smart_day',
      targetDay: 'tomorrow',
      label: '明日預報',
      startTime: '2026-12-14T06:00:00+08:00',
      endTime: '2026-12-15T00:00:00+08:00',
      excludedOvernight: true,
      segmentCount: 2,
    });
    expect(result.summary.tempMinC).toBe(19);
    expect(result.summary.tempMaxC).toBe(26);
    expect(result.summary.maxRainProbability).toBe(20);
    expect(result.summary.umbrellaRecommended).toBe(false);
    // 06:00-15:00 (9h clear) vs 15:00-24:00 (9h partly_cloudy) -> tie breaks to higher severity partly_cloudy (NOT tonight/overnight rain)
    expect(result.summary.primaryCondition).toBe('partly_cloudy');
    // Mode B: tonight 21:00 & overnight segments stay in `segments`
    expect(result.segments).toHaveLength(5);
    expect(result.segments[0]?.startTime).toBe('2026-12-13T21:00:00+08:00');
  });

  it('smart_day includes overnight 00:00-06:00 slots when a schedule event is present', () => {
    const engine = new SynthesisEngine();
    const result = engine.synthesizeTargets({
      generatedAt: '2026-12-13T21:30:00+08:00',
      summaryFocus: {
        mode: 'smart_day',
        referenceTime: new Date('2026-12-13T21:30:00+08:00'),
      },
      targets: [
        {
          location: TAIPEI,
          sourceType: 'default',
          window: {
            startTime: '2026-12-14T00:00:00+08:00',
            endTime: '2026-12-14T03:00:00+08:00',
          },
          outcomes: [
            {
              providerId: 'cwa',
              ok: true,
              slots: [
                createSlot({
                  provider: 'cwa',
                  startTime: '2026-12-14T00:00:00+08:00',
                  endTime: '2026-12-14T03:00:00+08:00',
                  minC: 11,
                  maxC: 12,
                  probability: 10,
                  weatherCode: 'cloudy',
                  weatherText: '多雲',
                }),
              ],
            },
          ],
        },
        {
          location: TAICHUNG,
          sourceType: 'schedule',
          matchedEventTitle: '紅眼班機接送',
          window: {
            startTime: '2026-12-14T03:00:00+08:00',
            endTime: '2026-12-14T06:00:00+08:00',
          },
          outcomes: [
            {
              providerId: 'cwa',
              ok: true,
              slots: [
                createSlot({
                  provider: 'cwa',
                  locationId: TAICHUNG.id,
                  startTime: '2026-12-14T03:00:00+08:00',
                  endTime: '2026-12-14T06:00:00+08:00',
                  minC: 15,
                  maxC: 16,
                  probability: 70,
                  weatherCode: 'rain',
                  weatherText: '短暫陣雨',
                }),
              ],
            },
          ],
        },
        {
          location: TAIPEI,
          sourceType: 'default',
          window: {
            startTime: '2026-12-14T06:00:00+08:00',
            endTime: '2026-12-14T18:00:00+08:00',
          },
          outcomes: [
            {
              providerId: 'cwa',
              ok: true,
              slots: [
                createSlot({
                  provider: 'cwa',
                  startTime: '2026-12-14T06:00:00+08:00',
                  endTime: '2026-12-14T18:00:00+08:00',
                  minC: 20,
                  maxC: 24,
                  probability: 10,
                  weatherCode: 'clear',
                  weatherText: '晴朗',
                }),
              ],
            },
          ],
        },
      ],
    });

    // 00:00-03:00 default (11°C) excluded; 03:00-06:00 schedule (15°C, 70% rain) + 06:00-18:00 included!
    expect(result.summary.focus).toEqual({
      mode: 'smart_day',
      targetDay: 'tomorrow',
      label: '明日預報',
      startTime: '2026-12-14T03:00:00+08:00',
      endTime: '2026-12-14T18:00:00+08:00',
      excludedOvernight: true,
      segmentCount: 2,
    });
    expect(result.summary.tempMinC).toBe(15);
    expect(result.summary.tempMaxC).toBe(24);
    expect(result.summary.maxRainProbability).toBe(70);
    expect(result.summary.umbrellaRecommended).toBe(true);
    expect(result.summary.locationLabel).toBe('臺中市 → 臺北市');
  });
});
