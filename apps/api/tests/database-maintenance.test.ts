import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NormalizedForecastSlot } from '@weather/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWeatherDatabase, type WeatherDatabase } from '../src/db/index.js';
import {
  DEFAULT_FORECAST_CACHE_GRACE_MS,
  DatabaseMaintenanceService,
  MS_PER_DAY,
} from '../src/services/database-maintenance.js';

function createSampleSlot(overrides: Partial<NormalizedForecastSlot> = {}): NormalizedForecastSlot {
  return {
    provider: 'cwa',
    locationId: 'tw-taipei',
    startTime: '2026-12-13T12:00:00+08:00',
    endTime: '2026-12-13T18:00:00+08:00',
    temperature: { minC: 18, maxC: 24 },
    precipitation: { probability: 40 },
    weatherCode: 'cloudy',
    weatherText: '多雲',
    fetchedAt: '2026-12-13T11:30:00+08:00',
    ...overrides,
  };
}

describe('DatabaseMaintenanceService', () => {
  const openDbs: WeatherDatabase[] = [];
  const tempDirs: string[] = [];
  const services: DatabaseMaintenanceService[] = [];

  afterEach(() => {
    while (services.length > 0) {
      services.pop()?.stop();
    }
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
    vi.useRealTimers();
  });

  it('purges only expired manual schedule events (>7d) and stale forecast cache (>24h past expiry)', () => {
    let currentTime = new Date('2026-12-13T12:00:00+08:00');
    const db = createWeatherDatabase({ path: ':memory:', now: () => currentTime });
    openDbs.push(db);

    // 1. Expired manual event (ended exactly 7d + 1m ago -> should purge)
    db.scheduleEvents.create({
      id: 'manual-expired',
      title: '上週出差',
      startTime: '2026-12-06T09:00:00+08:00',
      endTime: '2026-12-06T11:59:00+08:00',
      source: 'manual',
    });

    // 2. Manual event still within 7d retention (ended 6d 23h ago -> must keep)
    db.scheduleEvents.create({
      id: 'manual-within-retention',
      title: '剛滿六天多的行程',
      startTime: '2026-12-06T09:00:00+08:00',
      endTime: '2026-12-06T13:00:00+08:00',
      source: 'manual',
    });

    // 3. Future manual event (-> must keep)
    db.scheduleEvents.create({
      id: 'manual-future',
      title: '明天會議',
      startTime: '2026-12-14T09:00:00+08:00',
      endTime: '2026-12-14T11:00:00+08:00',
      source: 'manual',
    });

    // 4. Old Google Calendar event (ended 30d ago -> must NOT be purged)
    db.scheduleEvents.create({
      id: 'gcal-old',
      title: '歷史 Google 日曆行程',
      startTime: '2026-11-10T09:00:00+08:00',
      endTime: '2026-11-10T11:00:00+08:00',
      source: 'google_calendar',
      externalEventId: 'gcal-evt-1',
    });

    // 5. Forecast cache: abandoned (>24h past expiry -> should purge)
    db.forecastCache.set({
      provider: 'cwa',
      dataset: 'F-D0047-061',
      locationKey: 'tw-hualien-hualien',
      slots: [createSampleSlot({ locationId: 'tw-hualien-hualien' })],
      fetchedAt: '2026-12-12T10:00:00+08:00',
      expiresAt: '2026-12-12T11:30:00+08:00',
    });

    // 6. Forecast cache: recently expired (2h past expiry -> keep for stale-while-error)
    db.forecastCache.set({
      provider: 'cwa',
      dataset: 'F-D0047-061',
      locationKey: 'tw-taipei-daan',
      slots: [createSampleSlot({ locationId: 'tw-taipei-daan' })],
      fetchedAt: '2026-12-13T09:30:00+08:00',
      expiresAt: '2026-12-13T10:00:00+08:00',
    });

    const logger = {
      log: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    const service = new DatabaseMaintenanceService({
      db,
      scheduleEventRetentionDays: 7,
      forecastCacheGraceMs: DEFAULT_FORECAST_CACHE_GRACE_MS,
      now: () => currentTime,
      logger,
    });
    services.push(service);

    const firstRun = service.runMaintenance();
    expect(firstRun).toMatchObject({
      deletedScheduleEvents: 1,
      deletedForecastCache: 1,
      wroteToDisk: true,
    });
    expect(logger.log).toHaveBeenCalledTimes(1);

    // Remaining records verified
    expect(db.scheduleEvents.getById('manual-expired')).toBeUndefined();
    expect(db.scheduleEvents.getById('manual-within-retention')).toBeDefined();
    expect(db.scheduleEvents.getById('manual-future')).toBeDefined();
    expect(db.scheduleEvents.getById('gcal-old')).toBeDefined();
    expect(
      db.forecastCache.get({
        provider: 'cwa',
        dataset: 'F-D0047-061',
        locationKey: 'tw-hualien-hualien',
      }),
    ).toBeUndefined();
    expect(
      db.forecastCache.get({
        provider: 'cwa',
        dataset: 'F-D0047-061',
        locationKey: 'tw-taipei-daan',
      }),
    ).toBeDefined();

    // Second run with no expired data does not write or emit noisy logs
    const secondRun = service.runMaintenance();
    expect(secondRun).toMatchObject({
      deletedScheduleEvents: 0,
      deletedForecastCache: 0,
      wroteToDisk: false,
    });
    expect(logger.log).toHaveBeenCalledTimes(1);
  });

  it('disables manual schedule event cleanup when scheduleEventRetentionDays is 0', () => {
    const currentTime = new Date('2026-12-13T12:00:00+08:00');
    const db = createWeatherDatabase({ path: ':memory:', now: () => currentTime });
    openDbs.push(db);

    db.scheduleEvents.create({
      id: 'manual-very-old',
      title: '半年前手動行程',
      startTime: '2026-06-01T09:00:00+08:00',
      endTime: '2026-06-01T11:00:00+08:00',
      source: 'manual',
    });

    db.forecastCache.set({
      provider: 'cwa',
      dataset: 'F-C0032-001',
      locationKey: 'tw-taitung',
      slots: [createSampleSlot({ locationId: 'tw-taitung' })],
      fetchedAt: '2026-12-10T00:00:00+08:00',
      expiresAt: '2026-12-10T00:30:00+08:00',
    });

    const service = new DatabaseMaintenanceService({
      db,
      scheduleEventRetentionDays: 0,
      now: () => currentTime,
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    services.push(service);

    const result = service.runMaintenance();
    expect(result.deletedScheduleEvents).toBe(0);
    expect(result.deletedForecastCache).toBe(1);
    expect(db.scheduleEvents.getById('manual-very-old')).toBeDefined();
  });

  it('runs once immediately on start(), schedules every 24h, and cancels cleanly on stop()', () => {
    vi.useFakeTimers();
    let currentTime = new Date('2026-12-13T08:00:00+08:00');
    const db = createWeatherDatabase({ path: ':memory:', now: () => currentTime });
    openDbs.push(db);

    // Already expired at startup (ended 8 days ago)
    db.scheduleEvents.create({
      id: 'evt-day-0',
      title: '啟動時即過期',
      startTime: '2026-12-05T06:00:00+08:00',
      endTime: '2026-12-05T07:00:00+08:00',
      source: 'manual',
    });

    // Will become expired after +24h (ended 6.5 days ago at startup)
    db.scheduleEvents.create({
      id: 'evt-day-1',
      title: '隔天維護才過期',
      startTime: '2026-12-06T18:00:00+08:00',
      endTime: '2026-12-06T20:00:00+08:00',
      source: 'manual',
    });

    // Will become expired after +48h (ended 5.5 days ago at startup)
    db.scheduleEvents.create({
      id: 'evt-day-2',
      title: '停機後不應被清',
      startTime: '2026-12-07T18:00:00+08:00',
      endTime: '2026-12-07T20:00:00+08:00',
      source: 'manual',
    });

    const service = new DatabaseMaintenanceService({
      db,
      scheduleEventRetentionDays: 7,
      intervalMs: MS_PER_DAY,
      now: () => currentTime,
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    services.push(service);

    service.start();
    expect(service.isRunning()).toBe(true);
    expect(db.scheduleEvents.getById('evt-day-0')).toBeUndefined();
    expect(db.scheduleEvents.getById('evt-day-1')).toBeDefined();
    expect(db.scheduleEvents.getById('evt-day-2')).toBeDefined();

    // Advance 24 hours -> second scheduled run cleans evt-day-1
    currentTime = new Date(currentTime.getTime() + MS_PER_DAY);
    vi.advanceTimersByTime(MS_PER_DAY);
    expect(db.scheduleEvents.getById('evt-day-1')).toBeUndefined();
    expect(db.scheduleEvents.getById('evt-day-2')).toBeDefined();

    // Stop scheduler -> advancing another 24h must not purge evt-day-2
    service.stop();
    expect(service.isRunning()).toBe(false);
    currentTime = new Date(currentTime.getTime() + MS_PER_DAY);
    vi.advanceTimersByTime(MS_PER_DAY);
    expect(db.scheduleEvents.getById('evt-day-2')).toBeDefined();
  });

  it('performs zero disk writes on a file-backed SQLite WAL database when no rows are expired', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'weather-maintenance-sd-test-'));
    tempDirs.push(tempDir);
    const dbPath = join(tempDir, 'weather.sqlite');
    const walPath = `${dbPath}-wal`;

    const currentTime = new Date('2026-12-13T12:00:00+08:00');
    const db = createWeatherDatabase({ path: dbPath, now: () => currentTime });
    openDbs.push(db);

    db.scheduleEvents.create({
      id: 'manual-active',
      title: '今日活動',
      startTime: '2026-12-13T14:00:00+08:00',
      endTime: '2026-12-13T16:00:00+08:00',
      source: 'manual',
    });

    // Checkpoint WAL first so any subsequent write would show up in WAL size/mtime or DB mtime
    db.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');

    const dbStatBefore = statSync(dbPath);
    const walSizeBefore = existsSync(walPath) ? statSync(walPath).size : 0;
    const totalChangesBefore = (
      db.db.prepare('SELECT total_changes() AS cnt').get() as { cnt: number }
    ).cnt;

    const service = new DatabaseMaintenanceService({
      db,
      scheduleEventRetentionDays: 7,
      now: () => currentTime,
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    services.push(service);

    const result = service.runMaintenance();
    expect(result).toMatchObject({
      deletedScheduleEvents: 0,
      deletedForecastCache: 0,
      wroteToDisk: false,
    });

    const dbStatAfter = statSync(dbPath);
    const walSizeAfter = existsSync(walPath) ? statSync(walPath).size : 0;
    const totalChangesAfter = (
      db.db.prepare('SELECT total_changes() AS cnt').get() as { cnt: number }
    ).cnt;

    expect(totalChangesAfter).toBe(totalChangesBefore);
    expect(walSizeAfter).toBe(walSizeBefore);
    expect(dbStatAfter.mtimeMs).toBe(dbStatBefore.mtimeMs);
  });
});
