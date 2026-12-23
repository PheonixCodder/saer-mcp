import {
  SAER_API_BASE,
  SaerHttpClient,
  assertReadOnlyApiPath,
  type SaerBatchItemResult,
  type SaerClientOptions,
  type SaerSessionHealthSnapshot,
} from "./client.js";

export { SAER_API_BASE, assertReadOnlyApiPath };
export type { SaerBatchItemResult, SaerClientOptions, SaerSessionHealthSnapshot };

let defaultClient: SaerHttpClient = new SaerHttpClient();

export function getDefaultSaerClient(): SaerHttpClient {
  return defaultClient;
}

export function setDefaultSaerClient(client: SaerHttpClient): void {
  defaultClient = client;
}

export function configureDefaultSaerClient(options?: SaerClientOptions): SaerHttpClient {
  defaultClient = new SaerHttpClient(options);
  return defaultClient;
}

export function resetDefaultSaerClient(): void {
  defaultClient = new SaerHttpClient();
}

export async function saerApiJson<T>(
  apiPath: string,
  options?: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  return defaultClient.requestJson<T>(apiPath, options);
}

/**
 * Fetches multiple read-only SAER.PK API paths strictly sequentially (`concurrency = 1`)
 * via pure direct HTTP (`CONST-SYNC-02`). Distinguishes `HTTP 404` flight churn cleanly
 * from transient errors via `saerApiJsonBatchDetailed`.
 */
export async function saerApiJsonBatchDetailed<T>(
  apiPaths: readonly string[],
  options?: { signal?: AbortSignal },
): Promise<SaerBatchItemResult<T>[]> {
  return defaultClient.requestJsonBatchDetailed<T>(apiPaths, options);
}

export async function saerApiJsonBatch<T>(
  apiPaths: string[],
  _concurrency: number = 1,
  options?: { signal?: AbortSignal },
): Promise<(T | null)[]> {
  const detailed = await defaultClient.requestJsonBatchDetailed<T>(
    apiPaths,
    options,
  );
  return detailed.map((item) => (item.ok ? item.data : null));
}
