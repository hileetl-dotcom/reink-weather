import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { LocationRef, NormalizedForecastSlot, SummaryMode } from '@weather/shared';
import { SynthesisEngine, type ProviderFetchOutcome } from '../src/index.js';

interface SharedFixtureCase {
  id: string;
  description: string;
  location: LocationRef;
  primaryProviderId: string | null;
  generatedAt: string;
  summaryFocus?: {
    mode: SummaryMode;
    referenceTime: string;
  };
  outcomes: Array<{
    providerId: string;
    ok: boolean;
    slots?: NormalizedForecastSlot[];
    error?: string;
  }>;
  expected: {
    summary: {
      headline: string;
      locationLabel: string;
      tempMinC: number;
      tempMaxC: number;
      maxRainProbability: number;
      primaryCondition: string;
      umbrellaRecommended: boolean;
      confidence: string;
      hasDivergence: boolean;
      advisories: string[];
      focus?: {
        mode: string;
        targetDay: string;
        label: string;
        excludedOvernight: boolean;
        segmentCount: number;
      };
    };
    segments: Array<{
      startTime: string;
      endTime: string;
      tempMinC: number;
      tempMaxC: number;
      rainProbability: number;
      probabilitySpread?: [number, number];
      condition: string;
      weatherText: string;
      confidence: string;
    }>;
  };
}

interface SharedFixtureFile {
  schemaVersion: number;
  cases: SharedFixtureCase[];
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(currentDir, 'fixtures/adr010-synthesis-cases.json');
const fixtureFile = JSON.parse(readFileSync(fixturePath, 'utf8')) as SharedFixtureFile;

describe('ADR-010 shared TS/Rust synthesis parity fixtures', () => {
  it('loads all shared fixture cases', () => {
    expect(fixtureFile.schemaVersion).toBe(1);
    expect(fixtureFile.cases.length).toBeGreaterThanOrEqual(8);
  });

  for (const testCase of fixtureFile.cases) {
    it(`matches expected synthesis output: ${testCase.id}`, () => {
      const engine = new SynthesisEngine({
        primaryProviderId: testCase.primaryProviderId,
      });

      const outcomes: ProviderFetchOutcome[] = testCase.outcomes.map((item) =>
        item.ok
          ? {
              providerId: item.providerId,
              ok: true as const,
              slots: item.slots ?? [],
              fetchedAt: testCase.generatedAt,
            }
          : {
              providerId: item.providerId,
              ok: false as const,
              error: item.error ?? 'provider error',
            },
      );

      const result = engine.synthesize({
        location: testCase.location,
        outcomes,
        generatedAt: testCase.generatedAt,
        ...(testCase.summaryFocus
          ? {
              summaryFocus: {
                mode: testCase.summaryFocus.mode,
                referenceTime: new Date(testCase.summaryFocus.referenceTime),
              },
            }
          : {}),
      });

      expect(result.summary.headline).toBe(testCase.expected.summary.headline);
      expect(result.summary.locationLabel).toBe(testCase.expected.summary.locationLabel);
      expect(result.summary.tempMinC).toBe(testCase.expected.summary.tempMinC);
      expect(result.summary.tempMaxC).toBe(testCase.expected.summary.tempMaxC);
      expect(result.summary.maxRainProbability).toBe(testCase.expected.summary.maxRainProbability);
      expect(result.summary.primaryCondition).toBe(testCase.expected.summary.primaryCondition);
      expect(result.summary.umbrellaRecommended).toBe(testCase.expected.summary.umbrellaRecommended);
      expect(result.summary.confidence).toBe(testCase.expected.summary.confidence);
      expect(result.summary.hasDivergence).toBe(testCase.expected.summary.hasDivergence);
      expect(result.summary.advisories).toEqual(testCase.expected.summary.advisories);

      if (testCase.expected.summary.focus) {
        expect(result.summary.focus?.mode).toBe(testCase.expected.summary.focus.mode);
        expect(result.summary.focus?.targetDay).toBe(testCase.expected.summary.focus.targetDay);
        expect(result.summary.focus?.label).toBe(testCase.expected.summary.focus.label);
        expect(result.summary.focus?.excludedOvernight).toBe(
          testCase.expected.summary.focus.excludedOvernight,
        );
        expect(result.summary.focus?.segmentCount).toBe(
          testCase.expected.summary.focus.segmentCount,
        );
      }

      expect(result.segments).toHaveLength(testCase.expected.segments.length);
      testCase.expected.segments.forEach((expectedSeg, index) => {
        const actualSeg = result.segments[index]!;
        expect(actualSeg.startTime).toBe(expectedSeg.startTime);
        expect(actualSeg.endTime).toBe(expectedSeg.endTime);
        expect(actualSeg.temperature.minC).toBe(expectedSeg.tempMinC);
        expect(actualSeg.temperature.maxC).toBe(expectedSeg.tempMaxC);
        expect(actualSeg.precipitation.probability).toBe(expectedSeg.rainProbability);
        if (expectedSeg.probabilitySpread) {
          expect(actualSeg.precipitation.probabilitySpread).toEqual(expectedSeg.probabilitySpread);
        }
        expect(actualSeg.condition).toBe(expectedSeg.condition);
        expect(actualSeg.weatherText).toBe(expectedSeg.weatherText);
        expect(actualSeg.confidence).toBe(expectedSeg.confidence);
      });
    });
  }
});
