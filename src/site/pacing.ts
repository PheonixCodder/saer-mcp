import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { logger } from "../logger.js";
import { HOME_DIR, writeFileAtomicSync } from "../platform.js";

export type SaerCooldownStatus = number | "challenge";
export type SaerPacingKind = "standard" | "deep_flight";

export const DEFAULT_COOLDOWN_DURATION_MS = 60 * 60 * 1000;
export const STANDARD_PACING_MIN_MS = 4_000;
export const STANDARD_PACING_MAX_MS = 8_000;
export const DEEP_FLIGHT_PACING_MIN_MS = 8_000;
export const DEEP_FLIGHT_PACING_MAX_MS = 14_000;

export const CIRCUIT_BREAKER_HTTP_STATUSES = new Set<number>([
  429, 403, 500, 502, 503, 504,
  520, 521, 522, 523, 524, 525, 526, 527, 528, 529, 530,
]);

export function isCircuitBreakerStatus(status: number): boolean {
  return CIRCUIT_BREAKER_HTTP_STATUSES.has(status);
}

export function isDeepFlightPath(apiPath: string): boolean {
  return /^\/api\/public-packages\/flight-board\?(?:[^#]*&)?flight=/i.test(apiPath);
}

/**
 * Detects Cloudflare / Turnstile / HTML anti-bot challenge responses BEFORE JSON.parse (E-073).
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
    /cloudflare|turnstile|recaptcha|hcaptcha|verify you are human/i.test(sample)
  ) {
    return "HTML anti-bot challenge interstitial detected";
  }
  return null;
}

export const SaerCooldownStateSchema = z.object({
  trippedAtIso: z.string(),
  cooldownUntilIso: z.string(),
  cooldownUntilMs: z.number().finite(),
  status: z.union([z.number().int(), z.literal("challenge")]),
  apiPath: z.string(),
  reason: z.string(),
});

export type SaerCooldownState = z.infer<typeof SaerCooldownStateSchema>;

const PacingStateSchema = z.object({
  lastSlotAtMs: z.number().finite().nonnegative(),
});

export class SaerCooldownError extends Error {
  readonly status: SaerCooldownStatus;
  readonly reason: string;
  readonly cooldownUntilIso: string;
  readonly apiPath?: string;

  constructor(params: {
    status: SaerCooldownStatus;
    reason: string;
    cooldownUntilIso: string;
    apiPath?: string;
  }) {
    super(
      `SAER.PK anti-ban circuit breaker open (status=${String(params.status)}) until ${params.cooldownUntilIso}: ${params.reason}`,
    );
    this.name = "SaerCooldownError";
    this.status = params.status;
    this.reason = params.reason;
    this.cooldownUntilIso = params.cooldownUntilIso;
    if (params.apiPath !== undefined) {
      this.apiPath = params.apiPath;
    }
  }
}

export interface SaerPacerOptions {
  cooldownFilePath?: string;
  pacingFilePath?: string;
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
  cooldownFile?: string;
  nowFn?: () => number;
}

export interface SaerPacer {
  waitForSlot(kind: SaerPacingKind, signal?: AbortSignal): Promise<number>;
  markCompleted(): void;
  assertCircuitClosed(): void;
  tripCircuitBreaker(
    params: Omit<TripSaerCircuitBreakerParams, "cooldownFile" | "nowFn">,
  ): SaerCooldownError;
  readCooldownState(): SaerCooldownState | null;
  reset(): void;
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

let activeOptions: SaerPacerOptions = {};
let lastCompletedAtMs: number | null = null;

export function defaultCooldownFilePath(): string {
  const envFile = process.env.SAER_MCP_COOLDOWN_FILE?.trim();
  if (envFile) return envFile;
  const envHome = process.env.SAER_MCP_HOME?.trim();
  return join(envHome || HOME_DIR, "cooldown.json");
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

function writePersistedLastSlotAtMs(pacingFile: string, lastSlotAtMs: number): void {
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

function computeJitterMs(kind: SaerPacingKind, randomFn: () => number): number {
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
    });
  }
}

export function tripSaerCircuitBreaker(
  params: TripSaerCircuitBreakerParams,
): SaerCooldownError {
  const now = params.nowFn ?? activeOptions.nowFn ?? Date.now;
  const nowMs = now();
  const durationMs = Math.max(1, params.durationMs ?? DEFAULT_COOLDOWN_DURATION_MS);
  const cooldownUntilMs = nowMs + durationMs;
  const trippedAtIso = new Date(nowMs).toISOString();
  const cooldownUntilIso = new Date(cooldownUntilMs).toISOString();
  const target = resolveCooldownPath(params.cooldownFile, activeOptions);

  const state: SaerCooldownState = SaerCooldownStateSchema.parse({
    trippedAtIso,
    cooldownUntilIso,
    cooldownUntilMs,
    status: params.status,
    apiPath: params.apiPath,
    reason: params.reason,
  });

  writeFileAtomicSync(target, `${JSON.stringify(state, null, 2)}\n`, 0o600);

  logger.warn("SAER.PK anti-ban circuit breaker tripped", {
    status: params.status,
    apiPath: params.apiPath,
    cooldownUntilIso,
    reason: params.reason,
  });

  return new SaerCooldownError({
    status: params.status,
    reason: params.reason,
    cooldownUntilIso,
    apiPath: params.apiPath,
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
    async waitForSlot(kind: SaerPacingKind, signal?: AbortSignal): Promise<number> {
      if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error("Aborted");
      }
      const diskSlot = useDiskPersistence ? readPersistedLastSlotAtMs(pacingFile) : null;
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
      const targetSpacingMs = computeJitterMs(kind, randomFn);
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
    throw signal.reason instanceof Error ? signal.reason : new Error("Aborted");
  }
  const effective = overrideOptions ?? activeOptions;
  const useDiskPersistence = shouldPersistPacingOnDisk(effective);
  const pacingFile = resolvePacingPath(effective);
  const diskSlot = useDiskPersistence ? readPersistedLastSlotAtMs(pacingFile) : null;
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

  const targetSpacingMs = computeJitterMs(kind, randomFn);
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
}

export function markSaerRequestCompleted(overrideNowFn?: () => number): void {
  const nowFn = overrideNowFn ?? activeOptions.nowFn ?? Date.now;
  const nowMs = nowFn();
  lastCompletedAtMs = nowMs;
  if (shouldPersistPacingOnDisk(activeOptions)) {
    writePersistedLastSlotAtMs(resolvePacingPath(activeOptions), nowMs);
  }
}

export function setSaerPacerOptionsForTests(options: SaerPacerOptions): void {
  activeOptions = { ...options };
  lastCompletedAtMs = null;
}

export function resetSaerPacerForTests(): void {
  activeOptions = {};
  lastCompletedAtMs = null;
}
