import { findTaiwanCountyById, type LocationRef, type NormalizedForecastSlot } from '@weather/shared';
import { describe, expect, it } from 'vitest';
import { createDefaultProviderConfig, type WeatherProvider } from '../src/index.js';

function createStubProvider(): WeatherProvider {
  return {
    id: 'stub-tw',
    name: 'Stub Taiwan Weather',
    defaultFetchIntervalMinutes: 30,
    supportsLocation(location: LocationRef) {
      return location.countryCode === 'TW';
    },
    async fetchForecast(location: LocationRef): Promise<NormalizedForecastSlot[]> {
      return [
        {
          provider: 'stub-tw',
          locationId: location.id,
          startTime: '2026-12-11T12:00:00+08:00',
          endTime: '2026-12-11T18:00:00+08:00',
          temperature: { minC: 20, maxC: 25 },
          precipitation: { probability: 20 },
          weatherCode: 'partly_cloudy',
          weatherText: '晴時多雲',
          fetchedAt: '2026-12-11T10:00:00+08:00',
        },
      ];
    },
  };
}

describe('@weather/core - WeatherProvider contract', () => {
  it('supports static provider implementation and location checks', async () => {
    const provider = createStubProvider();
    const taipei = findTaiwanCountyById('tw-taipei')!;
    const tokyo: LocationRef = {
      id: 'jp-tokyo',
      name: 'Tokyo',
      countryCode: 'JP',
      county: 'Tokyo',
      lat: 35.6762,
      lon: 139.6503,
    };

    expect(provider.supportsLocation(taipei)).toBe(true);
    expect(provider.supportsLocation(tokyo)).toBe(false);

    const slots = await provider.fetchForecast(taipei);
    expect(slots).toHaveLength(1);
    expect(slots[0]?.locationId).toBe('tw-taipei');
  });

  it('builds default ProviderConfig with optional overrides', () => {
    const provider = createStubProvider();

    expect(createDefaultProviderConfig(provider)).toEqual({
      providerId: 'stub-tw',
      enabled: true,
      fetchIntervalMinutes: 30,
      weight: 1.0,
    });

    expect(
      createDefaultProviderConfig(provider, {
        enabled: false,
        fetchIntervalMinutes: 60,
        weight: 0.5,
      }),
    ).toEqual({
      providerId: 'stub-tw',
      enabled: false,
      fetchIntervalMinutes: 60,
      weight: 0.5,
    });
  });
});
