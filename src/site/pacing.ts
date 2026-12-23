import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { logger, redactSecrets } from "../logger.js";
import { getHomeDir, writeFileAtomicSync } from "../platform.js";

export type SaerCooldownStatus = number | "challenge" | "quota" | "totp";
export type SaerPacingKind = "standard" | "deep_flight";
export type SaerFailureKind =
  | "auth_expired"
  | "totp_required"
  | "waf_cooldown"
  | "transient_reload"
  | "quota_cap";

export const DEFAULT_COOLDOWN_DURATION_MS = 60 * 60 * 1000;
export const RETRY_AFTER_BUFFER_MS = 120 * 1000;
export const TRANSIENT_RELOAD_DEFER_MS = 4 * 60 * 1000;

export const STANDARD_PACING_MIN_MS = 4_000;
export const STANDARD_PACING_MAX_MS = 8_000;
export const DEEP_FLIGHT_PACING_MIN_MS = 10_000;
export const DEEP_FLIGHT_PACING_MAX_MS = 14_000;

/**
 * Hard rolling hourly request caps engineered strictly below SAER's live-proven
 * ~180–200 req/hr HTTP 429 threshold (SAER-EC-01 / SG-02).
 */
export const DEFAULT_HOURLY_REQUEST_CAP = 90;
export const MAX_ALLOWED_HOURLY_REQUEST_CAP = 120;
export const MIN_ALLOWED_HOURLY_REQUEST_CAP = 10;
export const DEFAULT_FLIGHT_BOARD_HOURLY_CAP = 60;
export const MAX_REQUESTS_PER_MINUTE = 5;
export const QUOTA_WINDOW_MS = 60 * 60 * 1000;
export const BURST_WINDOW_MS = 60 * 1000;

export const CIRCUIT_BREAKER_HTTP_STATUSES = new Set<number>([
  429, 403, 500, 502, 503, 504,
  520, 521, 522, 523, 524, 525, 526, 527, 528, 529, 530,
]);

export function isCircuitBreakerStatus(status: number): boolean {
  return (
    CIRCUIT_BREAKER_HTTP_STATUSES.has(status) ||
    (status >= 520 && status <= 530)
  );
}

export function isDeepFlightPath(apiPath: string): boolean {
  return /^\/api\/public-packages\/flight-board\?(?:[^#]*&)?flight=/i.test(
    apiPath,
  );
}

export function isFlightBoardPath(apiPath: string): boolean {
  return /^\/api\/public-packages\/flight-board(?:\?|$)/i.test(apiPath);
}

/**
 * Returns `true` during SAER's top-of-hour Uvicorn reload window (`:59`..`:03` PKT/UTC;
 * PKT is exact `UTC+05:00` so minute-of-hour is identical across UTC and PKT).
 */
export function isInSaerReloadWindow(nowMs: number = Date.now()): boolean {
  const pktEpochMinutes = Math.floor((nowMs + 5 * 3_600_000) / 60_000);
  const minuteOfHour = ((pktEpochMinutes % 60) + 60) % 60;
  return minuteOfHour === 59 || minuteOfHour <= 3;
}

export function parseRetryAfterMs(
  headers: Pick<Headers, "get"> | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  const raw = headers?.get("retry-after")?.trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const secs = Number(raw);
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1_000) : null;
  }
  const dateMs = Date.parse(raw);
  if (!Number.isFinite(dateMs)) return null;
  return Math.max(0, dateMs - nowMs);
}

export function computeCooldownDurationMs(
  retryAfterMs?: number | null,
): number {
  if (
    typeof retryAfterMs === "number" &&
    Number.isFinite(retryAfterMs) &&
    retryAfterMs > 0
  ) {
    return Math.max(
      DEFAULT_COOLDOWN_DURATION_MS,
      Math.ceil(retryAfterMs) + RETRY_AFTER_BUFFER_MS,
    );
  }
  return DEFAULT_COOLDOWN_DURATION_MS;
}

/**
 * Detects Cloudflare / Turnstile / WAF / HTML anti-bot challenge responses BEFORE JSON.parse (E-073).
 */
export function detectChallengeResponse(
  text: string,
  cfMitigatedHeader?: string | null,
): string | null {
  if (cfMitigatedHeader && /challenge/i.test(cfMitigatedHeader)) {
    return `Cloudflare cf-mitigated challenge header (${cfMitigatedHeader})`;
  }
  const sample = text.slice(0, 16_000);
  if (/_cf_chl_opt/i.test(sample)) {
    return "Cloudflare _cf_chl_opt challenge detected";
  }
  if (/challenge-platform/i.test(sample)) {
    return "Cloudflare challenge-platform interstitial detected";
  }
  if (/cf-mitigated/i.test(sample)) {
    return "Cloudflare cf-mitigated challenge marker detected";
  }
  if (/just a moment\.\.\.|<title>\s*just a moment/i.test(sample)) {
    return 'Cloudflare "Just a moment..." challenge detected';
  }
  if (
    /^\s*(?:<!doctype\s+html|<html)/i.test(sample) &&
    /cloudflare|turnstile|recaptcha|hcaptcha|verify you are human|access denied|sucuri|web application firewall/i.test(
      sample,
    )
  ) {
    return "HTML anti-bot challenge interstitial detected";
  }
  return null;
}

export const SaerCooldownStateSchema = z.object({
  trippedAtIso: z.string(),
  cooldownUntilIso: z.string(),
  cooldownUntilMs: z.number().finite(),
  status: z.union([
    z.number().int(),
    z.literal("challenge"),
    z.literal("quota"),
    z.literal("totp"),
  ]),
  apiPath: z.string(),
  reason: z.string(),
  failureKind: z
    .enum(["waf_cooldown", "totp_required", "quota_cap"])
    .optional(),
  retryAfterSeconds: z.number().int().nonnegative().nullable().optional(),
});

export type SaerCooldownState = z.infer<typeof SaerCooldownStateSchema>;

const PacingStateSchema = z.object({
  lastSlotAtMs: z.number().finite().nonnegative(),
});

const QuotaEventSchema = z.object({
  tsMs: z.number().finite().nonnegative(),
  isFlightBoard: z.boolean(),
});

const QuotaLedgerSchema = z.object({
  events: z.array(QuotaEventSchema).default([]),
});

export interface SaerQuotaStatus {
  usedLastHour: number;
  limitPerHour: number;
  remainingThisHour: number;
  flightBoardUsedLastHour: number;
  flightBoardLimitPerHour: number;
  flightBoardRemainingThisHour: number;
  usedLastMinute: number;
  limitPerMinute: number;
  nextSlotAtIso: string | null;
}

export class SaerCooldownError extends Error {
  readonly status: SaerCooldownStatus;
  readonly httpStatus: number;
  readonly reason: string;
  readonly cooldownUntilIso: string;
  readonly apiPath?: string;
  readonly retryAfterSeconds?: number | null;
  readonly failureKind: "waf_cooldown" | "totp_required" | "quota_cap";
  readonly quotaLimited: boolean;

  constructor(params: {
    status: SaerCooldownStatus;
    reason: string;
    cooldownUntilIso: string;
    apiPath?: string;
    retryAfterSeconds?: number | null;
    failureKind?: "waf_cooldown" | "totp_required" | "quota_cap";
    quotaLimited?: boolean;
    extraSecrets?: readonly string[];
  }) {
    const safeReason = redactSecrets(params.reason, params.extraSecrets);
    const safeApiPath = params.apiPath
      ? redactSecrets(params.apiPath, params.extraSecrets)
      : undefined;
    super(
      `SAER.PK anti-ban circuit breaker open (status=${String(params.status)}) until ${params.cooldownUntilIso}: ${safeReason}`,
    );
    this.name = "SaerCooldownError";
    this.status = params.status;
    this.httpStatus = typeof params.status === "number" ? params.status : 429;
    this.reason = safeReason;
    this.cooldownUntilIso = params.cooldownUntilIso;
    this.retryAfterSeconds = params.retryAfterSeconds ?? null;
    this.failureKind =
      params.failureKind ??
      (params.quotaLimited
        ? "quota_cap"
        : params.status === "totp"
          ? "totp_required"
          : "waf_cooldown");
    this.quotaLimited = Boolean(params.quotaLimited);
    if (safeApiPath !== undefined) {
      this.apiPath = safeApiPath;
    }
  }
}

export class SaerQuotaExceededError extends SaerCooldownError {
  readonly quotaStatus: SaerQuotaStatus;

  constructor(params: {
    reason: string;
    nextSlotAtIso: string;
    apiPath?: string;
    quotaStatus: SaerQuotaStatus;
  }) {
    super({
      status: 429,
      reason: params.reason,
      cooldownUntilIso: params.nextSlotAtIso,
      apiPath: params.apiPath,
      failureKind: "quota_cap",
      quotaLimited: true,
    });
    this.name = "SaerQuotaExceededError";
    this.quotaStatus = params.quotaStatus;
  }
}

export class SaerTransientReloadError extends Error {
  readonly status = 502;
  readonly httpStatus = 502;
  readonly code = "TRANSIENT_RELOAD";
  readonly failureKind: SaerFailureKind = "transient_reload";
  readonly deferredUntilIso: string;
  readonly apiPath: string;
  readonly reason: string;

  constructor(params: {
    apiPath: string;
    deferredUntilIso: string;
    reason?: string;
    extraSecrets?: readonly string[];
  }) {
    const safeApiPath = redactSecrets(params.apiPath, params.extraSecrets);
    const safeReason = redactSecrets(
      params.reason ??
        `SAER.PK top-of-hour Uvicorn reload window (:59..:03) returned HTTP 502 on ${safeApiPath}; deferred 4m without tripping 60m WAF cooldown.`,
      params.extraSecrets,
    );
    super(`HTTP 502 Bad Gateway (transient_reload): ${safeReason}`);
    this.name = "SaerTransientReloadError";
    this.apiPath = safeApiPath;
    this.deferredUntilIso = params.deferredUntilIso;
    this.reason = safeReason;
  }
}

export class SaerAuthExpiredError extends Error {
  readonly status = 401;
  readonly httpStatus = 401;
  readonly code = "AUTH_EXPIRED";
  readonly failureKind: SaerFailureKind = "auth_expired";
  readonly apiPath?: string;

  constructor(
    message: string,
    options?: { apiPath?: string; extraSecrets?: readonly string[] },
  ) {
    super(redactSecrets(message, options?.extraSecrets));
    this.name = "SaerAuthExpiredError";
    if (options?.apiPath) {
      this.apiPath = redactSecrets(options.apiPath, options.extraSecrets);
    }
  }
}

export class SaerTotpRequiredError extends SaerCooldownError {
  readonly requiresOperatorLogin = true;
  readonly challengeType: "setup_required" | "verify_required";

  constructor(params: {
    challengeType: "setup_required" | "verify_required";
    cooldownUntilIso: string;
    reason: string;
    apiPath?: string;
  }) {
    super({
      status: "totp",
      reason: params.reason,
      cooldownUntilIso: params.cooldownUntilIso,
      apiPath: params.apiPath ?? "/api/agencies/unified-login",
      failureKind: "totp_required",
    });
    this.name = "SaerTotpRequiredError";
    this.challengeType = params.challengeType;
  }
}

export class SaerNotFoundError extends Error {
  readonly status = 404;
  readonly httpStatus = 404;
  readonly apiPath: string;
  readonly detail: string;

  constructor(apiPath: string, detail: string) {
    super(`SAER.PK HTTP 404 on ${apiPath}: ${detail}`);
    this.name = "SaerNotFoundError";
    this.apiPath = apiPath;
    this.detail = detail;
  }
}

export interface SaerPacerOptions {
  cooldownFilePath?: string;
  pacingFilePath?: string;
  quotaFilePath?: string;
  hourlyCap?: number;
  flightBoardHourlyCap?: number;
  maxRequestsPerMinute?: number;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
  nowFn?: () => number;
  /**
   * When true, enforces real randomized pacing delays even when VITEST is set.
   */
  enforceDelayInTest?: boolean;
}

export interface TripSaerCircuitBreakerParams {
  status: SaerCooldownStatus;
  apiPath: string;
  reason: string;
  durationMs?: number;
  retryAfterSeconds?: number | null;
  failureKind?: "waf_cooldown" | "totp_required" | "quota_cap";
  cooldownFile?: string;
  nowFn?: () => number;
  extraSecrets?: readonly string[];
}

export interface SaerPacer {
  waitForSlot(kind: SaerPacingKind, signal?: AbortSignal): Promise<number>;
  markCompleted(): void;
  assertCircuitClosed(): void;
  assertQuotaAvailable(apiPath: string): void;
  recordQuotaUsage(apiPath: string): void;
  readQuotaStatus(): SaerQuotaStatus;
  tripCircuitBreaker(
    params: Omit<TripSaerCircuitBreakerParams, "cooldownFile" | "nowFn">,
  ): SaerCooldownError;
  readCooldownState(): SaerCooldownState | null;
  reset(): void;
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        signal.reason instanceof Error ? signal.reason : new Error("Aborted"),
      );
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason instanceof Error ? signal.reason : new Error("Aborted"),
      );
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

let activeOptions: SaerPacerOptions = {};
let lastCompletedAtMs: number | null = null;
let globalFifoQueue: Promise<void> = Promise.resolve();
let inMemoryQuotaEvents: Array<{ tsMs: number; isFlightBoard: boolean }> = [];

/**
 * Global FIFO serialization lock (`concurrency = 1`) preventing parallel bursts across
 * all direct HTTP requests inside the coordinator process (`CONST-SYNC-02`).
 */
export async function runWithSaerLock<T>(work: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => work();
  const next = globalFifoQueue.then(run, run);
  globalFifoQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export function defaultCooldownFilePath(): string {
  const envFile = process.env.SAER_MCP_COOLDOWN_FILE?.trim();
  if (envFile) return envFile;
  return join(getHomeDir(), "cooldown.json");
}

function isFastTestEnvironment(): boolean {
  return Boolean(process.env.VITEST);
}

function shouldEnforcePacingDelay(options: SaerPacerOptions): boolean {
  if (!isFastTestEnvironment()) return true;
  if (options.enforceDelayInTest !== undefined) {
    return options.enforceDelayInTest;
  }
  return options.sleepFn !== undefined;
}

function mergePacerOptions(overrideOptions?: SaerPacerOptions): SaerPacerOptions {
  if (!overrideOptions) return activeOptions;
  return { ...activeOptions, ...overrideOptions };
}

function resolveCooldownPath(
  explicitFile?: string,
  options?: SaerPacerOptions,
): string {
  return explicitFile ?? options?.cooldownFilePath ?? defaultCooldownFilePath();
}

function resolvePacingPath(options?: SaerPacerOptions): string {
  if (options?.pacingFilePath) return options.pacingFilePath;
  if (options?.cooldownFilePath) {
    return join(dirname(options.cooldownFilePath), "pacing-state.json");
  }
  const envFile = process.env.SAER_MCP_PACING_FILE?.trim();
  if (envFile) return envFile;
  return join(dirname(defaultCooldownFilePath()), "pacing-state.json");
}

export function getActiveSaerNowFn(
  overrideOptions?: SaerPacerOptions,
): () => number {
  return overrideOptions?.nowFn ?? activeOptions.nowFn ?? Date.now;
}

export function resolveQuotaFilePath(options?: SaerPacerOptions): string {
  if (options?.quotaFilePath) return options.quotaFilePath;
  if (options?.cooldownFilePath) {
    return join(dirname(options.cooldownFilePath), "quota.json");
  }
  const envFile = process.env.SAER_MCP_QUOTA_FILE?.trim();
  if (envFile) return envFile;
  return join(dirname(defaultCooldownFilePath()), "quota.json");
}

function shouldPersistPacingOnDisk(options?: SaerPacerOptions): boolean {
  if (!isFastTestEnvironment()) return true;
  if (options?.pacingFilePath) return true;
  if (options?.nowFn) return false;
  return Boolean(
    options?.cooldownFilePath ||
      process.env.SAER_MCP_PACING_FILE?.trim() ||
      process.env.SAER_MCP_HOME?.trim(),
  );
}

function shouldPersistQuotaOnDisk(options?: SaerPacerOptions): boolean {
  if (!isFastTestEnvironment()) return true;
  return Boolean(
    options?.quotaFilePath ||
      options?.cooldownFilePath ||
      process.env.SAER_MCP_QUOTA_FILE?.trim() ||
      process.env.SAER_MCP_HOME?.trim(),
  );
}

function resolveHourlyCaps(options?: SaerPacerOptions): {
  limitPerHour: number;
  flightBoardLimitPerHour: number;
  limitPerMinute: number;
} {
  const envRaw = process.env.SAER_MCP_HOURLY_CAP?.trim();
  const envParsed = envRaw ? Number.parseInt(envRaw, 10) : NaN;
  const rawTotal =
    options?.hourlyCap ??
    (Number.isFinite(envParsed) ? envParsed : DEFAULT_HOURLY_REQUEST_CAP);
  const limitPerHour = Math.min(
    MAX_ALLOWED_HOURLY_REQUEST_CAP,
    Math.max(MIN_ALLOWED_HOURLY_REQUEST_CAP, Math.round(rawTotal)),
  );
  const rawFb =
    options?.flightBoardHourlyCap ??
    Math.min(DEFAULT_FLIGHT_BOARD_HOURLY_CAP, limitPerHour);
  const flightBoardLimitPerHour = Math.min(
    limitPerHour,
    Math.max(1, Math.round(rawFb)),
  );
  const limitPerMinute = Math.min(
    MAX_REQUESTS_PER_MINUTE,
    Math.max(1, Math.round(options?.maxRequestsPerMinute ?? MAX_REQUESTS_PER_MINUTE)),
  );
  return { limitPerHour, flightBoardLimitPerHour, limitPerMinute };
}

function readPersistedLastSlotAtMs(pacingFile: string): number | null {
  if (!existsSync(pacingFile)) return null;
  try {
    const raw = JSON.parse(readFileSync(pacingFile, "utf8")) as unknown;
    const parsed = PacingStateSchema.safeParse(raw);
    return parsed.success ? parsed.data.lastSlotAtMs : null;
  } catch {
    return null;
  }
}

function writePersistedLastSlotAtMs(
  pacingFile: string,
  lastSlotAtMs: number,
): void {
  try {
    writeFileAtomicSync(
      pacingFile,
      `${JSON.stringify({ lastSlotAtMs }, null, 2)}\n`,
      0o600,
    );
  } catch {
    // Non-fatal if pacing state directory is read-only
  }
}

function readQuotaEvents(
  nowMs: number,
  options?: SaerPacerOptions,
): Array<{ tsMs: number; isFlightBoard: boolean }> {
  const cutoff = nowMs - QUOTA_WINDOW_MS;
  const persist = shouldPersistQuotaOnDisk(options);
  let events: Array<{ tsMs: number; isFlightBoard: boolean }> = [];

  if (persist) {
    const quotaFile = resolveQuotaFilePath(options);
    if (existsSync(quotaFile)) {
      try {
        const raw = JSON.parse(readFileSync(quotaFile, "utf8")) as unknown;
        const parsed = QuotaLedgerSchema.safeParse(raw);
        if (parsed.success) {
          events = parsed.data.events;
        }
      } catch {
        events = [];
      }
    }
  } else {
    events = inMemoryQuotaEvents;
  }

  return events
    .filter((ev) => ev.tsMs > cutoff && ev.tsMs <= nowMs + 60_000)
    .sort((a, b) => a.tsMs - b.tsMs);
}

function writeQuotaEvents(
  events: Array<{ tsMs: number; isFlightBoard: boolean }>,
  options?: SaerPacerOptions,
): void {
  if (shouldPersistQuotaOnDisk(options)) {
    const quotaFile = resolveQuotaFilePath(options);
    try {
      writeFileAtomicSync(
        quotaFile,
        `${JSON.stringify({ events }, null, 2)}\n`,
        0o600,
      );
    } catch {
      // Non-fatal fallback to memory
    }
  } else {
    inMemoryQuotaEvents = events;
  }
}

export function readSaerQuotaStatus(
  overrideOptions?: SaerPacerOptions,
): SaerQuotaStatus {
  const effective = mergePacerOptions(overrideOptions);
  const nowMs = (effective.nowFn ?? Date.now)();
  const caps = resolveHourlyCaps(effective);
  const events = readQuotaEvents(nowMs, effective);
  const fbEvents = events.filter((e) => e.isFlightBoard);
  const minuteCutoff = nowMs - BURST_WINDOW_MS;
  const minuteEvents = events.filter((e) => e.tsMs > minuteCutoff);

  const usedLastHour = events.length;
  const flightBoardUsedLastHour = fbEvents.length;
  const usedLastMinute = minuteEvents.length;

  let nextSlotMs: number | null = null;
  if (usedLastHour >= caps.limitPerHour && events[0]) {
    nextSlotMs = events[0].tsMs + QUOTA_WINDOW_MS + 60_000;
  }
  if (flightBoardUsedLastHour >= caps.flightBoardLimitPerHour && fbEvents[0]) {
    const fbReset = fbEvents[0].tsMs + QUOTA_WINDOW_MS + 60_000;
    nextSlotMs = nextSlotMs !== null ? Math.max(nextSlotMs, fbReset) : fbReset;
  }
  if (usedLastMinute >= caps.limitPerMinute && minuteEvents[0]) {
    const minReset = minuteEvents[0].tsMs + BURST_WINDOW_MS + 1_000;
    nextSlotMs = nextSlotMs !== null ? Math.max(nextSlotMs, minReset) : minReset;
  }

  return {
    usedLastHour,
    limitPerHour: caps.limitPerHour,
    remainingThisHour: Math.max(0, caps.limitPerHour - usedLastHour),
    flightBoardUsedLastHour,
    flightBoardLimitPerHour: caps.flightBoardLimitPerHour,
    flightBoardRemainingThisHour: Math.max(
      0,
      caps.flightBoardLimitPerHour - flightBoardUsedLastHour,
    ),
    usedLastMinute,
    limitPerMinute: caps.limitPerMinute,
    nextSlotAtIso:
      nextSlotMs !== null ? new Date(nextSlotMs).toISOString() : null,
  };
}

/**
 * Enforces hard local rolling 60-minute total & `/flight-board` caps (and 60s burst cap)
 * strictly BEFORE dispatching any HTTP request to `api.saer.pk` (`SAER-EC-01` / `SG-02`).
 */
export function assertSaerQuotaAvailable(
  apiPath: string,
  overrideOptions?: SaerPacerOptions,
): void {
  const effective = mergePacerOptions(overrideOptions);
  const nowMs = (effective.nowFn ?? Date.now)();
  const status = readSaerQuotaStatus(effective);
  const isFb = isFlightBoardPath(apiPath);

  if (status.usedLastHour >= status.limitPerHour) {
    const nextIso =
      status.nextSlotAtIso ?? new Date(nowMs + 15 * 60_000).toISOString();
    throw new SaerQuotaExceededError({
      reason: `SAER local rolling hourly quota cap reached (${status.usedLastHour}/${status.limitPerHour} req/hr). Refusing request to protect against SAER 429 lockout.`,
      nextSlotAtIso: nextIso,
      apiPath,
      quotaStatus: status,
    });
  }

  if (isFb && status.flightBoardUsedLastHour >= status.flightBoardLimitPerHour) {
    const nextIso =
      status.nextSlotAtIso ?? new Date(nowMs + 15 * 60_000).toISOString();
    throw new SaerQuotaExceededError({
      reason: `SAER local rolling /flight-board hourly quota cap reached (${status.flightBoardUsedLastHour}/${status.flightBoardLimitPerHour} req/hr). Refusing request to protect against SAER 429 lockout.`,
      nextSlotAtIso: nextIso,
      apiPath,
      quotaStatus: status,
    });
  }
}

export function recordSaerQuotaUsage(
  apiPath: string,
  overrideOptions?: SaerPacerOptions,
): void {
  const effective = mergePacerOptions(overrideOptions);
  const nowMs = (effective.nowFn ?? Date.now)();
  const events = readQuotaEvents(nowMs, effective);
  events.push({
    tsMs: nowMs,
    isFlightBoard: isFlightBoardPath(apiPath),
  });
  writeQuotaEvents(events, effective);
}

export function computeSaerJitterMs(
  kind: SaerPacingKind,
  randomFn: () => number,
): number {
  const min =
    kind === "deep_flight" ? DEEP_FLIGHT_PACING_MIN_MS : STANDARD_PACING_MIN_MS;
  const max =
    kind === "deep_flight" ? DEEP_FLIGHT_PACING_MAX_MS : STANDARD_PACING_MAX_MS;
  const clamped = Math.min(0.999999999, Math.max(0, randomFn()));
  return min + Math.floor(clamped * (max - min + 1));
}

export function readSaerCooldownState(
  cooldownFile?: string,
  nowFn?: () => number,
): SaerCooldownState | null {
  const target = resolveCooldownPath(cooldownFile, activeOptions);
  if (!existsSync(target)) return null;

  try {
    const raw = JSON.parse(readFileSync(target, "utf8")) as unknown;
    const parsed = SaerCooldownStateSchema.safeParse(raw);
    if (!parsed.success) return null;

    const now = (nowFn ?? activeOptions.nowFn ?? Date.now)();
    if (parsed.data.cooldownUntilMs <= now) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export function assertSaerCircuitClosed(
  cooldownFile?: string,
  nowFn?: () => number,
): void {
  const now = nowFn ?? activeOptions.nowFn ?? Date.now;
  const state = readSaerCooldownState(cooldownFile, now);
  if (state && state.cooldownUntilMs > now()) {
    throw new SaerCooldownError({
      status: state.status,
      reason: state.reason,
      cooldownUntilIso: state.cooldownUntilIso,
      apiPath: state.apiPath,
      retryAfterSeconds: state.retryAfterSeconds ?? null,
      failureKind: state.failureKind,
    });
  }
}

export function tripSaerCircuitBreaker(
  params: TripSaerCircuitBreakerParams,
): SaerCooldownError {
  const now = params.nowFn ?? activeOptions.nowFn ?? Date.now;
  const nowMs = now();
  const durationMs = Math.max(
    1,
    params.durationMs ?? DEFAULT_COOLDOWN_DURATION_MS,
  );
  const cooldownUntilMs = nowMs + durationMs;
  const trippedAtIso = new Date(nowMs).toISOString();
  const cooldownUntilIso = new Date(cooldownUntilMs).toISOString();
  const target = resolveCooldownPath(params.cooldownFile, activeOptions);

  const safeApiPath = redactSecrets(
    params.apiPath.split("?")[0] ?? params.apiPath,
    params.extraSecrets,
  );
  const safeReason = redactSecrets(params.reason, params.extraSecrets);

  const state: SaerCooldownState = SaerCooldownStateSchema.parse({
    trippedAtIso,
    cooldownUntilIso,
    cooldownUntilMs,
    status: params.status,
    apiPath: safeApiPath,
    reason: safeReason,
    ...(params.failureKind ? { failureKind: params.failureKind } : {}),
    ...(params.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: params.retryAfterSeconds }
      : {}),
  });

  writeFileAtomicSync(target, `${JSON.stringify(state, null, 2)}\n`, 0o600);

  logger.warn("SAER.PK anti-ban circuit breaker tripped", {
    status: params.status,
    apiPath: safeApiPath,
    cooldownUntilIso,
    reason: safeReason,
    ...(params.retryAfterSeconds !== undefined &&
    params.retryAfterSeconds !== null
      ? { retryAfterSeconds: params.retryAfterSeconds }
      : {}),
  });

  return new SaerCooldownError({
    status: params.status,
    reason: safeReason,
    cooldownUntilIso,
    apiPath: safeApiPath,
    retryAfterSeconds: params.retryAfterSeconds ?? null,
    failureKind: params.failureKind,
    extraSecrets: params.extraSecrets,
  });
}

export function clearSaerCooldownState(cooldownFile?: string): void {
  const target = resolveCooldownPath(cooldownFile, activeOptions);
  if (existsSync(target)) {
    rmSync(target, { force: true });
  }
}

export function createSaerPacer(options: SaerPacerOptions = {}): SaerPacer {
  const useDiskPersistence = shouldPersistPacingOnDisk(options);
  let localLastCompletedAtMs: number | null = null;
  const sleepFn = options.sleepFn;
  const randomFn = options.randomFn ?? Math.random;
  const nowFn = options.nowFn ?? Date.now;
  const pacingFile = resolvePacingPath(options);

  return {
    async waitForSlot(
      kind: SaerPacingKind,
      signal?: AbortSignal,
    ): Promise<number> {
      if (signal?.aborted) {
        throw signal.reason instanceof Error
          ? signal.reason
          : new Error("Aborted");
      }
      const diskSlot = useDiskPersistence
        ? readPersistedLastSlotAtMs(pacingFile)
        : null;
      const effectiveLast =
        localLastCompletedAtMs !== null && diskSlot !== null
          ? Math.max(localLastCompletedAtMs, diskSlot)
          : (localLastCompletedAtMs ?? diskSlot);
      if (effectiveLast === null) {
        return 0;
      }
      if (!shouldEnforcePacingDelay(options)) {
        return 0;
      }
      const targetSpacingMs = computeSaerJitterMs(kind, randomFn);
      const elapsedMs = Math.max(0, nowFn() - effectiveLast);
      const waitMs = Math.max(0, targetSpacingMs - elapsedMs);
      if (waitMs > 0) {
        if (sleepFn) {
          await sleepFn(waitMs);
        } else {
          await defaultSleep(waitMs, signal);
        }
      }
      return waitMs;
    },
    markCompleted(): void {
      const nowMs = nowFn();
      localLastCompletedAtMs = nowMs;
      if (useDiskPersistence) {
        writePersistedLastSlotAtMs(pacingFile, nowMs);
      }
    },
    assertCircuitClosed(): void {
      assertSaerCircuitClosed(options.cooldownFilePath, nowFn);
    },
    assertQuotaAvailable(apiPath: string): void {
      assertSaerQuotaAvailable(apiPath, options);
    },
    recordQuotaUsage(apiPath: string): void {
      recordSaerQuotaUsage(apiPath, options);
    },
    readQuotaStatus(): SaerQuotaStatus {
      return readSaerQuotaStatus(options);
    },
    tripCircuitBreaker(
      params: Omit<TripSaerCircuitBreakerParams, "cooldownFile" | "nowFn">,
    ): SaerCooldownError {
      return tripSaerCircuitBreaker({
        ...params,
        cooldownFile: options.cooldownFilePath,
        nowFn,
      });
    },
    readCooldownState(): SaerCooldownState | null {
      return readSaerCooldownState(options.cooldownFilePath, nowFn);
    },
    reset(): void {
      localLastCompletedAtMs = null;
    },
  };
}

export async function waitForSaerPacingSlot(
  kind: SaerPacingKind = "standard",
  overrideOptions?: SaerPacerOptions,
  signal?: AbortSignal,
): Promise<number> {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("Aborted");
  }
  const effective = mergePacerOptions(overrideOptions);
  const useDiskPersistence = shouldPersistPacingOnDisk(effective);
  const pacingFile = resolvePacingPath(effective);
  const diskSlot = useDiskPersistence
    ? readPersistedLastSlotAtMs(pacingFile)
    : null;
  const effectiveLast =
    lastCompletedAtMs !== null && diskSlot !== null
      ? Math.max(lastCompletedAtMs, diskSlot)
      : (lastCompletedAtMs ?? diskSlot);

  if (effectiveLast === null) {
    return 0;
  }
  if (!shouldEnforcePacingDelay(effective)) {
    return 0;
  }
  const nowFn = effective.nowFn ?? Date.now;
  const randomFn = effective.randomFn ?? Math.random;
  const sleepFn = effective.sleepFn;

  const targetSpacingMs = computeSaerJitterMs(kind, randomFn);
  const elapsedMs = Math.max(0, nowFn() - effectiveLast);
  let waitMs = Math.max(0, targetSpacingMs - elapsedMs);

  // Also respect rolling 60s <= 5 req/min burst window
  const caps = resolveHourlyCaps(effective);
  const nowMs = nowFn();
  const events = readQuotaEvents(nowMs, effective);
  const minuteEvents = events.filter((e) => e.tsMs > nowMs - BURST_WINDOW_MS);
  if (minuteEvents.length >= caps.limitPerMinute && minuteEvents[0]) {
    const burstWaitMs = Math.max(
      0,
      minuteEvents[0].tsMs + BURST_WINDOW_MS + 1_000 - nowMs,
    );
    waitMs = Math.max(waitMs, burstWaitMs);
  }

  if (waitMs > 0) {
    if (sleepFn) {
      await sleepFn(waitMs);
    } else {
      await defaultSleep(waitMs, signal);
    }
  }
  return waitMs;
}

export function markSaerRequestCompleted(
  overrideNowFn?: () => number,
  overrideOptions?: SaerPacerOptions,
): void {
  const effective = mergePacerOptions(overrideOptions);
  const nowFn = overrideNowFn ?? effective.nowFn ?? Date.now;
  const nowMs = nowFn();
  lastCompletedAtMs = nowMs;
  if (shouldPersistPacingOnDisk(effective)) {
    writePersistedLastSlotAtMs(resolvePacingPath(effective), nowMs);
  }
}

export function setSaerPacerOptionsForTests(options: SaerPacerOptions): void {
  activeOptions = { ...options };
  lastCompletedAtMs = null;
  inMemoryQuotaEvents = [];
}

export function resetSaerPacerForTests(): void {
  activeOptions = {};
  lastCompletedAtMs = null;
  globalFifoQueue = Promise.resolve();
  inMemoryQuotaEvents = [];
}
