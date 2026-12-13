import type { LocationRef, ProviderConfig } from '@weather/shared';
import {
  createDefaultProviderConfig,
  type ProviderFetchOutcome,
  type WeatherProvider,
} from './provider.js';

export interface EligibleProviderEntry {
  provider: WeatherProvider;
  config: ProviderConfig;
}

export interface FetchProvidersOptions {
  /** 各 Provider 的執行期設定（未提供者依預設值啟用，weight = 1.0） */
  configs?: readonly ProviderConfig[];
  /** 共用的中止／逾時訊號，會轉傳至各 Provider 的 fetchForecast */
  signal?: AbortSignal;
}

export interface ProviderOutcomeSummary {
  total: number;
  succeeded: string[];
  failed: Array<{ providerId: string; error: string }>;
  /** 至少一個來源成功，且至少一個來源失敗（已觸發優雅降級） */
  degraded: boolean;
}

function extractErrorMessage(reason: unknown): string {
  if (reason instanceof Error) {
    return reason.message || reason.name;
  }
  return String(reason);
}

/**
 * 依 ProviderConfig（enabled）與 supportsLocation(location) 篩選本次可執行的氣象來源。
 */
export function getEligibleProviders(
  providers: readonly WeatherProvider[],
  location: LocationRef,
  configs?: readonly ProviderConfig[],
): EligibleProviderEntry[] {
  const configMap = new Map<string, ProviderConfig>();
  if (configs) {
    for (const config of configs) {
      configMap.set(config.providerId, config);
    }
  }

  const eligible: EligibleProviderEntry[] = [];
  for (const provider of providers) {
    const config = configMap.get(provider.id) ?? createDefaultProviderConfig(provider);
    if (!config.enabled) {
      continue;
    }
    if (!provider.supportsLocation(location)) {
      continue;
    }
    eligible.push({ provider, config });
  }

  return eligible;
}

/**
 * 並行向所有符合條件的氣象來源抓取預報，並以 Promise.allSettled 進行故障隔離。
 * 單一來源失敗不會拋出中斷整體流程，而是於結果陣列中保留 error 供降級評估與日誌追蹤。
 */
export async function fetchForecastFromProviders(
  providers: readonly WeatherProvider[],
  location: LocationRef,
  options: FetchProvidersOptions = {},
): Promise<ProviderFetchOutcome[]> {
  const eligible = getEligibleProviders(providers, location, options.configs);
  if (eligible.length === 0) {
    return [];
  }

  const settled = await Promise.allSettled(
    eligible.map(({ provider }) => provider.fetchForecast(location, options.signal)),
  );

  return settled.map((result, index): ProviderFetchOutcome => {
    const entry = eligible[index]!;
    if (result.status === 'fulfilled') {
      return {
        providerId: entry.provider.id,
        ok: true,
        slots: result.value,
      };
    }
    return {
      providerId: entry.provider.id,
      ok: false,
      error: extractErrorMessage(result.reason),
    };
  });
}

/** 彙整各來源抓取狀態，方便上層記錄 lastError 或判斷是否降級 */
export function summarizeProviderOutcomes(
  outcomes: readonly ProviderFetchOutcome[],
): ProviderOutcomeSummary {
  const succeeded: string[] = [];
  const failed: Array<{ providerId: string; error: string }> = [];

  for (const outcome of outcomes) {
    if (outcome.ok) {
      succeeded.push(outcome.providerId);
    } else {
      failed.push({ providerId: outcome.providerId, error: outcome.error });
    }
  }

  return {
    total: outcomes.length,
    succeeded,
    failed,
    degraded: succeeded.length > 0 && failed.length > 0,
  };
}
