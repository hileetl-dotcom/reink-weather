#!/usr/bin/env node
import {
  TAIWAN_COUNTIES,
  findTaiwanLocationById,
  findTaiwanLocationByName,
} from '@weather/shared';
import { CwaProvider, redactSecret } from '../dist/index.js';

const apiKey = (process.env.CWA_API_KEY ?? '').trim();
if (!apiKey) {
  console.error(
    '錯誤：未設定 CWA_API_KEY。請複製 .env.example 為 .env 並填入您的中央氣象署 Open Data 授權碼後再試。',
  );
  process.exit(1);
}

const rawArgs = process.argv.slice(2);
let townshipForecastMode = '3d';
const positionalArgs = [];

for (const arg of rawArgs) {
  if (arg.startsWith('--mode=')) {
    const value = arg.slice('--mode='.length).trim();
    if (value === '3d' || value === '7d' || value === '3d+7d') {
      townshipForecastMode = value;
    } else {
      console.error(`錯誤：不支援的 --mode 值「${value}」（可用：3d、7d、3d+7d）`);
      process.exit(1);
    }
  } else {
    positionalArgs.push(arg.trim());
  }
}

const firstArg = positionalArgs[0] || '臺北市';
const secondArg = positionalArgs[1];

const location = secondArg
  ? findTaiwanLocationByName(firstArg, secondArg)
  : (findTaiwanLocationById(firstArg) ?? findTaiwanLocationByName(firstArg));

if (!location) {
  const validNames = TAIWAN_COUNTIES.map((item) => item.county).join('、');
  console.error(`錯誤：找不到台灣縣市或鄉鎮「${positionalArgs.join(' ')}」。`);
  console.error('用法範例：');
  console.error('  pnpm --filter @weather/core verify:cwa 臺北市');
  console.error('  pnpm --filter @weather/core verify:cwa 臺北市 大安區');
  console.error('  pnpm --filter @weather/core verify:cwa 臺北市大安區 --mode=3d+7d');
  console.error('  pnpm --filter @weather/core verify:cwa tw-taipei-beitou');
  console.error(`可用縣市名稱：${validNames}`);
  process.exit(1);
}

const provider = new CwaProvider({ apiKey, townshipForecastMode });
const datasetKey = provider.getDatasetKey(location);

try {
  const slots = await provider.fetchForecast(location);
  console.log(`=== CWA ${datasetKey} 預報摘要：${location.name} (${location.id}) ===`);
  console.log(`資料筆數：${slots.length} 筆｜擷取時間：${slots[0]?.fetchedAt ?? 'N/A'}`);
  console.log('');

  for (const slot of slots) {
    const apparentPart =
      slot.temperature.apparentC !== undefined ? ` (體感 ${slot.temperature.apparentC}°C)` : '';
    const humidityPart =
      slot.extras?.humidity !== undefined ? ` | 濕度 ${slot.extras.humidity}%` : '';
    const tempLabel =
      slot.temperature.minC === slot.temperature.maxC
        ? `${slot.temperature.minC}°C`
        : `${slot.temperature.minC}–${slot.temperature.maxC}°C`;
    console.log(
      `[${slot.startTime} ~ ${slot.endTime}] ${tempLabel}${apparentPart} | 降雨機率 ${slot.precipitation.probability}%${humidityPart} | ${slot.weatherText} (${slot.weatherCode})`,
    );
  }
} catch (error) {
  const rawMessage = error instanceof Error ? error.message : String(error);
  console.error(`CWA 查詢失敗：${redactSecret(rawMessage, apiKey)}`);
  process.exit(1);
}
