import { CWA_PROVIDER_ID } from '@weather/core';
import type { ProviderApiKeySource, ProviderConfig } from '@weather/shared';
import type { WeatherDatabase } from '../db/index.js';

export interface ResolvedProviderApiKeyState {
  readonly requiresApiKey: boolean;
  readonly apiKeyConfigured: boolean;
  readonly apiKeySource: ProviderApiKeySource;
  readonly apiKeyHint?: string;
  readonly hasStoredApiKey: boolean;
  readonly envApiKeyConfigured: boolean;
  /** 實際生效的金鑰（僅供後端呼叫外部 API 或裝置佈署使用，絕不可序列化回傳給前端） */
  readonly effectiveKey: string;
}

/** 判斷指定氣象來源是否支援／需要 API Key */
export function providerRequiresApiKey(providerId: string): boolean {
  return providerId === CWA_PROVIDER_ID;
}

/** 產生安全遮罩提示（僅保留固定前綴與最多末 4 碼，避免暴露敏感金鑰） */
export function maskProviderApiKey(rawKey: string | undefined): string | undefined {
  const trimmed = rawKey?.trim() ?? '';
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.length <= 4) {
    return '****';
  }
  const tail = trimmed.slice(-4);
  if (trimmed.startsWith('CWA-') && trimmed.length >= 10) {
    return `CWA-****${tail}`;
  }
  return `****${tail}`;
}

/**
 * 解析指定 Provider 的 API Key 狀態。
 * 優先順序：資料庫儲存之網頁後台金鑰（database）> 環境變數（env）> 未設定（none）。
 */
export function resolveProviderApiKeyState(
  db: Pick<WeatherDatabase, 'providerConfigs'> | undefined,
  providerId: string,
  getEnvCwaApiKey: () => string = () => process.env.CWA_API_KEY?.trim() ?? '',
): ResolvedProviderApiKeyState {
  if (!providerRequiresApiKey(providerId)) {
    return {
      requiresApiKey: false,
      apiKeyConfigured: false,
      apiKeySource: 'none',
      hasStoredApiKey: false,
      envApiKeyConfigured: false,
      effectiveKey: '',
    };
  }

  const storedKey = db?.providerConfigs.getApiKey(providerId)?.trim() ?? '';
  const envKey = getEnvCwaApiKey().trim();

  let effectiveKey = '';
  let apiKeySource: ProviderApiKeySource = 'none';
  if (storedKey.length > 0) {
    effectiveKey = storedKey;
    apiKeySource = 'database';
  } else if (envKey.length > 0) {
    effectiveKey = envKey;
    apiKeySource = 'env';
  }

  const apiKeyHint = maskProviderApiKey(effectiveKey);
  return {
    requiresApiKey: true,
    apiKeyConfigured: effectiveKey.length > 0,
    apiKeySource,
    ...(apiKeyHint !== undefined ? { apiKeyHint } : {}),
    hasStoredApiKey: storedKey.length > 0,
    envApiKeyConfigured: envKey.length > 0,
    effectiveKey,
  };
}

/** 取得目前實際生效的 CWA API Key（網頁後台資料庫設定優先於 CWA_API_KEY 環境變數） */
export function resolveEffectiveCwaApiKey(
  db: Pick<WeatherDatabase, 'providerConfigs'> | undefined,
  getEnvCwaApiKey?: () => string,
): string {
  return resolveProviderApiKeyState(db, CWA_PROVIDER_ID, getEnvCwaApiKey).effectiveKey;
}

/** 為 API 回應中的 ProviderConfig 附加遮罩後的金鑰設定狀態（絕不包含明文金鑰） */
export function enrichProviderConfig(
  db: Pick<WeatherDatabase, 'providerConfigs'>,
  config: ProviderConfig,
  getEnvCwaApiKey?: () => string,
): ProviderConfig {
  const state = resolveProviderApiKeyState(db, config.providerId, getEnvCwaApiKey);
  if (!state.requiresApiKey) {
    return {
      ...config,
      requiresApiKey: false,
    };
  }

  return {
    ...config,
    requiresApiKey: true,
    apiKeyConfigured: state.apiKeyConfigured,
    apiKeySource: state.apiKeySource,
    ...(state.apiKeyHint !== undefined ? { apiKeyHint: state.apiKeyHint } : {}),
    hasStoredApiKey: state.hasStoredApiKey,
    envApiKeyConfigured: state.envApiKeyConfigured,
  };
}
