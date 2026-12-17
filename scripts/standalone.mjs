#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const STANDALONE_CRATE_DIR = resolve(REPO_ROOT, 'devices/eink-standalone');
const ARMV7_TARGET = 'armv7-unknown-linux-musleabihf';

function loadEnvIfPresent() {
  if (typeof process.loadEnvFile !== 'function') {
    return;
  }
  const envPath = resolve(REPO_ROOT, '.env');
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }

    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      const key = token.slice(2, eqIdx);
      const val = token.slice(eqIdx + 1);
      flags[key] = val;
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    }
  }

  return { command: positionals[0] ?? 'help', flags };
}

function printUsage() {
  console.log(`Kobo / Kindle Standalone 無伺服器獨立運作模式 一鍵佈署與環境檢測工具（ADR-012）

用法:
  node scripts/standalone.mjs <command> [options]
  pnpm standalone:<preflight|deploy|sync-schedule|status|restore|build> -- [options]

指令:
  preflight      執行雙端環境檢測（Host 執行檔/字型/設定 + 裝置 SSH/ARMv7/FBInk Image=Yes/空間/RTC 等）
  deploy         一鍵佈署 Standalone（預設採「安全常駐模式」：不安裝開機自啟，重開機即 100% 回原廠介面）
  sync-schedule  將本機 SQLite 最新預設地區與未來 N 天行程原子推送至裝置 schedule.json 並發 SIGHUP 熱重載（ADR-013）
  status         查詢裝置端 Standalone 安裝、運行、自啟、行程同步、最近試驗報告與日誌
  restore        安全還原原廠閱讀介面（停用自啟、抹除 CWA_API_KEY、刪除 schedule.json 並恢復原生介面）
  build          交叉編譯統一 ARMv7 靜態執行檔（${ARMV7_TARGET}，Kobo / Kindle 共用，免 Docker）

常用選項:
  --driver <kobo|kindle>     目標裝置平台（省略時依 --device-id / --profile / --host 自動推斷，預設 kobo）
  --host <ssh-host>          SSH 主機名稱（Kobo 預設 kobo；Kindle 預設 kindle-usb）
  --device-id <id>           從本機 SQLite eink_devices 載入對應裝置設定（選填）
  --days <1-30>              sync-schedule / deploy 行程同步涵蓋天數（預設: 14 天）
  --max-events <1-60>        sync-schedule 單次同步最大行程筆數（預設: 60）
  --no-reload                sync-schedule 寫檔後不發送 SIGHUP 熱重載
  --no-sync-schedule         deploy 時略過同步初始 schedule.json
  --mode <production|trial>  佈署模式：production（預設，安全常駐）| trial（2 輪自動還原驗測）
  --location <id>            台灣縣市／鄉鎮代碼（例: tw-taipei-daan；未填時預設 tw-taipei-daan）
  --lat <n> --lon <n>        自訂經緯度（海外／非台灣地區，搭配 --name <名稱>）
  --name <label>             自訂地區顯示名稱
  --profile <id>             裝置規格（Kobo 預設 kobo-clara-2e；Kindle 預設 kindle-pw5）
  --orientation <mode>       landscape-right（預設）| landscape-left | portrait
  --hours <n>                預報小時數（預設: 24）
  --interval <secs>          常駐模式更新間隔秒數（預設: 1800）
  --no-night-sleep           停用夜間長休眠（預設啟用 23:00–07:00）
  --frontlight <0-100>       前光亮度（Kobo 0–100、Kindle 0–24；預設: 0）
  --warmth <0-10>            色溫（選填，僅 Kobo 支援，0 暖黃～10 冷白）
  --include-cwa-key          將 .env 的 CWA_API_KEY 寫入裝置（預設不寫入，採零金鑰純 Open-Meteo）
  --cwa-key <key>            顯式指定 CWA_API_KEY（自動啟用寫入）
  --autostart                （僅 Kobo 進階選項）安裝非侵入式 udev 冷開機自動接管（含 30 秒緩衝頁）
  --no-autostart             明確停用開機自啟（安全常駐預設行為）
  --no-start                 僅上傳檔案與驗證，不立即接管螢幕啟動
  --cold-boot                （僅 Kobo）立即啟動時先顯示 30 秒長按緩衝頁
  --trial-cycles <n>         安全試驗模式輪數上限（預設: 2 輪）
  --trial-minutes <n>        安全試驗模式最長牆上時間分鐘數（預設: 10 分鐘，含休眠時間）
  --trial-interval <secs>    安全試驗模式輪間休眠秒數（預設: 30 秒）
  --build                    若缺少 ARMv7 執行檔，自動執行 Rust 交叉編譯
  --binary <path>            指定自訂 ARMv7 執行檔路徑
  --fbink <path>             裝置端 FBInk 路徑（Kobo 預設 /usr/bin/fbink；Kindle 預設 /var/local/kmc/kindlehf/bin/fbink）
  --touch-device <path>      （僅 Kobo）觸控節點路徑（預設: /dev/input/event1）
  --skip-preflight           進階除錯用：略過環境檢測強制佈署
  --wipe-config              restore 時連同 config.json 整個刪除
  --json                     以結構化 JSON 輸出結果
`);
}

function buildArmv7Binary() {
  console.log(`[standalone] 檢查 Rust 交叉編譯工具鏈（${ARMV7_TARGET}）...`);
  const cargoVer = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
  if (cargoVer.status !== 0) {
    throw new Error('本機未安裝 cargo / Rust 工具鏈，無法自動編譯 ARMv7 靜態執行檔。');
  }

  const targetsRes = spawnSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' });
  if (targetsRes.status === 0 && !targetsRes.stdout.includes(ARMV7_TARGET)) {
    throw new Error(
      `Rust 尚未安裝目標 "${ARMV7_TARGET}"，請先執行：rustup target add ${ARMV7_TARGET}`,
    );
  }

  console.log(`[standalone] 開始交叉編譯 release ARMv7 靜態執行檔...`);
  const res = spawnSync(
    'cargo',
    ['build', '--release', '--target', ARMV7_TARGET],
    { stdio: 'inherit', cwd: STANDALONE_CRATE_DIR },
  );
  if (res.status !== 0) {
    throw new Error(`ARMv7 交叉編譯失敗（exit ${res.status ?? 1}）`);
  }
  console.log('[standalone] ARMv7 靜態執行檔編譯完成！');
}

function runSsh(host, remoteCommand, stdinBuffer = undefined, timeoutMs = 20_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      'ssh',
      ['-o', 'ConnectTimeout=8', '-o', 'BatchMode=yes', host, remoteCommand],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );

    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      rejectPromise(new Error(`SSH command timed out after ${timeoutMs}ms on "${host}"`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));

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

async function loadWorkspaceModules() {
  const einkDist = resolve(REPO_ROOT, 'apps/api/dist/services/eink/index.js');
  const dbDist = resolve(REPO_ROOT, 'apps/api/dist/db/index.js');
  const sharedDist = resolve(REPO_ROOT, 'packages/shared/dist/index.js');
  if (!existsSync(einkDist) || !existsSync(dbDist) || !existsSync(sharedDist)) {
    throw new Error('找不到編譯產物（apps/api/dist 或 packages/shared/dist），請先執行：pnpm build');
  }
  const [einkMod, dbMod, sharedMod] = await Promise.all([
    import(pathToFileURL(einkDist).href),
    import(pathToFileURL(dbDist).href),
    import(pathToFileURL(sharedDist).href),
  ]);
  return { einkMod, dbMod, sharedMod };
}

function parseNumberFlag(flags, key) {
  const raw = flags[key];
  if (raw === undefined || raw === true) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`參數 --${key} 必須為數字，收到：${raw}`);
  }
  return n;
}

function parseCustomLocation(flags) {
  const lat = parseNumberFlag(flags, 'lat');
  const lon = parseNumberFlag(flags, 'lon');
  if (lat === undefined && lon === undefined) {
    return undefined;
  }
  if (lat === undefined || lon === undefined) {
    throw new Error('--lat 與 --lon 必須同時指定');
  }
  const name =
    typeof flags.name === 'string' && flags.name.trim() !== ''
      ? flags.name.trim()
      : `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
  return { name, lat, lon };
}

function resolveDriver(flags) {
  if (typeof flags.driver === 'string' && flags.driver.trim() !== '') {
    const raw = flags.driver.trim().toLowerCase();
    if (raw === 'kobo' || raw === 'kindle') {
      return raw;
    }
    throw new Error(`--driver 僅支援 kobo 或 kindle，收到：${flags.driver}`);
  }
  if (typeof flags.profile === 'string') {
    const p = flags.profile.trim().toLowerCase();
    if (p.startsWith('kindle')) return 'kindle';
    if (p.startsWith('kobo')) return 'kobo';
  }
  if (typeof flags.host === 'string') {
    const h = flags.host.trim().toLowerCase();
    if (h === 'kindle' || h.startsWith('kindle-') || h.startsWith('kindle_')) return 'kindle';
    if (h === 'kobo' || h.startsWith('kobo-') || h.startsWith('kobo_')) return 'kobo';
  }
  return 'kobo';
}

function printPreflightReport(report) {
  const platformLabel = report.driver === 'kindle' ? 'Kindle' : 'Kobo';
  console.log(`\n=== Standalone 雙端環境檢測（${platformLabel} · ${report.host}｜模式：${report.mode}）===`);
  const badge = {
    pass: 'PASS',
    warn: 'WARN',
    fail: 'FAIL',
  };
  for (const scope of ['host', 'device']) {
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

async function main() {
  loadEnvIfPresent();
  const { command, flags } = parseCliArgs(process.argv.slice(2));
  const jsonOutput = flags.json === true;

  if (command === 'help' || command === '--help' || command === '-h') {
    printUsage();
    return;
  }

  if (command === 'build') {
    buildArmv7Binary();
    return;
  }

  const { einkMod, dbMod, sharedMod } = await loadWorkspaceModules();
  const { StandaloneDeployService, getStandaloneRemotePaths, resolveStandaloneAssetPaths } = einkMod;
  const { createWeatherDatabase, resolveDatabasePath } = dbMod;
  const { findTaiwanLocationById, getDefaultProfileForDriver } = sharedMod;

  // 若本機 SQLite 存在（或為 sync-schedule 指令），開啟以讀取預設地區、未來行程與選填裝置設定
  const rawDbPath = process.env.DATABASE_PATH?.trim() || './data/weather.sqlite';
  const dbPath = resolve(REPO_ROOT, 'apps/api', rawDbPath);
  let db;
  if (command === 'sync-schedule' || command === 'deploy' || typeof flags['device-id'] === 'string') {
    if (existsSync(dbPath) || command === 'sync-schedule') {
      db = createWeatherDatabase({ path: dbPath });
    }
  }

  try {
    const requestedDeviceId =
      typeof flags['device-id'] === 'string' && flags['device-id'].trim()
        ? flags['device-id'].trim()
        : undefined;
    const savedDevice = requestedDeviceId && db ? db.einkDevices.getById(requestedDeviceId) : undefined;
    if (requestedDeviceId && !savedDevice) {
      throw new Error(`在 SQLite (${dbPath}) 中找不到裝置 ID「${requestedDeviceId}」`);
    }

    const driver =
      typeof flags.driver === 'string' && flags.driver.trim()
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
    const host = String(flags.host ?? defaultHost).trim();
    const profileId = String(
      flags.profile ?? savedDevice?.deviceProfileId ?? getDefaultProfileForDriver(driver),
    ).trim();
    const orientation = String(flags.orientation ?? savedDevice?.orientation ?? 'landscape-right').trim();
    const fbinkBin = String(flags.fbink ?? savedDevice?.fbinkBin ?? platformPaths.defaultFbinkBin).trim();
    const mode = String(flags.mode ?? 'production').trim();
    if (mode !== 'trial' && mode !== 'production') {
      throw new Error(`--mode 僅支援 production 或 trial，收到：${mode}`);
    }
    if (flags.autostart === true && !platformPaths.supportsAutostart) {
      throw new Error(
        'Kindle 採「安全常駐模式」（零改動唯讀 rootfs、重開機即 100% 回原廠介面），不支援 --autostart。請移除 --autostart 後重試。',
      );
    }
    const installAutostart =
      platformPaths.supportsAutostart &&
      mode === 'production' &&
      flags.autostart === true &&
      flags['no-autostart'] !== true;

    const assetOverrides = {
      repoRoot: REPO_ROOT,
      ...(typeof flags.binary === 'string' && flags.binary.trim()
        ? { binaryPath: resolve(process.cwd(), flags.binary.trim()) }
        : {}),
    };
    const resolvedAssets = resolveStandaloneAssetPaths(assetOverrides);

    if (flags.build === true && (command === 'deploy' || command === 'preflight')) {
      if (!existsSync(resolvedAssets.binaryPath) || command === 'deploy') {
        buildArmv7Binary();
      }
    }

    const service = new StandaloneDeployService({
      assetPaths: assetOverrides,
      serverCwaApiKey: () =>
        db?.providerConfigs.getApiKey('cwa')?.trim() || process.env.CWA_API_KEY?.trim() || '',
    });

    const nowIso = new Date().toISOString();
    const device = savedDevice ?? {
      id: `cli-${driver}-${host}`,
      name: `${platformPaths.displayName} (${host})`,
      driver,
      deviceProfileId: profileId,
      sshHost: host,
      fbinkBin,
      orientation,
      hours: parseNumberFlag(flags, 'hours') ?? 24,
      frontlight: parseNumberFlag(flags, 'frontlight') ?? 0,
      ...(driver === 'kobo' && parseNumberFlag(flags, 'warmth') !== undefined
        ? { warmth: parseNumberFlag(flags, 'warmth') }
        : {}),
      operationMode: 'standalone',
      autoPushEnabled: false,
      autoPushIntervalMinutes: 15,
      preventSleepOnPush: false,
      pullState: 'idle',
      pullServerUrls: [],
      pullIntervalSeconds: parseNumberFlag(flags, 'interval') ?? 1800,
      pullNightSleepEnabled: flags['no-night-sleep'] !== true,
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
    const ctx = {
      device,
      host,
      fbinkBin,
      primaryDefaultLocation,
      defaultLocations: savedDefaultLocs,
      ...(db ? { listScheduleEvents: (filter) => db.scheduleEvents.list(filter) } : {}),
      execSsh: (h, cmd, stdin, timeoutMs) => runSsh(h, cmd, stdin, timeoutMs),
    };

    const customLocation = parseCustomLocation(flags);
    const locationId =
      typeof flags.location === 'string' && flags.location.trim()
        ? flags.location.trim()
        : undefined;
    const explicitCwaKey =
      typeof flags['cwa-key'] === 'string' && flags['cwa-key'].trim()
        ? flags['cwa-key'].trim()
        : undefined;
    const includeCwaApiKey = flags['include-cwa-key'] === true || explicitCwaKey !== undefined;
    const touchDevice =
      typeof flags['touch-device'] === 'string' && flags['touch-device'].trim()
        ? flags['touch-device'].trim()
        : undefined;

    switch (command) {
      case 'preflight': {
        const report = await service.runPreflight(ctx, {
          host,
          mode,
          locationId,
          customLocation,
          includeCwaApiKey,
          cwaApiKey: explicitCwaKey,
          installAutostart,
          touchDevice,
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
        const horizonDays = parseNumberFlag(flags, 'days') ?? 14;
        const maxEvents = parseNumberFlag(flags, 'max-events') ?? 60;
        const triggerReload = flags['no-reload'] !== true;
        const res = await service.syncSchedule(ctx, {
          host,
          horizonDays,
          maxEvents,
          overrideLocationId: locationId,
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
        const trialMinutes = parseNumberFlag(flags, 'trial-minutes') ?? 10;
        const trialCycles = parseNumberFlag(flags, 'trial-cycles') ?? 2;
        const trialInterval = parseNumberFlag(flags, 'trial-interval') ?? 30;
        const scheduleHorizonDays = parseNumberFlag(flags, 'days') ?? 14;
        const res = await service.deploy(ctx, {
          host,
          mode,
          locationId,
          customLocation,
          orientation,
          hours: parseNumberFlag(flags, 'hours') ?? 24,
          refreshIntervalSeconds: parseNumberFlag(flags, 'interval') ?? 1800,
          nightSleepEnabled: flags['no-night-sleep'] !== true,
          frontlight: parseNumberFlag(flags, 'frontlight') ?? 0,
          ...(driver === 'kobo' && parseNumberFlag(flags, 'warmth') !== undefined
            ? { warmth: parseNumberFlag(flags, 'warmth') }
            : {}),
          includeCwaApiKey,
          cwaApiKey: explicitCwaKey,
          installAutostart,
          startImmediately: flags['no-start'] !== true,
          showBootGuardOnStart: platformPaths.supportsAutostart && flags['cold-boot'] === true,
          trialMaxCycles: trialCycles,
          trialMaxDurationSeconds: Math.round(trialMinutes * 60),
          trialIntervalSeconds: trialInterval,
          skipPreflight: flags['skip-preflight'] === true,
          touchDevice,
          syncScheduleOnDeploy: flags['no-sync-schedule'] !== true,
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
              `提示：試驗結束並自動恢復原廠介面後，執行 "pnpm standalone:status -- --driver ${driver} --host ${host}" 檢視試驗結果。`,
            );
          } else if (!res.autostartInstalled) {
            console.log(
              `提示：日常變更預設地區或行程後，插上 USB 約 10 秒執行 "pnpm standalone:sync-schedule -- --driver ${driver} --host ${host}" 即可即時熱重載；需要退出還原時執行 "pnpm standalone:restore -- --driver ${driver} --host ${host}" 或長按電源鍵重開機。`,
            );
          }
        }
        return;
      }

      case 'restore': {
        const res = await service.restore(ctx, {
          host,
          wipeConfig: flags['wipe-config'] === true,
          reason: typeof flags.reason === 'string' ? flags.reason : 'cli_restore',
        });
        if (jsonOutput) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`[standalone] ${res.message}`);
        }
        return;
      }

      default:
        console.error(`未知指令：${command}\n`);
        printUsage();
        process.exitCode = 1;
    }
  } finally {
    db?.close();
  }
}

main().catch((error) => {
  if (error && typeof error === 'object' && 'details' in error && error.details?.preflight) {
    printPreflightReport(error.details.preflight);
  }
  console.error('\n[standalone] 錯誤：', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
