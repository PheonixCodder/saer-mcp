import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getHomeDir } from "./platform.js";

export const DEFAULT_SAER_API_BASE = "https://api.saer.pk";
export const DEFAULT_ALRAMLAH_SYNC_URL =
  "http://localhost:3000/api/admin/vendor-sync";

export interface AutoLoginCredentials {
  email: string;
  password: string;
  apiBase?: string;
}

export interface AlRamlahSyncConfig {
  syncUrl: string;
  syncToken: string | null;
}

export function credentialsFilePath(): string {
  return (
    process.env.SAER_MCP_CREDENTIALS_FILE?.trim() || join(getHomeDir(), ".env")
  );
}

export function sessionFilePath(): string {
  return (
    process.env.SAER_MCP_SESSION_FILE?.trim() ||
    join(getHomeDir(), "session.json")
  );
}

export function parseDotEnv(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function assertAllowedSaerApiBase(raw?: string): string {
  const candidate = raw?.trim() || DEFAULT_SAER_API_BASE;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("Invalid SAER_API_BASE configured.");
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || host !== "api.saer.pk") {
    throw new Error(
      "SAER_API_BASE must target https://api.saer.pk strictly.",
    );
  }
  return parsed.origin;
}

function readDotEnvFileSafely(customFile?: string): Record<string, string> {
  // Never implicitly read the developer host's ~/.saer-mcp/.env inside VITEST unless
  // an explicit customFile, SAER_MCP_CREDENTIALS_FILE, or SAER_MCP_HOME is supplied.
  if (
    process.env.VITEST &&
    !customFile &&
    !process.env.SAER_MCP_CREDENTIALS_FILE?.trim() &&
    !process.env.SAER_MCP_HOME?.trim()
  ) {
    return {};
  }
  const target = customFile ?? credentialsFilePath();
  return existsSync(target) ? parseDotEnv(readFileSync(target, "utf8")) : {};
}

/**
 * Loads SAER.PK credentials strictly from `process.env` or outside-Git `~/.saer-mcp/.env`.
 * Never exposes secret values in status responses, fixtures, or logs (CONST-SEC-02).
 */
export function loadAutoLoginCredentials(
  customFile?: string,
): AutoLoginCredentials | null {
  const fileVars = readDotEnvFileSafely(customFile);

  const fileEmail =
    fileVars.SAER_EMAIL?.trim() || fileVars.SAER_USERNAME?.trim() || "";
  const envEmail =
    process.env.SAER_EMAIL?.trim() || process.env.SAER_USERNAME?.trim() || "";
  const email = customFile ? fileEmail : envEmail || fileEmail;

  const filePassword = fileVars.SAER_PASSWORD?.trim() ?? "";
  const envPassword = process.env.SAER_PASSWORD?.trim() ?? "";
  const password = customFile ? filePassword : envPassword || filePassword;

  if (!email || !password) return null;

  const rawBase = customFile
    ? fileVars.SAER_API_BASE?.trim()
    : process.env.SAER_API_BASE?.trim() || fileVars.SAER_API_BASE?.trim();

  return {
    email,
    password,
    ...(rawBase ? { apiBase: assertAllowedSaerApiBase(rawBase) } : {}),
  };
}

export function hasAutoLoginCredentials(customFile?: string): boolean {
  return loadAutoLoginCredentials(customFile) !== null;
}

/**
 * Loads an optional pre-seeded Bearer JWT token from `process.env.SAER_ACCESS_TOKEN`
 * or `~/.saer-mcp/.env` (never logged).
 */
export function loadAccessTokenOverride(customFile?: string): string | null {
  const fileVars = readDotEnvFileSafely(customFile);
  const fileTok = fileVars.SAER_ACCESS_TOKEN?.trim() ?? "";
  const envTok = process.env.SAER_ACCESS_TOKEN?.trim() ?? "";
  const token = customFile ? fileTok : envTok || fileTok;
  return token.length > 0 ? token : null;
}

/**
 * Loads Al Ramlah Travels vendor-sync endpoint URL & Bearer token from `process.env`
 * or outside-Git `~/.saer-mcp/.env` (CONST-SEC-02). Never exposes tokens in status or logs.
 */
export function loadAlRamlahSyncConfig(
  customFile?: string,
): AlRamlahSyncConfig {
  const fileVars = readDotEnvFileSafely(customFile);

  const envUrl = process.env.ALRAMLAH_SYNC_URL?.trim();
  const fileUrl = fileVars.ALRAMLAH_SYNC_URL?.trim();
  const syncUrl =
    (customFile ? fileUrl || envUrl : envUrl || fileUrl) ||
    DEFAULT_ALRAMLAH_SYNC_URL;

  const envToken =
    process.env.ALRAMLAH_SYNC_TOKEN?.trim() ||
    process.env.VENDOR_SYNC_TOKEN?.trim();
  const fileToken =
    fileVars.ALRAMLAH_SYNC_TOKEN?.trim() || fileVars.VENDOR_SYNC_TOKEN?.trim();
  const rawToken = customFile ? fileToken || envToken : envToken || fileToken;

  return {
    syncUrl,
    syncToken: rawToken && rawToken.length > 0 ? rawToken : null,
  };
}

export function hasAlRamlahSyncToken(customFile?: string): boolean {
  return loadAlRamlahSyncConfig(customFile).syncToken !== null;
}
