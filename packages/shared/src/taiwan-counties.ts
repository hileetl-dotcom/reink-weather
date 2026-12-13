import type { LocationRef } from './schemas.js';

/**
 * 台灣 22 縣市標準對照表（對齊中央氣象署 CWA Open Data 縣市名稱，統一使用正體「臺」字）。
 */
export const TAIWAN_COUNTIES: readonly LocationRef[] = [
  { id: 'tw-keelung', name: '基隆市', countryCode: 'TW', county: '基隆市', lat: 25.1276, lon: 121.7392 },
  { id: 'tw-taipei', name: '臺北市', countryCode: 'TW', county: '臺北市', lat: 25.033, lon: 121.5654 },
  { id: 'tw-new-taipei', name: '新北市', countryCode: 'TW', county: '新北市', lat: 25.012, lon: 121.4657 },
  { id: 'tw-taoyuan', name: '桃園市', countryCode: 'TW', county: '桃園市', lat: 24.9936, lon: 121.301 },
  { id: 'tw-hsinchu-city', name: '新竹市', countryCode: 'TW', county: '新竹市', lat: 24.8138, lon: 120.9675 },
  { id: 'tw-hsinchu-county', name: '新竹縣', countryCode: 'TW', county: '新竹縣', lat: 24.8387, lon: 121.0177 },
  { id: 'tw-miaoli', name: '苗栗縣', countryCode: 'TW', county: '苗栗縣', lat: 24.5602, lon: 120.8214 },
  { id: 'tw-taichung', name: '臺中市', countryCode: 'TW', county: '臺中市', lat: 24.1477, lon: 120.6736 },
  { id: 'tw-changhua', name: '彰化縣', countryCode: 'TW', county: '彰化縣', lat: 24.0518, lon: 120.5161 },
  { id: 'tw-nantou', name: '南投縣', countryCode: 'TW', county: '南投縣', lat: 23.9609, lon: 120.9719 },
  { id: 'tw-yunlin', name: '雲林縣', countryCode: 'TW', county: '雲林縣', lat: 23.7092, lon: 120.4313 },
  { id: 'tw-chiayi-city', name: '嘉義市', countryCode: 'TW', county: '嘉義市', lat: 23.4801, lon: 120.4491 },
  { id: 'tw-chiayi-county', name: '嘉義縣', countryCode: 'TW', county: '嘉義縣', lat: 23.4518, lon: 120.2555 },
  { id: 'tw-tainan', name: '臺南市', countryCode: 'TW', county: '臺南市', lat: 22.9999, lon: 120.2269 },
  { id: 'tw-kaohsiung', name: '高雄市', countryCode: 'TW', county: '高雄市', lat: 22.6273, lon: 120.3014 },
  { id: 'tw-pingtung', name: '屏東縣', countryCode: 'TW', county: '屏東縣', lat: 22.5519, lon: 120.5487 },
  { id: 'tw-yilan', name: '宜蘭縣', countryCode: 'TW', county: '宜蘭縣', lat: 24.757, lon: 121.753 },
  { id: 'tw-hualien', name: '花蓮縣', countryCode: 'TW', county: '花蓮縣', lat: 23.9872, lon: 121.6015 },
  { id: 'tw-taitung', name: '臺東縣', countryCode: 'TW', county: '臺東縣', lat: 22.7583, lon: 121.1444 },
  { id: 'tw-penghu', name: '澎湖縣', countryCode: 'TW', county: '澎湖縣', lat: 23.5712, lon: 119.5793 },
  { id: 'tw-kinmen', name: '金門縣', countryCode: 'TW', county: '金門縣', lat: 24.4493, lon: 118.3767 },
  { id: 'tw-lienchiang', name: '連江縣', countryCode: 'TW', county: '連江縣', lat: 26.1505, lon: 119.9499 },
] as const;

/** 將常見異體字「台」正規化為 CWA 使用的「臺」 */
export function normalizeTaiwanCountyName(input: string): string {
  return input.trim().replaceAll('台', '臺');
}

export function findTaiwanCountyById(id: string): LocationRef | undefined {
  return TAIWAN_COUNTIES.find((item) => item.id === id);
}

export function findTaiwanCountyByName(name: string): LocationRef | undefined {
  const normalized = normalizeTaiwanCountyName(name);
  return TAIWAN_COUNTIES.find((item) => item.county === normalized || item.name === normalized);
}
