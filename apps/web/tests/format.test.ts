import { describe, expect, it } from 'vitest';
import {
  createPresetDateRange,
  dateTimeLocalToTaipeiIso,
  formatFocusTimeSpan,
  formatShortTaipeiRange,
  formatSourceRainComparison,
  formatSourceTempComparison,
  getProviderDisplayName,
  getProviderShortName,
  isoToTaipeiDateTimeLocal,
  splitLocationId,
  toTaipeiDateTimeLocalValue,
} from '../src/utils/format.js';

describe('@weather/web - format and location helpers', () => {
  it('converts between Date, Taipei datetime-local, and +08:00 ISO strings', () => {
    const utcDate = new Date('2026-12-11T04:30:00.000Z'); // 12:30 in Asia/Taipei
    expect(toTaipeiDateTimeLocalValue(utcDate)).toBe('2026-12-11T12:30');
    expect(isoToTaipeiDateTimeLocal('2026-12-11T12:30:00+08:00')).toBe('2026-12-11T12:30');
    expect(dateTimeLocalToTaipeiIso('2026-12-11T12:30')).toBe('2026-12-11T12:30:00+08:00');
    expect(dateTimeLocalToTaipeiIso('')).toBe('');
  });

  it('splits county and township locationIds for two-level selector prefill', () => {
    expect(splitLocationId('tw-taipei')).toEqual({
      countyId: 'tw-taipei',
      townshipId: '',
    });
    expect(splitLocationId('tw-taipei-daan')).toEqual({
      countyId: 'tw-taipei',
      townshipId: 'tw-taipei-daan',
    });
    expect(splitLocationId('tw-new-taipei-banqiao')).toEqual({
      countyId: 'tw-new-taipei',
      townshipId: 'tw-new-taipei-banqiao',
    });
    expect(splitLocationId('unknown-id')).toEqual({
      countyId: '',
      townshipId: '',
    });
    expect(splitLocationId(undefined)).toEqual({
      countyId: '',
      townshipId: '',
    });
  });

  it('creates preset date ranges and formats short Taipei ranges', () => {
    const fixedNow = new Date('2026-12-11T06:25:00.000Z'); // 14:25 +08:00
    expect(createPresetDateRange('today', fixedNow)).toEqual({
      startLocal: '2026-12-11T00:00',
      endLocal: '2026-12-11T23:59',
    });
    expect(createPresetDateRange('36h', fixedNow)).toEqual({
      startLocal: '2026-12-11T14:00',
      endLocal: '2026-12-13T02:00',
    });
    expect(createPresetDateRange('3d', fixedNow)).toEqual({
      startLocal: '2026-12-11T14:00',
      endLocal: '2026-12-14T14:00',
    });

    const sameDay = formatShortTaipeiRange(
      '2026-12-11T12:00:00+08:00',
      '2026-12-11T18:00:00+08:00',
    );
    expect(sameDay).toContain('12:00');
    expect(sameDay).toContain('18:00');

    expect(
      formatFocusTimeSpan('2026-12-14T06:00:00+08:00', '2026-12-15T00:00:00+08:00'),
    ).toBe('06:00–24:00');
    expect(
      formatFocusTimeSpan('2026-12-13T15:30:00+08:00', '2026-12-14T00:00:00+08:00'),
    ).toBe('15:30–24:00');
    expect(
      formatFocusTimeSpan('2026-12-14T06:00:00+08:00', '2026-12-14T18:00:00+08:00'),
    ).toBe('06:00–18:00');

    expect(getProviderDisplayName('cwa')).toBe('中央氣象署 CWA Open Data');
    expect(getProviderDisplayName('open-meteo')).toBe('Open-Meteo');
    expect(getProviderDisplayName('custom-provider')).toBe('custom-provider');
    expect(getProviderShortName('cwa')).toBe('CWA');
    expect(getProviderShortName('open-meteo')).toBe('Open-Meteo');

    expect(
      formatSourceRainComparison([
        {
          provider: 'cwa',
          temperature: { minC: 18, maxC: 22 },
          precipitation: { probability: 20 },
          condition: 'cloudy',
          weatherText: '多雲',
        },
        {
          provider: 'open-meteo',
          temperature: { minC: 17, maxC: 21 },
          precipitation: { probability: 65, amountMm: 1.4 },
          condition: 'rain',
          weatherText: '短暫陣雨',
        },
      ]),
    ).toBe('CWA 20% · Open-Meteo 65% (1.4mm)');

    expect(
      formatSourceRainComparison([
        {
          provider: 'open-meteo',
          temperature: { minC: 18, maxC: 20 },
          precipitation: { probability: 0, amountMm: 0, probabilityAvailable: false },
          condition: 'cloudy',
          weatherText: '陰天',
        },
      ]),
    ).toBe('Open-Meteo 無機率 (0mm)');

    expect(
      formatSourceTempComparison([
        {
          provider: 'cwa',
          temperature: { minC: 18, maxC: 22 },
          precipitation: { probability: 20 },
          condition: 'cloudy',
          weatherText: '多雲',
        },
        {
          provider: 'open-meteo',
          temperature: { minC: 17, maxC: 17 },
          precipitation: { probability: 20 },
          condition: 'cloudy',
          weatherText: '陰天',
        },
      ]),
    ).toBe('CWA 18–22° · Open-Meteo 17°');
  });
});
