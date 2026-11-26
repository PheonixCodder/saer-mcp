import { getSaerPage, SAER_UMRAH_URL, withBrowserPageLock } from "../chrome.js";
import { logger } from "../logger.js";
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

export async function saerApiJson<T>(
  apiPath: string,
  options?: { method?: "GET" | "POST"; body?: unknown },
): Promise<T> {
  assertReadOnlyApiPath(apiPath);
  const method = options?.method ?? "GET";

  return withBrowserPageLock(async () => {
    const page = await getSaerPage(SAER_UMRAH_URL);
    const session = await inspectSessionOnPage(page, { allowAutoLogin: true });
    if (!session.signedIn) {
      throw new Error(
        "SAER.PK session is not signed in. Run `npm run login` and complete manual 2FA sign-in in Chrome (:9335).",
      );
    }

    const result = await page.evaluate(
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

        let res = await doFetch();
        if (res.status === 401) {
          const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
            method: "POST",
            credentials: "include",
          }).catch(() => null);
          if (refreshRes?.ok) {
            const refreshed = (await refreshRes.json().catch(() => null)) as {
              access_token?: string;
            } | null;
            if (refreshed?.access_token) {
              localStorage.setItem("access_token", refreshed.access_token);
            }
            res = await doFetch();
          }
        }

        const text = await res.text();
        return { ok: res.ok, status: res.status, text };
      },
      {
        baseUrl: SAER_API_BASE,
        path: apiPath,
        httpMethod: method,
        payload: options?.body,
      },
    );

    if (!result.ok) {
      logger.warn("SAER.PK read-only API returned non-OK", {
        apiPath,
        status: result.status,
      });
      throw new Error(
        `SAER.PK API ${method} ${apiPath} failed with HTTP ${result.status}.`,
      );
    }

    return JSON.parse(result.text) as T;
  });
}

/**
 * Fetches multiple read-only SAER.PK API paths in a single browser lock + single session check
 * with bounded in-browser concurrency (6 at a time), cutting 40-flight 512-row expansion from minutes to ~3s.
 */
export async function saerApiJsonBatch<T>(
  apiPaths: string[],
  concurrency: number = 6,
): Promise<(T | null)[]> {
  for (const p of apiPaths) {
    assertReadOnlyApiPath(p);
  }
  if (apiPaths.length === 0) return [];

  return withBrowserPageLock(async () => {
    const page = await getSaerPage(SAER_UMRAH_URL);
    const session = await inspectSessionOnPage(page, { allowAutoLogin: true });
    if (!session.signedIn) {
      throw new Error(
        "SAER.PK session is not signed in. Run `npm run login` and complete manual 2FA sign-in in Chrome (:9335).",
      );
    }

    const rawResults = await page.evaluate(
      async ({
        baseUrl,
        paths,
        batchSize,
      }: {
        baseUrl: string;
        paths: string[];
        batchSize: number;
      }) => {
        const token = localStorage.getItem("access_token") ?? "";
        const headers: Record<string, string> = token
          ? { Authorization: `Bearer ${token}` }
          : {};
        const out: (string | null)[] = new Array(paths.length).fill(null);

        for (let i = 0; i < paths.length; i += batchSize) {
          const slice = paths.slice(i, i + batchSize);
          const chunk = await Promise.all(
            slice.map(async (p) => {
              try {
                const res = await fetch(`${baseUrl}${p}`, { headers });
                if (!res.ok) return null;
                return await res.text();
              } catch {
                return null;
              }
            }),
          );
          for (let j = 0; j < chunk.length; j++) {
            out[i + j] = chunk[j] ?? null;
          }
        }
        return out;
      },
      { baseUrl: SAER_API_BASE, paths: apiPaths, batchSize: Math.max(1, concurrency) },
    );

    return rawResults.map((text) => {
      if (!text) return null;
      try {
        return JSON.parse(text) as T;
      } catch {
        return null;
      }
    });
  });
}
