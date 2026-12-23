import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { LocalCore, shapes } from "../src/core.js";
import {
  configureDefaultSaerClient,
  resetDefaultSaerClient,
  saerApiJson,
  saerApiJsonBatch,
} from "../src/site/api.js";
import {
  assertSaerCircuitClosed,
  clearSaerCooldownState,
  createSaerPacer,
  DEFAULT_COOLDOWN_DURATION_MS,
  isDeepFlightPath,
  readSaerCooldownState,
  resetSaerPacerForTests,
  SaerCooldownError,
  setSaerPacerOptionsForTests,
  tripSaerCircuitBreaker,
} from "../src/site/pacing.js";
import {
  clearPackageCachesForTests,
  fetchFlightBoardCandidates,
  fetchFullRowsForFlight,
} from "../src/site/packages.js";
import {
  clearTicketsCacheForTests,
  searchGroupTickets,
} from "../src/site/tickets.js";

const tempDirs: string[] = [];

function createTempCooldownFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "saer-pacing-"));
  tempDirs.push(dir);
  return join(dir, "cooldown.json");
}

function wireDirectFetch(fetchImpl: typeof fetch): void {
  configureDefaultSaerClient({
    fetchImpl,
    accessToken: "opaque-valid-test-token",
    sessionFilePath: null,
  });
}

describe("Spec 0044 / CONST-SYNC-02 / Spec 0070: SAER.PK Concurrency=1 Pacing & 60-Min Circuit Breaker", () => {
  beforeEach(() => {
    clearPackageCachesForTests();
    clearTicketsCacheForTests();
    resetSaerPacerForTests();
    resetDefaultSaerClient();
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetSaerPacerForTests();
    resetDefaultSaerClient();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("trips 60-minute persistent cooldown on HTTP 429 with 0 retries and blocks subsequent calls before network", async () => {
    const cooldownFile = createTempCooldownFile();
    let fakeNow = Date.UTC(2026, 11, 8, 12, 15, 0);

    setSaerPacerOptionsForTests({
      cooldownFilePath: cooldownFile,
      nowFn: () => fakeNow,
      enforceDelayInTest: false,
    });

    const fetchSpy = vi.fn<typeof fetch>(async () => {
      return new Response("Rate Limited", { status: 429 });
    });
    wireDirectFetch(fetchSpy);

    let thrown: unknown;
    try {
      await saerApiJson("/api/public-packages/flight-board");
    } catch (err: unknown) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(SaerCooldownError);
    const cooldownErr = thrown as SaerCooldownError;
    expect(cooldownErr.status).toBe(429);
    expect(cooldownErr.cooldownUntilIso).toBe(
      new Date(fakeNow + DEFAULT_COOLDOWN_DURATION_MS).toISOString(),
    );
    // CRITICAL: 0 retries on 429
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Persisted atomically in cooldown.json
    expect(existsSync(cooldownFile)).toBe(true);
    const rawState = JSON.parse(readFileSync(cooldownFile, "utf8")) as {
      status: number;
      cooldownUntilMs: number;
    };
    expect(rawState.status).toBe(429);
    expect(rawState.cooldownUntilMs).toBe(
      fakeNow + DEFAULT_COOLDOWN_DURATION_MS,
    );

    const state = readSaerCooldownState(cooldownFile, () => fakeNow);
    expect(state).not.toBeNull();
    expect(state?.status).toBe(429);

    // Subsequent calls MUST fail before touching network
    fetchSpy.mockClear();
    expect(() => assertSaerCircuitClosed(cooldownFile, () => fakeNow)).toThrow(
      SaerCooldownError,
    );
    await expect(
      saerApiJson("/api/public-packages/flight-board"),
    ).rejects.toThrow(SaerCooldownError);
    await expect(
      saerApiJsonBatch(["/api/public-packages/flight-board?flight=fl-1"], 6),
    ).rejects.toThrow(SaerCooldownError);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Advancing wall clock past 60m closes circuit again
    fakeNow += DEFAULT_COOLDOWN_DURATION_MS + 1;
    expect(readSaerCooldownState(cooldownFile, () => fakeNow)).toBeNull();
    expect(() =>
      assertSaerCircuitClosed(cooldownFile, () => fakeNow),
    ).not.toThrow();

    clearSaerCooldownState(cooldownFile);
    expect(existsSync(cooldownFile)).toBe(false);
  });

  it("aborts saerApiJsonBatch immediately on HTTP 503 with 0 retries and refuses swallowing as null", async () => {
    const cooldownFile = createTempCooldownFile();
    const fakeNow = Date.UTC(2026, 11, 8, 13, 15, 0);

    setSaerPacerOptionsForTests({
      cooldownFilePath: cooldownFile,
      nowFn: () => fakeNow,
      enforceDelayInTest: false,
    });

    const calledUrls: string[] = [];
    const fetchSpy = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      calledUrls.push(url);
      if (url.includes("flight=fl-2")) {
        return new Response("Service Unavailable", { status: 503 });
      }
      return new Response(
        JSON.stringify({
          flight: {
            flight_id: "fl-1",
            airline: "SV",
            departure_date: "2026-12-10",
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    });
    wireDirectFetch(fetchSpy);

    let caught: unknown;
    try {
      await saerApiJsonBatch(
        [
          "/api/public-packages/flight-board?flight=fl-1",
          "/api/public-packages/flight-board?flight=fl-2",
          "/api/public-packages/flight-board?flight=fl-3",
          "/api/public-packages/flight-board?flight=fl-4",
        ],
        6,
      );
    } catch (err: unknown) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SaerCooldownError);
    expect((caught as SaerCooldownError).status).toBe(503);
    expect(calledUrls).toEqual([
      "https://api.saer.pk/api/public-packages/flight-board?flight=fl-1",
      "https://api.saer.pk/api/public-packages/flight-board?flight=fl-2",
    ]);
    expect(readSaerCooldownState(cooldownFile, () => fakeNow)?.status).toBe(
      503,
    );
  });

  it("enforces strict concurrency=1 sequential pacing with 4-8s standard and 10-14s deep ?flight= delays", async () => {
    const cooldownFile = createTempCooldownFile();
    let fakeNow = Date.UTC(2026, 11, 8, 14, 15, 0);
    const sleeps: number[] = [];

    setSaerPacerOptionsForTests({
      cooldownFilePath: cooldownFile,
      nowFn: () => fakeNow,
      randomFn: () => 0.5,
      sleepFn: async (ms: number) => {
        sleeps.push(ms);
        fakeNow += ms;
      },
      enforceDelayInTest: true,
    });

    let activeFetches = 0;
    let maxConcurrentFetches = 0;
    const fetchSpy = vi.fn<typeof fetch>(async (input) => {
      activeFetches++;
      maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
      const url = typeof input === "string" ? input : input.toString();
      await Promise.resolve();
      activeFetches--;
      return new Response(JSON.stringify({ ok: true, url }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    wireDirectFetch(fetchSpy);

    expect(isDeepFlightPath("/api/public-packages/flight-board")).toBe(false);
    expect(
      isDeepFlightPath("/api/public-packages/flight-board?refresh=true"),
    ).toBe(false);
    expect(
      isDeepFlightPath("/api/public-packages/flight-board?flight=fl-1"),
    ).toBe(true);

    const results = await saerApiJsonBatch<{ ok: boolean; url: string }>(
      [
        "/api/agencies/me/markup",
        "/api/public-packages/flight-board",
        "/api/public-packages/flight-board?flight=fl-1",
        "/api/public-packages/flight-board?flight=fl-2",
      ],
      6,
    );

    expect(results).toHaveLength(4);
    expect(maxConcurrentFetches).toBe(1);
    // Call 1: 0ms; Call 2 (standard, r=0.5): 6,000ms; Call 3 & 4 (deep ?flight=, r=0.5): 12,000ms (10..14s)
    expect(sleeps).toEqual([6_000, 12_000, 12_000]);

    for (const [rand, expectedStandard, expectedDeep] of [
      [0, 4_000, 10_000],
      [0.9999, 8_000, 14_000],
    ] as const) {
      const boundSleeps: number[] = [];
      let pacerNow = 10_000;
      const pacer = createSaerPacer({
        cooldownFilePath: cooldownFile,
        nowFn: () => pacerNow,
        randomFn: () => rand,
        sleepFn: async (ms) => {
          boundSleeps.push(ms);
          pacerNow += ms;
        },
        enforceDelayInTest: true,
      });

      await pacer.waitForSlot("standard");
      pacer.markCompleted();
      await pacer.waitForSlot("standard");
      pacer.markCompleted();
      await pacer.waitForSlot("deep_flight");
      pacer.markCompleted();

      expect(boundSleeps).toEqual([expectedStandard, expectedDeep]);
    }
  });

  it("keeps single 401 Bearer-to-Bearer token refresh intact without tripping circuit breaker", async () => {
    const cooldownFile = createTempCooldownFile();
    setSaerPacerOptionsForTests({
      cooldownFilePath: cooldownFile,
      enforceDelayInTest: false,
    });

    let calls = 0;
    let refreshAuthHeader: string | null = null;
    const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      if (url.endsWith("/api/auth/refresh")) {
        refreshAuthHeader = headers.get("authorization");
        return new Response(
          JSON.stringify({ access_token: "fresh-jwt-token" }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }
      calls++;
      if (calls === 1) {
        return new Response("Unauthorized", { status: 401 });
      }
      return new Response(
        JSON.stringify({ umrah: 2500, group_tickets: 1000, flights: 0 }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    });
    wireDirectFetch(fetchSpy);

    const data = await saerApiJson<{ umrah: number }>("/api/agencies/me/markup");
    expect(data.umrah).toBe(2500);
    expect(refreshAuthHeader).toBe("Bearer opaque-valid-test-token");
    expect(readSaerCooldownState(cooldownFile)).toBeNull();
  });

  it("executes packages.ts and tickets.ts markup+data calls sequentially and propagates SaerCooldownError", async () => {
    const cooldownFile = createTempCooldownFile();
    let fakeNow = Date.UTC(2026, 11, 8, 15, 15, 0);
    const sleeps: number[] = [];

    setSaerPacerOptionsForTests({
      cooldownFilePath: cooldownFile,
      nowFn: () => fakeNow,
      randomFn: () => 0,
      sleepFn: async (ms: number) => {
        sleeps.push(ms);
        fakeNow += ms;
      },
      enforceDelayInTest: true,
    });

    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const fetchSpy = vi.fn<typeof fetch>(async (input) => {
      active++;
      maxActive = Math.max(maxActive, active);
      const url = typeof input === "string" ? input : input.toString();
      order.push(url.replace("https://api.saer.pk", ""));
      await Promise.resolve();
      active--;

      if (url.includes("/api/agencies/me/markup")) {
        return new Response(
          JSON.stringify({ umrah: 5000, group_tickets: 3000, flights: 0 }),
          { status: 200 },
        );
      }
      if (url.includes("flight=fl-trip")) {
        return new Response("Forbidden", { status: 403 });
      }
      if (url.includes("/api/public-packages/flight-board")) {
        return new Response(JSON.stringify({ flights: [], hotels: {} }), {
          status: 200,
        });
      }
      if (url.includes("/api/flights/agency")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });
    wireDirectFetch(fetchSpy);

    await fetchFlightBoardCandidates({ refresh: true });
    await searchGroupTickets({});

    expect(maxActive).toBe(1);
    expect(order).toEqual([
      "/api/agencies/me/markup",
      "/api/public-packages/flight-board?refresh=true",
      "/api/flights/agency?limit=1000&landing=0",
    ]);
    expect(sleeps).toEqual([4_000, 4_000]);

    await expect(fetchFullRowsForFlight("fl-trip")).rejects.toThrow(
      SaerCooldownError,
    );
    expect(readSaerCooldownState(cooldownFile, () => fakeNow)?.status).toBe(
      403,
    );
  });

  it("rejects maxFlightsToExpand: 0 and >15 via Zod, accepts 1..15 and flightIds (max 15), and exposes cooldown in StatusResult", async () => {
    const pkgSchema = z.object(shapes.packagesSearch);
    expect(() => pkgSchema.parse({ maxFlightsToExpand: 0 })).toThrow();
    expect(() => pkgSchema.parse({ maxFlightsToExpand: -1 })).toThrow();
    expect(() => pkgSchema.parse({ maxFlightsToExpand: 16 })).toThrow();
    expect(() => pkgSchema.parse({ maxFlightsToExpand: 1 })).not.toThrow();
    expect(() => pkgSchema.parse({ maxFlightsToExpand: 15 })).not.toThrow();

    expect(() => pkgSchema.parse({ flightIds: [] })).toThrow();
    expect(() =>
      pkgSchema.parse({
        flightIds: Array.from({ length: 16 }, (_, i) => `fl-${i}`),
      }),
    ).toThrow();
    expect(() =>
      pkgSchema.parse({
        flightIds: Array.from({ length: 12 }, (_, i) => `fl-${i}`),
      }),
    ).not.toThrow();

    const syncSchema = z.object(shapes.exportAlramlah);
    expect(() => syncSchema.parse({ maxFlightsToExpand: 0 })).toThrow();
    expect(() =>
      syncSchema.parse({
        includePackages: true,
        expandAllRows: true,
        flightIds: ["fl-1", "fl-2"],
        groupByFlightMatrix: true,
        includeTickets: false,
      }),
    ).not.toThrow();

    const cooldownFile = createTempCooldownFile();
    const fakeNow = Date.UTC(2026, 11, 8, 16, 15, 0);
    setSaerPacerOptionsForTests({
      cooldownFilePath: cooldownFile,
      nowFn: () => fakeNow,
    });

    const core = new LocalCore(8789);
    const closedStatus = await core.status({ checkLiveSession: false });
    expect(closedStatus.cooldown).toBeNull();
    expect(closedStatus.transport).toBe("direct_http");

    tripSaerCircuitBreaker({
      status: "challenge",
      apiPath: "https://api.saer.pk/",
      reason: "Turnstile challenge detected",
      cooldownFile,
      nowFn: () => fakeNow,
    });

    const openStatus = await core.status({ checkLiveSession: false });
    expect(openStatus.cooldown).not.toBeNull();
    expect(openStatus.cooldown?.status).toBe("challenge");
    expect(openStatus.hint).toContain("cooldown active");
  });

  it("defaults to 0ms delay in VITEST when no explicit pacing sleepFn is injected", async () => {
    const pacer = createSaerPacer();
    const t0 = Date.now();
    await pacer.waitForSlot("standard");
    pacer.markCompleted();
    const waited = await pacer.waitForSlot("deep_flight");
    expect(waited).toBe(0);
    expect(Date.now() - t0).toBeLessThan(100);
  });
});
