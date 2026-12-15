import type { StandalonePreflightResponse } from '../../../packages/shared/src/index.js';
import { getBooleanFlag, parseCliArgs } from './args.js';
import { runKindleCommand } from './kindle-cmd.js';
import { readPackageVersion } from './paths.js';
import { runStartCommand } from './server-cmd.js';
import { printPreflightReport, runStandaloneCommand } from './standalone-cmd.js';

export function printRootUsage(version: string): void {
  console.log(`reink-weather v${version} — 除役電子紙（Kindle / Kobo）氣象看板系統

用法:
  npx reink-weather [command] [options]

指令:
  start                 啟動 API 伺服器與 MUI 管理後台（省略指令時之預設動作）
  standalone <cmd>      Kobo / Kindle Standalone 無伺服器模式（preflight / deploy / sync-schedule / status / restore）
  kindle <cmd>          Kindle USB/SSH 推圖與控制（push / watch / kiosk / restore / status）
  help                  顯示說明

常用範例:
  npx reink-weather
  npx reink-weather --port 3000 --data-dir ~/.reink-weather
  npx reink-weather standalone preflight --driver kindle --host kindle-usb
  npx reink-weather standalone deploy --driver kindle --host kindle-usb --location tw-taipei-daan
  npx reink-weather standalone sync-schedule --driver kindle --host kindle-usb
  npx reink-weather standalone restore --driver kindle --host kindle-usb
  npx reink-weather kindle status --host kindle-usb

進階選項:
  -h, --help            顯示說明（搭配子指令可檢視該指令完整選項）
  -v, --version         顯示版本號

提示:
  - 預設將 SQLite 資料庫與設定存於 ~/.reink-weather（可透過 --data-dir 或 REINK_DATA_DIR 調整）
  - 免 API Key 即可使用 Open-Meteo；如需整合中央氣象署，直接於網頁後台「氣象來源」貼上免費授權碼即可（免重啟；亦支援 .env 設定 CWA_API_KEY）
`);
}

export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const { positionals, flags } = parseCliArgs(argv);
  const version = readPackageVersion();
  const topCommand = positionals[0];

  if (!topCommand && getBooleanFlag(flags, 'version')) {
    console.log(version);
    return;
  }

  if (!topCommand && getBooleanFlag(flags, 'help')) {
    printRootUsage(version);
    return;
  }

  if (topCommand === 'help') {
    const target = positionals[1];
    if (target === 'standalone') {
      await runStandaloneCommand('help', flags);
      return;
    }
    if (target === 'kindle') {
      await runKindleCommand('help', flags);
      return;
    }
    if (target === 'start') {
      await runStartCommand({ ...flags, help: true });
      return;
    }
    printRootUsage(version);
    return;
  }

  if (!topCommand || topCommand === 'start') {
    await runStartCommand(flags);
    return;
  }

  if (topCommand === 'standalone') {
    await runStandaloneCommand(positionals[1], flags);
    return;
  }

  if (topCommand === 'kindle') {
    await runKindleCommand(positionals[1], flags);
    return;
  }

  console.error(`未知指令：${topCommand}\n`);
  printRootUsage(version);
  process.exitCode = 1;
}

export async function runCliMain(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  try {
    await runCli(argv);
  } catch (error: unknown) {
    if (
      error &&
      typeof error === 'object' &&
      'details' in error &&
      error.details &&
      typeof error.details === 'object' &&
      'preflight' in error.details &&
      error.details.preflight
    ) {
      printPreflightReport(error.details.preflight as StandalonePreflightResponse);
    }
    console.error('\n[reink-weather] 錯誤：', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
