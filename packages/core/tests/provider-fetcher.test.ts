import {
  findTaiwanCountyById,
  type LocationRef,
  type NormalizedForecastSlot,
  type ProviderConfig,
} from '@weather/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  fetchForecastFromProviders,
  getEligibleProviders,
  summarizeProviderOutcomes,
  type WeatherProvider,
} from '../src/index.js';

const TAIPEI = findTaiwanCountyById('tw-taipei')!;
const TOKYO: LocationRef = {
  id: 'jp-tokyo',
  name: 'Tokyo',
  countryCode: 'JP',
  county: 'Tokyo',
  lat: 35.6762,
  lon: 139.6503,
};

function makeSlot(provider: string, locationId: string): NormalizedForecastSlot {
  return {
    provider,
    locationId,
    startTime: '2026-12-11T12:00:00+08:00',
    endTime: '2026-12-11T18:00:00+08:00',
    temperature: { minC: 18, maxC: 24 },
    precipitation: { probability: 50 },
    weatherCode: 'rain',
    weatherText: '多雲短暫雨',
    fetchedAt: '2026-12-11T11:30:00+08:00',
  };
}

function createMockProvider(options: {
  id: string;
  supportedCountry?: string;
  slots?: NormalizedForecastSlot[];
  error?: unknown;
  onFetch?: (location: LocationRef, signal?: AbortSignal) => void;
}): WeatherProvider {
  return {
    id: options.id,
    name: `Mock ${options.id}`,
    defaultFetchIntervalMinutes: 30,
    supportsLocation(location: LocationRef) {
      return options.supportedCountry ? location.countryCode === options.supportedCountry : true;
    },
    async fetchForecast(location: LocationRef, signal?: AbortSignal) {
      options.onFetch?.(location, signal);
      if (options.error !== undefined) {
        throw options.error;
      }
      return options.slots ?? [makeSlot(options.id, location.id)];
    },
  };
}

describe('@weather/core - multi-provider fetcher and fault isolation', () => {
  it('filters providers by ProviderConfig.enabled and supportsLocation', () => {
    const cwa = createMockProvider({ id: 'cwa', supportedCountry: 'TW' });
    const openMeteo = createMockProvider({ id: 'open-meteo' });
    const disabledProvider = createMockProvider({ id: 'disabled-source' });

    const configs: ProviderConfig[] = [
      { providerId: 'cwa', enabled: true, fetchIntervalMinutes: 30, weight: 1.5 },
      { providerId: 'disabled-source', enabled: false, fetchIntervalMinutes: 60, weight: 1.0 },
    ];

    const taipeiEligible = getEligibleProviders([cwa, openMeteo, disabledProvider], TAIPEI, configs);
    expect(taipeiEligible.map((e) => e.provider.id)).toEqual(['cwa', 'open-meteo']);
    expect(taipeiEligible[0]?.config.weight).toBe(1.5);
    expect(taipeiEligible[1]?.config.weight).toBe(1.0);

    const tokyoEligible = getEligibleProviders([cwa, openMeteo, disabledProvider], TOKYO, configs);
    expect(tokyoEligible.map((e) => e.provider.id)).toEqual(['open-meteo']);
  });

  it('isolates provider failures via Promise.allSettled without aborting healthy providers', async () => {
    const healthy = createMockProvider({ id: 'cwa', supportedCountry: 'TW' });
    const failing = createMockProvider({
      id: 'open-meteo',
      error: new Error('upstream timeout 504'),
    });
    const nonErrorReject = createMockProvider({
      id: 'legacy-feed',
      error: 'string rejection reason',
    });

    const outcomes = await fetchForecastFromProviders([healthy, failing, nonErrorReject], TAIPEI);

    expect(outcomes).toHaveLength(3);
    expect(outcomes[0]).toMatchObject({ providerId: 'cwa', ok: true });
    expect(outcomes[1]).toEqual({
      providerId: 'open-meteo',
      ok: false,
      error: 'upstream timeout 504',
    });
    expect(outcomes[2]).toEqual({
      providerId: 'legacy-feed',
      ok: false,
      error: 'string rejection reason',
    });

    const summary = summarizeProviderOutcomes(outcomes);
    expect(summary).toEqual({
      total: 3,
      succeeded: ['cwa'],
      failed: [
        { providerId: 'open-meteo', error: 'upstream timeout 504' },
        { providerId: 'legacy-feed', error: 'string rejection reason' },
      ],
      degraded: true,
    });
  });

  it('forwards AbortSignal to eligible providers and skips disabled ones', async () => {
    const controller = new AbortController();
    const fetchSpy = vi.fn();
    const disabledSpy = vi.fn();

    const active = createMockProvider({ id: 'cwa', onFetch: fetchSpy });
    const disabled = createMockProvider({ id: 'backup', onFetch: disabledSpy });

    const outcomes = await fetchForecastFromProviders([active, disabled], TAIPEI, {
      configs: [{ providerId: 'backup', enabled: false, fetchIntervalMinutes: 30, weight: 1.0 }],
      signal: controller.signal,
    });

    expect(outcomes).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledWith(TAIPEI, controller.signal);
    expect(disabledSpy).not.toHaveBeenCalled();

    const summary = summarizeProviderOutcomes(outcomes);
    expect(summary.degraded).toBe(false);
    expect(summary.succeeded).toEqual(['cwa']);
    expect(summary.failed).toEqual([]);
  });

  it('returns empty array when no provider is eligible', async () => {
    const cwa = createMockProvider({ id: 'cwa', supportedCountry: 'TW' });
    const outcomes = await fetchForecastFromProviders([cwa], TOKYO);
    expect(outcomes).toEqual([]);
  });
});
