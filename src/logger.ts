/**
 * PII, 2FA & Credential-Redacting Structured Stderr Logger (CONST-SEC-02, CONST-SEC-04).
 * Never writes to process.stdout because stdout belongs exclusively to MCP JSON-RPC.
 */

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [
    /(?:sessionid|session_id|connect\.sid|access_token|refresh_token|csrf_token|xsrf-token)\s*=\s*[A-Za-z0-9._~+/-]+/gi,
    "session=[REDACTED]",
  ],
  [/\bBearer\s+[^\s"']+/gi, "Bearer [REDACTED]"],
  [
    /((?:password|passwd|pwd|secret|alramlah_sync_token|synctoken|token|totp|otp|x-saer-token|authorization|cookie|set-cookie)["']?\s*[:=]\s*["']?)(?:Bearer\s+[^\s"']+|[^"'\s,&;}]+)/gi,
    "$1[REDACTED]",
  ],
  [
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    "[REDACTED_EMAIL]",
  ],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]"],
];

export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  let out = input;
  const envSyncToken = process.env.ALRAMLAH_SYNC_TOKEN?.trim();
  const allSecrets = envSyncToken ? [...extraSecrets, envSyncToken] : extraSecrets;
  for (const secret of allSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 3) {
      out = out.split(trimmed).join("[REDACTED]");
    }
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export function formatLogLine(
  level: LogLevel,
  message: string,
  meta?: Record<string, unknown>,
  extraSecrets: string[] = [],
): string {
  const payload = {
    ts: new Date().toISOString(),
    level,
    msg: message,
    ...(meta ? { meta } : {}),
  };
  return redactSecrets(JSON.stringify(payload), extraSecrets);
}

export const logger = {
  debug(message: string, meta?: Record<string, unknown>): void {
    if (process.env.SAER_MCP_DEBUG === "1") {
      process.stderr.write(`${formatLogLine("debug", message, meta)}\n`);
    }
  },
  info(message: string, meta?: Record<string, unknown>): void {
    process.stderr.write(`${formatLogLine("info", message, meta)}\n`);
  },
  warn(message: string, meta?: Record<string, unknown>): void {
    process.stderr.write(`${formatLogLine("warn", message, meta)}\n`);
  },
  error(message: string, meta?: Record<string, unknown>): void {
    process.stderr.write(`${formatLogLine("error", message, meta)}\n`);
  },
};
