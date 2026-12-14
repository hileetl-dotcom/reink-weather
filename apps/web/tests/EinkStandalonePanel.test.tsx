// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  getEinkDriverCapabilities,
  resolveEinkDeviceDimensions,
  type EinkDeviceResponse,
} from '@weather/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EinkStandalonePanel } from '../src/components/EinkStandalonePanel.js';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeDevice(driver: 'kobo' | 'kindle'): EinkDeviceResponse {
  const profileId = driver === 'kobo' ? 'kobo-clara-2e' : 'kindle-pw5';
  return {
    id: `${driver}-1`,
    name: driver === 'kobo' ? 'Kobo Clara 2E' : 'Kindle PW5',
    driver,
    deviceProfileId: profileId,
    sshHost: driver,
    sshWifiHost: driver,
    orientation: 'landscape-right',
    hours: 24,
    frontlight: 0,
    warmth: driver === 'kobo' ? 9 : undefined,
    operationMode: 'push',
    autoPushEnabled: false,
    autoPushIntervalMinutes: 15,
    preventSleepOnPush: false,
    pullState: 'idle',
    pullServerUrls: [],
    pullIntervalSeconds: 1800,
    pullNightSleepEnabled: true,
    pullNightStartHour: 23,
    pullNightEndHour: 7,
    pullShowFooterStatus: true,
    pullMaxFailures: 5,
    pullStopOnUsbReplug: true,
    pullHeartbeat: { consecutiveSuccesses: 0, consecutiveFailures: 0 },
    createdAt: '2026-12-14T10:00:00+08:00',
    updatedAt: '2026-12-14T10:00:00+08:00',
    capabilities: getEinkDriverCapabilities(driver),
    effectiveDimensions: resolveEinkDeviceDimensions({ deviceProfileId: profileId }),
    pullOverdue: false,
    pullUrlPath: `/api/render/eink.png?deviceId=${driver}-1`,
  };
}

describe('EinkStandalonePanel (MUI Standalone Deploy + Preflight + Trial Mode)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('does not render for devices without canStandaloneDeploy (Kindle)', () => {
    const { container } = render(
      <EinkStandalonePanel
        device={makeDevice('kindle')}
        selectedHost="kindle"
        orientation="landscape-right"
        hours={24}
        frontlight={0}
        controlEnabled={true}
        actionBusy={false}
        onBusyChange={() => {}}
        onRefreshDevices={async () => {}}
        onNotify={() => {}}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('runs dual-side preflight, defaults to anti-brick trial mode, and guards untested production deploy', async () => {
    const notify = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/standalone/preflight')) {
        return jsonResponse({
          ok: true,
          ready: true,
          deviceId: 'kobo-1',
          driver: 'kobo',
          host: 'kobo',
          mode: 'trial',
          checks: [
            {
              id: 'host-binary',
              scope: 'host',
              label: 'ARMv7 靜態執行檔 (reink-standalone)',
              status: 'pass',
              detail: '已就緒（3.10 MB，32-bit ARM ELF）',
            },
            {
              id: 'device-fbink',
              scope: 'device',
              label: '完整版 FBInk（含 PNG 繪圖支援）',
              status: 'pass',
              detail: 'FBInk 就緒且支援圖檔刷新（Image=Yes）',
            },
          ],
          summary: { passCount: 2, warnCount: 0, failCount: 0 },
          hostInfo: {
            binaryPath: '/tmp/reink-standalone',
            binarySizeBytes: 3200000,
            cwaKeyConfiguredOnServer: false,
            resolvedLocationName: '臺北市大安區',
          },
          deviceInfo: {
            arch: 'armv7l',
            fbinkImageSupport: true,
          },
          checkedAt: '2026-12-14T22:10:00+08:00',
        });
      }
      if (url.endsWith('/standalone/deploy')) {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { mode?: string };
        return jsonResponse({
          ok: true,
          deviceId: 'kobo-1',
          driver: 'kobo',
          host: 'kobo',
          mode: payload.mode ?? 'trial',
          locationName: '臺北市大安區',
          cwaEnabled: false,
          autostartInstalled: false,
          started: true,
          trialGuard: {
            maxCycles: 2,
            maxDurationSeconds: 600,
            intervalSeconds: 30,
            autostartDisabledForSafety: true,
            autoRestoreGuaranteed: true,
          },
          steps: [
            { id: 'preflight', label: '雙端環境檢測', status: 'ok', detail: '全部必要項通過' },
            { id: 'autostart', label: '非侵入式 udev 開機自啟', status: 'skipped', detail: '安全試驗模式強制不安裝' },
          ],
          message: '已啟動安全試驗模式',
          deployedAt: '2026-12-14T22:11:00+08:00',
        });
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: url } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <EinkStandalonePanel
        device={makeDevice('kobo')}
        selectedHost="kobo"
        orientation="landscape-right"
        hours={24}
        frontlight={0}
        warmth={9}
        controlEnabled={true}
        actionBusy={false}
        onBusyChange={() => {}}
        onRefreshDevices={async () => {}}
        onNotify={notify}
      />,
    );

    // Defaults to anti-brick Trial Mode
    expect(screen.getByText(/防變磚安全試驗模式/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /一鍵啟動安全試驗/ })).toBeInTheDocument();

    // Run preflight check
    fireEvent.click(screen.getByRole('button', { name: /執行環境檢測/ }));
    await waitFor(() => {
      expect(screen.getByText(/雙端環境檢測報告/)).toBeInTheDocument();
    });
    expect(screen.getByText(/ARMv7 靜態執行檔/)).toBeInTheDocument();
    expect(screen.getByText(/Image=Yes/)).toBeInTheDocument();

    // Launch trial deploy
    fireEvent.click(screen.getByRole('button', { name: /一鍵啟動安全試驗/ }));
    await waitFor(() => {
      expect(screen.getByText(/安全試驗模式佈署完成/)).toBeInTheDocument();
    });

    // Switching to production without passed trial requires explicit confirmation
    fireEvent.click(screen.getByRole('button', { name: /正式常駐模式/ }));
    expect(screen.getByText(/尚未在此裝置偵測到「安全試驗通過」紀錄/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /一鍵佈署正式 Standalone 模式/ }));
    expect(screen.getByText(/請先勾選「我了解此裝置尚未完成安全試驗/)).toBeInTheDocument();
  });
});
