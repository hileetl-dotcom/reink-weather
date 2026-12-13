import type { WeatherCondition } from '@weather/shared';

/**
 * 中央氣象署 CWA 預報產品天氣現象代碼表（Wx parameterValue: 01–42）對映至標準 WeatherCondition。
 *
 * 參考分類：
 * - 01: 晴天 -> clear
 * - 02–04: 晴時多雲 / 多雲時晴 / 多雲 -> partly_cloudy
 * - 05–07: 多雲時陰 / 陰時多雲 / 陰天 -> cloudy
 * - 08–14, 19–21, 23, 29–32, 38–39: 各類降雨（若文字含大雨／豪雨／暴雨則升級為 heavy_rain） -> rain / heavy_rain
 * - 15–18, 22, 33–37, 40–41: 雷陣雨 / 陣雨或雷雨 -> thunderstorm
 * - 24–28: 霧 / 晨霧（無降雨） -> fog
 * - 42（積冰 / 暴風雪）或其他未知代碼 -> unknown
 */
const CLEAR_CODES = new Set([1]);
const PARTLY_CLOUDY_CODES = new Set([2, 3, 4]);
const CLOUDY_CODES = new Set([5, 6, 7]);
const RAIN_CODES = new Set([8, 9, 10, 11, 12, 13, 14, 19, 20, 21, 23, 29, 30, 31, 32, 38, 39]);
const THUNDERSTORM_CODES = new Set([15, 16, 17, 18, 22, 33, 34, 35, 36, 37, 40, 41]);
const FOG_CODES = new Set([24, 25, 26, 27, 28]);

const DIGITS_ONLY_RE = /^\d{1,2}$/;
const HEAVY_RAIN_TEXT_RE = /(豪雨|大雨|暴雨)/;

export function mapCwaWeatherCode(
  code: string | number | undefined,
  weatherText?: string,
): WeatherCondition {
  if (code === undefined) {
    return 'unknown';
  }

  let parsedCode: number;
  if (typeof code === 'number') {
    parsedCode = code;
  } else {
    const trimmed = code.trim();
    if (!DIGITS_ONLY_RE.test(trimmed)) {
      return 'unknown';
    }
    parsedCode = Number.parseInt(trimmed, 10);
  }

  if (!Number.isInteger(parsedCode) || parsedCode <= 0) {
    return 'unknown';
  }

  if (CLEAR_CODES.has(parsedCode)) {
    return 'clear';
  }
  if (PARTLY_CLOUDY_CODES.has(parsedCode)) {
    return 'partly_cloudy';
  }
  if (CLOUDY_CODES.has(parsedCode)) {
    return 'cloudy';
  }
  if (THUNDERSTORM_CODES.has(parsedCode)) {
    return 'thunderstorm';
  }
  if (RAIN_CODES.has(parsedCode)) {
    if (weatherText && HEAVY_RAIN_TEXT_RE.test(weatherText)) {
      return 'heavy_rain';
    }
    return 'rain';
  }
  if (FOG_CODES.has(parsedCode)) {
    return 'fog';
  }

  return 'unknown';
}
