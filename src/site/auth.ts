import { existsSync, readFileSync, rmSync } from "node:fs";
import { z } from "zod";
import {
  DEFAULT_SAER_API_BASE,
  sessionFilePath,
  type AutoLoginCredentials,
} from "../auth-vault.js";
import { logger, redactSecrets } from "../logger.js";
import { writeFileAtomicSync } from "../platform.js";
import {
  DEFAULT_COOLDOWN_DURATION_MS,
  TRANSIENT_RELOAD_DEFER_MS,
  assertSaerCircuitClosed,
  assertSaerQuotaAvailable,
  computeCooldownDurationMs,
  detectChallengeResponse,
  getActiveSaerNowFn,
  isCircuitBreakerStatus,
  isInSaerReloadWindow,
  markSaerRequestCompleted,
  parseRetryAfterMs,
  recordSaerQuotaUsage,
  runWithSaerLock,
  tripSaerCircuitBreaker,
  waitForSaerPacingSlot,
  SaerAuthExpiredError,
  SaerTotpRequiredError,
  SaerTransientReloadError,
  type SaerPacerOptions,
} from "./pacing.js";

export const SAER_UNIFIED_LOGIN_PATH = "/api/agencies/unified-login";
export const SAER_AUTH_REFRESH_PATH = "/api/auth/refresh";
export const PROACTIVE_REFRESH_BUFFER_MS = 15 * 60 * 1000;

export interface DecodedSaerJwtPayload {
  sub?: string;
  email?: string;
  agency_id?: string;
  agency_name?: string;
  organization_id?: string;
  discount_group_id?: string;
  service_charge_group_id?: string;
  role?: string;
  permissions?: string[];
  exp?: number;
}

export const PersistedSaerSessionSchema = z.object({
  accessToken: z.string().min(1),
  expiresAtIso: z.string().nullable(),
  agencyName: z.string().nullable().optional().default(null),
  agencyId: z.string().nullable().optional().default(null),
  organizationId: z.string().nullable().optional().default(null),
  discountGroupId: z.string().nullable().optional().default(null),
  commissionGroupId: z.string().nullable().optional().default(null),
  updatedAtIso: z.string(),
});

export type PersistedSaerSession = z.infer<typeof PersistedSaerSessionSchema>;

/**
 * Decodes an HS256 JWT payload without verifying signature (strictly for `exp` & metadata inspection).
 */
export function decodeSaerJwtPayload(
  token: string | null | undefined,
): DecodedSaerJwtPayload | null {
  if (!token) return null;
  const trimmed = token.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const decoded = JSON.parse(
      Buffer.from(padded, "base64").toString("utf8"),
    ) as unknown;
    if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
      return decoded as DecodedSaerJwtPayload;
    }
    return null;
  } catch {
    return null;
  }
}

export function getJwtExpiresAtIso(
  token: string | null | undefined,
): string | null {
  const payload = decodeSaerJwtPayload(token);
  if (
    payload &&
    typeof payload.exp === "number" &&
    Number.isFinite(payload.exp) &&
    payload.exp > 0
  ) {
    return new Date(payload.exp * 1_000).toISOString();
  }
  return null;
}

/**
 * Checks whether a JWT is unexpired with a 30s clock-skew buffer.
 * Opaque non-JWT test tokens return `true` when non-empty.
 */
export function isAccessTokenUnexpired(
  token: string | null | undefined,
  nowMs: number = Date.now(),
  bufferMs: number = 30_000,
): boolean {
  if (!token) return false;
  const trimmed = token.trim();
  if (!trimmed) return false;
  const parts = trimmed.split(".");
  if (parts.length !== 3 || !parts[1]) {
    return true;
  }
  const payload = decodeSaerJwtPayload(trimmed);
  if (!payload) return false;
  if (typeof payload.exp === "number" && Number.isFinite(payload.exp)) {
    return payload.exp * 1_000 > nowMs + bufferMs;
  }
  return true;
}

export function isJwtExpiringSoon(
  token: string | null | undefined,
  nowMs: number = Date.now(),
  bufferMs: number = PROACTIVE_REFRESH_BUFFER_MS,
): boolean {
  if (!token) return true;
  const payload = decodeSaerJwtPayload(token);
  if (
    !payload ||
    typeof payload.exp !== "number" ||
    !Number.isFinite(payload.exp)
  ) {
    return false;
  }
  return payload.exp * 1_000 <= nowMs + bufferMs;
}

export function loadPersistedSaerSession(
  filePath?: string,
): PersistedSaerSession | null {
  const target = filePath ?? sessionFilePath();
  if (!existsSync(target)) return null;
  try {
    const raw = JSON.parse(readFileSync(target, "utf8")) as unknown;
    const parsed = PersistedSaerSessionSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function savePersistedSaerSession(
  session: PersistedSaerSession,
  filePath?: string,
): void {
  const target = filePath ?? sessionFilePath();
  try {
    writeFileAtomicSync(
      target,
      `${JSON.stringify(session, null, 2)}\n`,
      0o600,
    );
  } catch (err: unknown) {
    logger.warn("Failed to persist SAER session file", {
      error: redactSecrets(err instanceof Error ? err.message : String(err), [
        session.accessToken,
      ]),
    });
  }
}

export function clearPersistedSaerSession(filePath?: string): void {
  const target = filePath ?? sessionFilePath();
  if (existsSync(target)) {
    try {
      rmSync(target, { force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}

const UnifiedLoginResponseSchema = z
  .object({
    access_token: z.string().optional(),
    token_type: z.string().optional(),
    user_type: z.string().optional(),
    agency_id: z.string().nullable().optional(),
    agency_name: z.string().nullable().optional(),
    two_factor: z.enum(["setup_required", "verify_required"]).optional(),
    agency: z
      .object({
        _id: z.string().optional(),
        name: z.string().optional(),
        organization_id: z.string().nullable().optional(),
        discount_group_id: z.string().nullable().optional(),
        commission_group_id: z.string().nullable().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const RefreshTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
  })
  .passthrough();

export interface SaerDirectAuthOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  pacing?: SaerPacerOptions;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function defaultBrowserHeaders(token?: string): Record<string, string> {
  return {
    accept: "application/json, text/plain, */*",
    "content-type": "application/json",
    origin: "https://agent.saer.pk",
    referer: "https://agent.saer.pk/",
    "user-agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

function handleUpstreamBreakerOrReload(params: {
  status: number;
  headers: Pick<Headers, "get">;
  bodyText: string;
  apiPath: string;
  nowMs: number;
  pacing?: SaerPacerOptions;
  extraSecrets: readonly string[];
}): void {
  if (params.status === 502 && isInSaerReloadWindow(params.nowMs)) {
    throw new SaerTransientReloadError({
      apiPath: params.apiPath,
      deferredUntilIso: new Date(
        params.nowMs + TRANSIENT_RELOAD_DEFER_MS,
      ).toISOString(),
      extraSecrets: params.extraSecrets,
    });
  }

  if (isCircuitBreakerStatus(params.status)) {
    const retryAfterMs = parseRetryAfterMs(params.headers, params.nowMs);
    const retryAfterSeconds =
      retryAfterMs !== null ? Math.ceil(retryAfterMs / 1_000) : null;
    throw tripSaerCircuitBreaker({
      status: params.status,
      apiPath: params.apiPath,
      reason: `SAER.PK API ${params.apiPath} failed with HTTP ${params.status}.`,
      durationMs: computeCooldownDurationMs(retryAfterMs),
      retryAfterSeconds,
      failureKind: "waf_cooldown",
      cooldownFile: params.pacing?.cooldownFilePath,
      nowFn: params.pacing?.nowFn,
      extraSecrets: params.extraSecrets,
    });
  }

  const cfMitigated = params.headers.get("cf-mitigated");
  const challenge = detectChallengeResponse(params.bodyText, cfMitigated);
  if (challenge) {
    throw tripSaerCircuitBreaker({
      status: "challenge",
      apiPath: params.apiPath,
      reason: `SAER.PK API ${params.apiPath} intercepted by challenge: ${challenge}.`,
      durationMs: DEFAULT_COOLDOWN_DURATION_MS,
      failureKind: "waf_cooldown",
      cooldownFile: params.pacing?.cooldownFilePath,
      nowFn: params.pacing?.nowFn,
      extraSecrets: params.extraSecrets,
    });
  }
}

/**
 * Direct Node 22 HTTP login via `POST https://api.saer.pk/api/agencies/unified-login` (`SG-17`).
 * Zero retries on 2FA, 429, 403, 5xx, or challenge. Never logs passwords or tokens.
 */
function assertOfflineAuthGuard(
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
      `Offline test guard: refusing unmocked live auth request to "${url}" inside VITEST.`,
    );
  }
}

export async function loginSaerDirect(
  creds: AutoLoginCredentials,
  options?: SaerDirectAuthOptions,
): Promise<PersistedSaerSession> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const apiBase = creds.apiBase ?? options?.apiBase ?? DEFAULT_SAER_API_BASE;
  const fullUrl = `${apiBase}${SAER_UNIFIED_LOGIN_PATH}`;
  assertOfflineAuthGuard(fetchFn, options?.fetchImpl, fullUrl);
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const nowFn = getActiveSaerNowFn(options?.pacing);
  const secrets = [creds.email, creds.password];

  return runWithSaerLock(async () => {
    assertSaerCircuitClosed(options?.pacing?.cooldownFilePath, nowFn);
    assertSaerQuotaAvailable(SAER_UNIFIED_LOGIN_PATH, options?.pacing);
    await waitForSaerPacingSlot("standard", options?.pacing, options?.signal);

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options?.signal
      ? AbortSignal.any([timeoutSignal, options.signal])
      : timeoutSignal;

    let res: Response;
    let bodyText: string;
    try {
      res = await fetchFn(`${apiBase}${SAER_UNIFIED_LOGIN_PATH}`, {
        method: "POST",
        headers: defaultBrowserHeaders(),
        body: JSON.stringify({
          username: creds.email,
          password: creds.password,
        }),
        redirect: "manual",
        signal,
      });
      bodyText = await res.text();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `SAER.PK unified-login request failed: ${redactSecrets(msg, secrets)}`,
      );
    } finally {
      recordSaerQuotaUsage(SAER_UNIFIED_LOGIN_PATH, options?.pacing);
      markSaerRequestCompleted(nowFn, options?.pacing);
    }

    const nowMs = nowFn();
    handleUpstreamBreakerOrReload({
      status: res.status,
      headers: res.headers,
      bodyText,
      apiPath: SAER_UNIFIED_LOGIN_PATH,
      nowMs,
      pacing: options?.pacing,
      extraSecrets: secrets,
    });

    if (res.status === 401 || res.status === 400 || res.status === 422) {
      throw new SaerAuthExpiredError(
        `SAER.PK unified-login rejected credentials (HTTP ${res.status}). Check ~/.saer-mcp/.env.`,
        { apiPath: SAER_UNIFIED_LOGIN_PATH, extraSecrets: secrets },
      );
    }

    if (!res.ok) {
      throw new Error(
        `SAER.PK unified-login returned unexpected HTTP ${res.status}.`,
      );
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(bodyText);
    } catch {
      throw new SaerAuthExpiredError(
        "SAER.PK unified-login returned non-JSON body.",
        { apiPath: SAER_UNIFIED_LOGIN_PATH, extraSecrets: secrets },
      );
    }

    const parsed = UnifiedLoginResponseSchema.parse(parsedJson);
    if (
      parsed.two_factor === "setup_required" ||
      parsed.two_factor === "verify_required"
    ) {
      const reason = `SAER.PK unified-login requires 2FA (${parsed.two_factor}); operator manual sign-in required.`;
      const breakerErr = tripSaerCircuitBreaker({
        status: "totp",
        apiPath: SAER_UNIFIED_LOGIN_PATH,
        reason,
        durationMs: DEFAULT_COOLDOWN_DURATION_MS,
        failureKind: "totp_required",
        cooldownFile: options?.pacing?.cooldownFilePath,
        nowFn,
        extraSecrets: secrets,
      });
      throw new SaerTotpRequiredError({
        challengeType: parsed.two_factor,
        cooldownUntilIso: breakerErr.cooldownUntilIso,
        reason,
        apiPath: SAER_UNIFIED_LOGIN_PATH,
      });
    }

    if (
      parsed.user_type === "branch" ||
      parsed.user_type === "employee"
    ) {
      throw new SaerAuthExpiredError(
        `SAER.PK account persona "${parsed.user_type}" redirects to branch.saer.pk; expected "agency".`,
        { apiPath: SAER_UNIFIED_LOGIN_PATH, extraSecrets: secrets },
      );
    }

    const token = parsed.access_token?.trim();
    if (!token) {
      throw new SaerAuthExpiredError(
        "SAER.PK unified-login succeeded without returning access_token.",
        { apiPath: SAER_UNIFIED_LOGIN_PATH, extraSecrets: secrets },
      );
    }

    const decoded = decodeSaerJwtPayload(token);
    return {
      accessToken: token,
      expiresAtIso: getJwtExpiresAtIso(token),
      agencyName:
        parsed.agency_name ?? parsed.agency?.name ?? decoded?.agency_name ?? null,
      agencyId:
        parsed.agency_id ?? parsed.agency?._id ?? decoded?.agency_id ?? null,
      organizationId:
        parsed.agency?.organization_id ?? decoded?.organization_id ?? null,
      discountGroupId:
        parsed.agency?.discount_group_id ?? decoded?.discount_group_id ?? null,
      commissionGroupId: parsed.agency?.commission_group_id ?? null,
      updatedAtIso: new Date(nowMs).toISOString(),
    };
  });
}

/**
 * Bearer-to-Bearer JWT rotation via `POST https://api.saer.pk/api/auth/refresh` (`SG-03`).
 * Always sends `Authorization: Bearer <access_token>` (SAER sets 0 auth cookies!).
 * Returns rotated session or `null` when upstream rejects the expired token with `401`.
 */
export async function refreshSaerTokenDirect(
  currentToken: string,
  options?: SaerDirectAuthOptions,
): Promise<{ accessToken: string; expiresAtIso: string | null } | null> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const apiBase = options?.apiBase ?? DEFAULT_SAER_API_BASE;
  const fullUrl = `${apiBase}${SAER_AUTH_REFRESH_PATH}`;
  assertOfflineAuthGuard(fetchFn, options?.fetchImpl, fullUrl);
  const timeoutMs = options?.timeoutMs ?? 25_000;
  const nowFn = getActiveSaerNowFn(options?.pacing);
  const secrets = [currentToken];

  return runWithSaerLock(async () => {
    assertSaerCircuitClosed(options?.pacing?.cooldownFilePath, nowFn);
    assertSaerQuotaAvailable(SAER_AUTH_REFRESH_PATH, options?.pacing);
    await waitForSaerPacingSlot("standard", options?.pacing, options?.signal);

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options?.signal
      ? AbortSignal.any([timeoutSignal, options.signal])
      : timeoutSignal;

    let res: Response;
    let bodyText: string;
    try {
      res = await fetchFn(`${apiBase}${SAER_AUTH_REFRESH_PATH}`, {
        method: "POST",
        headers: defaultBrowserHeaders(currentToken),
        redirect: "manual",
        signal,
      });
      bodyText = await res.text();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `SAER.PK token refresh request failed: ${redactSecrets(msg, secrets)}`,
      );
    } finally {
      recordSaerQuotaUsage(SAER_AUTH_REFRESH_PATH, options?.pacing);
      markSaerRequestCompleted(nowFn, options?.pacing);
    }

    const nowMs = nowFn();
    handleUpstreamBreakerOrReload({
      status: res.status,
      headers: res.headers,
      bodyText,
      apiPath: SAER_AUTH_REFRESH_PATH,
      nowMs,
      pacing: options?.pacing,
      extraSecrets: secrets,
    });

    if (res.status === 401) {
      return null;
    }

    if (!res.ok) {
      return null;
    }

    try {
      const parsed = RefreshTokenResponseSchema.safeParse(JSON.parse(bodyText));
      if (!parsed.success) return null;
      const accessToken = parsed.data.access_token.trim();
      return {
        accessToken,
        expiresAtIso: getJwtExpiresAtIso(accessToken),
      };
    } catch {
      return null;
    }
  });
}
