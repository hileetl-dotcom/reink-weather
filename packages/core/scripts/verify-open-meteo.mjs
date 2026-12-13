#!/usr/bin/env node
import {
  TAIWAN_COUNTIES,
  findTaiwanLocationById,
  findTaiwanLocationByName,
} from '@weather/shared';
import {
  OPEN_METEO_DEFAULT_DRIZZLE_MAX_MM,
  OPEN_METEO_DEFAULT_MODEL,
  OpenMeteoProvider,
} from '../dist/index.js';

const rawArgs = process.argv.slice(2);
let model = process.env.OPEN_METEO_MODEL?.trim() || OPEN_METEO_DEFAULT_MODEL;
const parsedDrizzle = Number(process.env.OPEN_METEO_DRIZZLE_MAX_MM);
const drizzleMaxMm =
  Number.isFinite(parsedDrizzle) && parsedDrizzle >= 0
    ? parsedDrizzle
    : OPEN_METEO_DEFAULT_DRIZZLE_MAX_MM;

const positionalArgs = [];
for (const arg of rawArgs) {
  if (arg.startsWith('--model=')) {
    model = arg.slice('--model='.length).trim() || OPEN_METEO_DEFAULT_MODEL;
  } else {
    positionalArgs.push(arg.trim());
  }
}

const firstArg = positionalArgs[0] || '臺北市大安區';
const secondArg = positionalArgs[1];

const location = secondArg
  ? findTaiwanLocationByName(firstArg, secondArg)
  : (findTaiwanLocationById(firstArg) ?? findTaiwanLocationByName(firstArg));

if (!location) {
  const validNames = TAIWAN_COUNTIES.map((item) => item.county).join('、');
  console.error(`錯誤：找不到台灣縣市或鄉鎮「${positionalArgs.join(' ')}」。`);
  console.error('用法範例：');
  console.error('  pnpm verify:open-meteo 臺北市大安區');
  console.error('  pnpm verify:open-meteo 基隆市 中正區 --model=ecmwf_ifs025');
  console.error('  pnpm verify:open-meteo tw-taipei-beitou --model=jma_seamless');
  console.error(`可用縣市名稱：${validNames}`);
  process.exit(1);
}

const provider = new OpenMeteoProvider({ model, drizzleMaxMm });
const datasetKey = provider.getDatasetKey();

try {
  const slots = await provider.fetchForecast(location);
  console.log(`=== Open-Meteo (${datasetKey}) 預報摘要：${location.name} (${location.id}) ===`);
  console.log(
    `座標：(${location.lat}, ${location.lon})｜資料筆數：${slots.length} 筆（3 小時聚合）｜擷取時間：${slots[0]?.fetchedAt ?? 'N/A'}`,
  );
  console.log('');

  for (const slot of slots.slice(0, 12)) {
    const apparentPart =
      slot.temperature.apparentC !== undefined ? ` (體感 ${slot.temperature.apparentC}°C)` : '';
    const amountPart =
      slot.precipitation.amountMm !== undefined ? ` / ${slot.precipitation.amountMm}mm` : '';
    const popPart =
      slot.precipitation.probabilityAvailable === false
        ? `無原生PoP (推估 ${slot.precipitation.probability}%)`
        : `降雨機率 ${slot.precipitation.probability}%`;
    const tempLabel =
      slot.temperature.minC === slot.temperature.maxC
        ? `${slot.temperature.minC}°C`
        : `${slot.temperature.minC}–${slot.temperature.maxC}°C`;
    console.log(
      `[${slot.startTime} ~ ${slot.endTime}] ${tempLabel}${apparentPart} | ${popPart}${amountPart} | ${slot.weatherText} (${slot.weatherCode})`,
    );
  }
} catch (error) {
  const rawMessage = error instanceof Error ? error.message : String(error);
  console.error(`Open-Meteo 查詢失敗：${rawMessage}`);
  process.exit(1);
}
