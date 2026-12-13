import type { WeatherCondition } from '@weather/shared';

export interface IconRenderOptions {
  x: number;
  y: number;
  size: number;
}

/**
 * 繪製高對比向量天氣圖示（300 DPI 電子紙最佳化，純黑與少量灰階線條）
 * 內部座標系以 100×100 設計，再縮放至目標 size。
 */
export function renderWeatherIcon(condition: WeatherCondition, options: IconRenderOptions): string {
  const scale = options.size / 100;
  const inner = getWeatherIconPaths(condition);
  return `<g transform="translate(${options.x.toFixed(1)}, ${options.y.toFixed(1)}) scale(${scale.toFixed(4)})">${inner}</g>`;
}

function getWeatherIconPaths(condition: WeatherCondition): string {
  switch (condition) {
    case 'clear':
      return [
        '<circle cx="50" cy="50" r="20" fill="#FFFFFF" stroke="#000000" stroke-width="5"/>',
        '<g stroke="#000000" stroke-width="5" stroke-linecap="round">',
        '  <line x1="50" y1="12" x2="50" y2="22"/>',
        '  <line x1="50" y1="78" x2="50" y2="88"/>',
        '  <line x1="12" y1="50" x2="22" y2="50"/>',
        '  <line x1="78" y1="50" x2="88" y2="50"/>',
        '  <line x1="23.1" y1="23.1" x2="30.2" y2="30.2"/>',
        '  <line x1="69.8" y1="69.8" x2="76.9" y2="76.9"/>',
        '  <line x1="76.9" y1="23.1" x2="69.8" y2="30.2"/>',
        '  <line x1="30.2" y1="69.8" x2="23.1" y2="76.9"/>',
        '</g>',
      ].join('\n');

    case 'partly_cloudy':
      return [
        '<circle cx="38" cy="36" r="14" fill="#FFFFFF" stroke="#000000" stroke-width="4.5"/>',
        '<g stroke="#000000" stroke-width="4" stroke-linecap="round">',
        '  <line x1="38" y1="10" x2="38" y2="17"/>',
        '  <line x1="12" y1="36" x2="19" y2="36"/>',
        '  <line x1="19.6" y1="17.6" x2="24.5" y2="22.5"/>',
        '  <line x1="56.4" y1="17.6" x2="51.5" y2="22.5"/>',
        '  <line x1="19.6" y1="54.4" x2="24.5" y2="49.5"/>',
        '</g>',
        '<path d="M30 74 H74 A14 14 0 0 0 75 46.2 A20 20 0 0 0 37.5 41.5 A16 16 0 0 0 30 74 Z" fill="#EFEFEF" stroke="#000000" stroke-width="4.5" stroke-linejoin="round"/>',
      ].join('\n');

    case 'cloudy':
      return [
        '<path d="M24 58 H66 A12 12 0 0 0 67 34.2 A17 17 0 0 0 34 31 A13 13 0 0 0 24 58 Z" fill="#DCDCDC" stroke="#444444" stroke-width="4" stroke-linejoin="round"/>',
        '<path d="M26 78 H76 A14 14 0 0 0 77 50.2 A20 20 0 0 0 39 45.5 A16 16 0 0 0 26 78 Z" fill="#FFFFFF" stroke="#000000" stroke-width="5" stroke-linejoin="round"/>',
      ].join('\n');

    case 'rain':
      return [
        '<path d="M24 58 H74 A13 13 0 0 0 75 32.2 A19 19 0 0 0 39 27.5 A15 15 0 0 0 24 58 Z" fill="#E6E6E6" stroke="#000000" stroke-width="4.8" stroke-linejoin="round"/>',
        '<g stroke="#000000" stroke-width="4.8" stroke-linecap="round">',
        '  <line x1="34" y1="68" x2="28" y2="82"/>',
        '  <line x1="52" y1="68" x2="46" y2="82"/>',
        '  <line x1="70" y1="68" x2="64" y2="82"/>',
        '</g>',
      ].join('\n');

    case 'heavy_rain':
      return [
        '<path d="M22 54 H76 A13 13 0 0 0 77 28.2 A19 19 0 0 0 40 23.5 A15 15 0 0 0 22 54 Z" fill="#CCCCCC" stroke="#000000" stroke-width="5" stroke-linejoin="round"/>',
        '<g stroke="#000000" stroke-width="5" stroke-linecap="round">',
        '  <line x1="28" y1="63" x2="20" y2="82"/>',
        '  <line x1="44" y1="63" x2="36" y2="87"/>',
        '  <line x1="60" y1="63" x2="52" y2="82"/>',
        '  <line x1="76" y1="63" x2="68" y2="87"/>',
        '</g>',
      ].join('\n');

    case 'thunderstorm':
      return [
        '<path d="M22 52 H76 A13 13 0 0 0 77 26.2 A19 19 0 0 0 40 21.5 A15 15 0 0 0 22 52 Z" fill="#BDBDBD" stroke="#000000" stroke-width="5" stroke-linejoin="round"/>',
        '<polygon points="54,52 38,74 49,74 43,92 66,66 54,66" fill="#000000"/>',
        '<g stroke="#000000" stroke-width="4.5" stroke-linecap="round">',
        '  <line x1="28" y1="62" x2="22" y2="76"/>',
        '  <line x1="74" y1="62" x2="68" y2="76"/>',
        '</g>',
      ].join('\n');

    case 'fog':
      return [
        '<path d="M26 52 H74 A12 12 0 0 0 75 28.2 A18 18 0 0 0 41 24.5 A14 14 0 0 0 26 52 Z" fill="#EAEAEA" stroke="#000000" stroke-width="4.5" stroke-linejoin="round"/>',
        '<g stroke="#000000" stroke-width="5" stroke-linecap="round">',
        '  <line x1="18" y1="64" x2="82" y2="64"/>',
        '  <line x1="24" y1="76" x2="76" y2="76"/>',
        '  <line x1="30" y1="88" x2="70" y2="88"/>',
        '</g>',
      ].join('\n');

    case 'unknown':
    default:
      return [
        '<circle cx="50" cy="50" r="34" fill="#F2F2F2" stroke="#000000" stroke-width="5"/>',
        '<path d="M39 40 C39 32 45 28 51 28 C58 28 63 32 63 38 C63 44 58 47 54 50 C51 52 50 55 50 60" fill="none" stroke="#000000" stroke-width="5.5" stroke-linecap="round"/>',
        '<circle cx="50" cy="72" r="3.5" fill="#000000"/>',
      ].join('\n');
  }
}

/** 迷你水滴圖示（降雨機率旁用） */
export function renderDropletIcon(x: number, y: number, size: number, fill = '#000000'): string {
  const scale = size / 24;
  return `<g transform="translate(${x.toFixed(1)}, ${y.toFixed(1)}) scale(${scale.toFixed(4)})"><path d="M12 2 C12 2 5 10.2 5 15 A7 7 0 0 0 19 15 C19 10.2 12 2 12 2 Z" fill="${fill}"/></g>`;
}

/** 迷你雨傘圖示 */
export function renderUmbrellaIcon(x: number, y: number, size: number, color = '#FFFFFF'): string {
  const scale = size / 24;
  return [
    `<g transform="translate(${x.toFixed(1)}, ${y.toFixed(1)}) scale(${scale.toFixed(4)})" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">`,
    `  <path d="M3 12 A9 9 0 0 1 21 12 Z" fill="${color}"/>`,
    '  <line x1="12" y1="3" x2="12" y2="18.5"/>',
    '  <path d="M12 18.5 A2.5 2.5 0 0 1 7 18.5"/>',
    '</g>',
  ].join('\n');
}
