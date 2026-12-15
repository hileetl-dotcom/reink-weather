import { existsSync } from 'node:fs';
import { startApiServer } from '../../../apps/api/src/server.js';
import { getBooleanFlag, getNumberFlag, getStringFlag, type FlagValue } from './args.js';
import {
  applyFallbackFontEnv,
  readPackageVersion,
  resolveCliRuntimePaths,
} from './paths.js';

export function printStartUsage(): void {
  console.log(`啟動 reink-weather 伺服器與 MUI 管理後台

用法:
  reink-weather [start] [options]

選項:
  -p, --port <port>       監聽連接埠（預設: 3000，或環境變數 PORT）
  --host <hostname>       綁定位址（預設: 0.0.0.0，或環境變數 HOST）
  --data-dir <dir>        資料與設定持久化目錄（預設: ~/.reink-weather）
  --db <path>             SQLite 資料庫檔案路徑（預設: <data-dir>/weather.sqlite）
  --env-file <path>       額外優先載入之 .env 設定檔路徑
  --no-web                僅啟動 REST API，不托管 MUI 後台靜態檔
  -h, --help              顯示說明

環境變數提示:
  - 免設定檔即可使用：啟動後可直接於網頁後台「氣象來源」貼上免費 CWA 授權碼（免重啟、即存即用）
  - 亦支援 .env：依序載入 當前目錄 .env → <data-dir>/.env（不覆蓋已存在環境變數；網頁後台設定優先）
  - 未設定 CWA_API_KEY 時仍可直接使用免金鑰的 Open-Meteo 預報
`);
}

export async function runStartCommand(flags: Record<string, FlagValue>): Promise<void> {
  if (getBooleanFlag(flags, 'help')) {
    printStartUsage();
    return;
  }

  const runtime = resolveCliRuntimePaths({
    explicitDataDir: getStringFlag(flags, 'data-dir'),
    explicitDbPath: getStringFlag(flags, 'db'),
    explicitEnvFile: getStringFlag(flags, 'env-file'),
  });

  applyFallbackFontEnv(runtime.assets.bundledFontFiles);

  const explicitPort = getNumberFlag(flags, 'port');
  if (explicitPort !== undefined && (!Number.isInteger(explicitPort) || explicitPort < 0 || explicitPort > 65535)) {
    throw new Error(`--port 必須為 0–65535 的整數，收到：${explicitPort}`);
  }
  const explicitHost = getStringFlag(flags, 'host');
  const disableWeb = getBooleanFlag(flags, 'no-web');
  const version = readPackageVersion(runtime.assets.packageRoot);

  const started = await startApiServer({
    ...(explicitPort !== undefined ? { port: explicitPort } : {}),
    ...(explicitHost ? { hostname: explicitHost } : {}),
    databasePath: runtime.databasePath,
    ...(disableWeb ? { webDistDir: 'false' } : { defaultWebDistDir: runtime.assets.webDistDir }),
    standaloneAssetPaths: runtime.assets.standaloneAssets,
    envFiles: runtime.envFiles,
    loadAllEnvFiles: true,
    loggerPrefix: `[reink-weather v${version}]`,
    installSignalHandlers: true,
  });

  const hasBundledBinary = existsSync(runtime.assets.standaloneAssets.binaryPath);
  const cwaSourceHint =
    started.cwaApiKeySource === 'database'
      ? '網頁後台設定'
      : started.cwaApiKeySource === 'env'
        ? '.env 環境變數'
        : null;
  const webUrl = `http://localhost:${started.port}`;

  console.log(`[reink-weather] 資料目錄：${runtime.dataDir}`);
  console.log(`[reink-weather] SQLite：  ${started.databasePath}`);
  console.log(
    `[reink-weather] 氣象來源：${
      cwaSourceHint
        ? `CWA + Open-Meteo（雙來源背書模式，授權碼來源：${cwaSourceHint}）`
        : `Open-Meteo 免金鑰模式（如需台灣氣象署資料，請開啟 ${webUrl} 前往「氣象來源」貼上免費授權碼，免重啟）`
    }`,
  );
  console.log(
    `[reink-weather] Standalone ARMv7 執行檔：${hasBundledBinary ? `已內建就緒 (${runtime.assets.standaloneAssets.binaryPath})` : '未內建（可透過 STANDALONE_BINARY_PATH 指定或於 repo 自行編譯）'}`,
  );
}
