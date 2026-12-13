import { hostname, networkInterfaces } from 'node:os';
import { formatTaipeiIsoTimestamp } from '@weather/core';
import type { KindleSettings } from '@weather/shared';

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const MIN_REFRESH_SECONDS = 15;
const MAX_REFRESH_SECONDS = 86_400;

export interface PullScheduleSettings {
  pullIntervalSeconds: number;
  pullNightSleepEnabled: boolean;
  pullNightStartHour: number;
  pullNightEndHour: number;
}

export interface NextPullRefreshResult {
  seconds: number;
  expectedNextWakeAt: string;
  inNightSleep: boolean;
}

function getTaipeiClockParts(date: Date): {
  hour: number;
  minute: number;
  second: number;
} {
  const shifted = new Date(date.getTime() + TAIPEI_OFFSET_MS);
  return {
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

function isHourInsideWindow(hour: number, startHour: number, endHour: number): boolean {
  if (startHour === endHour) {
    return false;
  }
  if (startHour > endHour) {
    // 跨午夜，例如 23:00 -> 07:00
    return hour >= startHour || hour < endHour;
  }
  // 同日區間，例如 01:00 -> 06:00
  return hour >= startHour && hour < endHour;
}

function computeSecondsUntilTaipeiHour(date: Date, targetHour: number): number {
  const { hour, minute, second } = getTaipeiClockParts(date);
  const currentSecOfDay = hour * 3600 + minute * 60 + second;
  const targetSecOfDay = targetHour * 3600;
  let diff = targetSecOfDay - currentSecOfDay;
  if (diff <= 0) {
    diff += 24 * 3600;
  }
  return diff;
}

/**
 * 依據台北時區（UTC+8）目前時間、一般刷新間隔與夜間休眠時段，計算 Kindle 下一次 RTC 休眠秒數。
 */
export function computeNextPullRefreshSeconds(
  now: Date,
  settings: PullScheduleSettings,
): NextPullRefreshResult {
  const baseSeconds = Math.max(
    MIN_REFRESH_SECONDS,
    Math.min(MAX_REFRESH_SECONDS, Math.round(settings.pullIntervalSeconds)),
  );

  const { hour } = getTaipeiClockParts(now);
  const inNightSleep =
    settings.pullNightSleepEnabled &&
    isHourInsideWindow(hour, settings.pullNightStartHour, settings.pullNightEndHour);

  let seconds = baseSeconds;
  if (inNightSleep) {
    const untilWakeSeconds = computeSecondsUntilTaipeiHour(now, settings.pullNightEndHour);
    seconds = Math.max(baseSeconds, Math.min(MAX_REFRESH_SECONDS, untilWakeSeconds));
  }

  const expectedNextWakeAt = formatTaipeiIsoTimestamp(new Date(now.getTime() + seconds * 1000));
  return {
    seconds,
    expectedNextWakeAt,
    inNightSleep,
  };
}

/**
 * 判斷無線 Pull 模式是否逾時未收到心跳回報。
 * - 若 pullState === 'idle' 或尚未有預期下次喚醒時間，視為未逾時。
 * - 預留寬限期（至少 90 秒、至多 5 分鐘，依間隔縮放）供 Wi-Fi 重連與渲染完成。
 */
export function isPullHeartbeatOverdue(
  settings: Pick<KindleSettings, 'pullState' | 'pullIntervalSeconds' | 'pullHeartbeat'>,
  now: Date,
): boolean {
  if (settings.pullState === 'idle') {
    return false;
  }
  const expectedNextWakeAt = settings.pullHeartbeat.expectedNextWakeAt;
  if (!expectedNextWakeAt) {
    return false;
  }
  const expectedMs = Date.parse(expectedNextWakeAt);
  if (Number.isNaN(expectedMs)) {
    return false;
  }
  const graceMs = Math.max(90_000, Math.min(300_000, settings.pullIntervalSeconds * 1000));
  return now.getTime() > expectedMs + graceMs;
}

/**
 * 自動偵測本機可用之區網 IPv4 與 mDNS 位址，供 MUI 後台快速填入 Kindle 無線 Pull 的 Server URL。
 */
export function discoverSuggestedServerUrls(port = Number(process.env.PORT ?? 3000)): string[] {
  const normalizedPort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : 3000;
  const urls: string[] = [];

  try {
    const ifaces = networkInterfaces();
    const preferredOrder = ['en0', 'en1', 'eth0', 'wlan0'];
    const ifaceNames = Object.keys(ifaces).sort((a, b) => {
      const ia = preferredOrder.indexOf(a);
      const ib = preferredOrder.indexOf(b);
      if (ia !== -1 || ib !== -1) {
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      }
      return a.localeCompare(b);
    });

    for (const name of ifaceNames) {
      const entries = ifaces[name];
      if (!entries) {
        continue;
      }
      for (const entry of entries) {
        if (entry.family !== 'IPv4' || entry.internal) {
          continue;
        }
        // 排除 Kindle USB 網路介面（192.168.15.x）與 link-local（169.254.x.x）
        if (entry.address.startsWith('192.168.15.') || entry.address.startsWith('169.254.')) {
          continue;
        }
        urls.push(`http://${entry.address}:${normalizedPort}`);
      }
    }

    const host = hostname()?.trim();
    if (host && /^[a-zA-Z0-9._-]+$/.test(host) && host !== 'localhost') {
      const mdnsHost = host.endsWith('.local') ? host : `${host}.local`;
      urls.push(`http://${mdnsHost}:${normalizedPort}`);
    }
  } catch {
    // 在受限沙盒或特殊網路環境下忽略介面枚舉錯誤
  }

  return [...new Set(urls)];
}
