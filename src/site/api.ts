import type { Page } from "playwright-core";
import { getSaerPage, SAER_UMRAH_URL, withBrowserPageLock } from "../chrome.js";
import { logger } from "../logger.js";
import {
  assertSaerCircuitClosed,
  detectChallengeResponse,
  isCircuitBreakerStatus,
  isDeepFlightPath,
  markSaerRequestCompleted,
  tripSaerCircuitBreaker,
  waitForSaerPacingSlot,
} from "./pacing.js";
import { inspectSessionOnPage } from "./session.js";

export const SAER_API_BASE = "https://api.saer.pk";

/**
 * Hardcoded read-only API allowlist (CONST-SEC-01).
 * Any mutation path (/book, /send-to-desk, /cancel, /pay-ledger, /deposits, /bank-accounts, /profile)
 * is structurally rejected before reaching the browser.
 */
const ALLOWED_READONLY_PATHS: readonly RegExp[] = [
  /^\/api\/finance\/reports\/agency-balance$/,
  /^\/api\/agencies\/me\/markup$/,
  /^\/api\/public-packages\/flight-board(?:\?.*)?$/,
  /^\/api\/public-packages\/flight-board\/match$/,
  /^\/api\/public-packages\/search$/,
  /^\/api\/flights\/agency(?:\?.*)?$/,
  /^\/api\/others\/flight-iata(?:\?.*)?$/,
  /^\/api\/flight-search\/render-(?:pdf|image)$/,
];

export function assertReadOnlyApiPath(apiPath: string): void {
  const allowed = ALLOWED_READONLY_PATHS.some((re) => re.test(apiPath));
  if (!allowed) {
    throw new Error(
      `CONST-SEC-01 violation: API path "${apiPath}" is not on the read-only allowlist.`,
    );
  }
}

interface RawPageFetchResult {
  ok: boolean;
  status: number;
  text: string;
  cfMitigated?: string;
  networkError?: string;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("SAER.PK request aborted by caller.");
  }
}

/**
 * Executes a single paced read-only SAER.PK API request on an authenticated browser Page.
 * Performs at most one `401` `/api/auth/refresh` recovery (propagating any `429/403/5xx` or HTML challenge
 * on refresh directly to the breaker) and ZERO retries on breaker statuses or challenges (`CONST-SYNC-02`).
 */
async function executeSinglePacedFetch(
  page: Page,
  apiPath: string,
  options?: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal },
): Promise<RawPageFetchResult> {
  throwIfAborted(options?.signal);
  assertSaerCircuitClosed();
  const method = options?.method ?? "GET";
  await waitForSaerPacingSlot(
    isDeepFlightPath(apiPath) ? "deep_flight" : "standard",
    undefined,
    options?.signal,
  );
  throwIfAborted(options?.signal);

  let result: RawPageFetchResult;
  try {
    result = await page.evaluate(
      async ({
        baseUrl,
        path,
        httpMethod,
        payload,
      }: {
        baseUrl: string;
        path: string;
        httpMethod: string;
        payload: unknown;
      }) => {
        const doFetch = async () => {
          const token = localStorage.getItem("access_token") ?? "";
          const headers: Record<string, string> = {};
          if (token) headers["Authorization"] = `Bearer ${token}`;
          if (payload !== undefined) headers["Content-Type"] = "application/json";
          return fetch(`${baseUrl}${path}`, {
            method: httpMethod,
            headers,
            body: payload !== undefined ? JSON.stringify(payload) : undefined,
          });
        };

        try {
          let res = await doFetch();
          if (res.status === 401) {
            const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
              method: "POST",
              credentials: "include",
            }).catch(() => null);
            if (refreshRes) {
              const refreshCf = refreshRes.headers?.get?.("cf-mitigated") ?? undefined;
              const refreshText = await refreshRes.text().catch(() => "");
              if (!refreshRes.ok) {
                return {
                  ok: false,
                  status: refreshRes.status,
                  text: refreshText,
                  ...(refreshCf ? { cfMitigated: refreshCf } : {}),
                };
              }
              try {
                const refreshed = JSON.parse(refreshText) as {
                  access_token?: string;
                } | null;
                if (refreshed?.access_token) {
                  localStorage.setItem("access_token", refreshed.access_token);
                  res = await doFetch();
                } else {
                  return {
                    ok: false,
                    status: 401,
                    text: refreshText,
                    ...(refreshCf ? { cfMitigated: refreshCf } : {}),
                  };
                }
              } catch {
                return {
                  ok: false,
                  status: refreshRes.status,
                  text: refreshText,
                  ...(refreshCf ? { cfMitigated: refreshCf } : {}),
                };
              }
            }
          }

          const cfMitigated = res.headers?.get?.("cf-mitigated") ?? undefined;
          const text = await res.text();
          return {
            ok: res.ok,
            status: res.status,
            text,
            ...(cfMitigated ? { cfMitigated } : {}),
          };
        } catch (err: unknown) {
          return {
            ok: false,
            status: 0,
            text: "",
            networkError: err instanceof Error ? err.message : String(err),
          };
        }
      },
      {
        baseUrl: SAER_API_BASE,
        path: apiPath,
        httpMethod: method,
        payload: options?.body,
      },
    );
  } finally {
    markSaerRequestCompleted();
  }

  if (isCircuitBreakerStatus(result.status)) {
    throw tripSaerCircuitBreaker({
      status: result.status,
      apiPath,
      reason: `SAER.PK API ${method} ${apiPath} failed with HTTP ${result.status}.`,
    });
  }

  const challengeReason = detectChallengeResponse(result.text, result.cfMitigated);
  if (challengeReason) {
    throw tripSaerCircuitBreaker({
      status: "challenge",
      apiPath,
      reason: `SAER.PK API ${method} ${apiPath} intercepted by challenge: ${challengeReason}.`,
    });
  }

  return result;
}

export async function saerApiJson<T>(
  apiPath: string,
  options?: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  assertReadOnlyApiPath(apiPath);
  throwIfAborted(options?.signal);
  assertSaerCircuitClosed();
  const method = options?.method ?? "GET";

  return withBrowserPageLock(async () => {
    throwIfAborted(options?.signal);
    assertSaerCircuitClosed();
    const page = await getSaerPage(SAER_UMRAH_URL);
    const session = await inspectSessionOnPage(page, {
      allowAutoLogin: true,
      fetchApiMeta: false,
    });
    assertSaerCircuitClosed();
    if (!session.signedIn) {
      throw new Error(
        "SAER.PK session is not signed in. Run `npm run login` and complete manual 2FA sign-in in Chrome (:9335).",
      );
    }

    const result = await executeSinglePacedFetch(page, apiPath, options);
    if (!result.ok) {
      logger.warn("SAER.PK read-only API returned non-OK", {
        apiPath,
        status: result.status,
        ...(result.networkError ? { error: result.networkError } : {}),
      });
      throw new Error(
        result.networkError
          ? `SAER.PK API ${method} ${apiPath} failed: ${result.networkError}`
          : `SAER.PK API ${method} ${apiPath} failed with HTTP ${result.status}.`,
      );
    }

    return JSON.parse(result.text) as T;
  });
}

/**
 * Fetches multiple read-only SAER.PK API paths strictly sequentially (`concurrency = 1`)
 * under a single browser lock + single session check with human-jittered pacing (`CONST-SYNC-02`).
 * Caller `_concurrency > 1` values are intentionally ignored. Immediately aborts and throws on
 * `429/403/500/502-504/520-530`, HTML/Cloudflare challenge bodies, `401`, or caller abort signal (`E-067`).
 */
export async function saerApiJsonBatch<T>(
  apiPaths: string[],
  _concurrency: number = 1,
  options?: { signal?: AbortSignal },
): Promise<(T | null)[]> {
  for (const p of apiPaths) {
    assertReadOnlyApiPath(p);
  }
  throwIfAborted(options?.signal);
  assertSaerCircuitClosed();
  if (apiPaths.length === 0) return [];

  return withBrowserPageLock(async () => {
    throwIfAborted(options?.signal);
    assertSaerCircuitClosed();
    const page = await getSaerPage(SAER_UMRAH_URL);
    const session = await inspectSessionOnPage(page, {
      allowAutoLogin: true,
      fetchApiMeta: false,
    });
    assertSaerCircuitClosed();
    if (!session.signedIn) {
      throw new Error(
        "SAER.PK session is not signed in. Run `npm run login` and complete manual 2FA sign-in in Chrome (:9335).",
      );
    }

    const results: (T | null)[] = [];
    for (const apiPath of apiPaths) {
      throwIfAborted(options?.signal);
      const res = await executeSinglePacedFetch(page, apiPath, {
        method: "GET",
        signal: options?.signal,
      });

      if (res.status === 401) {
        throw new Error(
          `SAER.PK batch aborted at ${apiPath}: HTTP 401 unauthorized/session expired.`,
        );
      }

      if (/^\s*</.test(res.text)) {
        throw new Error(
          `SAER.PK batch aborted at ${apiPath}: unexpected HTML response (HTTP ${res.status}).`,
        );
      }

      if (!res.ok || !res.text) {
        logger.warn("SAER.PK sequential batch item returned non-OK", {
          apiPath,
          status: res.status,
          ...(res.networkError ? { error: res.networkError } : {}),
        });
        results.push(null);
        continue;
      }

      try {
        results.push(JSON.parse(res.text) as T);
      } catch {
        results.push(null);
      }
    }

    return results;
  });
}
