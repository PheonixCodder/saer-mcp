import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatLogLine, redactSecrets } from "../../src/logger.js";

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.name.endsWith(".ts")) {
      results.push(full);
    }
  }
  return results;
}

describe("Spec 0001 & 0002: Logger Redaction & CONST-SEC-01 Read-Only Guard", () => {
  it("redacts passwords, 2FA/TOTP codes, tokens, JWTs, cookies, and emails (covers: AC-4)", () => {
    const sample = formatLogLine("info", "auth debug", {
      email: "agent@alramlahtravels.com",
      token: "abcdef1234567890",
      totp: "482910",
      header: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456",
    });
    expect(sample).not.toContain("agent@alramlahtravels.com");
    expect(sample).not.toContain("abcdef1234567890");
    expect(sample).not.toContain("482910");
    expect(sample).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(redactSecrets("sessionid=XYZ987654")).not.toContain("XYZ987654");
  });

  it("enforces CONST-SEC-01: zero booking, hold, deposit, or profile mutation triggers in src/ (covers: AC-1, AC-3)", () => {
    const srcRoot = join(process.cwd(), "src");
    const files = collectTsFiles(srcRoot);
    expect(files.length).toBeGreaterThan(0);

    const forbiddenClickPatterns = [
      /click\([^)]*book\s*now/i,
      /click\([^)]*place\s*order/i,
      /click\([^)]*send\s*to\s*desk/i,
      /click\([^)]*send\s*deposit/i,
      /click\([^)]*add\s*account/i,
      /click\([^)]*cancel\s*booking/i,
    ];

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const pattern of forbiddenClickPatterns) {
        expect(content, `Forbidden mutation click in ${file}`).not.toMatch(pattern);
      }
      // CONST-SEC-04: no process.stdout.write or console.log in src/
      expect(content, `Stdout pollution in ${file}`).not.toMatch(/\bconsole\.log\s*\(/);
      expect(content, `Direct stdout write in ${file}`).not.toMatch(/process\.stdout\.write\s*\(/);
    }
  });
});
