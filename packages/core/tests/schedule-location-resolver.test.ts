import { readFileSync } from 'node:fs';
import {
  SynthesizedForecastResponseSchema,
  TAIWAN_COUNTIES,
  findTaiwanCountyById,
  findTaiwanTownshipById,
  type LocationRef,
  type ScheduleEvent,
} from '@weather/shared';
import { describe, expect, it } from 'vitest';
import {
  ScheduleLocationResolver,
  ScheduleResolutionError,
  SynthesisEngine,
  parseCwa36HourForecast,
  parseCwaTownship3DayForecast,
  resolveEventLocation,
  resolveLocationFromText,
  resolveScheduleLocations,
  toSynthesisTargets,
  type ProviderFetchOutcome,
} from '../src/index.js';

const TAIPEI = findTaiwanCountyById('tw-taipei')!;
const NEW_TAIPEI = findTaiwanCountyById('tw-new-taipei')!;
const TAICHUNG = findTaiwanCountyById('tw-taichung')!;
const KAOHSIUNG = findTaiwanCountyById('tw-kaohsiung')!;
const HSINCHU_CITY = findTaiwanCountyById('tw-hsinchu-city')!;
const HSINCHU_COUNTY = findTaiwanCountyById('tw-hsinchu-county')!;
const TAIPEI_DAAN = findTaiwanTownshipById('tw-taipei-daan')!;
const TAIPEI_BEITOU = findTaiwanTownshipById('tw-taipei-beitou')!;

const FIXTURE_JSON: unknown = JSON.parse(
  readFileSync(new URL('./fixtures/cwa-f-c0032-001.json', import.meta.url), 'utf8'),
);
const FIXTURE_061_JSON: unknown = JSON.parse(
  readFileSync(new URL('./fixtures/cwa-f-d0047-061-taipei.json', import.meta.url), 'utf8'),
);

function createEvent(
  overrides: Partial<ScheduleEvent> & {
    id: string;
    title: string;
    startTime: string;
    endTime: string;
  },
): ScheduleEvent {
  return {
    source: 'manual',
    updatedAt: '2026-12-11T00:00:00+08:00',
    ...overrides,
  };
}

describe('location lookup & normalization', () => {
  it('resolves Taiwan townships and counties with 台/臺 normalization, addresses, and ambiguity guards', () => {
    // Township-level matches (default catalog includes all 368 townships + 22 counties)
    expect(resolveLocationFromText('台北市大安區信義路')?.id).toBe('tw-taipei-daan');
    expect(resolveLocationFromText('臺北市信義區松仁路100號')?.id).toBe('tw-taipei-xinyi');
    expect(resolveLocationFromText('台北信義威秀')?.id).toBe('tw-taipei-xinyi');
    expect(resolveLocationFromText('新北市板橋區縣民大道')?.id).toBe('tw-new-taipei-banqiao');
    expect(resolveLocationFromText('板橋高鐵站')?.id).toBe('tw-new-taipei-banqiao');
    expect(resolveLocationFromText('高雄左營')?.id).toBe('tw-kaohsiung-zuoying');
    expect(resolveLocationFromText('新竹市東區')?.id).toBe('tw-hsinchu-city-east');
    expect(resolveLocationFromText('新竹縣竹北市')?.id).toBe('tw-hsinchu-county-zhubei');

    // County-level fallback when no unambiguous township is mentioned (or road name collides with stem)
    expect(resolveLocationFromText('台北市')?.id).toBe('tw-taipei');
    expect(resolveLocationFromText('台北市信義路')?.id).toBe('tw-taipei');
    expect(resolveLocationFromText('台中高鐵站')?.id).toBe('tw-taichung');
    expect(resolveLocationFromText('桃園機場')?.id).toBe('tw-taoyuan');

    // Explicit county-only catalog remains 100% backwards-compatible
    expect(resolveLocationFromText('臺北市信義區松仁路100號', TAIWAN_COUNTIES)?.id).toBe('tw-taipei');
    expect(resolveLocationFromText('新竹市東區', TAIWAN_COUNTIES)?.id).toBe(HSINCHU_CITY.id);
    expect(resolveLocationFromText('新竹縣竹北市', TAIWAN_COUNTIES)?.id).toBe(HSINCHU_COUNTY.id);

    // Ambiguous stems/townships without county context and non-geographic strings return undefined
    expect(resolveLocationFromText('新竹')).toBeUndefined();
    expect(resolveLocationFromText('嘉義')).toBeUndefined();
    expect(resolveLocationFromText('大安區')).toBeUndefined();
    expect(resolveLocationFromText('東區')).toBeUndefined();
    expect(resolveLocationFromText('線上會議 (Google Meet)')).toBeUndefined();
    expect(resolveLocationFromText('   ')).toBeUndefined();
  });

  it('prefers locationId over rawLocationText and falls back to rawLocationText when locationId is unknown', () => {
    expect(
      resolveEventLocation({
        locationId: 'tw-taichung',
        rawLocationText: '高雄左營',
      })?.id,
    ).toBe('tw-taichung');

    expect(
      resolveEventLocation({
        locationId: 'unknown-id',
        rawLocationText: '台北市內湖區',
      })?.id,
    ).toBe('tw-taipei-neihu');
  });

  it('supports custom township/international locations via catalog override', () => {
    const daan: LocationRef = {
      id: 'tw-taipei-daan',
      name: '臺北市大安區',
      countryCode: 'TW',
      county: '臺北市',
      township: '大安區',
    };

    const matched = resolveLocationFromText('台北市大安區和平東路', [daan, TAIPEI]);
    expect(matched?.id).toBe('tw-taipei-daan');
  });
});

describe('ScheduleLocationResolver', () => {
  it('falls back to defaultLocation for the entire query window when there are no events', () => {
    const result = resolveScheduleLocations({
      startTime: '2026-12-11T08:00:00+08:00',
      endTime: '2026-12-11T22:00:00+08:00',
      defaultLocation: TAIPEI,
      scheduleEvents: [],
    });

    expect(result.resolvedBy).toBe('default');
    expect(result.unresolvedEvents).toEqual([]);
    expect(result.segments).toEqual([
      {
        location: TAIPEI,
        sourceType: 'default',
        window: {
          startTime: '2026-12-11T08:00:00+08:00',
          endTime: '2026-12-11T22:00:00+08:00',
        },
      },
    ]);
  });

  it('uses schedule location across the full window for a single covering event (even if same county as default)', () => {
    const event = createEvent({
      id: 'evt-full',
      title: '台北整日研討會',
      startTime: '2026-12-11T07:00:00+08:00',
      endTime: '2026-12-11T23:00:00+08:00',
      rawLocationText: '台北市市政府',
    });

    const result = resolveScheduleLocations({
      startTime: '2026-12-11T08:00:00+08:00',
      endTime: '2026-12-11T22:00:00+08:00',
      defaultLocation: TAIPEI,
      scheduleEvents: [event],
    });

    expect(result.resolvedBy).toBe('schedule');
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0]).toEqual({
      location: TAIPEI,
      sourceType: 'schedule',
      matchedEventId: 'evt-full',
      matchedEventTitle: '台北整日研討會',
      window: {
        startTime: '2026-12-11T08:00:00+08:00',
        endTime: '2026-12-11T22:00:00+08:00',
      },
    });
  });

  it('splits a day into non-overlapping ordered segments across default and schedule regions', () => {
    const taichungMeeting = createEvent({
      id: 'evt-tc',
      title: '臺中客戶拜訪',
      startTime: '2026-12-11T12:00:00+08:00',
      endTime: '2026-12-11T18:00:00+08:00',
      locationId: 'tw-taichung',
    });

    const outOfRangeEvent = createEvent({
      id: 'evt-next-day',
      title: '高雄出差',
      startTime: '2026-12-12T09:00:00+08:00',
      endTime: '2026-12-12T17:00:00+08:00',
      locationId: 'tw-kaohsiung',
    });

    const result = resolveScheduleLocations({
      startTime: '2026-12-11T08:00:00+08:00',
      endTime: '2026-12-11T22:00:00+08:00',
      defaultLocation: TAIPEI,
      scheduleEvents: [outOfRangeEvent, taichungMeeting],
    });

    expect(result.resolvedBy).toBe('mixed');
    expect(result.segments).toEqual([
      {
        location: TAIPEI,
        sourceType: 'default',
        window: {
          startTime: '2026-12-11T08:00:00+08:00',
          endTime: '2026-12-11T12:00:00+08:00',
        },
      },
      {
        location: TAICHUNG,
        sourceType: 'schedule',
        matchedEventId: 'evt-tc',
        matchedEventTitle: '臺中客戶拜訪',
        window: {
          startTime: '2026-12-11T12:00:00+08:00',
          endTime: '2026-12-11T18:00:00+08:00',
        },
      },
      {
        location: TAIPEI,
        sourceType: 'default',
        window: {
          startTime: '2026-12-11T18:00:00+08:00',
          endTime: '2026-12-11T22:00:00+08:00',
        },
      },
    ]);
  });

  it('resolves overlapping events by prioritizing shorter specific events first, then newer updatedAt', () => {
    const allDayTrip = createEvent({
      id: 'evt-all-day',
      title: '中南部出差',
      startTime: '2026-12-11T08:00:00+08:00',
      endTime: '2026-12-11T20:00:00+08:00',
      locationId: 'tw-taichung',
      updatedAt: '2026-12-11T07:00:00+08:00',
    });

    // Shorter specific event overrides the all-day event from 13:00-16:00
    const shortMeetingOld = createEvent({
      id: 'evt-short-old',
      title: '舊版高雄簡報',
      startTime: '2026-12-11T13:00:00+08:00',
      endTime: '2026-12-11T16:00:00+08:00',
      locationId: 'tw-kaohsiung',
      updatedAt: '2026-12-11T05:00:00+08:00',
    });

    // Equal duration (3h) overlapping event with newer updatedAt overrides the older 3h event
    const shortMeetingNew = createEvent({
      id: 'evt-short-new',
      title: '新版新北簡報',
      startTime: '2026-12-11T13:00:00+08:00',
      endTime: '2026-12-11T16:00:00+08:00',
      locationId: 'tw-new-taipei',
      updatedAt: '2026-12-11T06:00:00+08:00',
    });

    const result = resolveScheduleLocations({
      startTime: '2026-12-11T08:00:00+08:00',
      endTime: '2026-12-11T20:00:00+08:00',
      defaultLocation: TAIPEI,
      scheduleEvents: [allDayTrip, shortMeetingOld, shortMeetingNew],
    });

    expect(result.resolvedBy).toBe('schedule');
    expect(result.segments).toEqual([
      {
        location: TAICHUNG,
        sourceType: 'schedule',
        matchedEventId: 'evt-all-day',
        matchedEventTitle: '中南部出差',
        window: {
          startTime: '2026-12-11T08:00:00+08:00',
          endTime: '2026-12-11T13:00:00+08:00',
        },
      },
      {
        location: NEW_TAIPEI,
        sourceType: 'schedule',
        matchedEventId: 'evt-short-new',
        matchedEventTitle: '新版新北簡報',
        window: {
          startTime: '2026-12-11T13:00:00+08:00',
          endTime: '2026-12-11T16:00:00+08:00',
        },
      },
      {
        location: TAICHUNG,
        sourceType: 'schedule',
        matchedEventId: 'evt-all-day',
        matchedEventTitle: '中南部出差',
        window: {
          startTime: '2026-12-11T16:00:00+08:00',
          endTime: '2026-12-11T20:00:00+08:00',
        },
      },
    ]);
  });

  it('gracefully falls back and reports unresolved events when location cannot be parsed or event range is invalid', () => {
    const onlineMeeting = createEvent({
      id: 'evt-online',
      title: '每週同步（線上）',
      startTime: '2026-12-11T10:00:00+08:00',
      endTime: '2026-12-11T11:30:00+08:00',
      rawLocationText: 'Google Meet',
    });

    const malformedEvent = createEvent({
      id: 'evt-bad-time',
      title: '異常行程',
      startTime: '2026-12-11T15:00:00+08:00',
      endTime: '2026-12-11T14:00:00+08:00',
      locationId: 'tw-kaohsiung',
    });

    const result = resolveScheduleLocations({
      startTime: '2026-12-11T08:00:00+08:00',
      endTime: '2026-12-11T18:00:00+08:00',
      defaultLocation: TAIPEI,
      scheduleEvents: [onlineMeeting, malformedEvent],
    });

    expect(result.resolvedBy).toBe('default');
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0]?.location.id).toBe('tw-taipei');
    expect(result.unresolvedEvents).toEqual([
      {
        eventId: 'evt-online',
        title: '每週同步（線上）',
        reason: 'UNRESOLVABLE_LOCATION',
        rawLocationText: 'Google Meet',
      },
      {
        eventId: 'evt-bad-time',
        title: '異常行程',
        reason: 'INVALID_TIME_RANGE',
        locationId: 'tw-kaohsiung',
      },
    ]);
  });

  it('handles UTC Z and +08:00 timestamps seamlessly and throws on invalid query range', () => {
    // 04:00Z = 12:00+08:00, 10:00Z = 18:00+08:00
    const utcEvent = createEvent({
      id: 'evt-utc',
      title: '高雄午後行程',
      startTime: '2026-12-11T04:00:00Z',
      endTime: '2026-12-11T10:00:00Z',
      locationId: 'tw-kaohsiung',
      source: 'google_calendar',
      externalEventId: 'gcal-123',
    });

    const result = resolveScheduleLocations({
      startTime: '2026-12-11T08:00:00+08:00',
      endTime: '2026-12-11T18:00:00+08:00',
      defaultLocation: TAIPEI,
      scheduleEvents: [utcEvent],
    });

    expect(result.resolvedBy).toBe('mixed');
    expect(result.segments).toHaveLength(2);
    expect(Date.parse(result.segments[0]!.window.endTime)).toBe(
      Date.parse('2026-12-11T12:00:00+08:00'),
    );
    expect(result.segments[1]?.location.id).toBe('tw-kaohsiung');
    expect(Date.parse(result.segments[1]!.window.endTime)).toBe(
      Date.parse('2026-12-11T18:00:00+08:00'),
    );

    expect(() =>
      resolveScheduleLocations({
        startTime: '2026-12-11T18:00:00+08:00',
        endTime: '2026-12-11T18:00:00+08:00',
        defaultLocation: TAIPEI,
        scheduleEvents: [],
      }),
    ).toThrow(ScheduleResolutionError);

    expect(() =>
      resolveScheduleLocations({
        startTime: 'not-a-timestamp',
        endTime: '2026-12-11T18:00:00+08:00',
        defaultLocation: TAIPEI,
        scheduleEvents: [],
      }),
    ).toThrow(ScheduleResolutionError);
  });

  it('integrates end-to-end with SynthesisEngine.synthesizeTargets() using CWA fixture data', () => {
    const fetchedAt = '2026-12-11T11:30:00+08:00';
    const taipeiSlots = parseCwa36HourForecast(FIXTURE_JSON, TAIPEI, fetchedAt);
    const kaohsiungSlots = parseCwa36HourForecast(FIXTURE_JSON, KAOHSIUNG, fetchedAt);

    const resolver = new ScheduleLocationResolver();
    const resolution = resolver.resolve({
      startTime: '2026-12-11T12:00:00+08:00',
      endTime: '2026-12-12T18:00:00+08:00',
      defaultLocation: TAIPEI,
      scheduleEvents: [
        createEvent({
          id: 'evt-kh-trip',
          title: '高雄南部研討會',
          startTime: '2026-12-12T06:00:00+08:00',
          endTime: '2026-12-12T18:00:00+08:00',
          rawLocationText: '高雄展覽館',
        }),
      ],
    });

    expect(resolution.resolvedBy).toBe('mixed');
    expect(resolution.segments).toHaveLength(2);

    const outcomesByLocationId = new Map<string, ProviderFetchOutcome[]>([
      [TAIPEI.id, [{ providerId: 'cwa', ok: true, slots: taipeiSlots }]],
      [KAOHSIUNG.id, [{ providerId: 'cwa', ok: true, slots: kaohsiungSlots }]],
    ]);

    const targets = toSynthesisTargets(resolution.segments, outcomesByLocationId);
    const engine = new SynthesisEngine();
    const forecast = engine.synthesizeTargets({
      targets,
      generatedAt: '2026-12-11T11:45:00+08:00',
    });

    expect(SynthesizedForecastResponseSchema.safeParse(forecast).success).toBe(true);
    expect(forecast.resolvedBy).toBe('mixed');
    expect(forecast.summary.locationLabel).toBe('臺北市 → 高雄市');
    expect(forecast.summary.umbrellaRecommended).toBe(true);
    // Taipei has 60% / 80%, Kaohsiung 12/12 06:00-18:00 has 90% heavy rain (overrides Taipei's 10%)
    expect(forecast.summary.maxRainProbability).toBe(90);
    // Taipei 12:00-18:00 (default), Taipei 18:00-06:00 (default), Kaohsiung 06:00-18:00 (schedule)
    expect(forecast.segments).toHaveLength(3);
    expect(forecast.segments[0]?.location.id).toBe('tw-taipei');
    expect(forecast.segments[0]?.sourceType).toBe('default');
    expect(forecast.segments[1]?.location.id).toBe('tw-taipei');
    expect(forecast.segments[1]?.sourceType).toBe('default');
    expect(forecast.segments[2]?.location.id).toBe('tw-kaohsiung');
    expect(forecast.segments[2]?.sourceType).toBe('schedule');
    expect(forecast.segments[2]?.matchedEventTitle).toBe('高雄南部研討會');
    expect(forecast.segments[2]?.condition).toBe('heavy_rain');
  });

  it('resolves same-county cross-district schedule (大安區 default -> 北投區 event) with F-D0047 fixture', () => {
    const fetchedAt = '2026-12-11T12:00:00+08:00';
    const daanSlots = parseCwaTownship3DayForecast(FIXTURE_061_JSON, TAIPEI_DAAN, fetchedAt);
    const beitouSlots = parseCwaTownship3DayForecast(FIXTURE_061_JSON, TAIPEI_BEITOU, fetchedAt);

    const resolution = resolveScheduleLocations({
      startTime: '2026-12-11T12:00:00+08:00',
      endTime: '2026-12-11T21:00:00+08:00',
      defaultLocation: TAIPEI_DAAN,
      scheduleEvents: [
        createEvent({
          id: 'evt-beitou',
          title: '北投溫泉會議',
          startTime: '2026-12-11T15:00:00+08:00',
          endTime: '2026-12-11T18:00:00+08:00',
          rawLocationText: '台北市北投區光明路',
        }),
      ],
    });

    expect(resolution.resolvedBy).toBe('mixed');
    expect(resolution.segments.map((s) => s.location.id)).toEqual([
      'tw-taipei-daan',
      'tw-taipei-beitou',
      'tw-taipei-daan',
    ]);

    const outcomesByLocationId = new Map<string, ProviderFetchOutcome[]>([
      [TAIPEI_DAAN.id, [{ providerId: 'cwa', ok: true, slots: daanSlots }]],
      [TAIPEI_BEITOU.id, [{ providerId: 'cwa', ok: true, slots: beitouSlots }]],
    ]);

    const targets = toSynthesisTargets(resolution.segments, outcomesByLocationId);
    const forecast = new SynthesisEngine().synthesizeTargets({
      targets,
      generatedAt: fetchedAt,
    });

    expect(forecast.summary.locationLabel).toBe('臺北市大安區 → 臺北市北投區');
    expect(forecast.segments).toHaveLength(3);
    expect(forecast.segments[1]?.location.id).toBe('tw-taipei-beitou');
    expect(forecast.segments[1]?.precipitation.probability).toBe(30);
    expect(forecast.segments[1]?.condition).toBe('rain');
  });
});
