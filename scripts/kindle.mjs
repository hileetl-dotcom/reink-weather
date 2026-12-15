#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_FBINK_BIN = '/var/local/kmc/kindlehf/bin/fbink';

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
  console.log(`Kindle Paperwhite 5 天氣看板推圖與控制工具

用法:
  node scripts/kindle.mjs <command> [options]

指令:
  push       產生最新天氣 PNG，自動喚醒螢幕保護並推圖到 Kindle（不更動 lab126_gui）
  watch      定時循環執行 push（預設每 15 分鐘）
  kiosk      進入純顯示模式（喚醒 + 防休眠 + 關前光 + 停用 lab126_gui）
  restore    恢復正常看書模式（解除防休眠 + 重啟 lab126_gui）
  status     查詢 Kindle 電源、電量、防休眠與 UI 狀態

常用選項:
  --host <ssh-host>          SSH 主機名稱（預設: kindle-usb，或 KINDLE_SSH_HOST）
  --orientation <mode>       landscape-right（預設，USB在右）| landscape-left | portrait
  --location <locationId>    指定地點 ID（未指定則使用系統預設地區與行程）
  --hours <n>                預報小時數（例如 24、36）
  --refresh                  強制略過快取向氣象上游重抓
  --api-url <url>            API 服務位址（預設: http://localhost:3000）
  --api-only                 僅從執行中的 API 取得 PNG（不啟用本地直連回退）
  --prevent-sleep            推圖時順便開啟 preventScreenSaver / disableScreenOff
  --save <path>              額外將本次 PNG 存檔至指定本機路徑
  --interval <minutes>       watch 更新間隔分鐘數（預設: 15）
  --light <0-24>             kiosk 模式前光亮度（預設: 0）
  --push                     kiosk 切換完成後立即推一次天氣圖
`);
}

function runSsh(host, remoteCommand, stdinBuffer = undefined) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      'ssh',
      ['-o', 'ConnectTimeout=8', '-o', 'BatchMode=yes', host, remoteCommand],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );

    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));

    child.on('error', (error) => {
      rejectPromise(error);
    });

    child.on('close', (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (code === 0) {
        resolvePromise({ stdout, stderr });
      } else {
        const cleanedErr = stderr
          .split('\n')
          .filter((line) => !line.startsWith('** WARNING:') && !line.startsWith('** This session') && !line.startsWith('** The server'))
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

function buildRenderQuery(flags) {
  const params = new URLSearchParams();
  const orientation = String(flags.orientation ?? process.env.KINDLE_ORIENTATION ?? 'landscape-right');
  params.set('orientation', orientation);

  if (typeof flags.location === 'string' && flags.location.trim() !== '') {
    params.set('locationId', flags.location.trim());
  }
  if (flags.hours !== undefined && flags.hours !== true) {
    params.set('hours', String(flags.hours));
  }
  if (flags.refresh === true || flags.refresh === 'true' || flags.refresh === '1') {
    params.set('refresh', 'true');
  }
  return params;
}

async function fetchPngFromRunningApi(apiBaseUrl, queryParams) {
  const url = `${apiBaseUrl.replace(/\/$/, '')}/api/render/kindle.png?${queryParams.toString()}`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`API ${url} responded ${response.status}: ${body}`);
  }

  return {
    png: Buffer.from(await response.arrayBuffer()),
    dimensions: response.headers.get('X-Kindle-Dimensions') ?? 'unknown',
    orientation: response.headers.get('X-Kindle-Orientation') ?? queryParams.get('orientation'),
    generatedAt: response.headers.get('X-Forecast-Generated-At') ?? '',
    source: `api (${apiBaseUrl})`,
  };
}

async function renderPngInProcess(queryParams) {
  const apiDistApp = resolve(REPO_ROOT, 'apps/api/dist/app.js');
  const apiDistDb = resolve(REPO_ROOT, 'apps/api/dist/db/index.js');
  const apiDistSecrets = resolve(REPO_ROOT, 'apps/api/dist/services/provider-secrets.js');
  const coreDist = resolve(REPO_ROOT, 'packages/core/dist/index.js');

  if (
    !existsSync(apiDistApp) ||
    !existsSync(apiDistDb) ||
    !existsSync(apiDistSecrets) ||
    !existsSync(coreDist)
  ) {
    throw new Error(
      '找不到建置產物（apps/api/dist 或 packages/core/dist），請先執行 `pnpm build` 或啟動 `pnpm dev:api`。',
    );
  }

  const [{ createApp }, { createWeatherDatabase }, { resolveEffectiveCwaApiKey }, { CwaProvider }] =
    await Promise.all([
      import(apiDistApp),
      import(apiDistDb),
      import(apiDistSecrets),
      import(coreDist),
    ]);

  const rawDbPath = process.env.DATABASE_PATH?.trim() || './data/weather.sqlite';
  const dbPath = resolve(REPO_ROOT, 'apps/api', rawDbPath);
  const rawTownshipMode = process.env.CWA_TOWNSHIP_MODE?.trim().toLowerCase();
  const townshipForecastMode =
    rawTownshipMode === '7d' || rawTownshipMode === '3d+7d' ? rawTownshipMode : '3d';

  const db = createWeatherDatabase({ path: dbPath });
  try {
    const app = createApp({
      db,
      providers: [
        new CwaProvider({
          apiKey: () => resolveEffectiveCwaApiKey(db),
          townshipForecastMode,
        }),
      ],
    });

    const response = await app.request(`/api/render/kindle.png?${queryParams.toString()}`);
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`In-process render failed (${response.status}): ${body}`);
    }

    return {
      png: Buffer.from(await response.arrayBuffer()),
      dimensions: response.headers.get('X-Kindle-Dimensions') ?? 'unknown',
      orientation: response.headers.get('X-Kindle-Orientation') ?? queryParams.get('orientation'),
      generatedAt: response.headers.get('X-Forecast-Generated-At') ?? '',
      source: `local-db (${dbPath})`,
    };
  } finally {
    db.close();
  }
}

async function acquireKindlePng(flags) {
  const queryParams = buildRenderQuery(flags);
  const apiUrl = String(
    flags['api-url'] ?? process.env.KINDLE_API_URL ?? `http://localhost:${process.env.PORT ?? 3000}`,
  );
  const apiOnly = flags['api-only'] === true;

  try {
    return await fetchPngFromRunningApi(apiUrl, queryParams);
  } catch (error) {
    if (apiOnly) {
      throw error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    console.log(`[kindle] API 未啟動或無法連線（${reason}），改用本機直連 SQLite 渲染...`);
    return await renderPngInProcess(queryParams);
  }
}

async function wakeIfSleeping(host, options = {}) {
  const preventSleep =
    options.preventSleep === true || process.env.KINDLE_PREVENT_SLEEP === '1';

  const remoteLines = [
    'STATE=$(lipc-get-prop com.lab126.powerd state 2>/dev/null || echo unknown)',
    'echo "POWERD_STATE=$STATE"',
    'if [ "$STATE" != "active" ]; then',
    '  lipc-set-prop com.lab126.powerd abortSuspend 1 2>/dev/null || true',
    '  lipc-set-prop com.lab126.powerd wakeUp 1 2>/dev/null || true',
    '  sleep 1',
    '  NEW_STATE=$(lipc-get-prop com.lab126.powerd state 2>/dev/null || echo unknown)',
    '  echo "POWERD_WOKEN=$NEW_STATE"',
    'fi',
  ];

  if (preventSleep) {
    remoteLines.push(
      'lipc-set-prop com.lab126.powerd preventScreenSaver 1 2>/dev/null || true',
      'lipc-set-prop com.lab126.powerd disableScreenOff 1 2>/dev/null || true',
    );
  }

  const { stdout } = await runSsh(host, remoteLines.join('\n'));
  const stateMatch = stdout.match(/POWERD_STATE=(\S+)/);
  const wokenMatch = stdout.match(/POWERD_WOKEN=(\S+)/);
  if (wokenMatch) {
    console.log(
      `[kindle] 偵測到裝置狀態為 "${stateMatch?.[1] ?? 'unknown'}"，已自動送出 wakeUp -> "${wokenMatch[1]}"`,
    );
  }
}

async function pushOnce(host, flags) {
  const fbinkBin = process.env.KINDLE_FBINK_BIN || DEFAULT_FBINK_BIN;
  const result = await acquireKindlePng(flags);

  if (typeof flags.save === 'string' && flags.save.trim() !== '') {
    const outPath = resolve(process.cwd(), flags.save.trim());
    writeFileSync(outPath, result.png);
    console.log(`[kindle] 已另存 PNG：${outPath}`);
  }

  await wakeIfSleeping(host, { preventSleep: flags['prevent-sleep'] === true });

  await runSsh(host, `${fbinkBin} -q -c -f -a -W GC16 -g file=-`, result.png);

  const nowStr = new Date().toLocaleTimeString('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour12: false,
  });
  console.log(
    `[kindle ${nowStr}] 已推送至 ${host}（${result.dimensions}, ${result.orientation}, ${result.png.byteLength} bytes, 來源: ${result.source}）`,
  );
}

async function enterKioskMode(host, flags) {
  const light = Number(flags.light ?? 0);
  if (!Number.isInteger(light) || light < 0 || light > 24) {
    throw new Error(`--light 必須為 0 到 24 的整數，收到：${flags.light}`);
  }

  const cmd = [
    'lipc-set-prop com.lab126.powerd abortSuspend 1 2>/dev/null || true',
    'lipc-set-prop com.lab126.powerd wakeUp 1 2>/dev/null || true',
    'lipc-set-prop com.lab126.powerd preventScreenSaver 1',
    'lipc-set-prop com.lab126.powerd disableScreenOff 1',
    `lipc-set-prop com.lab126.powerd flIntensity ${light}`,
    'if initctl status lab126_gui 2>/dev/null | grep -q "running"; then initctl stop lab126_gui; fi',
    'echo "OK"',
  ].join(' && ');

  await runSsh(host, cmd);
  console.log(
    `[kindle] ${host} 已進入純顯示模式（lab126_gui 已停用、防休眠開啟、前光=${light}）`,
  );

  if (flags.push === true) {
    await pushOnce(host, flags);
  }
}

async function restoreNormalMode(host) {
  const cmd = [
    'lipc-set-prop com.lab126.powerd preventScreenSaver 0',
    'lipc-set-prop com.lab126.powerd disableScreenOff 0',
    'if ! initctl status lab126_gui 2>/dev/null | grep -q "running"; then initctl start lab126_gui; fi',
    'echo "OK"',
  ].join(' && ');

  await runSsh(host, cmd);
  console.log(`[kindle] ${host} 已恢復正常閱讀模式（lab126_gui 已重啟、防休眠已解除）`);
}

async function printStatus(host) {
  const cmd = [
    'echo "version: $(cat /etc/prettyversion.txt 2>/dev/null)"',
    'echo "powerd_state: $(lipc-get-prop com.lab126.powerd state 2>/dev/null)"',
    'echo "battery: $(lipc-get-prop com.lab126.powerd battLevel 2>/dev/null)% (charging=$(lipc-get-prop com.lab126.powerd isCharging 2>/dev/null))"',
    'echo "preventScreenSaver: $(lipc-get-prop com.lab126.powerd preventScreenSaver 2>/dev/null)"',
    'echo "disableScreenOff: $(lipc-get-prop com.lab126.powerd disableScreenOff 2>/dev/null)"',
    'echo "flIntensity: $(lipc-get-prop com.lab126.powerd flIntensity 2>/dev/null)"',
    'echo "lab126_gui: $(initctl status lab126_gui 2>/dev/null)"',
  ].join('; ');

  const { stdout } = await runSsh(host, cmd);
  console.log(`=== Kindle Status (${host}) ===`);
  console.log(stdout.trim());
}

async function runWatchLoop(host, flags) {
  const intervalMinutes = Number(
    flags.interval ?? process.env.KINDLE_INTERVAL_MINUTES ?? 15,
  );
  if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) {
    throw new Error(`--interval 必須為正數（分鐘），收到：${flags.interval}`);
  }

  console.log(
    `[kindle] 啟動定時推圖模式：每 ${intervalMinutes} 分鐘更新至 ${host}（按 Ctrl+C 結束）`,
  );

  let stopped = false;
  let timer = null;

  const stop = (signal) => {
    if (stopped) return;
    stopped = true;
    if (timer) clearTimeout(timer);
    console.log(`\n[kindle] 收到 ${signal}，結束定時推圖。`);
    process.exit(0);
  };

  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  const tick = async () => {
    if (stopped) return;
    try {
      await pushOnce(host, flags);
    } catch (error) {
      console.error(
        `[kindle] 本次推圖失敗（將於 ${intervalMinutes} 分鐘後重試）：`,
        error instanceof Error ? error.message : error,
      );
    }

    if (!stopped) {
      timer = setTimeout(() => {
        void tick();
      }, Math.round(intervalMinutes * 60 * 1000));
    }
  };

  await tick();
}

async function main() {
  loadEnvIfPresent();
  const { command, flags } = parseCliArgs(process.argv.slice(2));
  const host = String(flags.host ?? process.env.KINDLE_SSH_HOST ?? 'kindle-usb');

  switch (command) {
    case 'push':
      await pushOnce(host, flags);
      break;
    case 'watch':
      await runWatchLoop(host, flags);
      break;
    case 'kiosk':
      await enterKioskMode(host, flags);
      break;
    case 'restore':
      await restoreNormalMode(host);
      break;
    case 'status':
      await printStatus(host);
      break;
    case 'help':
    case '--help':
    case '-h':
      printUsage();
      break;
    default:
      console.error(`未知指令：${command}\n`);
      printUsage();
      process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('[kindle] 錯誤：', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
