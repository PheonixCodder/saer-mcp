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

        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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

        for (let attempt = 0; res.status === 429 && attempt < 3; attempt++) {
          const retryHeader = Number(res.headers.get("retry-after"));
          const waitMs =
            Number.isFinite(retryHeader) && retryHeader > 0
              ? Math.min(retryHeader * 1000, 8000)
              : (attempt + 1) * 2000;
          await sleep(waitMs);
          res = await doFetch();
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
 * with a bounded in-browser worker pool (default 6, up to 10 for full-board 285+ flight scans).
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
        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const out: (string | null)[] = new Array(paths.length).fill(null);
        let nextIndex = 0;
        let globalCooldownUntil = 0;
        const workerCount = Math.min(batchSize, paths.length);

        const runWorker = async () => {
          while (nextIndex < paths.length) {
            const idx = nextIndex++;
            const p = paths[idx];
            if (!p) continue;
            try {
              const waitBefore = globalCooldownUntil - Date.now();
              if (waitBefore > 0) await sleep(waitBefore);

              let res = await fetch(`${baseUrl}${p}`, { headers });
              for (let attempt = 0; res.status === 429 && attempt < 6; attempt++) {
                const retryHeader = Number(res.headers.get("retry-after"));
                const baseWait =
                  Number.isFinite(retryHeader) && retryHeader > 0
                    ? Math.min(retryHeader * 1000, 15000)
                    : (attempt + 1) * 2500;
                globalCooldownUntil = Math.max(
                  globalCooldownUntil,
                  Date.now() + baseWait,
                );
                const jitter = Math.floor(Math.random() * 400);
                await sleep(Math.max(baseWait, globalCooldownUntil - Date.now()) + jitter);
                res = await fetch(`${baseUrl}${p}`, { headers });
              }
              if (!res.ok) {
                out[idx] = null;
                continue;
              }
              out[idx] = await res.text();
              if (paths.length > 30) {
                await sleep(80);
              }
            } catch {
              out[idx] = null;
            }
          }
        };

        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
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
