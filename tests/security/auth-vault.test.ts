import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  hasAutoLoginCredentials,
  loadAutoLoginCredentials,
  parseDotEnv,
} from "../../src/auth-vault.js";
import { formatLogLine } from "../../src/logger.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Spec 0010: External ~/.saer-mcp/.env Vault & Secret Redaction", () => {
  it("parses quoted and unquoted .env files and ignores comments (covers: AC-1)", () => {
    const parsed = parseDotEnv(
      [
        "# SAER.PK credentials",
        'SAER_EMAIL="ops@alramlahtravels.com"',
        "SAER_PASSWORD='My$ecret#Pass'",
      ].join("\n"),
    );
    expect(parsed.SAER_EMAIL).toBe("ops@alramlahtravels.com");
    expect(parsed.SAER_PASSWORD).toBe("My$ecret#Pass");
  });

  it("loads credentials from external file and returns null when missing or incomplete (covers: AC-1, AC-2)", () => {
    const dir = mkdtempSync(join(tmpdir(), "saer-vault-"));
    tempDirs.push(dir);

    const missing = join(dir, "missing.env");
    expect(hasAutoLoginCredentials(missing)).toBe(false);
    expect(loadAutoLoginCredentials(missing)).toBeNull();

    const incomplete = join(dir, "incomplete.env");
    writeFileSync(incomplete, "SAER_EMAIL=ops@alramlahtravels.com\n", "utf8");
    expect(hasAutoLoginCredentials(incomplete)).toBe(false);

    const valid = join(dir, "valid.env");
    writeFileSync(
      valid,
      "SAER_EMAIL=ops@alramlahtravels.com\nSAER_PASSWORD=SuperSecret123\n",
      "utf8",
    );
    expect(hasAutoLoginCredentials(valid)).toBe(true);
    const creds = loadAutoLoginCredentials(valid);
    expect(creds).toEqual({
      email: "ops@alramlahtravels.com",
      password: "SuperSecret123",
    });

    // CONST-SEC-02: logger must never leak email or password
    const line = formatLogLine("info", "vault check", {
      email: creds?.email,
      password: creds?.password,
    });
    expect(line).not.toContain("ops@alramlahtravels.com");
    expect(line).not.toContain("SuperSecret123");
  });
});
