import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { LocationRef, ScheduleEvent } from '@weather/shared';
import { resolveScheduleLocations } from '../src/index.js';

interface FixtureLocation {
  id: string;
  name: string;
  countryCode: string;
  county: string;
  township?: string | null;
  lat: number;
  lon: number;
  cwaDataset3Day?: string | null;
}

interface FixtureEvent {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  updatedAt?: string | null;
  location: FixtureLocation;
}

interface FixtureExpectedSegment {
  locationId: string;
  locationName: string;
  sourceType: 'default' | 'schedule';
  matchedEventId: string | null;
  matchedEventTitle: string | null;
  startTime: string;
  endTime: string;
}

interface ScheduleResolutionFixtureCase {
  id: string;
  description: string;
  window: {
    startTime: string;
    endTime: string;
  };
  configLocation: FixtureLocation;
  overrideLocation: FixtureLocation | null;
  events: FixtureEvent[];
  expected: {
    resolvedBy: 'default' | 'schedule' | 'mixed';
    segments: FixtureExpectedSegment[];
  };
}

interface ScheduleResolutionFixtureFile {
  schemaVersion: number;
  cases: ScheduleResolutionFixtureCase[];
}

function toLocationRef(loc: FixtureLocation): LocationRef {
  return {
    id: loc.id,
    name: loc.name,
    countryCode: loc.countryCode,
    county: loc.county,
    ...(loc.township ? { township: loc.township } : {}),
    lat: loc.lat,
    lon: loc.lon,
  };
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(currentDir, 'fixtures/schedule-resolution-cases.json');
const fixtureFile = JSON.parse(readFileSync(fixturePath, 'utf8')) as ScheduleResolutionFixtureFile;

describe('ADR-013 shared TS/Rust schedule resolution parity fixtures', () => {
  it('loads all shared schedule resolution fixture cases', () => {
    expect(fixtureFile.schemaVersion).toBe(1);
    expect(fixtureFile.cases.length).toBeGreaterThanOrEqual(6);
  });

  for (const testCase of fixtureFile.cases) {
    it(`matches expected schedule segments: ${testCase.id}`, () => {
      const effectiveDefault = toLocationRef(testCase.overrideLocation ?? testCase.configLocation);
      const catalogMap = new Map<string, LocationRef>();
      catalogMap.set(testCase.configLocation.id, toLocationRef(testCase.configLocation));
      if (testCase.overrideLocation) {
        catalogMap.set(testCase.overrideLocation.id, toLocationRef(testCase.overrideLocation));
      }
      for (const evt of testCase.events) {
        catalogMap.set(evt.location.id, toLocationRef(evt.location));
      }

      const scheduleEvents: ScheduleEvent[] = testCase.events.map((evt) => ({
        id: evt.id,
        title: evt.title,
        startTime: evt.startTime,
        endTime: evt.endTime,
        locationId: evt.location.id,
        source: 'manual',
        updatedAt: evt.updatedAt ?? '',
      }));

      const result = resolveScheduleLocations({
        startTime: testCase.window.startTime,
        endTime: testCase.window.endTime,
        defaultLocation: effectiveDefault,
        scheduleEvents,
        locations: Array.from(catalogMap.values()),
      });

      expect(result.resolvedBy).toBe(testCase.expected.resolvedBy);
      expect(result.segments).toHaveLength(testCase.expected.segments.length);

      testCase.expected.segments.forEach((expectedSeg, index) => {
        const actualSeg = result.segments[index]!;
        expect(actualSeg.location.id).toBe(expectedSeg.locationId);
        expect(actualSeg.location.name).toBe(expectedSeg.locationName);
        expect(actualSeg.sourceType).toBe(expectedSeg.sourceType);
        expect(actualSeg.matchedEventId ?? null).toBe(expectedSeg.matchedEventId);
        expect(actualSeg.matchedEventTitle ?? null).toBe(expectedSeg.matchedEventTitle);
        expect(actualSeg.window.startTime).toBe(expectedSeg.startTime);
        expect(actualSeg.window.endTime).toBe(expectedSeg.endTime);
      });
    });
  }
});
