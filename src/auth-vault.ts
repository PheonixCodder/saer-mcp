import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_DIR } from "./platform.js";

export interface AutoLoginCredentials {
  email: string;
  password: string;
}

export function credentialsFilePath(): string {
  return process.env.SAER_MCP_CREDENTIALS_FILE ?? join(HOME_DIR, ".env");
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

/**
 * Loads optional SAER.PK credentials strictly from outside the Git repository (~/.saer-mcp/.env).
 * Never exposes secret values in status responses, fixtures, or logs (CONST-SEC-02).
 */
export function loadAutoLoginCredentials(
  customFile?: string,
): AutoLoginCredentials | null {
  const target = customFile ?? credentialsFilePath();
  if (!existsSync(target)) return null;
  const parsed = parseDotEnv(readFileSync(target, "utf8"));
  const email = parsed.SAER_EMAIL?.trim() ?? "";
  const password = parsed.SAER_PASSWORD?.trim() ?? "";
  if (!email || !password) return null;
  return { email, password };
}

export function hasAutoLoginCredentials(customFile?: string): boolean {
  return loadAutoLoginCredentials(customFile) !== null;
}
