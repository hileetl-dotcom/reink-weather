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

function makeDevice(driver: 'kobo' | 'kindle' | 'generic-pull'): EinkDeviceResponse {
  const profileId =
    driver === 'kobo' ? 'kobo-clara-2e' : driver === 'kindle' ? 'kindle-pw5' : 'eink-6in-300';
  return {
    id: `${driver}-1`,
    name:
      driver === 'kobo'
        ? 'Kobo Clara 2E'
        : driver === 'kindle'
          ? 'Kindle PW5'
          : 'Generic E-Ink',
    driver,
    deviceProfileId: profileId,
    sshHost: driver === 'generic-pull' ? undefined : driver,
    sshWifiHost: driver === 'generic-pull' ? undefined : driver,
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

describe('EinkStandalonePanel (MUI Standalone Deploy + Safe-Persistent Default + Kobo & Kindle)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('does not render for devices without canStandaloneDeploy (generic-pull)', () => {
    const { container } = render(
      <EinkStandalonePanel
        device={makeDevice('generic-pull')}
        selectedHost=""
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

  it('renders Kindle safe-persistent mode, hides udev/boot-guard controls, and deploys with installAutostart: false', async () => {
    const notify = vi.fn();
    let capturedDeployBody: Record<string, unknown> | undefined;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/standalone/deploy')) {
        capturedDeployBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonResponse({
          ok: true,
          deviceId: 'kindle-1',
          driver: 'kindle',
          host: 'kindle-usb',
          mode: 'production',
          locationName: '臺北市大安區',
          cwaEnabled: false,
          autostartInstalled: false,
          started: true,
          steps: [
            { id: 'preflight', label: '雙端環境檢測', status: 'ok', detail: '全部必要項通過' },
            {
              id: 'autostart',
              label: '安全常駐保護（零改動系統）',
              status: 'skipped',
              detail: 'Kindle 不安裝開機自啟',
            },
          ],
          message: '已佈署 Kindle 安全常駐模式',
          deployedAt: '2026-12-15T09:00:00+08:00',
        });
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: url } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <EinkStandalonePanel
        device={makeDevice('kindle')}
        selectedHost="kindle-usb"
        orientation="landscape-right"
        hours={24}
        frontlight={0}
        controlEnabled={true}
        actionBusy={false}
        onBusyChange={() => {}}
        onRefreshDevices={async () => {}}
        onNotify={notify}
      />,
    );

    // Kindle shows safe-persistent banner and hides Kobo-only udev/boot-guard options
    expect(
      screen.getByText(/安全常駐模式（零改動系統）：長按電源鍵重開機即 100% 回到原廠 Kindle 介面/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/啟用冷開機自動接管/)).not.toBeInTheDocument();
    expect(screen.queryByText(/30 秒防誤觸緩衝頁/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /一鍵佈署安全常駐模式/ }));
    await waitFor(() => {
      expect(screen.getByText(/安全常駐模式佈署完成/)).toBeInTheDocument();
    });
    expect(capturedDeployBody?.mode).toBe('production');
    expect(capturedDeployBody?.installAutostart).toBe(false);
    expect(capturedDeployBody?.showBootGuardOnStart).toBe(false);
  });

  it('defaults Kobo to safe-persistent mode, allows optional trial mode, and guards untested udev autostart', async () => {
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
          mode: 'production',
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
          ...(payload.mode === 'trial'
            ? {
                trialGuard: {
                  maxCycles: 2,
                  maxDurationSeconds: 600,
                  intervalSeconds: 30,
                  autostartDisabledForSafety: true,
                  autoRestoreGuaranteed: true,
                },
              }
            : {}),
          steps: [
            { id: 'preflight', label: '雙端環境檢測', status: 'ok', detail: '全部必要項通過' },
            { id: 'autostart', label: '非侵入式 udev 開機自啟', status: 'skipped', detail: '安全模式不安裝' },
          ],
          message: '已啟動試驗或安全常駐模式',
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

    // Defaults to Safe-Persistent Mode (no blocking warning when autostart is off)
    expect(screen.getByText(/不安裝開機自啟，重開機即 100% 回到原廠 Kobo 介面/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /一鍵佈署安全常駐模式/ })).toBeInTheDocument();

    // Run preflight check
    fireEvent.click(screen.getByRole('button', { name: /執行環境檢測/ }));
    await waitFor(() => {
      expect(screen.getByText(/雙端環境檢測報告/)).toBeInTheDocument();
    });
    expect(screen.getByText(/ARMv7 靜態執行檔/)).toBeInTheDocument();
    expect(screen.getByText(/Image=Yes/)).toBeInTheDocument();

    // Enabling advanced udev autostart without passed trial requires explicit confirmation
    fireEvent.click(screen.getByLabelText(/進階：啟用冷開機自動接管/));
    expect(screen.getByText(/已勾選冷開機自動接管（udev），但尚未偵測到安全試驗通過紀錄/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /一鍵佈署正式 Standalone（含冷開機自啟）/ }));
    expect(screen.getByText(/已勾選冷開機自動接管（udev），請先勾選/)).toBeInTheDocument();

    // Switching to optional Trial mode and launching
    fireEvent.click(screen.getByRole('button', { name: /安全試驗模式/ }));
    fireEvent.click(screen.getByRole('button', { name: /一鍵啟動安全試驗/ }));
    await waitFor(() => {
      expect(screen.getByText(/安全試驗模式佈署完成/)).toBeInTheDocument();
    });
  });
});
