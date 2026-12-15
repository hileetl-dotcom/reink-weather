import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createWeatherDatabase } from '../../../apps/api/src/db/index.js';
import { loadEnvFilesIfPresent } from '../../../apps/api/src/server.js';
import { resolveEffectiveCwaApiKey } from '../../../apps/api/src/services/provider-secrets.js';
import {
  StandaloneDeployService,
  getStandaloneRemotePaths,
  type EinkSshExecResult,
  type StandaloneOperationContext,
} from '../../../apps/api/src/services/eink/index.js';
import {
  findTaiwanLocationById,
  getDefaultProfileForDriver,
  type EinkDevice,
  type EinkOrientation,
  type StandaloneDeployMode,
  type StandalonePreflightResponse,
} from '../../../packages/shared/src/index.js';
import {
  getBooleanFlag,
  getNumberFlag,
  getStringFlag,
  type FlagValue,
} from './args.js';
import { resolveCliRuntimePaths } from './paths.js';

function printStandaloneUsage(): void {
  console.log(`Kobo / Kindle Standalone 無伺服器獨立運作模式 一鍵佈署與環境檢測工具（ADR-012 / ADR-013）

用法:
  reink-weather standalone <command> [options]

指令:
  preflight      執行雙端環境檢測（Host 執行檔/字型/設定 + 裝置 SSH/ARMv7/FBInk/空間/RTC 等）
  deploy         一鍵佈署 Standalone（預設「安全常駐模式」：不安裝開機自啟，重開機即 100% 回原廠介面）
  sync-schedule  將本機 SQLite 最新預設地區與未來 N 天行程原子推送至裝置 schedule.json 並發 SIGHUP 熱重載
  status         查詢裝置端 Standalone 安裝、運行、自啟、行程同步、最近試驗報告與日誌
  restore        安全還原原廠閱讀介面（停用自啟、抹除 CWA_API_KEY、刪除 schedule.json 並恢復原生介面）

常用選項:
  --driver <kobo|kindle>     目標裝置平台（省略時依 --device-id / --profile / --host 自動推斷，預設 kobo）
  --host <ssh-host>          SSH 主機名稱（Kobo 預設 kobo；Kindle 預設 kindle-usb）
  --device-id <id>           從本機 SQLite eink_devices 載入對應裝置設定（選填）
  --data-dir <dir>           資料與設定目錄（預設: ~/.reink-weather）
  --db <path>                SQLite 資料庫路徑（預設: <data-dir>/weather.sqlite）
  --env-file <path>          額外優先載入之 .env 設定檔路徑
  --days <1-30>              sync-schedule / deploy 行程同步涵蓋天數（預設: 14）
  --max-events <1-60>        sync-schedule 單次同步最大行程筆數（預設: 60）
  --no-reload                sync-schedule 寫檔後不發送 SIGHUP 熱重載
  --no-sync-schedule         deploy 時略過同步初始 schedule.json
  --mode <production|trial>  佈署模式：production（預設，安全常駐）| trial（2 輪自動還原驗測）
  --location <id>            台灣縣市／鄉鎮代碼（例: tw-taipei-daan）
  --lat <n> --lon <n>        自訂經緯度（海外／非台灣地區，搭配 --name <名稱>）
  --name <label>             自訂地區顯示名稱
  --profile <id>             裝置規格（Kobo 預設 kobo-clara-2e；Kindle 預設 kindle-pw5）
  --orientation <mode>       landscape-right（預設）| landscape-left | portrait
  --hours <n>                預報小時數（預設: 24）
  --interval <secs>          常駐模式更新間隔秒數（預設: 1800）
  --no-night-sleep           停用夜間長休眠（預設啟用 23:00–07:00）
  --frontlight <0-100>       前光亮度（Kobo 0–100、Kindle 0–24；預設: 0）
  --warmth <0-10>            色溫（選填，僅 Kobo 支援，0 暖黃～10 冷白）
  --include-cwa-key          將 .env 的 CWA_API_KEY 寫入裝置（預設採零金鑰純 Open-Meteo）
  --cwa-key <key>            顯式指定 CWA_API_KEY（自動啟用寫入）
  --autostart                （僅 Kobo 進階選項）安裝非侵入式 udev 冷開機自動接管
  --no-autostart             明確停用開機自啟（安全常駐預設行為）
  --no-start                 僅上傳檔案與驗證，不立即接管螢幕啟動
  --cold-boot                （僅 Kobo）立即啟動時先顯示 30 秒長按緩衝頁
  --trial-cycles <n>         安全試驗模式輪數上限（預設: 2 輪）
  --trial-minutes <n>        安全試驗模式最長牆上時間分鐘數（預設: 10 分鐘）
  --trial-interval <secs>    安全試驗模式輪間休眠秒數（預設: 30 秒）
  --binary <path>            指定自訂 ARMv7 執行檔路徑（預設使用套件內建之預編譯執行檔）
  --fbink <path>             裝置端 FBInk 路徑
  --touch-device <path>      （僅 Kobo）觸控節點路徑（預設: /dev/input/event1）
  --skip-preflight           進階除錯用：略過環境檢測強制佈署
  --wipe-config              restore 時連同 config.json 整個刪除
  --json                     以結構化 JSON 輸出結果
`);
}

function runSsh(
  host: string,
  remoteCommand: string,
  stdinBuffer?: Buffer,
  timeoutMs = 20_000,
): Promise<EinkSshExecResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      'ssh',
      ['-o', 'ConnectTimeout=8', '-o', 'BatchMode=yes', host, remoteCommand],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      rejectPromise(new Error(`SSH command timed out after ${timeoutMs}ms on "${host}"`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(error);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (code === 0) {
        resolvePromise({ stdout, stderr });
      } else {
        const cleanedErr = stderr
          .split('\n')
          .filter(
            (line) =>
              !line.startsWith('** WARNING:') &&
              !line.startsWith('** This session') &&
              !line.startsWith('** The server'),
          )
          .join('\n')
          .trim();
        rejectPromise(
          new Error(
            `SSH command failed on "${host}" (exit ${code})${cleanedErr ? `: ${cleanedErr}` : ''}`,
          ),
        );
      }
    });

    if (stdinBuffer !== undefined) {
      child.stdin.write(stdinBuffer);
    }
    child.stdin.end();
  });
}

function resolveDriver(flags: Record<string, FlagValue>): 'kobo' | 'kindle' {
  const explicitDriver = getStringFlag(flags, 'driver');
  if (explicitDriver) {
    const normalized = explicitDriver.toLowerCase();
    if (normalized === 'kobo' || normalized === 'kindle') {
      return normalized;
    }
    throw new Error(`--driver 僅支援 kobo 或 kindle，收到：${explicitDriver}`);
  }
  const profile = getStringFlag(flags, 'profile')?.toLowerCase();
  if (profile?.startsWith('kindle')) return 'kindle';
  if (profile?.startsWith('kobo')) return 'kobo';

  const host = getStringFlag(flags, 'host')?.toLowerCase();
  if (host === 'kindle' || host?.startsWith('kindle-') || host?.startsWith('kindle_')) {
    return 'kindle';
  }
  if (host === 'kobo' || host?.startsWith('kobo-') || host?.startsWith('kobo_')) {
    return 'kobo';
  }
  return 'kobo';
}

function parseCustomLocation(
  flags: Record<string, FlagValue>,
): { name: string; lat: number; lon: number } | undefined {
  const lat = getNumberFlag(flags, 'lat');
  const lon = getNumberFlag(flags, 'lon');
  if (lat === undefined && lon === undefined) {
    return undefined;
  }
  if (lat === undefined || lon === undefined) {
    throw new Error('--lat 與 --lon 必須同時指定');
  }
  const name = getStringFlag(flags, 'name') ?? `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
  return { name, lat, lon };
}

function parseOrientation(raw: string): EinkOrientation {
  if (raw === 'landscape-right' || raw === 'landscape-left' || raw === 'portrait') {
    return raw;
  }
  throw new Error(`--orientation 僅支援 landscape-right、landscape-left 或 portrait，收到：${raw}`);
}

export function printPreflightReport(report: StandalonePreflightResponse): void {
  const platformLabel = report.driver === 'kindle' ? 'Kindle' : 'Kobo';
  console.log(
    `\n=== Standalone 雙端環境檢測（${platformLabel} · ${report.host}｜模式：${report.mode}）===`,
  );
  const badge: Record<'pass' | 'warn' | 'fail', string> = {
    pass: 'PASS',
    warn: 'WARN',
    fail: 'FAIL',
  };
  for (const scope of ['host', 'device'] as const) {
    const items = report.checks.filter((c) => c.scope === scope);
    if (items.length === 0) continue;
    console.log(`\n[${scope === 'host' ? '本機端 Host' : `裝置端 ${platformLabel}`}]`);
    for (const item of items) {
      console.log(`  [${badge[item.status]}] ${item.label}: ${item.detail}`);
      if (item.remediation) {
        console.log(`         ↳ 建議：${item.remediation}`);
      }
    }
  }
  console.log(
    `\n結果：${report.ready ? '✅ 全部必要條件通過，可安全佈署' : '❌ 尚有必要條件未通過'}（通過 ${report.summary.passCount}／警告 ${report.summary.warnCount}／失敗 ${report.summary.failCount}）`,
  );
}

export async function runStandaloneCommand(
  subcommand: string | undefined,
  flags: Record<string, FlagValue>,
): Promise<void> {
  const command = subcommand ?? 'help';
  if (command === 'help' || getBooleanFlag(flags, 'help')) {
    printStandaloneUsage();
    return;
  }

  const runtime = resolveCliRuntimePaths({
    explicitDataDir: getStringFlag(flags, 'data-dir'),
    explicitDbPath: getStringFlag(flags, 'db'),
    explicitEnvFile: getStringFlag(flags, 'env-file'),
  });
  loadEnvFilesIfPresent(runtime.envFiles, { loadAll: true });

  const jsonOutput = getBooleanFlag(flags, 'json');

  let db: ReturnType<typeof createWeatherDatabase> | undefined;
  const requestedDeviceId = getStringFlag(flags, 'device-id');
  if (command === 'sync-schedule' || command === 'deploy' || requestedDeviceId) {
    if (existsSync(runtime.databasePath) || command === 'sync-schedule') {
      db = createWeatherDatabase({ path: runtime.databasePath });
    }
  }

  try {
    const savedDevice = requestedDeviceId && db ? db.einkDevices.getById(requestedDeviceId) : undefined;
    if (requestedDeviceId && !savedDevice) {
      throw new Error(`在 SQLite (${runtime.databasePath}) 中找不到裝置 ID「${requestedDeviceId}」`);
    }

    const driver: 'kobo' | 'kindle' = getStringFlag(flags, 'driver')
      ? resolveDriver(flags)
      : savedDevice && (savedDevice.driver === 'kobo' || savedDevice.driver === 'kindle')
        ? savedDevice.driver
        : resolveDriver(flags);

    const platformPaths = getStandaloneRemotePaths(driver);
    const defaultHost =
      savedDevice?.sshHost ??
      (driver === 'kindle'
        ? (process.env.KINDLE_SSH_HOST ?? 'kindle-usb')
        : (process.env.KOBO_SSH_HOST ?? 'kobo'));
    const host = (getStringFlag(flags, 'host') ?? defaultHost).trim();
    const profileId = (
      getStringFlag(flags, 'profile') ??
      savedDevice?.deviceProfileId ??
      getDefaultProfileForDriver(driver)
    ).trim();
    const orientation = parseOrientation(
      getStringFlag(flags, 'orientation') ?? savedDevice?.orientation ?? 'landscape-right',
    );
    const fbinkBin = (
      getStringFlag(flags, 'fbink') ??
      savedDevice?.fbinkBin ??
      platformPaths.defaultFbinkBin
    ).trim();

    const rawMode = (getStringFlag(flags, 'mode') ?? 'production').trim();
    if (rawMode !== 'trial' && rawMode !== 'production') {
      throw new Error(`--mode 僅支援 production 或 trial，收到：${rawMode}`);
    }
    const mode: StandaloneDeployMode = rawMode;

    if (getBooleanFlag(flags, 'autostart') && !platformPaths.supportsAutostart) {
      throw new Error(
        'Kindle 採「安全常駐模式」（零改動唯讀 rootfs、重開機即 100% 回原廠介面），不支援 --autostart。請移除 --autostart 後重試。',
      );
    }
    const installAutostart =
      platformPaths.supportsAutostart &&
      mode === 'production' &&
      getBooleanFlag(flags, 'autostart') &&
      !getBooleanFlag(flags, 'no-autostart');

    const explicitBinary = getStringFlag(flags, 'binary');
    const assetOverrides = {
      ...runtime.assets.standaloneAssets,
      ...(explicitBinary ? { binaryPath: resolve(process.cwd(), explicitBinary) } : {}),
    };

    const service = new StandaloneDeployService({
      assetPaths: assetOverrides,
      serverCwaApiKey: () => resolveEffectiveCwaApiKey(db),
    });

    const nowIso = new Date().toISOString();
    const warmth = driver === 'kobo' ? getNumberFlag(flags, 'warmth') : undefined;
    const device: EinkDevice = savedDevice ?? {
      id: `cli-${driver}-${host}`,
      name: `${platformPaths.displayName} (${host})`,
      driver,
      deviceProfileId: profileId as EinkDevice['deviceProfileId'],
      sshHost: host,
      fbinkBin,
      orientation,
      hours: getNumberFlag(flags, 'hours') ?? 24,
      frontlight: getNumberFlag(flags, 'frontlight') ?? 0,
      ...(warmth !== undefined ? { warmth } : {}),
      operationMode: 'standalone',
      autoPushEnabled: false,
      autoPushIntervalMinutes: 15,
      preventSleepOnPush: false,
      pullState: 'idle',
      pullServerUrls: [],
      pullIntervalSeconds: getNumberFlag(flags, 'interval') ?? 1800,
      pullNightSleepEnabled: !getBooleanFlag(flags, 'no-night-sleep'),
      pullNightStartHour: 23,
      pullNightEndHour: 7,
      pullShowFooterStatus: true,
      pullMaxFailures: 5,
      pullStopOnUsbReplug: true,
      pullHeartbeat: { consecutiveSuccesses: 0, consecutiveFailures: 0 },
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const savedDefaultLocs = db ? db.defaultLocations.list().map((item) => item.location) : [];
    const defaultTaipei = findTaiwanLocationById('tw-taipei-daan');
    const primaryDefaultLocation = savedDefaultLocs[0] ?? defaultTaipei;
    const ctx: StandaloneOperationContext = {
      device,
      host,
      fbinkBin,
      ...(primaryDefaultLocation ? { primaryDefaultLocation } : {}),
      defaultLocations: savedDefaultLocs,
      ...(db ? { listScheduleEvents: (filter) => db.scheduleEvents.list(filter) } : {}),
      execSsh: (h, cmd, stdin, timeoutMs) => runSsh(h, cmd, stdin, timeoutMs),
    };

    const customLocation = parseCustomLocation(flags);
    const locationId = getStringFlag(flags, 'location');
    const explicitCwaKey = getStringFlag(flags, 'cwa-key');
    const includeCwaApiKey = getBooleanFlag(flags, 'include-cwa-key') || explicitCwaKey !== undefined;
    const touchDevice = getStringFlag(flags, 'touch-device');

    switch (command) {
      case 'preflight': {
        const report = await service.runPreflight(ctx, {
          host,
          mode,
          ...(locationId ? { locationId } : {}),
          ...(customLocation ? { customLocation } : {}),
          includeCwaApiKey,
          ...(explicitCwaKey ? { cwaApiKey: explicitCwaKey } : {}),
          installAutostart,
          ...(touchDevice ? { touchDevice } : {}),
        });
        if (jsonOutput) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          printPreflightReport(report);
        }
        if (!report.ready) {
          process.exitCode = 1;
        }
        return;
      }

      case 'status': {
        const state = await service.getDeviceStandaloneState(ctx);
        if (jsonOutput) {
          console.log(JSON.stringify(state, null, 2));
        } else {
          console.log(`=== Standalone 裝置狀態（${platformPaths.displayName} · ${state.host}）===`);
          console.log(`  執行檔安裝：${state.installed ? '已安裝' : '未安裝'} (${state.binaryPath})`);
          console.log(`  背景執行中：${state.running ? `是 (PID=${state.pid ?? '?'})` : '否'}`);
          if (platformPaths.supportsAutostart) {
            console.log(`  udev 自啟： ${state.autostartInstalled ? '已啟用' : '未啟用（安全常駐）'}`);
          } else {
            console.log('  運作安全層：安全常駐（零改動系統・重開機即 100% 回原廠介面）');
          }
          console.log(
            `  設定檔狀態：${state.hasConfig ? `已存在（地區：${state.configuredLocationName ?? '未知'}，方向：${state.configuredOrientation ?? '未知'}，CWA 金鑰：${state.hasCwaApiKey ? '已寫入' : '無 / 零金鑰'}）` : '無'}`,
          );
          if (state.scheduleSynced) {
            console.log(
              `  行程同步：  已同步（預設地區：${state.scheduleOverrideLocationName ?? '未覆寫'}，未來有效 ${state.scheduleUpcomingEventCount ?? 0} / 共 ${state.scheduleEventCount ?? 0} 筆，同步時間：${state.scheduleSyncedAt ?? '未知'}）`,
            );
          } else {
            console.log('  行程同步：  尚未同步（沿用 config.json 靜態地區）');
          }
          if (state.trialReport) {
            const tr = state.trialReport;
            console.log(
              `  安全試驗紀錄：${tr.passed ? '✅ 通過' : tr.status === 'running' ? '⏳ 進行中' : '⚠ 未通過'}（status=${tr.status}, cycles=${tr.cyclesSucceeded}/${tr.cyclesCompleted}, rtcSleeps=${tr.rtcMemSleepCount}, exit=${tr.exitReason}, restored=${tr.restored}${tr.lastError ? `, err=${tr.lastError}` : ''}）`,
            );
          } else {
            console.log('  安全試驗紀錄：無');
          }
          if (state.recentLogs.length > 0) {
            console.log('\n最近日誌：');
            for (const line of state.recentLogs.slice(-10)) {
              console.log(`  ${line}`);
            }
          }
        }
        return;
      }

      case 'sync-schedule': {
        const horizonDays = getNumberFlag(flags, 'days') ?? 14;
        const maxEvents = getNumberFlag(flags, 'max-events') ?? 60;
        const triggerReload = !getBooleanFlag(flags, 'no-reload');
        const res = await service.syncSchedule(ctx, {
          host,
          horizonDays,
          maxEvents,
          ...(locationId ? { overrideLocationId: locationId } : {}),
          triggerReload,
        });
        if (jsonOutput) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`=== Standalone 地點與行程同步（${platformPaths.displayName} · ${res.host}）===`);
          console.log(`  遠端路徑：  ${res.remoteScheduleFile}`);
          console.log(`  預設地區：  ${res.overrideLocation.name} (${res.overrideLocation.id})`);
          console.log(`  同步視窗：  未來 ${res.horizonDays} 天（已同步 ${res.syncedEventCount} 筆行程）`);
          console.log(
            `  裝置熱重載：${res.sighupSent ? '已發送 SIGHUP 即時重刷' : res.daemonRunning ? '背景運行中（未發送 SIGHUP）' : 'Standalone 目前未執行（下次啟動自動生效）'}`,
          );
          if (res.syncedEvents.length > 0) {
            console.log('\n已同步行程：');
            for (const evt of res.syncedEvents) {
              console.log(`  - ${evt.title}｜${evt.locationName}（${evt.startTime} ~ ${evt.endTime}）`);
            }
          }
          if (res.skippedEvents.length > 0) {
            console.log('\n⚠ 已跳過無法解析行程：');
            for (const skipped of res.skippedEvents) {
              console.log(`  - ${skipped.title}：${skipped.reason}`);
            }
          }
          console.log(`\n${res.message}`);
        }
        return;
      }

      case 'deploy': {
        const trialMinutes = getNumberFlag(flags, 'trial-minutes') ?? 10;
        const trialCycles = getNumberFlag(flags, 'trial-cycles') ?? 2;
        const trialInterval = getNumberFlag(flags, 'trial-interval') ?? 30;
        const scheduleHorizonDays = getNumberFlag(flags, 'days') ?? 14;
        const res = await service.deploy(ctx, {
          host,
          mode,
          ...(locationId ? { locationId } : {}),
          ...(customLocation ? { customLocation } : {}),
          orientation,
          hours: getNumberFlag(flags, 'hours') ?? 24,
          refreshIntervalSeconds: getNumberFlag(flags, 'interval') ?? 1800,
          nightSleepEnabled: !getBooleanFlag(flags, 'no-night-sleep'),
          frontlight: getNumberFlag(flags, 'frontlight') ?? 0,
          ...(warmth !== undefined ? { warmth } : {}),
          includeCwaApiKey,
          ...(explicitCwaKey ? { cwaApiKey: explicitCwaKey } : {}),
          installAutostart,
          startImmediately: !getBooleanFlag(flags, 'no-start'),
          showBootGuardOnStart: platformPaths.supportsAutostart && getBooleanFlag(flags, 'cold-boot'),
          trialMaxCycles: trialCycles,
          trialMaxDurationSeconds: Math.round(trialMinutes * 60),
          trialIntervalSeconds: trialInterval,
          skipPreflight: getBooleanFlag(flags, 'skip-preflight'),
          ...(touchDevice ? { touchDevice } : {}),
          syncScheduleOnDeploy: !getBooleanFlag(flags, 'no-sync-schedule'),
          scheduleHorizonDays,
        });

        if (jsonOutput) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          if (res.preflight) {
            printPreflightReport(res.preflight);
          }
          console.log(`\n=== 佈署步驟摘要（${platformPaths.displayName}｜模式：${res.mode}）===`);
          for (const step of res.steps) {
            console.log(`  [${step.status === 'ok' ? 'OK' : 'SKIP'}] ${step.label}: ${step.detail}`);
          }
          console.log(`\n${res.message}`);
          if (res.mode === 'trial') {
            console.log(
              `提示：試驗結束並自動恢復原廠介面後，執行 "npx reink-weather standalone status --driver ${driver} --host ${host}" 檢視試驗結果。`,
            );
          } else if (!res.autostartInstalled) {
            console.log(
              `提示：日常變更預設地區或行程後，插上 USB 約 10 秒執行 "npx reink-weather standalone sync-schedule --driver ${driver} --host ${host}" 即可即時熱重載；需要退出還原時執行 "npx reink-weather standalone restore --driver ${driver} --host ${host}" 或長按電源鍵重開機。`,
            );
          }
        }
        return;
      }

      case 'restore': {
        const res = await service.restore(ctx, {
          host,
          wipeConfig: getBooleanFlag(flags, 'wipe-config'),
          reason: getStringFlag(flags, 'reason') ?? 'cli_restore',
        });
        if (jsonOutput) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`[standalone] ${res.message}`);
        }
        return;
      }

      default:
        console.error(`未知 standalone 指令：${command}\n`);
        printStandaloneUsage();
        process.exitCode = 1;
    }
  } finally {
    db?.close();
  }
}
