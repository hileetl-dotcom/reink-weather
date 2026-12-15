import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { CwaProvider, CWA_PROVIDER_ID, OpenMeteoProvider } from '@weather/core';
import type { ProviderApiKeySource } from '@weather/shared';
import { createApp, resolveWebDistDir } from './app.js';
import { createSynthesisEngineFromConfig, loadWeatherAppConfig } from './config.js';
import { createWeatherDatabase } from './db/index.js';
import { DatabaseMaintenanceService } from './services/database-maintenance.js';
import { EinkDeviceController, type StandaloneAssetPaths } from './services/eink/index.js';
import { ForecastService } from './services/forecast-service.js';
import { discoverSuggestedServerUrls } from './services/kindle-pull-schedule.js';
import {
  resolveEffectiveCwaApiKey,
  resolveProviderApiKeyState,
} from './services/provider-secrets.js';

export interface StartApiServerOptions {
  port?: number;
  hostname?: string;
  databasePath?: string;
  /** 覆寫前端靜態檔目錄；未提供時依 WEB_DIST_DIR 或預設路徑推算 */
  webDistDir?: string;
  /** 當未指定 webDistDir 且 WEB_DIST_DIR 未設定時的預設靜態檔目錄 */
  defaultWebDistDir?: string;
  corsOrigin?: string | string[] | boolean;
  standaloneAssetPaths?: Partial<StandaloneAssetPaths>;
  /** 依序檢查並載入 .env 檔案（僅載入第一個存在者，或 loadAllEnvFiles=true 時依序載入） */
  envFiles?: readonly string[];
  /** 是否依序載入所有存在的 envFiles（不覆蓋已存在的 process.env），預設 false */
  loadAllEnvFiles?: boolean;
  loggerPrefix?: string;
  installSignalHandlers?: boolean;
}

export interface StartedApiServer {
  readonly port: number;
  readonly hostname: string;
  readonly databasePath: string;
  readonly webDistDir?: string;
  readonly cwaApiKeySource: ProviderApiKeySource;
  close(): Promise<void>;
}

export function loadEnvFilesIfPresent(
  candidates: readonly string[],
  options: { loadAll?: boolean } = {},
): string[] {
  if (typeof process.loadEnvFile !== 'function') {
    return [];
  }

  const loaded: string[] = [];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      loaded.push(candidate);
      if (!options.loadAll) {
        break;
      }
    }
  }
  return loaded;
}

export function parseCorsOrigin(raw: string | undefined): string | string[] | boolean {
  if (!raw || raw.trim() === '') {
    return true;
  }
  const trimmed = raw.trim();
  if (trimmed === 'false') {
    return false;
  }
  if (trimmed === '*' || trimmed === 'true') {
    return true;
  }
  const origins = trimmed
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return origins.length === 1 ? origins[0]! : origins;
}

export function startApiServer(options: StartApiServerOptions = {}): Promise<StartedApiServer> {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const envCandidates = options.envFiles ?? [
    resolve(process.cwd(), '.env'),
    resolve(currentDir, '../../../.env'),
  ];
  loadEnvFilesIfPresent(envCandidates, { loadAll: options.loadAllEnvFiles });

  const appConfig = loadWeatherAppConfig(process.env);
  const port = options.port ?? Number(process.env.PORT ?? 3000);
  const hostname = options.hostname?.trim() || process.env.HOST?.trim() || '0.0.0.0';
  const db = createWeatherDatabase({ path: options.databasePath ?? process.env.DATABASE_PATH });
  const resolveCwaApiKey = (): string => resolveEffectiveCwaApiKey(db);
  const providers = [
    new CwaProvider({
      apiKey: resolveCwaApiKey,
      townshipForecastMode: appConfig.cwaTownshipMode,
    }),
    new OpenMeteoProvider({
      model: appConfig.openMeteo.model,
      drizzleMaxMm: appConfig.openMeteo.drizzleMaxMm,
    }),
  ];
  const synthesisEngine = createSynthesisEngineFromConfig(appConfig);
  const forecastService = new ForecastService({
    db,
    providers,
    synthesisEngine,
    smartDayFocus: appConfig.synthesis.smartDayFocus,
  });
  const einkDeviceController = new EinkDeviceController({
    db,
    forecastService,
    standalone: {
      ...(options.standaloneAssetPaths ? { assetPaths: options.standaloneAssetPaths } : {}),
      serverCwaApiKey: resolveCwaApiKey,
      openMeteoModel: appConfig.openMeteo.model,
      openMeteoDrizzleMaxMm: appConfig.openMeteo.drizzleMaxMm,
      switchToTomorrowHour: appConfig.synthesis.smartDayFocus.switchToTomorrowHour,
      overnightEndHour: appConfig.synthesis.smartDayFocus.overnightEndHour,
    },
  });
  einkDeviceController.startScheduler();
  const maintenanceService = new DatabaseMaintenanceService({
    db,
    scheduleEventRetentionDays: appConfig.maintenance.scheduleEventRetentionDays,
  });
  maintenanceService.start();

  const webDistDir =
    options.webDistDir !== undefined
      ? resolveWebDistDir({
          envValue: options.webDistDir,
          defaultDir: options.webDistDir,
        })
      : resolveWebDistDir({
          envValue: process.env.WEB_DIST_DIR,
          defaultDir: options.defaultWebDistDir ?? resolve(currentDir, '../../web/dist'),
        });

  const app = createApp({
    db,
    providers,
    synthesisEngine,
    corsOrigin: options.corsOrigin ?? parseCorsOrigin(process.env.CORS_ORIGIN),
    einkDeviceController,
    webDistDir,
  });

  const loggerPrefix = options.loggerPrefix ?? '[@weather/api]';
  const installSignalHandlers = options.installSignalHandlers ?? true;

  return new Promise<StartedApiServer>((resolveStarted, rejectStarted) => {
    let closed = false;
    let sigintHandler: (() => void) | undefined;
    let sigtermHandler: (() => void) | undefined;

    const cleanupSignals = (): void => {
      if (sigintHandler) {
        process.off('SIGINT', sigintHandler);
        sigintHandler = undefined;
      }
      if (sigtermHandler) {
        process.off('SIGTERM', sigtermHandler);
        sigtermHandler = undefined;
      }
    };

    const server = serve(
      {
        fetch: app.fetch,
        port,
        hostname,
      },
      (info) => {
        const lanUrls = discoverSuggestedServerUrls(info.port);
        const lanHint = lanUrls.length > 0 ? ` | LAN: ${lanUrls.join(', ')}` : '';
        const retentionHint =
          appConfig.maintenance.scheduleEventRetentionDays > 0
            ? `${appConfig.maintenance.scheduleEventRetentionDays}d`
            : 'disabled';
        const webHint = webDistDir ? `enabled (${webDistDir})` : 'disabled';
        console.log(
          `${loggerPrefix} listening on http://localhost:${info.port} (bind: ${hostname}${lanHint}, db: ${db.path}, web: ${webHint}, manual event retention: ${retentionHint})`,
        );

        const close = (): Promise<void> => {
          if (closed) {
            return Promise.resolve();
          }
          closed = true;
          cleanupSignals();
          maintenanceService.stop();
          einkDeviceController.stopScheduler();
          return new Promise<void>((resolveClose) => {
            server.close(() => {
              db.close();
              resolveClose();
            });
          });
        };

        if (installSignalHandlers) {
          const shutdown = (signal: string): void => {
            console.log(`${loggerPrefix} received ${signal}, shutting down...`);
            void close().then(() => {
              process.exit(0);
            });
          };
          sigintHandler = () => shutdown('SIGINT');
          sigtermHandler = () => shutdown('SIGTERM');
          process.on('SIGINT', sigintHandler);
          process.on('SIGTERM', sigtermHandler);
        }

        const cwaApiKeySource = resolveProviderApiKeyState(db, CWA_PROVIDER_ID).apiKeySource;
        resolveStarted({
          port: info.port,
          hostname,
          databasePath: db.path,
          ...(webDistDir ? { webDistDir } : {}),
          cwaApiKeySource,
          close,
        });
      },
    );

    server.on('error', (error) => {
      cleanupSignals();
      maintenanceService.stop();
      einkDeviceController.stopScheduler();
      db.close();
      rejectStarted(error);
    });
  });
}
