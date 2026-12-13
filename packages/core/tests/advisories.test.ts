import { describe, expect, it } from 'vitest';
import {
  buildForecastHeadline,
  evaluateLifestyleAdvisories,
  formatProviderShortName,
  formatTemperatureValue,
} from '../src/index.js';

describe('@weather/core - lifestyle advisories and headline builder', () => {
  it('recommends umbrella at/above threshold and provides rain advisory', () => {
    const mildRain = evaluateLifestyleAdvisories({
      tempMinC: 22,
      tempMaxC: 26,
      maxRainProbability: 40,
      primaryCondition: 'rain',
      conditions: ['rain'],
    });

    expect(mildRain.umbrellaRecommended).toBe(true);
    expect(mildRain.advisories).toContain('有降雨機率，建議攜帶折疊傘');

    const highRain = evaluateLifestyleAdvisories({
      tempMinC: 22,
      tempMaxC: 26,
      maxRainProbability: 75,
      primaryCondition: 'rain',
      conditions: ['rain'],
    });

    expect(highRain.umbrellaRecommended).toBe(true);
    expect(highRain.advisories).toContain('降雨機率偏高，外出務必攜帶雨具');
  });

  it('always recommends umbrella for heavy rain or thunderstorm even if probability is low', () => {
    const heavyRain = evaluateLifestyleAdvisories({
      tempMinC: 21,
      tempMaxC: 26,
      maxRainProbability: 30,
      primaryCondition: 'heavy_rain',
      conditions: ['cloudy', 'heavy_rain'],
    });
    expect(heavyRain.umbrellaRecommended).toBe(true);
    expect(heavyRain.advisories.some((msg) => msg.includes('大雨'))).toBe(true);

    const thunderstorm = evaluateLifestyleAdvisories({
      tempMinC: 24,
      tempMaxC: 29,
      maxRainProbability: 30,
      primaryCondition: 'thunderstorm',
      conditions: ['thunderstorm'],
    });
    expect(thunderstorm.umbrellaRecommended).toBe(true);
    expect(thunderstorm.advisories.some((msg) => msg.includes('雷雨'))).toBe(true);
  });

  it('produces diurnal temperature swing, cold, cool, warm, hot, and fog advisories', () => {
    const largeSwingCold = evaluateLifestyleAdvisories({
      tempMinC: 14,
      tempMaxC: 24,
      maxRainProbability: 10,
      primaryCondition: 'clear',
      conditions: ['clear'],
    });
    expect(largeSwingCold.umbrellaRecommended).toBe(false);
    expect(largeSwingCold.advisories).toContain('日夜溫差達 10°C，建議採洋蔥式穿搭');
    expect(largeSwingCold.advisories).toContain('低溫偏冷，請加強保暖並穿著厚外套');

    const coolOnly = evaluateLifestyleAdvisories({
      tempMinC: 18,
      tempMaxC: 23,
      maxRainProbability: 10,
      primaryCondition: 'cloudy',
      conditions: ['cloudy'],
    });
    expect(coolOnly.advisories).toContain('早晚稍有涼意，建議備件薄外套');

    const hotWithFog = evaluateLifestyleAdvisories({
      tempMinC: 27,
      tempMaxC: 34,
      maxRainProbability: 20,
      primaryCondition: 'fog',
      conditions: ['fog', 'partly_cloudy'],
    });
    expect(hotWithFog.advisories).toContain('高溫炎熱，建議穿著透氣衣物並注意防曬補水');
    expect(hotWithFog.advisories).toContain('局部有霧，外出或行車請留意能見度');

    const comfortable = evaluateLifestyleAdvisories({
      tempMinC: 22,
      tempMaxC: 26,
      maxRainProbability: 10,
      primaryCondition: 'partly_cloudy',
      conditions: ['partly_cloudy'],
    });
    expect(comfortable.umbrellaRecommended).toBe(false);
    expect(comfortable.advisories).toEqual(['氣溫舒適且降雨機率低，穿著輕便衣物即可']);
  });

  it('supports overriding advisory thresholds cleanly', () => {
    const strict = evaluateLifestyleAdvisories(
      {
        tempMinC: 21,
        tempMaxC: 26,
        maxRainProbability: 30,
        primaryCondition: 'cloudy',
        conditions: ['cloudy'],
      },
      { umbrellaProbabilityThreshold: 30, largeTempSwingThresholdC: 5 },
    );

    expect(strict.umbrellaRecommended).toBe(true);
    expect(strict.advisories).toContain('日夜溫差達 5°C，建議採洋蔥式穿搭');
  });

  it('formats concise API-first headlines for different conditions', () => {
    expect(formatTemperatureValue(20)).toBe('20');
    expect(formatTemperatureValue(20.54)).toBe('20.5');

    expect(
      buildForecastHeadline({
        locationLabel: '臺北市',
        tempMinC: 18,
        tempMaxC: 24,
        maxRainProbability: 70,
        primaryCondition: 'rain',
        umbrellaRecommended: true,
      }),
    ).toBe('臺北市｜18–24°C｜降雨機率 70%，建議攜帶雨具');

    expect(
      buildForecastHeadline({
        locationLabel: '臺北市',
        tempMinC: 20,
        tempMaxC: 20,
        maxRainProbability: 80,
        primaryCondition: 'thunderstorm',
        umbrellaRecommended: true,
      }),
    ).toBe('臺北市｜20°C｜雷雨風險（降雨機率 80%），建議攜帶雨具');

    expect(
      buildForecastHeadline({
        locationLabel: '高雄市',
        tempMinC: 23,
        tempMaxC: 29,
        maxRainProbability: 10,
        primaryCondition: 'clear',
        umbrellaRecommended: false,
      }),
    ).toBe('高雄市｜23–29°C｜晴朗，降雨機率 10%');

    expect(
      buildForecastHeadline({
        locationLabel: '臺北市大安區',
        tempMinC: 18,
        tempMaxC: 24,
        maxRainProbability: 20,
        primaryCondition: 'cloudy',
        umbrellaRecommended: true,
        corroboratorUmbrellaTriggered: true,
      }),
    ).toBe('臺北市大安區｜18–24°C｜降雨機率 20%（來源分歧），建議備用雨具');
  });

  it('triggers asymmetric conservative umbrella advisory when corroborator diverges from dry primary', () => {
    expect(formatProviderShortName('cwa')).toBe('CWA');
    expect(formatProviderShortName('open-meteo')).toBe('Open-Meteo');
    expect(formatProviderShortName('custom-src')).toBe('custom-src');

    const result = evaluateLifestyleAdvisories({
      tempMinC: 21,
      tempMaxC: 26,
      maxRainProbability: 20,
      primaryCondition: 'cloudy',
      conditions: ['cloudy'],
      corroboratorDivergence: {
        comparisonText: 'CWA 20% / Open-Meteo 65%',
        maxCorroboratorProbability: 65,
      },
    });

    expect(result.umbrellaRecommended).toBe(true);
    expect(result.advisories).toContain(
      '氣象來源對降雨看法分歧（CWA 20% / Open-Meteo 65%），天氣變數較大，建議備用雨具',
    );
  });
});
