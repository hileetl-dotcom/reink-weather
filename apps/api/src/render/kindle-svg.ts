import {
  EINK_CUSTOM_DIMENSION_MAX,
  EINK_CUSTOM_DIMENSION_MIN,
  KINDLE_ORIENTATIONS,
  findEinkDeviceProfileById,
  getDefaultEinkDeviceProfile,
  type EinkDeviceProfileId,
  type KindleOrientation,
  type KindlePullState,
  type KindleRenderMode,
  type SynthesizedForecastResponse,
  type SynthesizedForecastSegment,
  type SynthesizedForecastSummaryFocus,
  type WeatherCondition,
} from '@weather/shared';
import { renderDropletIcon, renderUmbrellaIcon, renderWeatherIcon } from './kindle-icons.js';

export const KINDLE_PORTRAIT_WIDTH = 1236;
export const KINDLE_PORTRAIT_HEIGHT = 1648;
export const KINDLE_LANDSCAPE_WIDTH = 1648;
export const KINDLE_LANDSCAPE_HEIGHT = 1236;

export { KINDLE_ORIENTATIONS, type KindleOrientation };

export interface KindleRenderFooterStatus {
  /** 更新模式：無線 Pull、USB Push 或瀏覽器預覽 */
  mode?: KindleRenderMode;
  /** Pull 狀態機狀態（active / stopping / idle） */
  pullState?: KindlePullState;
  /** 裝置電量百分比（0..100） */
  batteryLevel?: number;
  /** 是否充電中 */
  isCharging?: boolean;
  /** 預期下次喚醒時間（ISO 字串） */
  nextWakeAt?: string;
  /** 預期下次更新間隔秒數 */
  nextRefreshSeconds?: number;
  /** Pull 循環次數 */
  cycleCount?: number;
}

export interface KindleRenderOptions {
  /** 螢幕擺放方向；預設 landscape-right（橫式、USB 孔在右側） */
  orientation?: KindleOrientation;
  /** 若為 true，橫式不旋轉成裝置直式像素，方便在桌面瀏覽器直接正向預覽 */
  preview?: boolean;
  /** 自訂字型家族名稱 */
  fontFamily?: string;
  /** 可選：頁尾顯示裝置運作模式、電量與下次喚醒時間 */
  deviceFooter?: KindleRenderFooterStatus;
  /** 可選：內建電子紙裝置解析度規格 ID（預設 kindle-pw5） */
  deviceProfileId?: EinkDeviceProfileId;
  /** 可選：自訂裝置解析度寬度（px，須與 height 成對提供，優先於 deviceProfileId） */
  width?: number;
  /** 可選：自訂裝置解析度高度（px，須與 width 成對提供，優先於 deviceProfileId） */
  height?: number;
  /** 可選：覆寫頁尾預設裝置顯示名稱 */
  deviceLabel?: string;
}

export interface RenderedKindleSvg {
  svg: string;
  width: number;
  height: number;
  orientation: KindleOrientation;
  rotatedForDevice: boolean;
  deviceProfileId: EinkDeviceProfileId | 'custom';
  deviceLabel: string;
}

export interface KindleDisplaySegment extends SynthesizedForecastSegment {
  /** 是否為 Kindle 展示層合併後的深夜區段（00:00–06:00） */
  isOvernightMerged?: boolean;
}

const DEFAULT_FONT_FAMILY =
  "'PingFang TC', 'Noto Sans TC', 'Noto Sans CJK TC', 'Heiti TC', 'STHeiti', 'Arial Unicode MS', sans-serif";

const CONDITION_LABELS: Record<WeatherCondition, string> = {
  clear: '晴朗',
  partly_cloudy: '晴時多雲',
  cloudy: '多雲陰天',
  rain: '降雨',
  heavy_rain: '大雨',
  thunderstorm: '雷雨',
  fog: '有霧',
  unknown: '未知',
};

const CONDITION_SEVERITY: Record<WeatherCondition, number> = {
  thunderstorm: 6,
  heavy_rain: 5,
  rain: 4,
  fog: 3,
  cloudy: 2,
  partly_cloudy: 1,
  clear: 0,
  unknown: -1,
};

const CONFIDENCE_RANK: Record<SynthesizedForecastSegment['confidence'], number> = {
  low: 0,
  medium: 1,
  high: 2,
};

const OVERNIGHT_END_HOUR = 6;
const MAX_OVERNIGHT_SLOT_MS = 6 * 60 * 60 * 1000;

const RESOLVED_BY_LABELS: Record<SynthesizedForecastResponse['resolvedBy'], string> = {
  default: '預設地區',
  schedule: '行程主導',
  mixed: '行程＋預設',
};

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const WEEKDAY_ZH = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'] as const;

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function charDisplayUnits(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code >= 0x2e80 || (code >= 0xff00 && code <= 0xffef)) {
    return 1.0;
  }
  if (ch === ' ') {
    return 0.35;
  }
  if (ch === '°' || ch === '%' || ch === '–' || ch === '—') {
    return 0.72;
  }
  if (code >= 0x41 && code <= 0x5a) {
    return 0.68;
  }
  return 0.56;
}

function measureUnits(text: string): number {
  let total = 0;
  for (const ch of text) {
    total += charDisplayUnits(ch);
  }
  return total;
}

function truncateText(text: string, maxUnits: number): string {
  const normalized = text.trim();
  if (measureUnits(normalized) <= maxUnits) {
    return normalized;
  }
  const ellipsisUnits = 0.9;
  let acc = '';
  let units = 0;
  for (const ch of normalized) {
    const u = charDisplayUnits(ch);
    if (units + u + ellipsisUnits > maxUnits) {
      break;
    }
    acc += ch;
    units += u;
  }
  return `${acc.trimEnd()}…`;
}

function wrapText(text: string, maxUnits: number, maxLines: number): string[] {
  const normalized = text.trim().replace(/\s+/g, ' ');
  if (!normalized || maxLines <= 0) {
    return [];
  }

  const lines: string[] = [];
  let current = '';
  let currentUnits = 0;
  const chars = Array.from(normalized);

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    const u = charDisplayUnits(ch);

    if (currentUnits + u > maxUnits && current.length > 0) {
      if (lines.length === maxLines - 1) {
        const remaining = current + chars.slice(i).join('');
        lines.push(truncateText(remaining, maxUnits));
        return lines;
      }
      lines.push(current.trimEnd());
      current = ch === ' ' ? '' : ch;
      currentUnits = ch === ' ' ? 0 : u;
    } else {
      current += ch;
      currentUnits += u;
    }
  }

  if (current.trim().length > 0) {
    lines.push(current.trim());
  }

  return lines.slice(0, maxLines);
}

interface TaipeiParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
  dayNumber: number;
}

function getTaipeiParts(iso: string): TaipeiParts | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return null;
  }
  const shifted = new Date(ms + TAIPEI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const weekday = shifted.getUTCDay();
  const dayNumber = Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
  return { year, month, day, hour, minute, weekday, dayNumber };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatHeaderDate(iso: string): { dateLabel: string; timeLabel: string } {
  const parts = getTaipeiParts(iso);
  if (!parts) {
    return { dateLabel: iso.slice(0, 10), timeLabel: '' };
  }
  return {
    dateLabel: `${parts.month}月${parts.day}日 ${WEEKDAY_ZH[parts.weekday]}`,
    timeLabel: `更新 ${pad2(parts.hour)}:${pad2(parts.minute)}`,
  };
}

function formatSegmentDayTag(segmentStartIso: string, referenceIso: string): string {
  const seg = getTaipeiParts(segmentStartIso);
  const ref = getTaipeiParts(referenceIso);
  if (!seg) {
    return '';
  }
  if (ref) {
    const diff = seg.dayNumber - ref.dayNumber;
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    if (diff === 2) return '後天';
  }
  return `${seg.month}/${seg.day}`;
}

function formatSegmentTimeRange(startIso: string, endIso: string): string {
  const s = getTaipeiParts(startIso);
  const e = getTaipeiParts(endIso);
  if (!s || !e) {
    return `${startIso.slice(11, 16)}–${endIso.slice(11, 16)}`;
  }
  return `${pad2(s.hour)}:${pad2(s.minute)}–${pad2(e.hour)}:${pad2(e.minute)}`;
}

function formatFocusTimeSpan(startIso: string, endIso: string): string {
  const s = getTaipeiParts(startIso);
  const e = getTaipeiParts(endIso);
  if (!s || !e) {
    return `${startIso.slice(11, 16)}–${endIso.slice(11, 16)}`;
  }
  const endLabel =
    e.dayNumber > s.dayNumber && e.hour === 0 && e.minute === 0
      ? '24:00'
      : `${pad2(e.hour)}:${pad2(e.minute)}`;
  return `${pad2(s.hour)}:${pad2(s.minute)}–${endLabel}`;
}

function buildHeroFocusBadge(
  focus?: SynthesizedForecastSummaryFocus,
): { label: string; isTomorrow: boolean } | null {
  if (!focus || focus.mode !== 'smart_day') {
    return null;
  }
  const span = formatFocusTimeSpan(focus.startTime, focus.endTime);
  return {
    label: `${focus.label} · ${span}`,
    isTomorrow: focus.targetDay === 'tomorrow',
  };
}

function findHeroSubtitleSegment(
  forecast: SynthesizedForecastResponse,
): SynthesizedForecastSegment | undefined {
  const { summary, segments } = forecast;
  if (segments.length === 0) {
    return undefined;
  }
  if (summary.focus?.mode !== 'smart_day') {
    return segments[0];
  }
  const focusStartMs = Date.parse(summary.focus.startTime);
  const focusEndMs = Date.parse(summary.focus.endTime);
  if (Number.isNaN(focusStartMs) || Number.isNaN(focusEndMs)) {
    return segments[0];
  }
  return (
    segments.find((seg) => {
      if (getQualifyingOvernightMeta(seg) !== null) {
        return false;
      }
      const s = Date.parse(seg.startTime);
      const e = Date.parse(seg.endTime);
      return !Number.isNaN(s) && !Number.isNaN(e) && e > focusStartMs && s < focusEndMs;
    }) ?? segments[0]
  );
}

function formatShortRangeFooter(startIso: string, endIso: string): string {
  const s = getTaipeiParts(startIso);
  const e = getTaipeiParts(endIso);
  if (!s || !e) {
    return `${startIso} – ${endIso}`;
  }
  return `${s.month}/${s.day} ${pad2(s.hour)}:${pad2(s.minute)} – ${e.month}/${e.day} ${pad2(e.hour)}:${pad2(e.minute)}`;
}

function formatTempRange(minC: number, maxC: number, includeUnit = false): string {
  const lo = Math.round(minC);
  const hi = Math.round(maxC);
  if (lo === hi) {
    return `${lo}°C`;
  }
  return includeUnit ? `${lo}°–${hi}°C` : `${lo}°–${hi}°`;
}

function formatApparentSummaryRange(minC?: number, maxC?: number): string | null {
  if (minC === undefined || maxC === undefined) {
    return null;
  }
  return `體感 ${formatTempRange(minC, maxC, true)}`;
}

function formatApparentSingle(apparentC?: number): string | null {
  if (apparentC === undefined) {
    return null;
  }
  return `體感 ${Math.round(apparentC)}°`;
}

interface OvernightSlotMeta {
  startMs: number;
  endMs: number;
  dayNumber: number;
}

function getQualifyingOvernightMeta(seg: SynthesizedForecastSegment): OvernightSlotMeta | null {
  // 行程區段不合併，確保紅眼班機或清晨行程仍維持獨立呈現
  if (seg.sourceType === 'schedule') {
    return null;
  }

  const startMs = Date.parse(seg.startTime);
  const endMs = Date.parse(seg.endTime);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    return null;
  }

  // 僅針對小於 6 小時的細時段（例如逐 3 小時 00:00–03:00、03:00–06:00），不影響 12 小時縣市預報
  if (endMs - startMs >= MAX_OVERNIGHT_SLOT_MS) {
    return null;
  }

  const startParts = getTaipeiParts(seg.startTime);
  const endParts = getTaipeiParts(seg.endTime);
  if (!startParts || !endParts) {
    return null;
  }

  const startsInOvernight = startParts.hour >= 0 && startParts.hour < OVERNIGHT_END_HOUR;
  const endsInOvernightSameDay =
    endParts.dayNumber === startParts.dayNumber &&
    (endParts.hour < OVERNIGHT_END_HOUR ||
      (endParts.hour === OVERNIGHT_END_HOUR && endParts.minute === 0));

  if (!startsInOvernight || !endsInOvernightSameDay) {
    return null;
  }

  return { startMs, endMs, dayNumber: startParts.dayNumber };
}

function mergeOvernightSegmentGroup(
  group: readonly SynthesizedForecastSegment[],
): KindleDisplaySegment {
  const first = group[0]!;
  const last = group[group.length - 1]!;

  const minC = Math.min(...group.map((seg) => seg.temperature.minC));
  const maxC = Math.max(...group.map((seg) => seg.temperature.maxC));
  const apparentValues = group
    .map((seg) => seg.temperature.apparentC)
    .filter((val): val is number => val !== undefined);
  const apparentC =
    apparentValues.length > 0
      ? Math.round((apparentValues.reduce((sum, v) => sum + v, 0) / apparentValues.length) * 10) /
        10
      : undefined;

  const maxProb = Math.max(...group.map((seg) => seg.precipitation.probability));

  let representative = first;
  for (let i = 1; i < group.length; i += 1) {
    const candidate = group[i]!;
    const candSeverity = CONDITION_SEVERITY[candidate.condition];
    const bestSeverity = CONDITION_SEVERITY[representative.condition];
    if (
      candSeverity > bestSeverity ||
      (candSeverity === bestSeverity &&
        candidate.precipitation.probability > representative.precipitation.probability)
    ) {
      representative = candidate;
    }
  }

  const sources = Array.from(new Set(group.flatMap((seg) => seg.sources)));
  let confidence = first.confidence;
  for (const seg of group) {
    if (CONFIDENCE_RANK[seg.confidence] < CONFIDENCE_RANK[confidence]) {
      confidence = seg.confidence;
    }
  }

  const tempSpreads = group
    .map((seg) => seg.temperature.spreadMinMaxC)
    .filter((spread): spread is [number, number] => spread !== undefined);
  const spreadMinMaxC: [number, number] | undefined =
    tempSpreads.length > 0
      ? [
          Math.min(...tempSpreads.map((s) => s[0])),
          Math.max(...tempSpreads.map((s) => s[1])),
        ]
      : undefined;

  const probSpreads = group
    .map((seg) => seg.precipitation.probabilitySpread)
    .filter((spread): spread is [number, number] => spread !== undefined);
  const probabilitySpread: [number, number] | undefined =
    probSpreads.length > 0
      ? [
          Math.min(...probSpreads.map((s) => s[0])),
          Math.max(...probSpreads.map((s) => s[1])),
        ]
      : undefined;

  return {
    location: first.location,
    sourceType: 'default',
    startTime: first.startTime,
    endTime: last.endTime,
    sources,
    temperature: {
      minC,
      maxC,
      ...(apparentC !== undefined ? { apparentC } : {}),
      ...(spreadMinMaxC !== undefined ? { spreadMinMaxC } : {}),
    },
    precipitation: {
      probability: maxProb,
      ...(probabilitySpread !== undefined ? { probabilitySpread } : {}),
    },
    condition: representative.condition,
    weatherText: representative.weatherText,
    confidence,
    isOvernightMerged: true,
  };
}

/**
 * Kindle 展示層深夜時段合併：
 * - 將相鄰、同地區、同日且無行程的深夜短時段（00:00–06:00，例如 00–03 與 03–06）折疊為單一「深夜」摘要卡，
 *   以騰出額外一欄顯示隔天白天重要時段（18h → 21h）。
 * - 任一深夜時段為行程區段（sourceType === 'schedule'）時維持獨立不合併。
 */
export function consolidateKindleDisplaySegments(
  segments: readonly SynthesizedForecastSegment[],
): KindleDisplaySegment[] {
  const result: KindleDisplaySegment[] = [];
  let i = 0;

  while (i < segments.length) {
    const current = segments[i]!;
    const currentMeta = getQualifyingOvernightMeta(current);

    if (!currentMeta) {
      result.push(current);
      i += 1;
      continue;
    }

    const group: SynthesizedForecastSegment[] = [current];
    let prevMeta = currentMeta;
    let j = i + 1;

    while (j < segments.length) {
      const next = segments[j]!;
      const nextMeta = getQualifyingOvernightMeta(next);
      if (
        !nextMeta ||
        next.location.id !== current.location.id ||
        nextMeta.dayNumber !== prevMeta.dayNumber ||
        nextMeta.startMs !== prevMeta.endMs
      ) {
        break;
      }
      group.push(next);
      prevMeta = nextMeta;
      j += 1;
    }

    if (group.length >= 2) {
      result.push(mergeOvernightSegmentGroup(group));
    } else {
      result.push(current);
    }
    i = j;
  }

  return result;
}

function formatProviderFooterName(providerId: string): string {
  const normalized = providerId.trim().toLowerCase();
  if (normalized === 'cwa') return 'CWA';
  if (normalized === 'open-meteo') return 'Open-Meteo';
  return providerId.toUpperCase();
}

function collectUniqueSources(segments: readonly SynthesizedForecastSegment[]): string {
  const set = new Set<string>();
  for (const seg of segments) {
    for (const src of seg.sources) {
      set.add(formatProviderFooterName(src));
    }
  }
  return set.size > 0 ? Array.from(set).join(' / ') : 'WEATHER';
}

/** 僅在顯著分歧（confidence === 'low'）時回傳精簡電子紙警示，高／中信心維持乾淨版面 */
function buildSegmentDivergenceLabel(seg: SynthesizedForecastSegment): string | null {
  if (seg.confidence !== 'low') {
    return null;
  }
  if (seg.precipitation.probabilitySpread) {
    const [lo, hi] = seg.precipitation.probabilitySpread;
    return `⚠ 分歧 ${Math.round(lo)}–${Math.round(hi)}%`;
  }
  if (seg.temperature.spreadMinMaxC) {
    const [lo, hi] = seg.temperature.spreadMinMaxC;
    return `⚠ 溫差 ${Math.round(lo)}–${Math.round(hi)}°`;
  }
  return '⚠ 來源分歧';
}

function formatFooterNextWake(iso: string, nextRefreshSeconds?: number): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return '';
  }
  const shifted = new Date(ms + TAIPEI_OFFSET_MS);
  const hh = pad2(shifted.getUTCHours());
  const mm = pad2(shifted.getUTCMinutes());
  if (nextRefreshSeconds !== undefined && nextRefreshSeconds < 120) {
    const ss = pad2(shifted.getUTCSeconds());
    return `${hh}:${mm}:${ss}`;
  }
  return `${hh}:${mm}`;
}

function buildDeviceFooterLabel(
  footer: KindleRenderFooterStatus | undefined,
  fallback: string,
): string {
  if (!footer) {
    return fallback;
  }

  const tokens: string[] = [];
  if (footer.mode === 'pull') {
    if (footer.pullState === 'stopping') {
      tokens.push('無線 Pull（待停止）');
    } else {
      tokens.push('無線 Pull');
    }
  } else if (footer.mode === 'push') {
    tokens.push('USB Push');
  } else if (footer.pullState === 'active') {
    tokens.push('無線 Pull 運作中');
  } else if (footer.pullState === 'stopping') {
    tokens.push('無線 Pull（待停止）');
  }

  if (footer.batteryLevel !== undefined) {
    const battText = footer.isCharging
      ? `電量 ${Math.round(footer.batteryLevel)}%⚡`
      : `電量 ${Math.round(footer.batteryLevel)}%`;
    tokens.push(battText);
  }

  if (footer.nextWakeAt && footer.pullState !== 'stopping') {
    const formattedWake = formatFooterNextWake(footer.nextWakeAt, footer.nextRefreshSeconds);
    if (formattedWake) {
      tokens.push(`下次 ${formattedWake}`);
    }
  }

  return tokens.length > 0 ? tokens.join(' · ') : fallback;
}

function renderLandscapeContent(
  forecast: SynthesizedForecastResponse,
  fontFamily: string,
  deviceFooter: KindleRenderFooterStatus | undefined,
  fallbackFooterLabel: string,
): string {
  const W = KINDLE_LANDSCAPE_WIDTH;
  const H = KINDLE_LANDSCAPE_HEIGHT;
  const { summary, segments } = forecast;
  const { dateLabel, timeLabel } = formatHeaderDate(forecast.generatedAt);
  const resolvedLabel = RESOLVED_BY_LABELS[forecast.resolvedBy];
  const isScheduleDriven = forecast.resolvedBy !== 'default';

  const locationText = truncateText(summary.locationLabel, 15);
  const locationTextWidth = Math.round(measureUnits(locationText) * 56);
  const badgeX = Math.min(56 + locationTextWidth + 24, 960);
  const badgeTextWidth = Math.round(measureUnits(resolvedLabel) * 24) + 34;

  const conditionLabel = CONDITION_LABELS[summary.primaryCondition];
  const heroFocusBadge = buildHeroFocusBadge(summary.focus);
  const firstSegmentText = findHeroSubtitleSegment(forecast)?.weatherText?.trim() ?? '';
  const heroSubtitle =
    firstSegmentText && firstSegmentText !== conditionLabel
      ? truncateText(`${conditionLabel} · ${firstSegmentText}`, heroFocusBadge ? 13 : 19)
      : conditionLabel;

  const headlineLines = wrapText(summary.headline, 19, 2);
  const rawAdvisories =
    summary.advisories.length > 0
      ? summary.advisories
      : ['目前預報天氣穩定，無特別降雨或溫差警示。'];

  const advisoryEntries: { lines: string[] }[] = [];
  let usedAdvisoryLines = 0;
  const maxTotalAdvisoryLines = 5;
  for (const item of rawAdvisories) {
    if (usedAdvisoryLines >= maxTotalAdvisoryLines) break;
    const remainingLines = Math.min(2, maxTotalAdvisoryLines - usedAdvisoryLines);
    const wrapped = wrapText(item, 19.5, remainingLines);
    if (wrapped.length > 0) {
      advisoryEntries.push({ lines: wrapped });
      usedAdvisoryLines += wrapped.length;
    }
  }

  const displaySegments = consolidateKindleDisplaySegments(segments);
  const visibleSegments = displaySegments.slice(0, 6);
  const hasMergedOvernight = visibleSegments.some((seg) => seg.isOvernightMerged);
  const parts: string[] = [];

  // 背景
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#FFFFFF"/>`);

  // ===== 1. 頂部標題列 =====
  parts.push(
    `<text x="56" y="114" font-family="${fontFamily}" font-size="56" font-weight="700" fill="#000000">${escapeXml(locationText)}</text>`,
  );
  parts.push(
    `<rect x="${badgeX}" y="72" width="${badgeTextWidth}" height="46" rx="23" fill="${isScheduleDriven ? '#000000' : '#FFFFFF'}" stroke="#000000" stroke-width="2.5"/>`,
  );
  parts.push(
    `<text x="${badgeX + badgeTextWidth / 2}" y="103" text-anchor="middle" font-family="${fontFamily}" font-size="24" font-weight="700" fill="${isScheduleDriven ? '#FFFFFF' : '#000000'}">${escapeXml(resolvedLabel)}</text>`,
  );

  parts.push(
    `<text x="1592" y="96" text-anchor="end" font-family="${fontFamily}" font-size="38" font-weight="700" fill="#000000">${escapeXml(dateLabel)}</text>`,
  );
  parts.push(
    `<text x="1592" y="132" text-anchor="end" font-family="${fontFamily}" font-size="24" font-weight="500" fill="#555555">${escapeXml(timeLabel)}</text>`,
  );
  parts.push('<line x1="56" y1="154" x2="1592" y2="154" stroke="#000000" stroke-width="4"/>');

  // ===== 2. Hero 主摘要區（左側溫度/降雨，右側摘要與建議） =====
  // 左側 Hero 卡
  parts.push(
    '<rect x="56" y="182" width="952" height="360" rx="20" fill="#FFFFFF" stroke="#000000" stroke-width="3"/>',
  );
  parts.push(renderWeatherIcon(summary.primaryCondition, { x: 86, y: 244, size: 220 }));

  const heroApparentText = formatApparentSummaryRange(
    summary.apparentTempMinC,
    summary.apparentTempMaxC,
  );
  parts.push(
    `<text x="338" y="${heroApparentText ? 242 : 246}" font-family="${fontFamily}" font-size="34" font-weight="700" fill="#222222">${escapeXml(heroSubtitle)}</text>`,
  );
  if (heroFocusBadge) {
    const focusPillW = Math.min(350, Math.round(measureUnits(heroFocusBadge.label) * 21) + 32);
    const focusPillX = 972 - focusPillW;
    const focusPillY = 206;
    const focusPillFill = heroFocusBadge.isTomorrow ? '#000000' : '#F2F2F2';
    const focusPillFg = heroFocusBadge.isTomorrow ? '#FFFFFF' : '#111111';
    parts.push(
      `<rect x="${focusPillX}" y="${focusPillY}" width="${focusPillW}" height="40" rx="20" fill="${focusPillFill}" stroke="#000000" stroke-width="2"/>`,
    );
    parts.push(
      `<text x="${focusPillX + focusPillW / 2}" y="${focusPillY + 27}" text-anchor="middle" font-family="${fontFamily}" font-size="21" font-weight="700" fill="${focusPillFg}">${escapeXml(heroFocusBadge.label)}</text>`,
    );
  }
  parts.push(
    `<text x="334" y="${heroApparentText ? 356 : 378}" font-family="${fontFamily}" font-size="${heroApparentText ? 112 : 118}" font-weight="700" letter-spacing="-2" fill="#000000">${escapeXml(formatTempRange(summary.tempMinC, summary.tempMaxC, true))}</text>`,
  );
  if (heroApparentText) {
    parts.push(
      `<text x="338" y="396" font-family="${fontFamily}" font-size="25" font-weight="500" fill="#555555">${escapeXml(heroApparentText)}</text>`,
    );
  }

  // 分隔細線
  parts.push(
    `<line x1="338" y1="${heroApparentText ? 418 : 414}" x2="972" y2="${heroApparentText ? 418 : 414}" stroke="#CCCCCC" stroke-width="2"/>`,
  );

  // 降雨機率指標
  parts.push(renderDropletIcon(338, 444, 42, '#000000'));
  parts.push(
    `<text x="392" y="462" font-family="${fontFamily}" font-size="22" font-weight="500" fill="#444444">最高降雨機率</text>`,
  );
  parts.push(
    `<text x="392" y="508" font-family="${fontFamily}" font-size="42" font-weight="700" fill="#000000">${Math.round(summary.maxRainProbability)}%</text>`,
  );

  // 帶傘建議膠囊
  const umbrellaFill = summary.umbrellaRecommended ? '#000000' : '#FFFFFF';
  const umbrellaTextColor = summary.umbrellaRecommended ? '#FFFFFF' : '#111111';
  const umbrellaLabel = summary.umbrellaRecommended ? '建議攜帶雨具' : '暫不需帶傘';
  parts.push(
    `<rect x="652" y="438" width="320" height="76" rx="38" fill="${umbrellaFill}" stroke="#000000" stroke-width="3"/>`,
  );
  parts.push(renderUmbrellaIcon(686, 456, 38, umbrellaTextColor));
  parts.push(
    `<text x="740" y="488" font-family="${fontFamily}" font-size="30" font-weight="700" fill="${umbrellaTextColor}">${escapeXml(umbrellaLabel)}</text>`,
  );

  // 右側摘要與提醒卡
  parts.push(
    '<rect x="1036" y="182" width="556" height="360" rx="20" fill="#F2F2F2" stroke="#000000" stroke-width="3"/>',
  );
  parts.push(
    `<text x="1068" y="230" font-family="${fontFamily}" font-size="26" font-weight="700" fill="#000000">重點摘要與提醒</text>`,
  );
  parts.push('<line x1="1068" y1="248" x2="1560" y2="248" stroke="#000000" stroke-width="2"/>');

  let rightY = 290;
  for (const line of headlineLines) {
    parts.push(
      `<text x="1068" y="${rightY}" font-family="${fontFamily}" font-size="27" font-weight="700" fill="#000000">${escapeXml(line)}</text>`,
    );
    rightY += 38;
  }

  rightY += 10;
  for (const entry of advisoryEntries) {
    parts.push(`<rect x="1070" y="${rightY - 18}" width="10" height="10" rx="2" fill="#000000"/>`);
    for (let li = 0; li < entry.lines.length; li += 1) {
      parts.push(
        `<text x="1094" y="${rightY}" font-family="${fontFamily}" font-size="24" font-weight="500" fill="#222222">${escapeXml(entry.lines[li]!)}</text>`,
      );
      rightY += 34;
    }
    rightY += 6;
  }

  // ===== 3. 分時段預報列 =====
  parts.push(
    `<text x="56" y="596" font-family="${fontFamily}" font-size="30" font-weight="700" fill="#000000">${heroFocusBadge?.isTomorrow ? '近期分時段預報' : '分時段預報'}</text>`,
  );
  const countPrefix = heroFocusBadge?.isTomorrow ? '從現在起 · ' : '';
  const segmentCountLabel = hasMergedOvernight
    ? `${countPrefix}共 ${displaySegments.length} 欄（顯示前 ${visibleSegments.length} 欄 · 深夜合併）`
    : `${countPrefix}共 ${segments.length} 個時段（顯示前 ${visibleSegments.length} 段）`;
  parts.push(
    `<text x="1592" y="596" text-anchor="end" font-family="${fontFamily}" font-size="22" font-weight="500" fill="#555555">${escapeXml(segmentCountLabel)}</text>`,
  );

  if (visibleSegments.length === 0) {
    parts.push(
      '<rect x="56" y="618" width="1536" height="512" rx="18" fill="#FAFAFA" stroke="#888888" stroke-width="2" stroke-dasharray="10 8"/>',
    );
    parts.push(
      `<text x="824" y="886" text-anchor="middle" font-family="${fontFamily}" font-size="32" font-weight="500" fill="#555555">目前查詢區間尚無分時段預報資料</text>`,
    );
  } else {
    const colCount = Math.max(visibleSegments.length, 1);
    const gap = 16;
    const totalWidth = 1536;
    const cardW = (totalWidth - gap * (colCount - 1)) / colCount;
    const cardY = 618;
    const cardH = 516;
    const hasAnySegmentApparent = visibleSegments.some(
      (seg) => seg.temperature.apparentC !== undefined,
    );

    for (let i = 0; i < visibleSegments.length; i += 1) {
      const seg = visibleSegments[i]!;
      const cx = 56 + i * (cardW + gap);
      const centerX = cx + cardW / 2;
      const isSchedule = seg.sourceType === 'schedule';
      const isOvernightMerged = seg.isOvernightMerged === true;

      // 卡片底色與頂部時間條（先填色再畫外框，確保圓角邊框銳利無重疊）
      const headerH = 88;
      const cardFill = isOvernightMerged ? '#F7F7F7' : '#FFFFFF';
      const headerFill = isSchedule ? '#000000' : isOvernightMerged ? '#E4E4E4' : '#EDEDED';
      const borderStroke = isOvernightMerged ? '#555555' : '#000000';
      const borderWidth = isSchedule ? 3.5 : isOvernightMerged ? 2 : 2.5;
      const borderDash = isOvernightMerged ? ' stroke-dasharray="8 5"' : '';
      parts.push(
        `<rect x="${cx.toFixed(1)}" y="${cardY}" width="${cardW.toFixed(1)}" height="${cardH}" rx="16" fill="${cardFill}"/>`,
      );
      parts.push(
        `<path d="M ${(cx + 16).toFixed(1)} ${cardY} H ${(cx + cardW - 16).toFixed(1)} Q ${(cx + cardW).toFixed(1)} ${cardY} ${(cx + cardW).toFixed(1)} ${cardY + 16} V ${cardY + headerH} H ${cx.toFixed(1)} V ${cardY + 16} Q ${cx.toFixed(1)} ${cardY} ${(cx + 16).toFixed(1)} ${cardY} Z" fill="${headerFill}"/>`,
      );
      parts.push(
        `<line x1="${cx.toFixed(1)}" y1="${cardY + headerH}" x2="${(cx + cardW).toFixed(1)}" y2="${cardY + headerH}" stroke="${borderStroke}" stroke-width="${isOvernightMerged ? 1.5 : 2}"/>`,
      );
      parts.push(
        `<rect x="${cx.toFixed(1)}" y="${cardY}" width="${cardW.toFixed(1)}" height="${cardH}" rx="16" fill="none" stroke="${borderStroke}" stroke-width="${borderWidth}"${borderDash}/>`,
      );

      const baseDayTag = formatSegmentDayTag(seg.startTime, forecast.generatedAt);
      const dayTag = isOvernightMerged ? `${baseDayTag} · 深夜` : baseDayTag;
      const timeRange = formatSegmentTimeRange(seg.startTime, seg.endTime);
      const headerFg = isSchedule ? '#FFFFFF' : isOvernightMerged ? '#333333' : '#000000';
      const headerSubFg = isSchedule ? '#E0E0E0' : isOvernightMerged ? '#555555' : '#444444';

      parts.push(
        `<text x="${centerX.toFixed(1)}" y="${cardY + 34}" text-anchor="middle" font-family="${fontFamily}" font-size="22" font-weight="700" fill="${headerSubFg}">${escapeXml(dayTag)}</text>`,
      );
      parts.push(
        `<text x="${centerX.toFixed(1)}" y="${cardY + 70}" text-anchor="middle" font-family="${fontFamily}" font-size="26" font-weight="700" fill="${headerFg}">${escapeXml(timeRange)}</text>`,
      );

      // 行程或地點副標
      const subtitleText = seg.matchedEventTitle
        ? truncateText(`行程：${seg.matchedEventTitle}`, Math.max(8, Math.floor((cardW - 24) / 22)))
        : truncateText(seg.location.name, Math.max(8, Math.floor((cardW - 24) / 22)));
      parts.push(
        `<text x="${centerX.toFixed(1)}" y="${cardY + 124}" text-anchor="middle" font-family="${fontFamily}" font-size="21" font-weight="${isSchedule ? 700 : 500}" fill="${isSchedule ? '#000000' : '#555555'}">${escapeXml(subtitleText)}</text>`,
      );

      // 天氣圖示
      const iconSize = 112;
      parts.push(
        renderWeatherIcon(seg.condition, {
          x: centerX - iconSize / 2,
          y: cardY + 144,
          size: iconSize,
        }),
      );

      // 天氣描述
      const condText = truncateText(
        seg.weatherText || CONDITION_LABELS[seg.condition],
        Math.max(7, Math.floor((cardW - 24) / 24)),
      );
      parts.push(
        `<text x="${centerX.toFixed(1)}" y="${cardY + 298}" text-anchor="middle" font-family="${fontFamily}" font-size="24" font-weight="700" fill="#111111">${escapeXml(condText)}</text>`,
      );

      // 溫度範圍與低調體感溫度
      const segApparentText = formatApparentSingle(seg.temperature.apparentC);
      const tempY = hasAnySegmentApparent ? cardY + 356 : cardY + 368;
      parts.push(
        `<text x="${centerX.toFixed(1)}" y="${tempY}" text-anchor="middle" font-family="${fontFamily}" font-size="44" font-weight="700" fill="#000000">${escapeXml(formatTempRange(seg.temperature.minC, seg.temperature.maxC, false))}</text>`,
      );
      if (segApparentText) {
        parts.push(
          `<text x="${centerX.toFixed(1)}" y="${cardY + 388}" text-anchor="middle" font-family="${fontFamily}" font-size="20" font-weight="500" fill="#555555">${escapeXml(segApparentText)}</text>`,
        );
      }

      // 降雨機率與進度條
      const pop = Math.max(0, Math.min(100, Math.round(seg.precipitation.probability)));
      const dropletY = hasAnySegmentApparent ? cardY + 416 : cardY + 404;
      const popTextY = hasAnySegmentApparent ? cardY + 440 : cardY + 428;
      const barY = hasAnySegmentApparent ? cardY + 470 : cardY + 458;
      parts.push(renderDropletIcon(centerX - 54, dropletY, 28, '#000000'));
      parts.push(
        `<text x="${(centerX - 18).toFixed(1)}" y="${popTextY}" font-family="${fontFamily}" font-size="30" font-weight="700" fill="#000000">${pop}%</text>`,
      );

      const barPad = 24;
      const barW = cardW - barPad * 2;
      const barFillW = Math.round((barW * pop) / 100);
      parts.push(
        `<rect x="${(cx + barPad).toFixed(1)}" y="${barY}" width="${barW.toFixed(1)}" height="18" rx="9" fill="#E2E2E2" stroke="#444444" stroke-width="1.5"/>`,
      );
      if (barFillW > 0) {
        parts.push(
          `<rect x="${(cx + barPad).toFixed(1)}" y="${barY}" width="${Math.max(barFillW, 12).toFixed(1)}" height="18" rx="9" fill="${pop >= 50 ? '#000000' : '#555555'}"/>`,
        );
      }

      const divergenceLabel = buildSegmentDivergenceLabel(seg);
      if (divergenceLabel) {
        const divY = hasAnySegmentApparent ? cardY + 508 : cardY + 500;
        parts.push(
          `<text x="${centerX.toFixed(1)}" y="${divY}" text-anchor="middle" font-family="${fontFamily}" font-size="18" font-weight="700" fill="#000000">${escapeXml(divergenceLabel)}</text>`,
        );
      }
    }
  }

  // ===== 4. 頁尾資訊列 =====
  const sourcesText = collectUniqueSources(segments);
  const rangeText = formatShortRangeFooter(forecast.dateRange.start, forecast.dateRange.end);
  const rightFooterText = buildDeviceFooterLabel(deviceFooter, fallbackFooterLabel);
  parts.push(
    `<text x="56" y="1184" font-family="${fontFamily}" font-size="21" font-weight="500" fill="#555555">資料來源：${escapeXml(sourcesText)}  ·  查詢區間：${escapeXml(rangeText)}</text>`,
  );
  parts.push(
    `<text x="1592" y="1184" text-anchor="end" font-family="${fontFamily}" font-size="21" font-weight="500" fill="#555555">${escapeXml(rightFooterText)}</text>`,
  );

  return parts.join('\n');
}

function renderPortraitContent(
  forecast: SynthesizedForecastResponse,
  fontFamily: string,
  deviceFooter: KindleRenderFooterStatus | undefined,
  fallbackFooterLabel: string,
): string {
  const W = KINDLE_PORTRAIT_WIDTH;
  const H = KINDLE_PORTRAIT_HEIGHT;
  const { summary, segments } = forecast;
  const { dateLabel, timeLabel } = formatHeaderDate(forecast.generatedAt);
  const resolvedLabel = RESOLVED_BY_LABELS[forecast.resolvedBy];
  const isScheduleDriven = forecast.resolvedBy !== 'default';

  const locationText = truncateText(summary.locationLabel, 11);
  const conditionLabel = CONDITION_LABELS[summary.primaryCondition];
  const heroFocusBadge = buildHeroFocusBadge(summary.focus);
  const firstSegmentText = findHeroSubtitleSegment(forecast)?.weatherText?.trim() ?? '';
  const heroSubtitle =
    firstSegmentText && firstSegmentText !== conditionLabel
      ? truncateText(`${conditionLabel} · ${firstSegmentText}`, heroFocusBadge ? 13 : 18)
      : conditionLabel;

  const headlineLines = wrapText(summary.headline, 36, 2);
  const advisories =
    summary.advisories.length > 0
      ? summary.advisories.slice(0, 3)
      : ['目前預報天氣穩定，無特別降雨或溫差警示。'];

  const displaySegments = consolidateKindleDisplaySegments(segments);
  const visibleSegments = displaySegments.slice(0, 6);
  const hasMergedOvernight = visibleSegments.some((seg) => seg.isOvernightMerged);
  const parts: string[] = [];

  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#FFFFFF"/>`);

  // Header
  parts.push(
    `<text x="56" y="110" font-family="${fontFamily}" font-size="52" font-weight="700" fill="#000000">${escapeXml(locationText)}</text>`,
  );
  parts.push(
    `<text x="1180" y="92" text-anchor="end" font-family="${fontFamily}" font-size="34" font-weight="700" fill="#000000">${escapeXml(dateLabel)}</text>`,
  );
  parts.push(
    `<text x="1180" y="128" text-anchor="end" font-family="${fontFamily}" font-size="22" font-weight="500" fill="#555555">${escapeXml(timeLabel)} · ${escapeXml(resolvedLabel)}</text>`,
  );
  parts.push('<line x1="56" y1="150" x2="1180" y2="150" stroke="#000000" stroke-width="4"/>');

  // Hero Card
  parts.push(
    '<rect x="56" y="176" width="1124" height="316" rx="20" fill="#FFFFFF" stroke="#000000" stroke-width="3"/>',
  );
  parts.push(renderWeatherIcon(summary.primaryCondition, { x: 88, y: 228, size: 210 }));
  const heroApparentText = formatApparentSummaryRange(
    summary.apparentTempMinC,
    summary.apparentTempMaxC,
  );
  parts.push(
    `<text x="336" y="${heroApparentText ? 230 : 236}" font-family="${fontFamily}" font-size="32" font-weight="700" fill="#222222">${escapeXml(heroSubtitle)}</text>`,
  );
  if (heroFocusBadge) {
    const focusPillW = Math.min(340, Math.round(measureUnits(heroFocusBadge.label) * 20) + 30);
    const focusPillX = 1144 - focusPillW;
    const focusPillY = 198;
    const focusPillFill = heroFocusBadge.isTomorrow ? '#000000' : '#F2F2F2';
    const focusPillFg = heroFocusBadge.isTomorrow ? '#FFFFFF' : '#111111';
    parts.push(
      `<rect x="${focusPillX}" y="${focusPillY}" width="${focusPillW}" height="38" rx="19" fill="${focusPillFill}" stroke="#000000" stroke-width="2"/>`,
    );
    parts.push(
      `<text x="${focusPillX + focusPillW / 2}" y="${focusPillY + 26}" text-anchor="middle" font-family="${fontFamily}" font-size="20" font-weight="700" fill="${focusPillFg}">${escapeXml(heroFocusBadge.label)}</text>`,
    );
  }
  parts.push(
    `<text x="332" y="${heroApparentText ? 336 : 356}" font-family="${fontFamily}" font-size="${heroApparentText ? 102 : 108}" font-weight="700" letter-spacing="-2" fill="#000000">${escapeXml(formatTempRange(summary.tempMinC, summary.tempMaxC, true))}</text>`,
  );
  if (heroApparentText) {
    parts.push(
      `<text x="336" y="376" font-family="${fontFamily}" font-size="24" font-weight="500" fill="#555555">${escapeXml(heroApparentText)}</text>`,
    );
  }
  parts.push(renderDropletIcon(336, heroApparentText ? 412 : 404, 38, '#000000'));
  parts.push(
    `<text x="384" y="${heroApparentText ? 442 : 434}" font-family="${fontFamily}" font-size="34" font-weight="700" fill="#000000">最高降雨 ${Math.round(summary.maxRainProbability)}%</text>`,
  );

  const umbrellaFill = summary.umbrellaRecommended ? '#000000' : '#FFFFFF';
  const umbrellaFg = summary.umbrellaRecommended ? '#FFFFFF' : '#000000';
  const umbrellaLabel = summary.umbrellaRecommended ? '建議帶傘' : '暫免帶傘';
  parts.push(
    `<rect x="854" y="${heroApparentText ? 398 : 390}" width="290" height="68" rx="34" fill="${umbrellaFill}" stroke="#000000" stroke-width="3"/>`,
  );
  parts.push(renderUmbrellaIcon(888, heroApparentText ? 414 : 406, 36, umbrellaFg));
  parts.push(
    `<text x="940" y="${heroApparentText ? 444 : 436}" font-family="${fontFamily}" font-size="28" font-weight="700" fill="${umbrellaFg}">${escapeXml(umbrellaLabel)}</text>`,
  );

  // Advisories Card
  parts.push(
    `<rect x="56" y="516" width="1124" height="206" rx="18" fill="${isScheduleDriven ? '#EFEFEF' : '#F4F4F4'}" stroke="#000000" stroke-width="2.5"/>`,
  );
  let ay = 562;
  for (const line of headlineLines) {
    parts.push(
      `<text x="88" y="${ay}" font-family="${fontFamily}" font-size="27" font-weight="700" fill="#000000">${escapeXml(line)}</text>`,
    );
    ay += 36;
  }
  ay += 4;
  for (const item of advisories) {
    parts.push(`<rect x="90" y="${ay - 16}" width="9" height="9" rx="2" fill="#000000"/>`);
    parts.push(
      `<text x="112" y="${ay}" font-family="${fontFamily}" font-size="23" font-weight="500" fill="#222222">${escapeXml(truncateText(item, 41))}</text>`,
    );
    ay += 34;
  }

  // Timeline rows
  parts.push(
    `<text x="56" y="772" font-family="${fontFamily}" font-size="28" font-weight="700" fill="#000000">${heroFocusBadge?.isTomorrow ? '近期分時段預報' : '分時段預報'}</text>`,
  );
  if (hasMergedOvernight) {
    parts.push(
      `<text x="1180" y="772" text-anchor="end" font-family="${fontFamily}" font-size="21" font-weight="500" fill="#555555">深夜 00:00–06:00 已合併</text>`,
    );
  }

  const rowStartY = 794;
  const rowH = 120;
  const rowGap = 14;
  for (let i = 0; i < visibleSegments.length; i += 1) {
    const seg = visibleSegments[i]!;
    const ry = rowStartY + i * (rowH + rowGap);
    const isSchedule = seg.sourceType === 'schedule';
    const isOvernightMerged = seg.isOvernightMerged === true;

    const rowFill = isOvernightMerged ? '#F7F7F7' : '#FFFFFF';
    const rowStroke = isOvernightMerged ? '#555555' : '#000000';
    const rowDash = isOvernightMerged ? ' stroke-dasharray="8 5"' : '';
    parts.push(
      `<rect x="56" y="${ry}" width="1124" height="${rowH}" rx="16" fill="${rowFill}" stroke="${rowStroke}" stroke-width="${isSchedule ? 3.5 : 2}"${rowDash}/>`,
    );

    const baseDayTag = formatSegmentDayTag(seg.startTime, forecast.generatedAt);
    const dayTag = isOvernightMerged ? `${baseDayTag} · 深夜` : baseDayTag;
    const timeRange = formatSegmentTimeRange(seg.startTime, seg.endTime);
    parts.push(
      `<text x="84" y="${ry + 48}" font-family="${fontFamily}" font-size="22" font-weight="700" fill="#555555">${escapeXml(dayTag)}</text>`,
    );
    parts.push(
      `<text x="84" y="${ry + 86}" font-family="${fontFamily}" font-size="28" font-weight="700" fill="${isOvernightMerged ? '#333333' : '#000000'}">${escapeXml(timeRange)}</text>`,
    );

    parts.push(renderWeatherIcon(seg.condition, { x: 312, y: ry + 18, size: 84 }));

    const cond = truncateText(seg.weatherText || CONDITION_LABELS[seg.condition], 12);
    const loc = seg.matchedEventTitle
      ? truncateText(`行程：${seg.matchedEventTitle}`, 14)
      : truncateText(seg.location.name, 14);
    parts.push(
      `<text x="424" y="${ry + 52}" font-family="${fontFamily}" font-size="28" font-weight="700" fill="#000000">${escapeXml(cond)}</text>`,
    );
    parts.push(
      `<text x="424" y="${ry + 88}" font-family="${fontFamily}" font-size="22" font-weight="500" fill="#555555">${escapeXml(loc)}</text>`,
    );

    const segApparentText = formatApparentSingle(seg.temperature.apparentC);
    if (segApparentText) {
      parts.push(
        `<text x="880" y="${ry + 58}" text-anchor="end" font-family="${fontFamily}" font-size="38" font-weight="700" fill="#000000">${escapeXml(formatTempRange(seg.temperature.minC, seg.temperature.maxC, false))}</text>`,
      );
      parts.push(
        `<text x="880" y="${ry + 92}" text-anchor="end" font-family="${fontFamily}" font-size="21" font-weight="500" fill="#555555">${escapeXml(segApparentText)}</text>`,
      );
    } else {
      parts.push(
        `<text x="880" y="${ry + 74}" text-anchor="end" font-family="${fontFamily}" font-size="40" font-weight="700" fill="#000000">${escapeXml(formatTempRange(seg.temperature.minC, seg.temperature.maxC, false))}</text>`,
      );
    }

    const pop = Math.max(0, Math.min(100, Math.round(seg.precipitation.probability)));
    parts.push(renderDropletIcon(920, ry + 34, 28, '#000000'));
    parts.push(
      `<text x="956" y="${ry + 60}" font-family="${fontFamily}" font-size="30" font-weight="700" fill="#000000">${pop}%</text>`,
    );
    const portraitDivergence = buildSegmentDivergenceLabel(seg);
    if (portraitDivergence) {
      parts.push(
        `<text x="1144" y="${ry + 58}" text-anchor="end" font-family="${fontFamily}" font-size="18" font-weight="700" fill="#000000">${escapeXml(portraitDivergence)}</text>`,
      );
    }
    parts.push(
      `<rect x="920" y="${ry + 78}" width="224" height="16" rx="8" fill="#E2E2E2" stroke="#444444" stroke-width="1.5"/>`,
    );
    const barFill = Math.round((224 * pop) / 100);
    if (barFill > 0) {
      parts.push(
        `<rect x="920" y="${ry + 78}" width="${Math.max(barFill, 12)}" height="16" rx="8" fill="${pop >= 50 ? '#000000' : '#555555'}"/>`,
      );
    }
  }

  // Footer
  const sourcesText = collectUniqueSources(segments);
  const rightFooterText = buildDeviceFooterLabel(deviceFooter, fallbackFooterLabel);
  parts.push(
    `<text x="56" y="1616" font-family="${fontFamily}" font-size="20" font-weight="500" fill="#555555">來源：${escapeXml(sourcesText)} · ${escapeXml(formatShortRangeFooter(forecast.dateRange.start, forecast.dateRange.end))}</text>`,
  );
  parts.push(
    `<text x="1180" y="1616" text-anchor="end" font-family="${fontFamily}" font-size="20" font-weight="500" fill="#555555">${escapeXml(rightFooterText)}</text>`,
  );

  return parts.join('\n');
}

interface ResolvedDisplaySpec {
  deviceProfileId: EinkDeviceProfileId | 'custom';
  deviceLabel: string;
  portraitWidth: number;
  portraitHeight: number;
  landscapeWidth: number;
  landscapeHeight: number;
}

function isValidCustomDimension(value: number | undefined): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= EINK_CUSTOM_DIMENSION_MIN &&
    value <= EINK_CUSTOM_DIMENSION_MAX
  );
}

function resolveDisplaySpec(options: KindleRenderOptions): ResolvedDisplaySpec {
  const hasWidth = options.width !== undefined;
  const hasHeight = options.height !== undefined;

  if (hasWidth || hasHeight) {
    if (!isValidCustomDimension(options.width) || !isValidCustomDimension(options.height)) {
      throw new RangeError(
        `Custom e-ink width and height must both be integers between ${EINK_CUSTOM_DIMENSION_MIN} and ${EINK_CUSTOM_DIMENSION_MAX}`,
      );
    }
    const portraitWidth = Math.min(options.width, options.height);
    const portraitHeight = Math.max(options.width, options.height);
    return {
      deviceProfileId: 'custom',
      deviceLabel: options.deviceLabel?.trim() || 'Custom E-Ink',
      portraitWidth,
      portraitHeight,
      landscapeWidth: portraitHeight,
      landscapeHeight: portraitWidth,
    };
  }

  const profile =
    options.deviceProfileId !== undefined
      ? findEinkDeviceProfileById(options.deviceProfileId)
      : getDefaultEinkDeviceProfile();

  if (!profile) {
    throw new RangeError(`Unknown e-ink device profile "${String(options.deviceProfileId)}"`);
  }

  return {
    deviceProfileId: profile.id,
    deviceLabel: options.deviceLabel?.trim() || profile.label,
    portraitWidth: profile.portraitWidth,
    portraitHeight: profile.portraitHeight,
    landscapeWidth: profile.portraitHeight,
    landscapeHeight: profile.portraitWidth,
  };
}

/**
 * 計算從標準排版畫布（baseW × baseH）等比置中縮放至目標畫布（targetW × targetH）之 SVG transform。
 * 若目標尺寸與標準畫布完全相同則回傳 null，確保預設 Kindle Paperwhite 5 輸出零額外包層。
 */
function buildFittedTransform(
  baseW: number,
  baseH: number,
  targetW: number,
  targetH: number,
): string | null {
  if (baseW === targetW && baseH === targetH) {
    return null;
  }
  const scale = Math.min(targetW / baseW, targetH / baseH);
  const offsetX = (targetW - baseW * scale) / 2;
  const offsetY = (targetH - baseH * scale) / 2;
  return `translate(${offsetX.toFixed(2)}, ${offsetY.toFixed(2)}) scale(${scale.toFixed(6)})`;
}

/**
 * 將綜合氣象預報資料渲染為電子紙專用向量 SVG（支援多種裝置解析度 Profile 與自訂尺寸）。
 * - 預設規格為 Kindle Paperwhite 5（1236×1648）；另支援 Kobo Clara 2E（1072×1448）等多種裝置。
 * - `landscape-right`（預設，USB 孔在右側）：內部以標準 1648×1236 橫式排版，等比置中並旋轉 90° 輸出為裝置直式原生像素。
 * - `landscape-left`（USB 孔在左側）：內部以標準 1648×1236 橫式排版，等比置中並旋轉 -90° 輸出為裝置直式原生像素。
 * - `portrait`：以標準 1236×1648 直式排版等比置中輸出為裝置直式原生像素。
 * - 若 `preview: true`，橫式將略過裝置旋轉，直接輸出正向橫式尺寸（landscapeWidth × landscapeHeight）便於瀏覽器或橫向 framebuffer 檢視。
 */
export function renderKindleWeatherSvg(
  forecast: SynthesizedForecastResponse,
  options: KindleRenderOptions = {},
): RenderedKindleSvg {
  const orientation: KindleOrientation = options.orientation ?? 'landscape-right';
  const fontFamily = options.fontFamily ?? DEFAULT_FONT_FAMILY;
  const preview = options.preview === true;
  const spec = resolveDisplaySpec(options);

  if (orientation === 'portrait') {
    const fallbackFooter = `${spec.deviceLabel} · ${spec.portraitWidth}×${spec.portraitHeight}`;
    const body = renderPortraitContent(forecast, fontFamily, options.deviceFooter, fallbackFooter);
    const fitTransform = buildFittedTransform(
      KINDLE_PORTRAIT_WIDTH,
      KINDLE_PORTRAIT_HEIGHT,
      spec.portraitWidth,
      spec.portraitHeight,
    );
    const svg = fitTransform
      ? [
          `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.portraitWidth}" height="${spec.portraitHeight}" viewBox="0 0 ${spec.portraitWidth} ${spec.portraitHeight}">`,
          `<rect x="0" y="0" width="${spec.portraitWidth}" height="${spec.portraitHeight}" fill="#FFFFFF"/>`,
          `<g transform="${fitTransform}">`,
          body,
          '</g>',
          '</svg>',
        ].join('\n')
      : [
          `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.portraitWidth}" height="${spec.portraitHeight}" viewBox="0 0 ${spec.portraitWidth} ${spec.portraitHeight}">`,
          body,
          '</svg>',
        ].join('\n');
    return {
      svg,
      width: spec.portraitWidth,
      height: spec.portraitHeight,
      orientation,
      rotatedForDevice: false,
      deviceProfileId: spec.deviceProfileId,
      deviceLabel: spec.deviceLabel,
    };
  }

  const fallbackFooter = `${spec.deviceLabel} · ${spec.landscapeWidth}×${spec.landscapeHeight}`;
  const landscapeBody = renderLandscapeContent(
    forecast,
    fontFamily,
    options.deviceFooter,
    fallbackFooter,
  );
  const fitTransform = buildFittedTransform(
    KINDLE_LANDSCAPE_WIDTH,
    KINDLE_LANDSCAPE_HEIGHT,
    spec.landscapeWidth,
    spec.landscapeHeight,
  );

  if (preview) {
    const svg = fitTransform
      ? [
          `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.landscapeWidth}" height="${spec.landscapeHeight}" viewBox="0 0 ${spec.landscapeWidth} ${spec.landscapeHeight}">`,
          `<rect x="0" y="0" width="${spec.landscapeWidth}" height="${spec.landscapeHeight}" fill="#FFFFFF"/>`,
          `<g transform="${fitTransform}">`,
          landscapeBody,
          '</g>',
          '</svg>',
        ].join('\n')
      : [
          `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.landscapeWidth}" height="${spec.landscapeHeight}" viewBox="0 0 ${spec.landscapeWidth} ${spec.landscapeHeight}">`,
          landscapeBody,
          '</svg>',
        ].join('\n');
    return {
      svg,
      width: spec.landscapeWidth,
      height: spec.landscapeHeight,
      orientation,
      rotatedForDevice: false,
      deviceProfileId: spec.deviceProfileId,
      deviceLabel: spec.deviceLabel,
    };
  }

  // 旋轉至裝置原生直式 framebuffer 尺寸 (portraitWidth × portraitHeight)
  const rotateTransform =
    orientation === 'landscape-right'
      ? `translate(${spec.portraitWidth}, 0) rotate(90)`
      : `translate(0, ${spec.portraitHeight}) rotate(-90)`;

  const svg = fitTransform
    ? [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.portraitWidth}" height="${spec.portraitHeight}" viewBox="0 0 ${spec.portraitWidth} ${spec.portraitHeight}">`,
        `<rect x="0" y="0" width="${spec.portraitWidth}" height="${spec.portraitHeight}" fill="#FFFFFF"/>`,
        `<g transform="${rotateTransform}">`,
        `<g transform="${fitTransform}">`,
        landscapeBody,
        '</g>',
        '</g>',
        '</svg>',
      ].join('\n')
    : [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.portraitWidth}" height="${spec.portraitHeight}" viewBox="0 0 ${spec.portraitWidth} ${spec.portraitHeight}">`,
        `<g transform="${rotateTransform}">`,
        landscapeBody,
        '</g>',
        '</svg>',
      ].join('\n');

  return {
    svg,
    width: spec.portraitWidth,
    height: spec.portraitHeight,
    orientation,
    rotatedForDevice: true,
    deviceProfileId: spec.deviceProfileId,
    deviceLabel: spec.deviceLabel,
  };
}
