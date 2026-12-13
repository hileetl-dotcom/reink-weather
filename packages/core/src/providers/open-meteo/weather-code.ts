import type { WeatherCondition } from '@weather/shared';

export interface MappedWmoWeather {
  condition: WeatherCondition;
  text: string;
}

const WMO_WEATHER_MAP: Readonly<Record<number, MappedWmoWeather>> = Object.freeze({
  0: { condition: 'clear', text: '晴朗' },
  1: { condition: 'clear', text: '大致晴朗' },
  2: { condition: 'partly_cloudy', text: '晴時多雲' },
  3: { condition: 'cloudy', text: '陰天' },
  45: { condition: 'fog', text: '有霧' },
  48: { condition: 'fog', text: '凍霧' },
  51: { condition: 'rain', text: '毛毛雨' },
  53: { condition: 'rain', text: '細雨' },
  55: { condition: 'rain', text: '濃毛毛雨' },
  56: { condition: 'rain', text: '輕微凍毛毛雨' },
  57: { condition: 'rain', text: '濃凍毛毛雨' },
  61: { condition: 'rain', text: '小雨' },
  63: { condition: 'rain', text: '中雨' },
  65: { condition: 'heavy_rain', text: '大雨' },
  66: { condition: 'rain', text: '輕微凍雨' },
  67: { condition: 'heavy_rain', text: '強凍雨' },
  71: { condition: 'rain', text: '小雪' },
  73: { condition: 'rain', text: '中雪' },
  75: { condition: 'heavy_rain', text: '大雪' },
  77: { condition: 'rain', text: '霰' },
  80: { condition: 'rain', text: '短暫陣雨' },
  81: { condition: 'rain', text: '陣雨' },
  82: { condition: 'heavy_rain', text: '強陣雨' },
  85: { condition: 'rain', text: '短暫陣雪' },
  86: { condition: 'heavy_rain', text: '強陣雪' },
  95: { condition: 'thunderstorm', text: '雷雨' },
  96: { condition: 'thunderstorm', text: '雷雨伴小冰雹' },
  99: { condition: 'thunderstorm', text: '雷雨伴大冰雹' },
});

/** 將 Open-Meteo WMO 天氣現象代碼（WW）映射為系統標準 WeatherCondition 與中文描述 */
export function mapWmoWeatherCode(code: number | null | undefined): MappedWmoWeather {
  if (code === null || code === undefined || !Number.isFinite(code)) {
    return { condition: 'unknown', text: '天氣變化' };
  }
  const rounded = Math.round(code);
  return WMO_WEATHER_MAP[rounded] ?? { condition: 'unknown', text: '天氣變化' };
}
