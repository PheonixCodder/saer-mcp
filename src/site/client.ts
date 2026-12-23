import {
  DEFAULT_SAER_API_BASE,
  assertAllowedSaerApiBase,
  loadAccessTokenOverride,
  loadAutoLoginCredentials,
  type AutoLoginCredentials,
} from "../auth-vault.js";
import { logger, redactSecrets } from "../logger.js";
import {
  clearPersistedSaerSession,
  decodeSaerJwtPayload,
  getJwtExpiresAtIso,
  isAccessTokenUnexpired,
  isJwtExpiringSoon,
  loadPersistedSaerSession,
  loginSaerDirect,
  refreshSaerTokenDirect,
  savePersistedSaerSession,
  type PersistedSaerSession,
} from "./auth.js";
import {
  DEFAULT_COOLDOWN_DURATION_MS,
  TRANSIENT_RELOAD_DEFER_MS,
  assertSaerCircuitClosed,
  assertSaerQuotaAvailable,
  computeCooldownDurationMs,
  detectChallengeResponse,
  getActiveSaerNowFn,
  isCircuitBreakerStatus,
  isDeepFlightPath,
  isInSaerReloadWindow,
  markSaerRequestCompleted,
  parseRetryAfterMs,
  readSaerCooldownState,
  readSaerQuotaStatus,
  recordSaerQuotaUsage,
  runWithSaerLock,
  tripSaerCircuitBreaker,
  waitForSaerPacingSlot,
  SaerAuthExpiredError,
  SaerCooldownError,
  SaerNotFoundError,
  SaerTransientReloadError,
  type SaerPacerOptions,
  type SaerQuotaStatus,
} from "./pacing.js";

export const SAER_API_BASE = DEFAULT_SAER_API_BASE;

/**
 * Hardcoded strict read-only API allowlist (CONST-SEC-01 / SG-09).
 * Rejects all booking, order placement, send-to-desk, deposit, cancellation,
 * profile update, admin fare-offer, and ungranted GDS/POS paths before network I/O.
 */
const ALLOWED_READONLY_GET_PATHS: readonly RegExp[] = [
  /^\/api\/agencies\/me$/,
  /^\/api\/agencies\/me\/markup$/,
  /^\/api\/discounts\/[A-Za-z0-9_-]+$/,
  /^\/api\/finance\/reports\/agency-balance$/,
  /^\/api\/public-packages\/flight-board(?:\?.*)?$/,
  /^\/api\/flights\/agency(?:\?.*)?$/,
  /^\/api\/flights\/umrah-seats\/summary(?:\?.*)?$/,
  /^\/api\/others\/flight-iata(?:\?.*)?$/,
  /^\/api\/agency-notices\/my\/all$/,
  /^\/api\/bank-accounts\/(?:\?.*)?$/,
];

const ALLOWED_READONLY_POST_PATHS: readonly RegExp[] = [
  /^\/api\/public-packages\/flight-board\/match$/,
  /^\/api\/public-packages\/search$/,
  /^\/api\/public-packages\/hotel-stays$/,
  /^\/api\/umrah-orders\/quote$/,
  /^\/api\/flights\/seats$/,
];

export function assertReadOnlyApiPath(
  apiPath: string,
  method: "GET" | "POST" = "GET",
): void {
  const pathOnly = apiPath.trim();
  if (!pathOnly.startsWith("/api/") || pathOnly.includes("..")) {
    throw new Error(
      `CONST-SEC-01 violation: API path "${apiPath}" is malformed or outside /api/.`,
    );
  }
  const allowlist =
    method === "POST"
      ? ALLOWED_READONLY_POST_PATHS
      : [...ALLOWED_READONLY_GET_PATHS, ...ALLOWED_READONLY_POST_PATHS];
  const allowed = allowlist.some((re) => re.test(pathOnly));
  if (!allowed) {
    throw new Error(
      `CONST-SEC-01 violation: API ${method} path "${apiPath}" is not on the read-only allowlist.`,
    );
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("SAER.PK request aborted by caller.");
  }
}

export interface SaerClientOptions {
  apiBase?: string;
  credentials?: AutoLoginCredentials | null;
  accessToken?: string | null;
  sessionFilePath?: string | null;
  fetchImpl?: typeof fetch;
  pacing?: SaerPacerOptions;
  timeoutMs?: number;
}

export interface SaerSessionHealthSnapshot {
  authenticated: boolean;
  authMode: "bearer_jwt";
  sessionExpiresAtIso: string | null;
  requiresOperatorLogin: boolean;
  agencyName: string | null;
  agencyId: string | null;
  discountGroupId: string | null;
  commissionGroupId: string | null;
  quota: SaerQuotaStatus;
  inReloadWindow: boolean;
}

export interface SaerBatchItemResult<T> {
  apiPath: string;
  ok: boolean;
  status: number;
  notFound: boolean;
  data: T | null;
  error?: string;
}

/**
 * Pure Node 22 direct HTTP client for `https://api.saer.pk` (Spec 0070 / SG-02, SG-03, SG-17).
 * Eliminates Chrome CDP background-tab stalls while preserving strict `concurrency = 1`,
 * rolling hourly request caps, Bearer-to-Bearer JWT rotation, and `:59..:03` `502` `transient_reload`.
 */
function assertOfflineTestGuard(
  fetchFn: typeof fetch,
  explicitFetchImpl: typeof fetch | undefined,
  url: string,
): void {
  if (!process.env.VITEST) return;
  if (explicitFetchImpl) return;
  const maybeMock = fetchFn as unknown as { mock?: unknown };
  if (maybeMock && typeof maybeMock === "object" && "mock" in maybeMock) return;
  if (/^https?:\/\/(?:[^/]+\.)?saer\.pk(?:\/|$|:)/i.test(url)) {
    throw new Error(
      `Offline test guard: refusing unmocked live HTTP request to "${url}" inside VITEST.`,
    );
  }
}

export class SaerHttpClient {
  private readonly explicitFetchImpl?: typeof fetch;
  private readonly pacing?: SaerPacerOptions;
  private readonly timeoutMs: number;
  private readonly explicitApiBase?: string;
  private readonly explicitCredentials?: AutoLoginCredentials | null;
  private readonly explicitAccessToken?: string | null;
  private readonly sessionFile?: string | null;
  private session: PersistedSaerSession | null = null;
  private requiresOperatorLogin = false;

  constructor(options?: SaerClientOptions) {
    this.explicitFetchImpl = options?.fetchImpl;
    this.pacing = options?.pacing;
    this.timeoutMs = options?.timeoutMs ?? 45_000;
    this.explicitApiBase = options?.apiBase
      ? assertAllowedSaerApiBase(options.apiBase)
      : undefined;
    this.explicitCredentials = options?.credentials;
    this.explicitAccessToken = options?.accessToken;
    this.sessionFile = options?.sessionFilePath;

    if (this.explicitAccessToken) {
      this.session = this.buildSessionFromRawToken(this.explicitAccessToken);
    }
  }

  private resolveFetch(): typeof fetch {
    return this.explicitFetchImpl ?? globalThis.fetch;
  }

  private nowMs(): number {
    return getActiveSaerNowFn(this.pacing)();
  }

  private resolveCredentials(): AutoLoginCredentials | null {
    if (this.explicitCredentials !== undefined) return this.explicitCredentials;
    return loadAutoLoginCredentials();
  }

  private resolveApiBase(): string {
    if (this.explicitApiBase) return this.explicitApiBase;
    const creds = this.resolveCredentials();
    return creds?.apiBase ?? DEFAULT_SAER_API_BASE;
  }

  private shouldUseSessionFile(): boolean {
    if (this.sessionFile === null) return false;
    if (typeof this.sessionFile === "string" && this.sessionFile.trim()) {
      return true;
    }
    return !process.env.VITEST;
  }

  private buildSessionFromRawToken(token: string): PersistedSaerSession {
    const decoded = decodeSaerJwtPayload(token);
    return {
      accessToken: token.trim(),
      expiresAtIso: getJwtExpiresAtIso(token),
      agencyName: decoded?.agency_name ?? null,
      agencyId: decoded?.agency_id ?? null,
      organizationId: decoded?.organization_id ?? null,
      discountGroupId: decoded?.discount_group_id ?? null,
      commissionGroupId: null,
      updatedAtIso: new Date(this.nowMs()).toISOString(),
    };
  }

  private currentSecrets(): string[] {
    const out: string[] = [];
    const creds = this.resolveCredentials();
    if (creds) {
      out.push(creds.email, creds.password);
    }
    if (this.session?.accessToken) {
      out.push(this.session.accessToken);
    }
    return out;
  }

  private persistSession(next: PersistedSaerSession): void {
    this.session = next;
    this.requiresOperatorLogin = false;
    if (this.shouldUseSessionFile()) {
      savePersistedSaerSession(next, this.sessionFile ?? undefined);
    }
  }

  public clearSession(): void {
    this.session = null;
    if (this.shouldUseSessionFile()) {
      clearPersistedSaerSession(this.sessionFile ?? undefined);
    }
  }

  private loadInitialSessionIfUnset(): void {
    if (this.session) return;
    if (this.shouldUseSessionFile()) {
      const persisted = loadPersistedSaerSession(this.sessionFile ?? undefined);
      if (persisted) {
        this.session = persisted;
        return;
      }
    }
    if (this.explicitAccessToken === undefined) {
      const envToken = loadAccessTokenOverride();
      if (envToken) {
        this.session = this.buildSessionFromRawToken(envToken);
      }
    }
  }

  /**
   * Ensures an unexpired Bearer JWT is ready in RAM.
   * - Proactively rotates via `POST /api/auth/refresh` (with `Authorization: Bearer`) when `exp - now <= 15m`.
   * - Falls back to single-shot `POST /api/agencies/unified-login` when no valid token exists.
   */
  public async ensureAuthenticated(options?: {
    forceLogin?: boolean;
    signal?: AbortSignal;
  }): Promise<{ session: PersistedSaerSession; freshlyAuthenticated: boolean }> {
    throwIfAborted(options?.signal);
    const nowMs = this.nowMs();
    assertSaerCircuitClosed(this.pacing?.cooldownFilePath, () => nowMs);

    this.loadInitialSessionIfUnset();

    if (
      !options?.forceLogin &&
      this.session &&
      isAccessTokenUnexpired(this.session.accessToken, nowMs)
    ) {
      if (isJwtExpiringSoon(this.session.accessToken, nowMs)) {
        const rotated = await refreshSaerTokenDirect(this.session.accessToken, {
          apiBase: this.resolveApiBase(),
          fetchImpl: this.resolveFetch(),
          pacing: this.pacing,
          timeoutMs: this.timeoutMs,
          signal: options?.signal,
        });
        if (rotated) {
          const updated: PersistedSaerSession = {
            ...this.session,
            accessToken: rotated.accessToken,
            expiresAtIso: rotated.expiresAtIso,
            updatedAtIso: new Date(this.nowMs()).toISOString(),
          };
          this.persistSession(updated);
          return { session: updated, freshlyAuthenticated: true };
        }
        // Refresh returned 401 -> fall through to single-shot unified-login
        this.clearSession();
      } else {
        return { session: this.session, freshlyAuthenticated: false };
      }
    }

    const creds = this.resolveCredentials();
    if (!creds) {
      this.requiresOperatorLogin = true;
      throw new SaerAuthExpiredError(
        "Missing SAER_EMAIL / SAER_PASSWORD in process.env or ~/.saer-mcp/.env (and no unexpired SAER_ACCESS_TOKEN).",
      );
    }

    try {
      const loggedIn = await loginSaerDirect(creds, {
        apiBase: this.resolveApiBase(),
        fetchImpl: this.resolveFetch(),
        pacing: this.pacing,
        timeoutMs: this.timeoutMs,
        signal: options?.signal,
      });
      this.persistSession(loggedIn);
      return { session: loggedIn, freshlyAuthenticated: true };
    } catch (err: unknown) {
      if (
        err instanceof SaerCooldownError &&
        err.failureKind === "totp_required"
      ) {
        this.requiresOperatorLogin = true;
      }
      throw err;
    }
  }

  private async executeSingleDirectRequest(
    apiPath: string,
    method: "GET" | "POST",
    token: string,
    options?: { body?: unknown; signal?: AbortSignal },
  ): Promise<{
    ok: boolean;
    status: number;
    text: string;
    headers: Headers;
  }> {
    throwIfAborted(options?.signal);
    const fullUrl = `${this.resolveApiBase()}${apiPath}`;
    const secrets = this.currentSecrets();

    return runWithSaerLock(async () => {
      throwIfAborted(options?.signal);
      const nowFn = getActiveSaerNowFn(this.pacing);
      assertSaerCircuitClosed(this.pacing?.cooldownFilePath, nowFn);
      assertSaerQuotaAvailable(apiPath, this.pacing);
      await waitForSaerPacingSlot(
        isDeepFlightPath(apiPath) ? "deep_flight" : "standard",
        this.pacing,
        options?.signal,
      );
      throwIfAborted(options?.signal);

      const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      const signal = options?.signal
        ? AbortSignal.any([timeoutSignal, options.signal])
        : timeoutSignal;

      const headers: Record<string, string> = {
        accept: "application/json, text/plain, */*",
        authorization: `Bearer ${token}`,
        origin: "https://agent.saer.pk",
        referer: "https://agent.saer.pk/",
        "user-agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      };
      if (options?.body !== undefined) {
        headers["content-type"] = "application/json";
      }

      let res: Response;
      let text: string;
      const fetchFn = this.resolveFetch();
      assertOfflineTestGuard(fetchFn, this.explicitFetchImpl, fullUrl);
      try {
        res = await fetchFn(fullUrl, {
          method,
          headers,
          body:
            options?.body !== undefined
              ? JSON.stringify(options.body)
              : undefined,
          redirect: "manual",
          signal,
        });
        text = await res.text();
      } catch (err: unknown) {
        if (options?.signal?.aborted) {
          throw options.signal.reason instanceof Error
            ? options.signal.reason
            : new Error("SAER.PK request aborted by caller.");
        }
        const rawMsg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `SAER.PK API ${method} ${apiPath} failed: ${redactSecrets(rawMsg, secrets)}`,
        );
      } finally {
        recordSaerQuotaUsage(apiPath, this.pacing);
        markSaerRequestCompleted(nowFn, this.pacing);
      }

      const nowMs = nowFn();

      // Structured :59..:03 HTTP 502 Uvicorn reload handling (ZERO retries, NO 60m WAF ban!)
      if (res.status === 502 && isInSaerReloadWindow(nowMs)) {
        throw new SaerTransientReloadError({
          apiPath,
          deferredUntilIso: new Date(
            nowMs + TRANSIENT_RELOAD_DEFER_MS,
          ).toISOString(),
          extraSecrets: secrets,
        });
      }

      if (isCircuitBreakerStatus(res.status)) {
        const retryAfterMs = parseRetryAfterMs(res.headers, nowMs);
        const retryAfterSeconds =
          retryAfterMs !== null ? Math.ceil(retryAfterMs / 1_000) : null;
        throw tripSaerCircuitBreaker({
          status: res.status,
          apiPath,
          reason: `SAER.PK API ${method} ${apiPath} failed with HTTP ${res.status}.`,
          durationMs: computeCooldownDurationMs(retryAfterMs),
          retryAfterSeconds,
          failureKind: "waf_cooldown",
          cooldownFile: this.pacing?.cooldownFilePath,
          nowFn,
          extraSecrets: secrets,
        });
      }

      const cfMitigated = res.headers.get("cf-mitigated");
      const challenge = detectChallengeResponse(text, cfMitigated);
      if (challenge) {
        throw tripSaerCircuitBreaker({
          status: "challenge",
          apiPath,
          reason: `SAER.PK API ${method} ${apiPath} intercepted by challenge: ${challenge}.`,
          durationMs: DEFAULT_COOLDOWN_DURATION_MS,
          failureKind: "waf_cooldown",
          cooldownFile: this.pacing?.cooldownFilePath,
          nowFn,
          extraSecrets: secrets,
        });
      }

      return { ok: res.ok, status: res.status, text, headers: res.headers };
    });
  }

  private async requestRawWithAuthRecovery(
    apiPath: string,
    method: "GET" | "POST",
    options?: { body?: unknown; signal?: AbortSignal },
  ): Promise<{ ok: boolean; status: number; text: string }> {
    assertReadOnlyApiPath(apiPath, method);
    throwIfAborted(options?.signal);

    const auth = await this.ensureAuthenticated({ signal: options?.signal });
    let res = await this.executeSingleDirectRequest(
      apiPath,
      method,
      auth.session.accessToken,
      options,
    );

    if (res.status === 401) {
      // Attempt at most 1 Bearer-to-Bearer refresh (`SG-03`)
      const rotated = await refreshSaerTokenDirect(auth.session.accessToken, {
        apiBase: this.resolveApiBase(),
        fetchImpl: this.resolveFetch(),
        pacing: this.pacing,
        timeoutMs: this.timeoutMs,
        signal: options?.signal,
      });

      if (rotated) {
        const updated: PersistedSaerSession = {
          ...auth.session,
          accessToken: rotated.accessToken,
          expiresAtIso: rotated.expiresAtIso,
          updatedAtIso: new Date(this.nowMs()).toISOString(),
        };
        this.persistSession(updated);
        res = await this.executeSingleDirectRequest(
          apiPath,
          method,
          updated.accessToken,
          options,
        );
      } else if (!auth.freshlyAuthenticated && this.resolveCredentials()) {
        // Stale cached session -> single-shot fresh unified-login
        this.clearSession();
        const reAuth = await this.ensureAuthenticated({
          forceLogin: true,
          signal: options?.signal,
        });
        res = await this.executeSingleDirectRequest(
          apiPath,
          method,
          reAuth.session.accessToken,
          options,
        );
      }

      if (res.status === 401) {
        this.clearSession();
        throw new SaerAuthExpiredError(
          `SAER.PK API ${method} ${apiPath} returned HTTP 401 after token rotation.`,
          { apiPath, extraSecrets: this.currentSecrets() },
        );
      }
    }

    return res;
  }

  /**
   * Executes one paced read-only direct HTTP JSON request against `https://api.saer.pk`.
   */
  public async requestJson<T>(
    apiPath: string,
    options?: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal },
  ): Promise<T> {
    const method = options?.method ?? "GET";
    const res = await this.requestRawWithAuthRecovery(apiPath, method, options);

    if (res.status === 404) {
      let detail = "Not Found";
      try {
        const parsed = JSON.parse(res.text) as { detail?: unknown };
        if (typeof parsed.detail === "string" && parsed.detail.trim()) {
          detail = parsed.detail.trim();
        }
      } catch {
        // Keep default detail
      }
      throw new SaerNotFoundError(apiPath, detail);
    }

    if (/^\s*</.test(res.text)) {
      throw new Error(
        `SAER.PK API ${method} ${apiPath} returned unexpected HTML response (HTTP ${res.status}).`,
      );
    }

    if (!res.ok) {
      logger.warn("SAER.PK read-only API returned non-OK", {
        apiPath,
        status: res.status,
      });
      throw new Error(
        `SAER.PK API ${method} ${apiPath} failed with HTTP ${res.status}.`,
      );
    }

    return JSON.parse(res.text) as T;
  }

  /**
   * Executes multiple read-only GET paths strictly sequentially (`concurrency = 1`)
   * with human-jittered pacing, distinguishing `HTTP 404` flight churn (`notFound: true`)
   * from transient/parse failures (`SG-10` / `SAER-EC-18`).
   * Aborts immediately on `429/403/5xx/CF/401/quota/abort`.
   */
  public async requestJsonBatchDetailed<T>(
    apiPaths: readonly string[],
    options?: { signal?: AbortSignal },
  ): Promise<SaerBatchItemResult<T>[]> {
    for (const p of apiPaths) {
      assertReadOnlyApiPath(p, "GET");
    }
    throwIfAborted(options?.signal);
    assertSaerCircuitClosed(this.pacing?.cooldownFilePath, this.pacing?.nowFn);
    if (apiPaths.length === 0) return [];

    // Ensure session once before batch loop
    await this.ensureAuthenticated({ signal: options?.signal });

    const results: SaerBatchItemResult<T>[] = [];
    for (const apiPath of apiPaths) {
      throwIfAborted(options?.signal);
      try {
        const data = await this.requestJson<T>(apiPath, {
          method: "GET",
          signal: options?.signal,
        });
        results.push({
          apiPath,
          ok: true,
          status: 200,
          notFound: false,
          data,
        });
      } catch (err: unknown) {
        if (
          err instanceof SaerCooldownError ||
          err instanceof SaerTransientReloadError ||
          err instanceof SaerAuthExpiredError
        ) {
          throw err;
        }
        if (options?.signal?.aborted) {
          throw err;
        }
        if (err instanceof SaerNotFoundError) {
          results.push({
            apiPath,
            ok: false,
            status: 404,
            notFound: true,
            data: null,
            error: err.detail,
          });
          continue;
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (/unexpected HTML response/i.test(msg)) {
          throw err;
        }
        logger.warn("SAER.PK sequential batch item returned non-OK", {
          apiPath,
          error: redactSecrets(msg, this.currentSecrets()),
        });
        results.push({
          apiPath,
          ok: false,
          status: 0,
          notFound: false,
          data: null,
          error: redactSecrets(msg, this.currentSecrets()),
        });
      }
    }

    return results;
  }

  public getHealthSnapshot(): SaerSessionHealthSnapshot {
    this.loadInitialSessionIfUnset();
    const nowMs = this.nowMs();
    const valid = Boolean(
      this.session && isAccessTokenUnexpired(this.session.accessToken, nowMs),
    );
    const cooldown = readSaerCooldownState(
      this.pacing?.cooldownFilePath,
      () => nowMs,
    );
    const requiresOp =
      this.requiresOperatorLogin ||
      cooldown?.failureKind === "totp_required";

    return {
      authenticated: valid,
      authMode: "bearer_jwt",
      sessionExpiresAtIso: valid ? (this.session?.expiresAtIso ?? null) : null,
      requiresOperatorLogin: requiresOp,
      agencyName: this.session?.agencyName ?? null,
      agencyId: this.session?.agencyId ?? null,
      discountGroupId: this.session?.discountGroupId ?? null,
      commissionGroupId: this.session?.commissionGroupId ?? null,
      quota: readSaerQuotaStatus(this.pacing),
      inReloadWindow: isInSaerReloadWindow(nowMs),
    };
  }
}
