import {
  TAIWAN_COUNTIES,
  findTaiwanCountyByName,
  findTaiwanLocationById,
  type EventSource,
  type SynthesizedForecastResponse,
  type SynthesizedForecastSourceDetail,
  type WeatherCondition,
} from '@weather/shared';
import { ApiClientError } from '../api.js';

export const CONDITION_LABELS: Record<WeatherCondition, string> = {
  clear: '晴朗',
  partly_cloudy: '晴時多雲',
  cloudy: '多雲陰天',
  rain: '降雨',
  heavy_rain: '大雨',
  thunderstorm: '雷雨',
  fog: '有霧',
  unknown: '未知',
};

export const RESOLVED_BY_LABELS: Record<SynthesizedForecastResponse['resolvedBy'], string> = {
  default: '預設地區',
  schedule: '行程主導',
  mixed: '行程＋預設混合',
};

export const CONFIDENCE_META: Record<
  'high' | 'medium' | 'low',
  { label: string; color: 'success' | 'warning' | 'error' }
> = {
  high: { label: '信心度：高', color: 'success' },
  medium: { label: '信心度：中', color: 'warning' },
  low: { label: '信心度：低', color: 'error' },
};

export const EVENT_SOURCE_LABELS: Record<EventSource, string> = {
  manual: '手動建立',
  google_calendar: 'Google Calendar',
};

export const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  cwa: '中央氣象署 CWA Open Data',
  'open-meteo': 'Open-Meteo',
};

export const PROVIDER_SHORT_NAMES: Record<string, string> = {
  cwa: 'CWA',
  'open-meteo': 'Open-Meteo',
};

export function getProviderDisplayName(providerId: string): string {
  return PROVIDER_DISPLAY_NAMES[providerId] ?? providerId;
}

export function getProviderShortName(providerId: string): string {
  return PROVIDER_SHORT_NAMES[providerId.trim().toLowerCase()] ?? providerId;
}

export function formatSourceRainComparison(
  details: readonly SynthesizedForecastSourceDetail[],
): string {
  return details
    .map((detail) => {
      const name = getProviderShortName(detail.provider);
      const amountPart =
        detail.precipitation.amountMm !== undefined ? ` (${detail.precipitation.amountMm}mm)` : '';
      if (detail.precipitation.probabilityAvailable === false) {
        return `${name} 無機率${amountPart}`;
      }
      return `${name} ${Math.round(detail.precipitation.probability)}%${amountPart}`;
    })
    .join(' · ');
}

export function formatSourceTempComparison(
  details: readonly SynthesizedForecastSourceDetail[],
): string {
  return details
    .map((detail) => {
      const name = getProviderShortName(detail.provider);
      const range =
        detail.temperature.minC === detail.temperature.maxC
          ? `${detail.temperature.minC}°`
          : `${detail.temperature.minC}–${detail.temperature.maxC}°`;
      return `${name} ${range}`;
    })
    .join(' · ');
}

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function toTaipeiDateTimeLocalValue(date: Date): string {
  const shifted = new Date(date.getTime() + TAIPEI_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = shifted.getUTCFullYear();
  const month = pad(shifted.getUTCMonth() + 1);
  const day = pad(shifted.getUTCDate());
  const hour = pad(shifted.getUTCHours());
  const minute = pad(shifted.getUTCMinutes());
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

export function isoToTaipeiDateTimeLocal(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return toTaipeiDateTimeLocalValue(date);
}

export function dateTimeLocalToTaipeiIso(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }
  const withSeconds = trimmed.length === 16 ? `${trimmed}:00` : trimmed;
  return `${withSeconds}+08:00`;
}

export function formatShortTaipeiRange(startIso: string, endIso: string): string {
  const startDate = new Date(startIso);
  const endDate = new Date(endIso);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return `${startIso} – ${endIso}`;
  }

  const fmtDate = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const fmtTime = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const startDayKey = toTaipeiDateTimeLocalValue(startDate).slice(0, 10);
  const endDayKey = toTaipeiDateTimeLocalValue(endDate).slice(0, 10);
  if (startDayKey === endDayKey) {
    return `${fmtDate.format(startDate)} – ${fmtTime.format(endDate)}`;
  }
  return `${fmtDate.format(startDate)} – ${fmtDate.format(endDate)}`;
}

/** 將單日聚焦範圍格式化為精簡時段（若結束於隔日 00:00 顯示為 24:00，例如 06:00–24:00） */
export function formatFocusTimeSpan(startIso: string, endIso: string): string {
  const startDate = new Date(startIso);
  const endDate = new Date(endIso);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return `${startIso.slice(11, 16)}–${endIso.slice(11, 16)}`;
  }
  const startLocal = toTaipeiDateTimeLocalValue(startDate);
  const endLocal = toTaipeiDateTimeLocalValue(endDate);
  const startDay = startLocal.slice(0, 10);
  const endDay = endLocal.slice(0, 10);
  const startHm = startLocal.slice(11, 16);
  const endHm = endLocal.slice(11, 16);
  const displayEnd = endDay > startDay && endHm === '00:00' ? '24:00' : endHm;
  return `${startHm}–${displayEnd}`;
}

export function formatTaipeiDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) {
    return `[${error.code}] ${error.message}`;
  }
  return error instanceof Error ? error.message : '發生未知錯誤';
}

export function createInitialEventTimes(now: Date = new Date()): { start: string; end: string } {
  const start = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  start.setMinutes(0, 0, 0);
  const end = new Date(start.getTime() + 4 * 60 * 60 * 1000);
  return {
    start: toTaipeiDateTimeLocalValue(start),
    end: toTaipeiDateTimeLocalValue(end),
  };
}

export function createPresetDateRange(
  preset: 'today' | '36h' | '3d',
  now: Date = new Date(),
): { startLocal: string; endLocal: string } {
  if (preset === 'today') {
    const taipeiStart = toTaipeiDateTimeLocalValue(now).slice(0, 10);
    return {
      startLocal: `${taipeiStart}T00:00`,
      endLocal: `${taipeiStart}T23:59`,
    };
  }
  const start = new Date(now.getTime());
  start.setMinutes(0, 0, 0);
  const hours = preset === '36h' ? 36 : 72;
  const end = new Date(start.getTime() + hours * 60 * 60 * 1000);
  return {
    startLocal: toTaipeiDateTimeLocalValue(start),
    endLocal: toTaipeiDateTimeLocalValue(end),
  };
}

/**
 * 將縣市或鄉鎮 locationId 拆解為 `{ countyId, townshipId }`，供兩層連動選單回填使用。
 */
export function splitLocationId(locationId: string | undefined): {
  countyId: string;
  townshipId: string;
} {
  if (!locationId) {
    return { countyId: '', townshipId: '' };
  }
  const matched = findTaiwanLocationById(locationId);
  if (!matched) {
    return { countyId: '', townshipId: '' };
  }
  if (!matched.township) {
    return { countyId: matched.id, townshipId: '' };
  }
  const county =
    findTaiwanCountyByName(matched.county) ??
    TAIWAN_COUNTIES.find((item) => item.county === matched.county);
  return {
    countyId: county?.id ?? '',
    townshipId: matched.id,
  };
}
