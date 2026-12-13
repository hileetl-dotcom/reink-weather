import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  findTaiwanCountyById,
  type NormalizedForecastSlot,
  type ProviderConfig,
} from '@weather/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DATABASE_MIGRATIONS,
  DEFAULT_DATABASE_PATH,
  DatabaseError,
  createWeatherDatabase,
  resolveDatabasePath,
  type WeatherDatabase,
} from '../src/db/index.js';

const TAIPEI = findTaiwanCountyById('tw-taipei')!;
const TAICHUNG = findTaiwanCountyById('tw-taichung')!;
const KAOHSIUNG = findTaiwanCountyById('tw-kaohsiung')!;

function createSampleSlot(overrides: Partial<NormalizedForecastSlot> = {}): NormalizedForecastSlot {
  return {
    provider: 'cwa',
    locationId: 'tw-taipei',
    startTime: '2026-12-11T12:00:00+08:00',
    endTime: '2026-12-11T18:00:00+08:00',
    temperature: { minC: 18, maxC: 24 },
    precipitation: { probability: 60 },
    weatherCode: 'rain',
    weatherText: '多雲短暫雨',
    fetchedAt: '2026-12-11T11:30:00+08:00',
    ...overrides,
  };
}

describe('SQLite database initialization and migrations', () => {
  const tempDirs: string[] = [];
  const openDbs: WeatherDatabase[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('resolves database path from explicit argument, DATABASE_PATH env, or default', () => {
    const prevEnv = process.env.DATABASE_PATH;
    try {
      delete process.env.DATABASE_PATH;
      expect(resolveDatabasePath()).toBe(DEFAULT_DATABASE_PATH);
      expect(resolveDatabasePath(':memory:')).toBe(':memory:');

      process.env.DATABASE_PATH = '/tmp/custom-weather.sqlite';
      expect(resolveDatabasePath()).toBe('/tmp/custom-weather.sqlite');
      expect(resolveDatabasePath('/tmp/override.sqlite')).toBe('/tmp/override.sqlite');
    } finally {
      if (prevEnv === undefined) {
        delete process.env.DATABASE_PATH;
      } else {
        process.env.DATABASE_PATH = prevEnv;
      }
    }
  });

  it('auto-creates tables on a fresh file path, persists data across reopens, and runs migrations idempotently', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'weather-db-test-'));
    tempDirs.push(tempDir);
    const dbPath = join(tempDir, 'nested', 'weather.sqlite');

    const db1 = createWeatherDatabase({ path: dbPath });
    expect(db1.appliedMigrations).toEqual(DATABASE_MIGRATIONS.map((m) => m.version));

    db1.defaultLocations.create({ id: 'dl-taipei', location: TAIPEI });
    db1.close();

    // Reopen existing DB: migrations should be idempotent and data preserved
    const db2 = createWeatherDatabase({ path: dbPath });
    openDbs.push(db2);
    expect(db2.appliedMigrations).toEqual([]);
    expect(db2.defaultLocations.getPrimary()?.location.id).toBe('tw-taipei');
  });
});

describe('DefaultLocationRepository', () => {
  let currentTime = new Date('2026-12-11T10:00:00+08:00');
  let db: WeatherDatabase;

  afterEach(() => {
    db?.close();
  });

  it('supports full CRUD, primary switching, duplicate protection, and primary auto-promotion on delete', () => {
    db = createWeatherDatabase({ path: ':memory:', now: () => currentTime });

    // First location automatically becomes primary
    const taipei = db.defaultLocations.create({ id: 'dl-1', location: TAIPEI });
    expect(taipei.isPrimary).toBe(true);
    expect(taipei.sortOrder).toBe(0);
    expect(db.defaultLocations.getPrimary()?.id).toBe('dl-1');

    // Second location defaults to non-primary
    currentTime = new Date('2026-12-11T10:01:00+08:00');
    const taichung = db.defaultLocations.create({ id: 'dl-2', location: TAICHUNG, sortOrder: 2 });
    expect(taichung.isPrimary).toBe(false);

    // Third location created with isPrimary: true atomically demotes previous primary
    currentTime = new Date('2026-12-11T10:02:00+08:00');
    const kaohsiung = db.defaultLocations.create({
      id: 'dl-3',
      location: KAOHSIUNG,
      sortOrder: 1,
      isPrimary: true,
    });
    expect(kaohsiung.isPrimary).toBe(true);
    expect(db.defaultLocations.getById('dl-1')?.isPrimary).toBe(false);
    expect(db.defaultLocations.getPrimary()?.id).toBe('dl-3');

    // Duplicate locationId rejected cleanly
    expect(() => db.defaultLocations.create({ location: TAIPEI })).toThrow(DatabaseError);

    // Switch primary explicitly with setPrimary
    const promoted = db.defaultLocations.setPrimary('dl-2');
    expect(promoted?.isPrimary).toBe(true);
    expect(db.defaultLocations.getPrimary()?.id).toBe('dl-2');
    expect(db.defaultLocations.list().map((item) => item.id)).toEqual(['dl-2', 'dl-1', 'dl-3']);

    // Update sortOrder
    const updated = db.defaultLocations.update('dl-3', { sortOrder: 5 });
    expect(updated?.sortOrder).toBe(5);

    // Delete current primary -> lowest sortOrder remaining (dl-1, sortOrder=0) is promoted
    expect(db.defaultLocations.delete('dl-2')).toBe(true);
    expect(db.defaultLocations.delete('non-existent')).toBe(false);
    expect(db.defaultLocations.getPrimary()?.id).toBe('dl-1');
    expect(db.defaultLocations.getById('dl-1')?.isPrimary).toBe(true);
  });
});

describe('ScheduleEventRepository', () => {
  let currentTime = new Date('2026-12-11T10:00:00+08:00');
  let db: WeatherDatabase;

  afterEach(() => {
    db?.close();
  });

  it('supports manual CRUD, overlap range filtering across timezones, and Google Calendar external ID upsert', () => {
    db = createWeatherDatabase({ path: ':memory:', now: () => currentTime });

    const manual = db.scheduleEvents.create({
      id: 'evt-manual-1',
      title: '臺中客戶會議',
      startTime: '2026-12-11T13:00:00+08:00',
      endTime: '2026-12-11T16:00:00+08:00',
      locationId: 'tw-taichung',
      rawLocationText: '台中市西屯區',
    });
    expect(manual.source).toBe('manual');
    expect(manual.locationId).toBe('tw-taichung');

    // Google Calendar event stored with UTC Z timestamps (02:00Z = 10:00+08:00, 04:00Z = 12:00+08:00)
    const gcal = db.scheduleEvents.create({
      id: 'evt-gcal-1',
      title: '高雄早會',
      startTime: '2026-12-11T02:00:00Z',
      endTime: '2026-12-11T04:00:00Z',
      rawLocationText: '高雄市左營區',
      source: 'google_calendar',
      externalEventId: 'gcal-abc-123',
    });
    expect(gcal.source).toBe('google_calendar');
    expect(gcal.externalEventId).toBe('gcal-abc-123');

    // Duplicate (source, externalEventId) rejected on create
    expect(() =>
      db.scheduleEvents.create({
        title: '重複匯入',
        startTime: '2026-12-11T10:00:00+08:00',
        endTime: '2026-12-11T12:00:00+08:00',
        source: 'google_calendar',
        externalEventId: 'gcal-abc-123',
      }),
    ).toThrow(DatabaseError);

    // Idempotent upsertByExternalId updates existing event instead of duplicating
    currentTime = new Date('2026-12-11T10:05:00+08:00');
    const synced = db.scheduleEvents.upsertByExternalId({
      title: '高雄早會（更新地點）',
      startTime: '2026-12-11T02:00:00Z',
      endTime: '2026-12-11T04:00:00Z',
      locationId: 'tw-kaohsiung',
      rawLocationText: '高雄市前鎮區',
      source: 'google_calendar',
      externalEventId: 'gcal-abc-123',
    });
    expect(synced.id).toBe('evt-gcal-1');
    expect(synced.title).toBe('高雄早會（更新地點）');
    expect(synced.locationId).toBe('tw-kaohsiung');

    // Time-range overlap filter: [11:00+08:00, 14:00+08:00) overlaps both events
    const both = db.scheduleEvents.list({
      startTime: '2026-12-11T11:00:00+08:00',
      endTime: '2026-12-11T14:00:00+08:00',
    });
    expect(both.map((e) => e.id)).toEqual(['evt-gcal-1', 'evt-manual-1']);

    // Filter by source
    const onlyGcal = db.scheduleEvents.list({ source: 'google_calendar' });
    expect(onlyGcal.map((e) => e.id)).toEqual(['evt-gcal-1']);

    // Update manual event and clear locationId with null
    const updated = db.scheduleEvents.update('evt-manual-1', {
      title: '改為線上會議',
      locationId: null,
      rawLocationText: 'Google Meet',
    });
    expect(updated?.locationId).toBeUndefined();
    expect(updated?.rawLocationText).toBe('Google Meet');

    // Reject invalid time range
    expect(() =>
      db.scheduleEvents.create({
        title: '無效時段',
        startTime: '2026-12-11T15:00:00+08:00',
        endTime: '2026-12-11T15:00:00+08:00',
      }),
    ).toThrow(DatabaseError);

    expect(db.scheduleEvents.delete('evt-manual-1')).toBe(true);
    expect(db.scheduleEvents.getById('evt-manual-1')).toBeUndefined();
  });

  it('supports read-first hasExpiredBefore and source-scoped purgeExpiredBefore', () => {
    db = createWeatherDatabase({ path: ':memory:', now: () => currentTime });

    db.scheduleEvents.create({
      id: 'evt-manual-old',
      title: '十天前手動行程',
      startTime: '2026-12-01T09:00:00+08:00',
      endTime: '2026-12-01T10:00:00+08:00',
      source: 'manual',
    });
    db.scheduleEvents.create({
      id: 'evt-manual-recent',
      title: '三天前手動行程',
      startTime: '2026-12-08T09:00:00+08:00',
      endTime: '2026-12-08T10:00:00+08:00',
      source: 'manual',
    });
    db.scheduleEvents.create({
      id: 'evt-gcal-old',
      title: '十天前日曆行程',
      startTime: '2026-12-01T09:00:00+08:00',
      endTime: '2026-12-01T10:00:00+08:00',
      source: 'google_calendar',
      externalEventId: 'gcal-old-1',
    });

    const cutoff = new Date('2026-12-04T10:00:00+08:00');
    expect(db.scheduleEvents.hasExpiredBefore(cutoff, { source: 'manual' })).toBe(true);
    expect(db.scheduleEvents.purgeExpiredBefore(cutoff, { source: 'manual' })).toBe(1);

    // Second call finds nothing expired -> read-first returns 0
    expect(db.scheduleEvents.hasExpiredBefore(cutoff, { source: 'manual' })).toBe(false);
    expect(db.scheduleEvents.purgeExpiredBefore(cutoff, { source: 'manual' })).toBe(0);

    // Recent manual event and old google_calendar event remain untouched
    expect(db.scheduleEvents.getById('evt-manual-old')).toBeUndefined();
    expect(db.scheduleEvents.getById('evt-manual-recent')).toBeDefined();
    expect(db.scheduleEvents.getById('evt-gcal-old')).toBeDefined();
    expect(db.scheduleEvents.hasExpiredBefore(cutoff, { source: 'google_calendar' })).toBe(true);
  });
});

describe('ForecastCacheRepository', () => {
  let currentTime = new Date('2026-12-11T12:00:00+08:00');
  let db: WeatherDatabase;

  afterEach(() => {
    db?.close();
  });

  it('stores normalized slots by (provider, dataset, locationKey), respects TTL hit/expiry, and purges expired rows', () => {
    db = createWeatherDatabase({ path: ':memory:', now: () => currentTime });

    const key = { provider: 'cwa', dataset: 'F-C0032-001', locationKey: 'tw-taipei' };
    const slot = createSampleSlot();

    const saved = db.forecastCache.set({
      ...key,
      slots: [slot],
      ttlMinutes: 30,
    });
    expect(saved.isExpired).toBe(false);
    expect(saved.expiresAt).toBe('2026-12-11T12:30:00+08:00');

    // Cache hit at +29m
    currentTime = new Date('2026-12-11T12:29:00+08:00');
    const hit = db.forecastCache.getValid(key);
    expect(hit).toBeDefined();
    expect(hit?.slots).toEqual([slot]);
    expect(hit?.isExpired).toBe(false);

    // Add a second location with longer TTL (60m from 12:29 => 13:29)
    const khKey = { provider: 'cwa', dataset: 'F-C0032-001', locationKey: 'tw-kaohsiung' };
    db.forecastCache.set({
      ...khKey,
      slots: [createSampleSlot({ locationId: 'tw-kaohsiung', weatherText: '晴天', weatherCode: 'clear' })],
      ttlMinutes: 60,
    });

    // At 12:30:00 -> first key expired, getValid misses, get() still exposes stale entry
    currentTime = new Date('2026-12-11T12:30:00+08:00');
    expect(db.forecastCache.getValid(key)).toBeUndefined();
    const stale = db.forecastCache.get(key);
    expect(stale?.isExpired).toBe(true);
    expect(stale?.slots).toEqual([slot]);

    // Second key is still valid
    expect(db.forecastCache.getValid(khKey)).toBeDefined();

    // purgeExpired deletes only the expired entry, and second call is a read-first no-op
    expect(db.forecastCache.hasExpired()).toBe(true);
    expect(db.forecastCache.purgeExpired()).toBe(1);
    expect(db.forecastCache.hasExpired()).toBe(false);
    expect(db.forecastCache.purgeExpired()).toBe(0);
    expect(db.forecastCache.get(key)).toBeUndefined();
    expect(db.forecastCache.getValid(khKey)).toBeDefined();

    // Delete remaining key
    expect(db.forecastCache.delete(khKey)).toBe(true);
    expect(db.forecastCache.delete(khKey)).toBe(false);
  });
});

describe('ProviderConfigRepository', () => {
  let currentTime = new Date('2026-12-11T12:00:00+08:00');
  let db: WeatherDatabase;

  afterEach(() => {
    db?.close();
  });

  it('seeds defaults idempotently, updates runtime flags, and records fetch success/error states', () => {
    db = createWeatherDatabase({ path: ':memory:', now: () => currentTime });

    const defaults: ProviderConfig[] = [
      { providerId: 'cwa', enabled: true, fetchIntervalMinutes: 30, weight: 1.0 },
      { providerId: 'open-meteo', enabled: false, fetchIntervalMinutes: 60, weight: 0.8 },
    ];

    const seeded = db.providerConfigs.ensureDefaults(defaults);
    expect(seeded).toHaveLength(2);
    expect(db.providerConfigs.getById('cwa')?.enabled).toBe(true);

    // Disable cwa and adjust weight
    db.providerConfigs.update('cwa', { enabled: false, weight: 1.5 });

    // Re-running ensureDefaults must NOT overwrite existing runtime edits
    db.providerConfigs.ensureDefaults(defaults);
    expect(db.providerConfigs.getById('cwa')?.enabled).toBe(false);
    expect(db.providerConfigs.getById('cwa')?.weight).toBe(1.5);

    // Record fetch error
    const errored = db.providerConfigs.recordFetchError('cwa', 'CWA API HTTP 401: Unauthorized');
    expect(errored?.lastError).toBe('CWA API HTTP 401: Unauthorized');
    expect(errored?.lastFetchedAt).toBeUndefined();

    // Record fetch success -> sets lastFetchedAt and clears lastError
    currentTime = new Date('2026-12-11T12:15:00+08:00');
    const healthy = db.providerConfigs.recordFetchSuccess('cwa');
    expect(healthy?.lastFetchedAt).toBe('2026-12-11T12:15:00+08:00');
    expect(healthy?.lastError).toBeUndefined();

    // Subsequent fetch error preserves lastFetchedAt
    const degraded = db.providerConfigs.recordFetchError('cwa', 'Timeout after 10000ms');
    expect(degraded?.lastFetchedAt).toBe('2026-12-11T12:15:00+08:00');
    expect(degraded?.lastError).toBe('Timeout after 10000ms');

    // Invalid config updates are rejected
    expect(() => db.providerConfigs.update('cwa', { fetchIntervalMinutes: 0 })).toThrow(
      DatabaseError,
    );
    expect(() => db.providerConfigs.update('cwa', { weight: -1 })).toThrow(DatabaseError);
  });
});
