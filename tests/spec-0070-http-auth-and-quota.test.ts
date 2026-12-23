import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redactSecrets } from "../src/logger.js";
import { assertReadOnlyApiPath, SaerHttpClient } from "../src/site/client.js";
import {
  DEFAULT_COOLDOWN_DURATION_MS,
  RETRY_AFTER_BUFFER_MS,
  TRANSIENT_RELOAD_DEFER_MS,
  isInSaerReloadWindow,
  readSaerCooldownState,
  readSaerQuotaStatus,
  resetSaerPacerForTests,
  SaerAuthExpiredError,
  SaerCooldownError,
  SaerQuotaExceededError,
  SaerTotpRequiredError,
  SaerTransientReloadError,
} from "../src/site/pacing.js";
import { makeFakeJwt } from "./fixtures/saer-v2-fixtures.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "saer-0070-auth-"));
  tempDirs.push(dir);
  return dir;
}

describe("Spec 0070 AC-1 & AC-2: Pure Direct HTTP Auth, Quota Cap, Reload Window & Read-Only Guard", () => {
  beforeEach(() => {
    resetSaerPacerForTests();
  });

  afterEach(() => {
    resetSaerPacerForTests();
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("authenticates via direct POST /api/agencies/unified-login, persists session.json atomically, and proactively rotates JWT via Bearer-to-Bearer /api/auth/refresh (covers: AC-1)", async () => {
    const dir = createTempDir();
    const sessionFile = join(dir, "session.json");
    const cooldownFile = join(dir, "cooldown.json");
    const quotaFile = join(dir, "quota.json");
    let fakeNow = Date.UTC(2026, 11, 23, 10, 20, 0); // :20 (outside :59..:03)

    const initialJwt = makeFakeJwt(Math.floor(fakeNow / 1_000) + 1_200); // 20m TTL
    const rotatedJwt = makeFakeJwt(Math.floor(fakeNow / 1_000) + 7_200); // 2h TTL

    const seenRequests: Array<{
      url: string;
      method: string;
      authHeader: string | null;
      body: string | null;
    }> = [];

    const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      seenRequests.push({
        url,
        method: init?.method ?? "GET",
        authHeader: headers.get("authorization"),
        body: typeof init?.body === "string" ? init.body : null,
      });

      if (url.endsWith("/api/agencies/unified-login")) {
        return new Response(
          JSON.stringify({
            access_token: initialJwt,
            user_type: "agency",
            agency_name: "Al Ramlah Travels",
            agency: {
              _id: "ag-01",
              discount_group_id: "6b26e22d5fda651e281e9a1f",
              commission_group_id: null,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/api/auth/refresh")) {
        return new Response(JSON.stringify({ access_token: rotatedJwt }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/api/agencies/me/markup")) {
        return new Response(
          JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const client = new SaerHttpClient({
      credentials: { email: "ops@alramlah.test", password: "top-secret-password" },
      sessionFilePath: sessionFile,
      fetchImpl: fetchSpy,
      pacing: {
        cooldownFilePath: cooldownFile,
        quotaFilePath: quotaFile,
        nowFn: () => fakeNow,
        enforceDelayInTest: false,
      },
    });

    // 1. First request performs single-shot unified-login and persists session.json
    const mk1 = await client.requestJson<{ umrah: number }>("/api/agencies/me/markup");
    expect(mk1.umrah).toBe(0);
    expect(existsSync(sessionFile)).toBe(true);
    const saved = JSON.parse(readFileSync(sessionFile, "utf8")) as {
      accessToken: string;
      agencyName: string;
    };
    expect(saved.accessToken).toBe(initialJwt);
    expect(saved.agencyName).toBe("Al Ramlah Travels");

    // 2. Advance clock by 10m -> only 10m left (<= 15m proactive buffer) -> MUST send Authorization: Bearer <initialJwt> to /api/auth/refresh
    fakeNow += 10 * 60_000;
    const mk2 = await client.requestJson<{ umrah: number }>("/api/agencies/me/markup");
    expect(mk2.umrah).toBe(0);

    const refreshCall = seenRequests.find((r) =>
      r.url.endsWith("/api/auth/refresh"),
    );
    expect(refreshCall).toBeDefined();
    expect(refreshCall?.method).toBe("POST");
    expect(refreshCall?.authHeader).toBe(`Bearer ${initialJwt}`);

    const lastMarkupCall = seenRequests[seenRequests.length - 1];
    expect(lastMarkupCall?.authHeader).toBe(`Bearer ${rotatedJwt}`);

    // Verify secret scrubbing
    const redacted = redactSecrets(
      `Authorization: Bearer ${rotatedJwt} password=top-secret-password x-saer-token: abcdef1234567890`,
      ["top-secret-password"],
    );
    expect(redacted).not.toContain(rotatedJwt);
    expect(redacted).not.toContain("top-secret-password");
    expect(redacted).not.toContain("abcdef1234567890");
  });

  it("halts with 0 retries on 2FA challenge (SaerTotpRequiredError) and rejects branch persona (covers: AC-1)", async () => {
    const dir = createTempDir();
    const cooldownFile = join(dir, "cooldown.json");
    const quotaFile = join(dir, "quota.json");
    const fakeNow = Date.UTC(2026, 11, 23, 10, 25, 0);

    const totpFetch = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({ two_factor: "verify_required" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const totpClient = new SaerHttpClient({
      credentials: { email: "ops@alramlah.test", password: "secret" },
      sessionFilePath: null,
      fetchImpl: totpFetch,
      pacing: {
        cooldownFilePath: cooldownFile,
        quotaFilePath: quotaFile,
        nowFn: () => fakeNow,
        enforceDelayInTest: false,
      },
    });

    await expect(
      totpClient.requestJson("/api/agencies/me/markup"),
    ).rejects.toBeInstanceOf(SaerTotpRequiredError);
    expect(totpFetch).toHaveBeenCalledTimes(1);
    expect(totpClient.getHealthSnapshot().requiresOperatorLogin).toBe(true);
    expect(readSaerCooldownState(cooldownFile, () => fakeNow)?.failureKind).toBe(
      "totp_required",
    );

    // Branch persona rejection
    const dir2 = createTempDir();
    const branchFetch = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          access_token: makeFakeJwt(Math.floor(fakeNow / 1_000) + 3_600),
          user_type: "branch",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const branchClient = new SaerHttpClient({
      credentials: { email: "branch@alramlah.test", password: "secret" },
      sessionFilePath: null,
      fetchImpl: branchFetch,
      pacing: {
        cooldownFilePath: join(dir2, "cooldown.json"),
        quotaFilePath: join(dir2, "quota.json"),
        nowFn: () => fakeNow,
        enforceDelayInTest: false,
      },
    });
    await expect(
      branchClient.requestJson("/api/agencies/me/markup"),
    ).rejects.toBeInstanceOf(SaerAuthExpiredError);
  });

  it("blocks every mutation/booking/deposit/GDS path before network I/O and enforces offline VITEST guard (covers: AC-1)", async () => {
    const forbiddenMutations = [
      ["POST", "/api/umrah-orders/book"],
      ["POST", "/api/umrah-orders/123/send-to-desk"],
      ["POST", "/api/umrah-orders/123/cancel"],
      ["POST", "/api/ticket-bookings/"],
      ["POST", "/api/ticket-bookings/123/pay-ledger"],
      ["POST", "/api/ticket-bookings/123/remake"],
      ["POST", "/api/deposits/create"],
      ["POST", "/api/flights/123/fare-offer"],
      ["POST", "/api/agencies/me/markup"],
      ["GET", "/api/flight-search/live"],
      ["GET", "/api/public-pay/checkout"],
    ] as const;

    for (const [method, apiPath] of forbiddenMutations) {
      expect(() => assertReadOnlyApiPath(apiPath, method)).toThrow(
        /CONST-SEC-01/,
      );
    }

    // Valid read-only paths allowed
    expect(() =>
      assertReadOnlyApiPath("/api/discounts/6b26e22d5fda651e281e9a1f", "GET"),
    ).not.toThrow();
    expect(() =>
      assertReadOnlyApiPath("/api/public-packages/hotel-stays", "POST"),
    ).not.toThrow();
    expect(() =>
      assertReadOnlyApiPath("/api/umrah-orders/quote", "POST"),
    ).not.toThrow();

    // Offline VITEST guard rejects unmocked global fetch to api.saer.pk
    const unmockedClient = new SaerHttpClient({
      accessToken: "opaque-test-token",
      sessionFilePath: null,
    });
    await expect(
      unmockedClient.requestJson("/api/agencies/me/markup"),
    ).rejects.toThrow(/Offline test guard/);
  });

  it("enforces persistent rolling hourly total & /flight-board quota caps BEFORE network I/O (covers: AC-2)", async () => {
    const dir = createTempDir();
    const cooldownFile = join(dir, "cooldown.json");
    const quotaFile = join(dir, "quota.json");
    let fakeNow = Date.UTC(2026, 11, 23, 11, 15, 0);

    const fetchSpy = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ flights: [], hotels: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    // Configure hourlyCap=10 (min clamp) and flightBoardHourlyCap=3
    const clientA = new SaerHttpClient({
      accessToken: "opaque-token",
      sessionFilePath: null,
      fetchImpl: fetchSpy,
      pacing: {
        cooldownFilePath: cooldownFile,
        quotaFilePath: quotaFile,
        hourlyCap: 10,
        flightBoardHourlyCap: 3,
        nowFn: () => fakeNow,
        enforceDelayInTest: false,
      },
    });

    await clientA.requestJson("/api/public-packages/flight-board");
    await clientA.requestJson("/api/public-packages/flight-board?flight=fl-1");
    await clientA.requestJson("/api/public-packages/flight-board?flight=fl-2");
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    // A brand-new client instance reading the persisted quota.json MUST refuse the 4th /flight-board call BEFORE network!
    const clientB = new SaerHttpClient({
      accessToken: "opaque-token",
      sessionFilePath: null,
      fetchImpl: fetchSpy,
      pacing: {
        cooldownFilePath: cooldownFile,
        quotaFilePath: quotaFile,
        hourlyCap: 10,
        flightBoardHourlyCap: 3,
        nowFn: () => fakeNow,
        enforceDelayInTest: false,
      },
    });

    let quotaErr: unknown;
    try {
      await clientB.requestJson("/api/public-packages/flight-board?flight=fl-3");
    } catch (err: unknown) {
      quotaErr = err;
    }
    expect(quotaErr).toBeInstanceOf(SaerQuotaExceededError);
    expect((quotaErr as SaerQuotaExceededError).quotaLimited).toBe(true);
    expect((quotaErr as SaerQuotaExceededError).failureKind).toBe("quota_cap");
    expect(fetchSpy).toHaveBeenCalledTimes(3); // 0 network calls after cap hit!

    // Non-flight-board calls still have remaining total quota (7 left of 10)
    for (let i = 0; i < 7; i++) {
      await clientB.requestJson("/api/agencies/me/markup");
    }
    expect(fetchSpy).toHaveBeenCalledTimes(10);

    // 11th total call refused BEFORE network
    await expect(
      clientB.requestJson("/api/agencies/me/markup"),
    ).rejects.toBeInstanceOf(SaerQuotaExceededError);
    expect(fetchSpy).toHaveBeenCalledTimes(10);

    const quotaSnap = readSaerQuotaStatus({
      quotaFilePath: quotaFile,
      hourlyCap: 10,
      flightBoardHourlyCap: 3,
      nowFn: () => fakeNow,
    });
    expect(quotaSnap.usedLastHour).toBe(10);
    expect(quotaSnap.remainingThisHour).toBe(0);
    expect(quotaSnap.flightBoardUsedLastHour).toBe(3);

    // Advancing 61 minutes resets the rolling window cleanly
    fakeNow += 61 * 60_000;
    await clientB.requestJson("/api/public-packages/flight-board");
    expect(fetchSpy).toHaveBeenCalledTimes(11);
  });

  it("distinguishes :59..:03 HTTP 502 transient_reload (4m deferral, no 60m ban) from mid-hour 502 and honors Retry-After + 120s on 429 (covers: AC-2)", async () => {
    // 1. Verify exact :59..:03 window boundaries
    expect(isInSaerReloadWindow(Date.UTC(2026, 11, 23, 10, 58, 59))).toBe(false);
    expect(isInSaerReloadWindow(Date.UTC(2026, 11, 23, 10, 59, 0))).toBe(true);
    expect(isInSaerReloadWindow(Date.UTC(2026, 11, 23, 11, 0, 15))).toBe(true);
    expect(isInSaerReloadWindow(Date.UTC(2026, 11, 23, 11, 3, 59))).toBe(true);
    expect(isInSaerReloadWindow(Date.UTC(2026, 11, 23, 11, 4, 0))).toBe(false);

    // 2. HTTP 502 at :01 -> SaerTransientReloadError, 0 retries, cooldown.json NOT written!
    const dir1 = createTempDir();
    const cooldown1 = join(dir1, "cooldown.json");
    const reloadNow = Date.UTC(2026, 11, 23, 11, 1, 30);
    const reloadFetch = vi.fn<typeof fetch>(async () => {
      return new Response("502 Bad Gateway", { status: 502 });
    });
    const reloadClient = new SaerHttpClient({
      accessToken: "opaque-token",
      sessionFilePath: null,
      fetchImpl: reloadFetch,
      pacing: {
        cooldownFilePath: cooldown1,
        quotaFilePath: join(dir1, "quota.json"),
        nowFn: () => reloadNow,
        enforceDelayInTest: false,
      },
    });

    let reloadErr: unknown;
    try {
      await reloadClient.requestJson("/api/public-packages/flight-board");
    } catch (err: unknown) {
      reloadErr = err;
    }
    expect(reloadErr).toBeInstanceOf(SaerTransientReloadError);
    expect((reloadErr as SaerTransientReloadError).failureKind).toBe(
      "transient_reload",
    );
    expect((reloadErr as SaerTransientReloadError).deferredUntilIso).toBe(
      new Date(reloadNow + TRANSIENT_RELOAD_DEFER_MS).toISOString(),
    );
    expect(reloadFetch).toHaveBeenCalledTimes(1);
    expect(existsSync(cooldown1)).toBe(false);

    // 3. HTTP 502 at :30 -> full 60m SaerCooldownError & persists cooldown.json
    const midHourNow = Date.UTC(2026, 11, 23, 11, 30, 0);
    const midHourClient = new SaerHttpClient({
      accessToken: "opaque-token",
      sessionFilePath: null,
      fetchImpl: reloadFetch,
      pacing: {
        cooldownFilePath: cooldown1,
        quotaFilePath: join(dir1, "quota.json"),
        nowFn: () => midHourNow,
        enforceDelayInTest: false,
      },
    });
    await expect(
      midHourClient.requestJson("/api/public-packages/flight-board"),
    ).rejects.toBeInstanceOf(SaerCooldownError);
    expect(existsSync(cooldown1)).toBe(true);

    // 4. HTTP 429 with retry-after: 2103 (< 60m) -> clamps to 60m; retry-after: 5400 (> 60m) -> 5400 + 120s
    const dir2 = createTempDir();
    const cooldown2 = join(dir2, "cooldown.json");
    const c2Now = Date.UTC(2026, 11, 23, 12, 20, 0);
    const shortRetryFetch = vi.fn<typeof fetch>(async () => {
      return new Response("Too Many Requests", {
        status: 429,
        headers: { "retry-after": "2103" },
      });
    });
    const shortClient = new SaerHttpClient({
      accessToken: "opaque-token",
      sessionFilePath: null,
      fetchImpl: shortRetryFetch,
      pacing: {
        cooldownFilePath: cooldown2,
        quotaFilePath: join(dir2, "quota.json"),
        nowFn: () => c2Now,
        enforceDelayInTest: false,
      },
    });
    try {
      await shortClient.requestJson("/api/public-packages/flight-board");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(SaerCooldownError);
      expect((err as SaerCooldownError).cooldownUntilIso).toBe(
        new Date(c2Now + DEFAULT_COOLDOWN_DURATION_MS).toISOString(),
      );
      expect((err as SaerCooldownError).retryAfterSeconds).toBe(2103);
    }

    const dir3 = createTempDir();
    const cooldown3 = join(dir3, "cooldown.json");
    const longRetryFetch = vi.fn<typeof fetch>(async () => {
      return new Response("Too Many Requests", {
        status: 429,
        headers: { "retry-after": "5400" },
      });
    });
    const longClient = new SaerHttpClient({
      accessToken: "opaque-token",
      sessionFilePath: null,
      fetchImpl: longRetryFetch,
      pacing: {
        cooldownFilePath: cooldown3,
        quotaFilePath: join(dir3, "quota.json"),
        nowFn: () => c2Now,
        enforceDelayInTest: false,
      },
    });
    try {
      await longClient.requestJson("/api/public-packages/flight-board");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(SaerCooldownError);
      expect((err as SaerCooldownError).cooldownUntilIso).toBe(
        new Date(c2Now + 5400 * 1_000 + RETRY_AFTER_BUFFER_MS).toISOString(),
      );
      expect((err as SaerCooldownError).retryAfterSeconds).toBe(5400);
    }
  });
});
