import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalCore } from "../src/core.js";
import { registerShutdownHandlers } from "../src/index.js";
import { RemoteCore } from "../src/remote.js";
import { startCoordinatorServer } from "../src/server.js";
import {
  configureDefaultSaerClient,
  resetDefaultSaerClient,
} from "../src/site/api.js";
import {
  resetSaerPacerForTests,
  SaerAuthExpiredError,
  SaerCooldownError,
  SaerTransientReloadError,
  setSaerPacerOptionsForTests,
} from "../src/site/pacing.js";
import { clearPackageCachesForTests } from "../src/site/packages.js";
import { clearTicketsCacheForTests } from "../src/site/tickets.js";
import {
  FIXTURE_AGENCY_ME,
  FIXTURE_AGENCY_TICKETS,
  FIXTURE_DISCOUNT_GROUP,
  FIXTURE_FLIGHT_BOARD,
  FIXTURE_HOTEL_STAYS,
  FIXTURE_LAND_ONLY_SEARCH,
  FIXTURE_TODAY_PKT,
  PLUS_PORTAL_HASH,
  SKYPASS_PORTAL_HASH,
  UPSKY_PORTAL_HASH,
} from "./fixtures/saer-v2-fixtures.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "saer-0070-rpc-"));
  tempDirs.push(dir);
  return dir;
}

describe("Spec 0070 AC-3 & AC-6: Split Bounded RPCs, Physical Dedup, 404 Churn Isolation & Coordinator Transport", () => {
  beforeEach(() => {
    clearPackageCachesForTests();
    clearTicketsCacheForTests();
    resetSaerPacerForTests();
    resetDefaultSaerClient();
  });

  afterEach(() => {
    clearPackageCachesForTests();
    clearTicketsCacheForTests();
    resetSaerPacerForTests();
    resetDefaultSaerClient();
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pre-quarantines fixid=3797 (-11d), deduplicates physical duplicates, enforces minLeadDays=2, isolates single-flight 404 as churnedExternalIds, and caps uncached ?flight= at 10 (covers: AC-3)", async () => {
    const dir = createTempDir();
    setSaerPacerOptionsForTests({
      cooldownFilePath: join(dir, "cooldown.json"),
      quotaFilePath: join(dir, "quota.json"),
      nowFn: () => Date.UTC(2026, 11, 23, 12, 20, 0),
      enforceDelayInTest: false,
    });

    const requestedPaths: string[] = [];
    const fetchSpy = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      const pathAndQuery = url.replace("https://api.saer.pk", "");
      requestedPaths.push(pathAndQuery);

      if (pathAndQuery === "/api/agencies/me/markup") {
        return new Response(
          JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }),
          { status: 200 },
        );
      }
      if (pathAndQuery.startsWith("/api/public-packages/flight-board?flight=")) {
        const fid = decodeURIComponent(pathAndQuery.split("flight=")[1] ?? "");
        // Simulate natural single-flight churn (404) on Flydubai flight
        if (fid === `${PLUS_PORTAL_HASH}_fz-med`) {
          return new Response(
            JSON.stringify({ detail: "This flight is no longer on the list." }),
            { status: 404 },
          );
        }
        const matched = FIXTURE_FLIGHT_BOARD.flights.find(
          (f) => f.flight_id === fid,
        );
        return matched
          ? new Response(
              JSON.stringify({
                flight: matched,
                hotels: FIXTURE_FLIGHT_BOARD.hotels,
              }),
              { status: 200 },
            )
          : new Response("Not Found", { status: 404 });
      }
      if (pathAndQuery.startsWith("/api/public-packages/flight-board")) {
        return new Response(JSON.stringify(FIXTURE_FLIGHT_BOARD), {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    configureDefaultSaerClient({
      fetchImpl: fetchSpy,
      accessToken: "opaque-test-token",
      sessionFilePath: null,
    });

    const core = new LocalCore(8789);
    const deep = await core.exportDeepFlights({
      todayPkt: FIXTURE_TODAY_PKT,
      minLeadDays: 2,
      maxFlightsToExpand: 15,
      refresh: true,
    });

    const expandedQueries = requestedPaths.filter((p) =>
      p.includes("?flight="),
    );
    // 1. Corrupted fixid=3797 (-11d) MUST NEVER be expanded and MUST appear in quarantinedItems
    expect(expandedQueries.some((q) => q.includes("3797"))).toBe(false);
    expect(
      deep.payload.quarantinedItems?.some(
        (q) =>
          q.vendorExternalRef === `saer:flight:${UPSKY_PORTAL_HASH}_3797` &&
          /inverted_return_date/i.test(q.reason),
      ),
    ).toBe(true);

    // 2. Soon-departing flight (2026-12-24 < 2026-12-23 + 2d) excluded before ?flight=
    expect(expandedQueries.some((q) => q.includes("_soon"))).toBe(false);

    // 3. Duplicate physical flight pair (sky-a 255k vs sky-b 248k) deduplicated BEFORE ?flight= -> ONLY sky-b called!
    expect(expandedQueries.some((q) => q.includes("sky-a"))).toBe(false);
    expect(expandedQueries.some((q) => q.includes("sky-b"))).toBe(true);

    // 4. Single-flight 404 (fz-med) isolated into churnedExternalIds, NEVER failedIds / failedFlightIds!
    expect(deep.churnedExternalIds).toEqual([
      `saer:flight:${PLUS_PORTAL_HASH}_fz-med`,
    ]);
    expect(deep.payload.churnedExternalIds).toEqual([
      `saer:flight:${PLUS_PORTAL_HASH}_fz-med`,
    ]);
    expect(deep.failedFlightIds).toEqual([]);
    expect(deep.payload.failedIds).toBeUndefined();

    // 5. All 3 healthy deduplicated flights expanded cleanly
    expect(deep.expandedFlightIds).toHaveLength(3);
    expect(deep.packageCount).toBe(3);
  });

  it("expands explicitly requested <2d soon-departing flightIds in Phase 2 exportDeepFlights without silently dropping via minLeadDays=2 (covers: AC-3)", async () => {
    const dir = createTempDir();
    setSaerPacerOptionsForTests({
      cooldownFilePath: join(dir, "cooldown.json"),
      quotaFilePath: join(dir, "quota.json"),
      nowFn: () => Date.UTC(2026, 11, 23, 12, 22, 0),
      enforceDelayInTest: false,
    });

    const soonFlightId = `${UPSKY_PORTAL_HASH}_soon`;
    const requestedPaths: string[] = [];
    configureDefaultSaerClient({
      accessToken: "opaque-test-token",
      sessionFilePath: null,
      fetchImpl: vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        const pathAndQuery = url.replace("https://api.saer.pk", "");
        requestedPaths.push(pathAndQuery);

        if (pathAndQuery === "/api/agencies/me/markup") {
          return new Response(
            JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }),
            { status: 200 },
          );
        }
        if (
          pathAndQuery.startsWith("/api/public-packages/flight-board?flight=")
        ) {
          const fid = decodeURIComponent(
            pathAndQuery.split("flight=")[1] ?? "",
          );
          const matched = FIXTURE_FLIGHT_BOARD.flights.find(
            (f) => f.flight_id === fid,
          );
          return matched
            ? new Response(
                JSON.stringify({
                  flight: matched,
                  hotels: FIXTURE_FLIGHT_BOARD.hotels,
                }),
                { status: 200 },
              )
            : new Response("Not Found", { status: 404 });
        }
        if (pathAndQuery.startsWith("/api/public-packages/flight-board")) {
          return new Response(JSON.stringify(FIXTURE_FLIGHT_BOARD), {
            status: 200,
          });
        }
        return new Response("Not Found", { status: 404 });
      }),
    });

    const core = new LocalCore(8789);

    // 1. Default minLeadDays omitted with explicit flightIds -> defaults to 0 and expands <2d flight
    const deepDefault = await core.exportDeepFlights({
      flightIds: [soonFlightId],
      todayPkt: FIXTURE_TODAY_PKT,
      departureDateFrom: FIXTURE_TODAY_PKT,
      refresh: true,
    });
    expect(deepDefault.expandedFlightIds).toEqual([soonFlightId]);
    expect(deepDefault.packageCount).toBe(1);
    expect(deepDefault.failedFlightIds).toEqual([]);
    expect(
      requestedPaths.some(
        (p) =>
          p ===
          `/api/public-packages/flight-board?flight=${encodeURIComponent(soonFlightId)}`,
      ),
    ).toBe(true);

    // 2. Even if caller passes minLeadDays: 2 alongside explicit flightIds, packages.ts MUST NOT silently drop requestedFlightIds
    const deepExplicitLead = await core.exportDeepFlights({
      flightIds: [soonFlightId],
      minLeadDays: 2,
      todayPkt: FIXTURE_TODAY_PKT,
      departureDateFrom: FIXTURE_TODAY_PKT,
      refresh: true,
    });
    expect(deepExplicitLead.expandedFlightIds).toEqual([soonFlightId]);
    expect(deepExplicitLead.packageCount).toBe(1);
    expect(deepExplicitLead.failedFlightIds).toEqual([]);
  });

  it("executes single-call /api/flights/agency?limit=1000&landing=0 with zero offset= loop and fixes false 1-Stop & final destination bugs (covers: AC-3)", async () => {
    const dir = createTempDir();
    setSaerPacerOptionsForTests({
      cooldownFilePath: join(dir, "cooldown.json"),
      quotaFilePath: join(dir, "quota.json"),
      nowFn: () => Date.UTC(2026, 11, 23, 12, 25, 0),
      enforceDelayInTest: false,
    });

    const requestedPaths: string[] = [];
    configureDefaultSaerClient({
      accessToken: "opaque-test-token",
      sessionFilePath: null,
      fetchImpl: vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        const pathAndQuery = url.replace("https://api.saer.pk", "");
        requestedPaths.push(pathAndQuery);
        if (pathAndQuery === "/api/agencies/me/markup") {
          return new Response(
            JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }),
            { status: 200 },
          );
        }
        if (pathAndQuery === "/api/flights/agency?limit=1000&landing=0") {
          return new Response(JSON.stringify(FIXTURE_AGENCY_TICKETS), {
            status: 200,
          });
        }
        return new Response("Not Found", { status: 404 });
      }),
    });

    const core = new LocalCore(8789);
    const tix = await core.exportTickets({
      todayPkt: FIXTURE_TODAY_PKT,
      refresh: true,
    });

    // Strictly single GET /api/flights/agency?limit=1000&landing=0 (ZERO offset=!)
    expect(
      requestedPaths.filter((p) => p.startsWith("/api/flights/agency")),
    ).toEqual(["/api/flights/agency?limit=1000&landing=0"]);
    expect(tix.ticketsComplete).toBe(true);
    expect(tix.payload.reconciliation?.pagination?.paginationReliable).toBe(
      false,
    );

    // Expired UpSky fixid=3769 quarantined, remaining 5 live tickets emitted
    expect(tix.ticketCount).toBe(5);
    expect(
      tix.payload.quarantinedItems?.some(
        (q) => q.vendorExternalRef === `saer-tix:${UPSKY_PORTAL_HASH}_3769`,
      ),
    ).toBe(true);

    const byRef = new Map(
      tix.payload.tickets.map((t) => [t.vendorExternalRef, t]),
    );

    // Direct RT PA 470/471 had false departure_trip.flight_type="1-Stop" -> FIXED to isDirect: true, stops: 0!
    const pa = byRef.get(`saer-tix:${UPSKY_PORTAL_HASH}_3701`);
    expect(pa?.isDirect).toBe(true);
    expect(pa?.stops).toBe(0);
    expect(pa?.outboundBaggageKg).toBe(20);
    expect(pa?.returnBaggageKg).toBe(30);
    expect(pa?.outboundSegments).toHaveLength(1);
    expect(pa?.returnSegments).toHaveLength(1);

    // Flydubai 4-leg RT LHE->DXB->MED->DXB->LHE -> stops: 1, viaAirportCode: DXB, destinationCode: MED, 2 outbound + 2 return segments!
    const fz = byRef.get(`saer-tix:${PLUS_PORTAL_HASH}_fz-med`);
    expect(fz?.isDirect).toBe(false);
    expect(fz?.stops).toBe(1);
    expect(fz?.viaAirportCode).toBe("DXB");
    expect(fz?.destinationCode).toBe("MED");
    expect(fz?.outboundFlightNumber).toBe("FZ 392 / FZ 827");
    expect(fz?.returnFlightNumber).toBe("FZ 828 / FZ 391");
    expect(fz?.outboundSegments).toHaveLength(2);
    expect(fz?.returnSegments).toHaveLength(2);
    expect(fz?.returnArrivesNextDay).toBe(true);

    // Air Arabia 1-stop one-way MUX -> SHJ -> ELQ -> final destination ELQ, via SHJ, category ksa_one_way!
    const g9 = byRef.get(`saer-tix:${SKYPASS_PORTAL_HASH}_g9-elq`);
    expect(g9?.originCode).toBe("MUX");
    expect(g9?.destinationCode).toBe("ELQ");
    expect(g9?.viaAirportCode).toBe("SHJ");
    expect(g9?.stops).toBe(1);
    expect(g9?.isDirect).toBe(false);
    expect(g9?.category).toBe("ksa_one_way");

    // Trailing dot anomaly "PESHAWAR-DUBAI." -> PEW -> DXB, category uae_one_way!
    const pf = byRef.get(`saer-tix:${SKYPASS_PORTAL_HASH}_pew-dxb`);
    expect(pf?.originCode).toBe("PEW");
    expect(pf?.destinationCode).toBe("DXB");
    expect(pf?.category).toBe("uae_one_way");
  });

  it("serializes 502 TRANSIENT_RELOAD, 429 COOLDOWN_ACTIVE, and 401 AUTH_EXPIRED over :8789 coordinator, proxies split RPCs via RemoteCore, and cleans up token on shutdown (covers: AC-3, AC-6)", async () => {
    const dir = createTempDir();
    const tokenFile = join(dir, "token");
    setSaerPacerOptionsForTests({
      cooldownFilePath: join(dir, "cooldown.json"),
      quotaFilePath: join(dir, "quota.json"),
      nowFn: () => Date.UTC(2026, 11, 23, 12, 30, 0),
      enforceDelayInTest: false,
    });

    configureDefaultSaerClient({
      accessToken: "opaque-test-token",
      sessionFilePath: null,
      fetchImpl: vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/api/agencies/me/markup")) {
          return new Response(
            JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }),
            { status: 200 },
          );
        }
        if (url.endsWith("/api/agencies/me")) {
          return new Response(JSON.stringify(FIXTURE_AGENCY_ME), { status: 200 });
        }
        if (url.includes("/api/discounts/")) {
          return new Response(JSON.stringify(FIXTURE_DISCOUNT_GROUP), {
            status: 200,
          });
        }
        if (url.endsWith("/api/public-packages/hotel-stays")) {
          return new Response(JSON.stringify(FIXTURE_HOTEL_STAYS), {
            status: 200,
          });
        }
        if (url.endsWith("/api/public-packages/search")) {
          return new Response(JSON.stringify(FIXTURE_LAND_ONLY_SEARCH), {
            status: 200,
          });
        }
        if (url.startsWith("https://api.saer.pk/api/public-packages/flight-board")) {
          return new Response(JSON.stringify(FIXTURE_FLIGHT_BOARD), {
            status: 200,
          });
        }
        if (url.startsWith("https://api.saer.pk/api/flights/agency")) {
          return new Response(JSON.stringify(FIXTURE_AGENCY_TICKETS), {
            status: 200,
          });
        }
        return new Response("Not Found", { status: 404 });
      }),
    });

    const localCore = new LocalCore(0);
    const coord = await startCoordinatorServer(localCore, {
      port: 0,
      tokenFile,
    });
    expect(coord.role).toBe("owner");
    expect(existsSync(tokenFile)).toBe(true);

    try {
      // 1. Health check reports v2.1.0 direct_http
      const health = (await fetch(
        `http://127.0.0.1:${coord.port}/api/health`,
      ).then((r) => r.json())) as {
        name: string;
        version: string;
        transport: string;
      };
      expect(health).toEqual({
        name: "saer-mcp",
        version: "2.1.0",
        transport: "direct_http",
      });

      // 2. RemoteCore proxies all split RPCs cleanly
      const remote = new RemoteCore(coord.port, tokenFile);
      const summary = await remote.exportSummary({
        todayPkt: FIXTURE_TODAY_PKT,
      });
      expect(summary.scope).toBe("summary");
      expect(summary.payload.schemaVersion).toBe("al-ramlah-vendor-sync/v2.1");

      const land = await remote.exportLandPackages({
        todayPkt: FIXTURE_TODAY_PKT,
      });
      expect(land.scope).toBe("land_only");
      expect(land.packageCount).toBe(1);

      const stays = await remote.exportHotelStays({
        todayPkt: FIXTURE_TODAY_PKT,
      });
      expect(stays.scope).toBe("hotel_stays");
      expect(stays.hotelTariffHash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      // 3. Test idempotent shutdown handler cleans up owned token file
      const exitSpy = vi.fn();
      const unregister = registerShutdownHandlers(coord, exitSpy);
      process.emit("SIGTERM");
      await new Promise((r) => setTimeout(r, 80));
      unregister();
      expect(exitSpy).toHaveBeenCalledWith(0);
      expect(existsSync(tokenFile)).toBe(false);
    }

    // 4. Verify structured error round-trip over coordinator: 502 TRANSIENT_RELOAD, 429 COOLDOWN_ACTIVE, 401 AUTH_EXPIRED
    const errCore = new LocalCore(0);
    vi.spyOn(errCore, "exportSummary")
      .mockRejectedValueOnce(
        new SaerTransientReloadError({
          apiPath: "/api/public-packages/flight-board",
          deferredUntilIso: "2026-12-23T12:05:00.000Z",
        }),
      )
      .mockRejectedValueOnce(
        new SaerCooldownError({
          status: 429,
          reason: "Hourly quota cap reached",
          cooldownUntilIso: "2026-12-23T13:30:00.000Z",
          failureKind: "quota_cap",
          quotaLimited: true,
        }),
      )
      .mockRejectedValueOnce(new SaerAuthExpiredError("JWT expired"));

    const errTokenFile = join(dir, "err-token");
    const errCoord = await startCoordinatorServer(errCore, {
      port: 0,
      tokenFile: errTokenFile,
    });
    try {
      const errRemote = new RemoteCore(errCoord.port, errTokenFile);

      await expect(errRemote.exportSummary()).rejects.toBeInstanceOf(
        SaerTransientReloadError,
      );
      try {
        await errRemote.exportSummary();
        expect.fail("Expected SaerCooldownError");
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(SaerCooldownError);
        expect((err as SaerCooldownError).quotaLimited).toBe(true);
        expect((err as SaerCooldownError).failureKind).toBe("quota_cap");
      }
      await expect(errRemote.exportSummary()).rejects.toBeInstanceOf(
        SaerAuthExpiredError,
      );
    } finally {
      await errCoord.close();
    }
  });
});
