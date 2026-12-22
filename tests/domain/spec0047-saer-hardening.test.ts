import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockPageEvaluate,
  mockGetSaerPage,
  mockIsCdpUp,
  mockInspectSessionOnPage,
  mockCheckSaerSession,
} = vi.hoisted(() => ({
  mockPageEvaluate: vi.fn(),
  mockGetSaerPage: vi.fn(),
  mockIsCdpUp: vi.fn(async () => false),
  mockInspectSessionOnPage: vi.fn(),
  mockCheckSaerSession: vi.fn(),
}));

vi.mock("../../src/chrome.js", () => ({
  CDP_PORT: 9335,
  SAER_BASE_URL: "https://agent.saer.pk",
  SAER_LOGIN_URL: "https://agent.saer.pk/",
  SAER_UMRAH_URL: "https://agent.saer.pk/umrah-packages",
  SAER_TICKETS_URL: "https://agent.saer.pk/group-tickets",
  isCdpUp: mockIsCdpUp,
  getSaerPage: mockGetSaerPage,
  withBrowserPageLock: async <T>(work: () => Promise<T>): Promise<T> => work(),
}));

vi.mock("../../src/site/session.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/site/session.js")>();
  return {
    ...actual,
    inspectSessionOnPage: mockInspectSessionOnPage,
    checkSaerSession: mockCheckSaerSession,
  };
});

import { LocalCore } from "../../src/core.js";
import {
  extractAirlineIataFromFlightNumber,
  extractHhMm,
  normalizeCityCode,
  normalizeDistanceMeters,
  normalizeFlightNumber,
  normalizeIsoDate,
} from "../../src/domain/aliases.js";
import { isSaerRawAlreadyNet, normalizeSaerTierPrice } from "../../src/domain/pricing.js";
import { matchesDurationRange, rankUmrahPackages } from "../../src/domain/ranking.js";
import {
  AlRamlahVendorSyncPayloadV2Schema,
  assertAllowedAlRamlahSyncUrl,
  buildAlRamlahVendorSyncV2,
  classifySaerTicketCategory,
} from "../../src/formatters/alramlah-studio.js";
import {
  formatMultiUmrahWhatsAppQuote,
  formatTicketWhatsAppQuote,
} from "../../src/formatters/whatsapp-quote.js";
import { saerApiJson, saerApiJsonBatch } from "../../src/site/api.js";
import { exportSaerCustomerSheet } from "../../src/site/export.js";
import {
  clearPackageCachesForTests,
  fetchDeepExpandedCandidates,
  fetchFlightBoardCandidates,
  fetchLandPackages,
  FlightBoardResponseSchema,
  readPortalMarkupSafely,
} from "../../src/site/packages.js";
import {
  detectChallengeResponse,
  resetSaerPacerForTests,
  SaerCooldownError,
  setSaerPacerOptionsForTests,
  tripSaerCircuitBreaker,
} from "../../src/site/pacing.js";
import { isAccessTokenUnexpired } from "../../src/site/session.js";
import {
  clearTicketsCacheForTests,
  filterAndRankGroupTickets,
  searchGroupTickets,
} from "../../src/site/tickets.js";

const tempDirs: string[] = [];

function createTempFile(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), "saer-harden-"));
  tempDirs.push(dir);
  return join(dir, name);
}

function wireBrowserEvaluatorWithFetch(fetchImpl: typeof fetch): void {
  const fakeStorage = new Map<string, string>([["access_token", "fake-jwt-token"]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => fakeStorage.get(key) ?? null,
    setItem: (key: string, val: string) => {
      fakeStorage.set(key, val);
    },
  });
  vi.stubGlobal("fetch", fetchImpl);
  mockPageEvaluate.mockImplementation(
    async (
      fn: (arg: { baseUrl: string; path: string; httpMethod: string; payload: unknown }) => Promise<unknown>,
      arg: { baseUrl: string; path: string; httpMethod: string; payload: unknown },
    ) => fn(arg),
  );
  mockGetSaerPage.mockResolvedValue({ evaluate: mockPageEvaluate });
  mockInspectSessionOnPage.mockResolvedValue({
    signedIn: true,
    requiresLogin: false,
    requires2fa: false,
    autoLoginConfigured: false,
    autoLoginAttempted: false,
    verifyingSessionTimedOut: false,
    currentUrl: "https://agent.saer.pk/umrah-packages",
    agencyName: "Al Ramlah Travels",
    ledgerBalancePkr: 100_000,
    portalMarkup: {
      flightTicketsPkr: 0,
      groupTicketsPkr: 0,
      umrahPackagesPkr: 0,
      detectedFrom: "api",
    },
  });
}

function makeFakeJwt(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString("base64url");
  return `${header}.${payload}.sig`;
}

describe("Spec 0047 P2-W2: SAER.PK Edge-Case Hardening (E-066..E-082)", () => {
  beforeEach(() => {
    clearPackageCachesForTests();
    clearTicketsCacheForTests();
    resetSaerPacerForTests();
    delete process.env.SAER_RAW_ALREADY_NET;
    vi.clearAllMocks();
  });

  afterEach(() => {
    clearPackageCachesForTests();
    clearTicketsCacheForTests();
    resetSaerPacerForTests();
    delete process.env.SAER_RAW_ALREADY_NET;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("E-066: preserves content-hash optionRef across row reordering, handles exact collisions (~2), and hydrates deep rows in resolveCandidatesByIds", async () => {
    const cooldownFile = createTempFile("cooldown.json");
    setSaerPacerOptionsForTests({ cooldownFilePath: cooldownFile, enforceDelayInTest: false });

    const summaryFlight = {
      flight_id: "fl-swap",
      airline: "Saudia",
      airline_code: "SV",
      seats: 10,
      flight_details: {
        flight_number: "SV 735",
        flight_type: "Non-Stop",
        departure_city: "LHE",
        arrival_city: "JED",
        departure_datetime: "2026-12-01T11:25:00",
        return_trip: {
          flight_number: "SV 738",
          departure_city: "JED",
          arrival_city: "LHE",
          departure_datetime: "2026-12-21T17:15:00",
        },
      },
      package_days: 21,
      departure_date: "2026-12-01",
      rows: [
        {
          hotels: [
            { name: "ANJUM HOTEL", city: "Makkah", nights: 10, distance_meters: 400 },
            { name: "DAR AL TAQWA", city: "Madinah", nights: 10, distance_meters: 150 },
          ],
          num_days: 20,
          package_name: "21D Gold",
          prices: { sharing: 260000 },
        },
        {
          hotels: [
            { name: "SUMMARY HOTEL ONE", city: "Makkah", nights: 10, distance_meters: 800 },
            { name: "DAR AL TAQWA", city: "Madinah", nights: 10, distance_meters: 150 },
          ],
          num_days: 20,
          package_name: "21D Summary Only",
          prices: { sharing: 230000 },
        },
      ],
    };

    const deepFlight = {
      ...summaryFlight,
      rows: [
        summaryFlight.rows[0]!,
        {
          hotels: [
            { name: "DEEP HYDRATED HOTEL", city: "Makkah", nights: 10, distance_meters: 350 },
            { name: "DAR AL TAQWA", city: "Madinah", nights: 10, distance_meters: 150 },
          ],
          num_days: 20,
          package_name: "21D Deep Row",
          prices: { sharing: 275000 },
        },
        // Duplicate of row 0 -> verifies ~2 collision suffixing
        {
          hotels: [
            { name: "ANJUM HOTEL", city: "Makkah", nights: 10, distance_meters: 400 },
            { name: "DAR AL TAQWA", city: "Madinah", nights: 10, distance_meters: 150 },
          ],
          num_days: 20,
          package_name: "21D Gold",
          prices: { sharing: 262000 },
        },
      ],
    };

    const boardA = FlightBoardResponseSchema.parse({ flights: [summaryFlight], hotels: {} });
    const boardB = FlightBoardResponseSchema.parse({
      flights: [{ ...summaryFlight, rows: [...summaryFlight.rows].reverse() }],
      hotels: {},
    });

    const fetchSpy = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/agencies/me/markup")) {
        return new Response(JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }), { status: 200 });
      }
      if (url.includes("flight=fl-swap")) {
        return new Response(JSON.stringify({ flight: deepFlight, hotels: {} }), { status: 200 });
      }
      if (url.includes("/api/public-packages/flight-board")) {
        return new Response(JSON.stringify(boardA), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });
    wireBrowserEvaluatorWithFetch(fetchSpy);

    const core = new LocalCore(8789);
    const listA = await core.packagesSearch({});
    clearPackageCachesForTests();

    const fetchSpyB = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/agencies/me/markup")) {
        return new Response(JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }), { status: 200 });
      }
      if (url.includes("flight=fl-swap")) {
        return new Response(JSON.stringify({ flight: deepFlight, hotels: {} }), { status: 200 });
      }
      return new Response(JSON.stringify(boardB), { status: 200 });
    });
    wireBrowserEvaluatorWithFetch(fetchSpyB);
    const listB = await core.packagesSearch({});

    const goldIdA = listA.matches.find((m) => m.packageName === "21D Gold")?.packageId;
    const goldIdB = listB.matches.find((m) => m.packageName === "21D Gold")?.packageId;
    expect(goldIdA).toBe(goldIdB);
    expect(goldIdA).toMatch(/^fl-swap#[0-9a-f]{12}$/);

    // Positional ID fl-swap#1 must hydrate deep rows instead of returning SUMMARY HOTEL ONE
    const details = await core.packageDetails({ flightId: "fl-swap", expandAllRows: true });
    const deepDup = details.options.find((o) => o.packageId.endsWith("~2"));
    expect(deepDup).toBeDefined();
    const deepHotelRow = details.options.find((o) => o.packageName === "21D Deep Row");
    expect(deepHotelRow).toBeDefined();

    // Resolving deep-only ID via packagesCompare hydrates via fetchFullRowsForFlight
    const cmp = await core.packagesCompare({ packageIds: [deepHotelRow!.packageId] });
    expect(cmp.comparedCount).toBe(1);
    expect(cmp.options[0]?.makkahHotelName).toBe("DEEP HYDRATED HOTEL");

    // Passing legacy positional #1 also hydrates deep instead of blindly returning summary #1
    const legacyCompare = await core.packagesCompare({ packageIds: ["fl-swap#1"] });
    expect(legacyCompare.missingIds).toContain("fl-swap#1");
    expect(
      legacyCompare.options.some((o) => o.makkahHotelName === "SUMMARY HOTEL ONE"),
    ).toBe(false);
  });

  it("E-067: aborts saerApiJsonBatch immediately on 401/HTML/500 and surfaces explicit failedFlightIds without 3-row summary fallback", async () => {
    const cooldownFile = createTempFile("cooldown.json");
    setSaerPacerOptionsForTests({ cooldownFilePath: cooldownFile, enforceDelayInTest: false });

    const visited: string[] = [];
    const fetchSpy = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      visited.push(url);
      if (url.includes("flight=fl-2")) {
        return new Response("<!doctype html><html><title>Just a moment...</title></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return new Response(JSON.stringify({ flight: { flight_id: "fl-1" } }), { status: 200 });
    });
    wireBrowserEvaluatorWithFetch(fetchSpy);

    await expect(
      saerApiJsonBatch([
        "/api/public-packages/flight-board?flight=fl-1",
        "/api/public-packages/flight-board?flight=fl-2",
        "/api/public-packages/flight-board?flight=fl-3",
        "/api/public-packages/flight-board?flight=fl-4",
      ]),
    ).rejects.toBeInstanceOf(SaerCooldownError);
    expect(visited).toHaveLength(2);

    // Clear cooldown and test building/failed flight reporting without summary fallback
    resetSaerPacerForTests();
    const freshCooldown = createTempFile("cooldown2.json");
    setSaerPacerOptionsForTests({ cooldownFilePath: freshCooldown, enforceDelayInTest: false });

    const board = {
      flights: [
        {
          flight_id: "fl-ok",
          airline: "Saudia",
          airline_code: "SV",
          seats: 5,
          flight_details: {
            flight_number: "SV 735",
            departure_city: "LHE",
            arrival_city: "JED",
            departure_datetime: "2026-12-01T11:00:00",
          },
          package_days: 15,
          departure_date: "2026-12-01",
          rows: [
            {
              hotels: [{ name: "OK HOTEL", city: "Makkah", nights: 14, distance_meters: 500 }],
              num_days: 14,
              package_name: "15D Ok",
              prices: { sharing: 220000 },
            },
          ],
        },
        {
          flight_id: "fl-building",
          airline: "Saudia",
          airline_code: "SV",
          seats: 5,
          flight_details: {
            flight_number: "SV 737",
            departure_city: "LHE",
            arrival_city: "JED",
            departure_datetime: "2026-12-02T11:00:00",
          },
          package_days: 15,
          departure_date: "2026-12-02",
          rows: [
            {
              hotels: [{ name: "SUMMARY STALE HOTEL", city: "Makkah", nights: 14, distance_meters: 500 }],
              num_days: 14,
              package_name: "15D Summary",
              prices: { sharing: 210000 },
            },
          ],
        },
      ],
      hotels: {},
    };

    const deepFetchSpy = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/agencies/me/markup")) {
        return new Response(JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }), { status: 200 });
      }
      if (url.includes("flight=fl-ok")) {
        return new Response(JSON.stringify({ flight: board.flights[0], hotels: {} }), { status: 200 });
      }
      if (url.includes("flight=fl-building")) {
        return new Response(JSON.stringify({ building: true, enabled: false }), { status: 200 });
      }
      if (url.includes("/api/public-packages/flight-board")) {
        return new Response(JSON.stringify(board), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });
    wireBrowserEvaluatorWithFetch(deepFetchSpy);

    const core = new LocalCore(8789);
    const exported = await core.exportAlramlah({
      expandAllRows: true,
      flightIds: ["fl-ok", "fl-building"],
      refresh: true,
    });
    expect(exported.expandedFlightIds).toEqual(["fl-ok"]);
    expect(exported.failedFlightIds).toEqual(["fl-building"]);
    expect(
      exported.payload.packages.some((p) => p.makkahHotel.name === "SUMMARY STALE HOTEL"),
    ).toBe(false);
  });

  it("E-068: starts ticket pagination at limit=1000&offset=0, rethrows page-2+ errors, and rejects non-array envelopes", async () => {
    const cooldownFile = createTempFile("cooldown.json");
    setSaerPacerOptionsForTests({ cooldownFilePath: cooldownFile, enforceDelayInTest: false });

    const seenUrls: string[] = [];
    const fullPage1 = Array.from({ length: 1000 }, (_, i) => ({
      id: `t-${i}`,
      airline: "Saudia",
      origin: "LHE",
      destination: "JED",
      departure_date: "2026-12-05",
      adult_fare: 180000,
      available_seats: 5,
    }));

    const fetchFailPage2 = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      seenUrls.push(url);
      if (url.includes("/api/agencies/me/markup")) {
        return new Response(JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }), { status: 200 });
      }
      if (url.includes("offset=0")) {
        return new Response(JSON.stringify(fullPage1), { status: 200 });
      }
      if (url.includes("offset=1000")) {
        return new Response("Gateway Timeout", { status: 504 });
      }
      return new Response("Not Found", { status: 404 });
    });
    wireBrowserEvaluatorWithFetch(fetchFailPage2);

    await expect(searchGroupTickets({ refresh: true })).rejects.toBeInstanceOf(SaerCooldownError);
    expect(seenUrls).not.toContainEqual(expect.stringContaining("limit=10000"));
    expect(seenUrls).toContainEqual(expect.stringContaining("limit=1000&offset=0&landing=0"));

    // Non-array envelope throws cleanly
    resetSaerPacerForTests();
    clearTicketsCacheForTests();
    const cooldown2 = createTempFile("cooldown2.json");
    setSaerPacerOptionsForTests({ cooldownFilePath: cooldown2, enforceDelayInTest: false });
    wireBrowserEvaluatorWithFetch(
      vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/agencies/me/markup")) {
          return new Response(JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }), { status: 200 });
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }),
    );
    await expect(searchGroupTickets({ refresh: true })).rejects.toThrow(/non-array envelope/);
  });

  it("E-069: defaults SAER_RAW_ALREADY_NET=true (strips 0, reports detected), honors false/0, and preserves markupCache on transient failure", async () => {
    expect(isSaerRawAlreadyNet()).toBe(true);
    const defaultTier = normalizeSaerTierPrice("quad", 250000, 5000, { markupPkr: 10000, markupPercent: 0 });
    expect(defaultTier.saerNetPkr).toBe(250000);
    expect(defaultTier.portalMarkupStrippedPkr).toBe(0);

    process.env.SAER_RAW_ALREADY_NET = "false";
    expect(isSaerRawAlreadyNet()).toBe(false);
    const legacyTier = normalizeSaerTierPrice("quad", 250000, 5000, { markupPkr: 10000, markupPercent: 0 });
    expect(legacyTier.saerNetPkr).toBe(245000);
    expect(legacyTier.portalMarkupStrippedPkr).toBe(5000);

    const payloadFalse = buildAlRamlahVendorSyncV2({
      portalMarkupDetectedPkr: 5000,
    });
    expect(payloadFalse.portalMeta).toEqual({
      priceBasis: "b2b_net",
      portalMarkupDetectedPkr: 5000,
      portalMarkupStrippedPkr: 5000,
    });

    // Cached markup fallback when /markup temporarily returns non-breaker 400
    const cooldownFile = createTempFile("cooldown.json");
    setSaerPacerOptionsForTests({ cooldownFilePath: cooldownFile, enforceDelayInTest: false });
    let call = 0;
    wireBrowserEvaluatorWithFetch(
      vi.fn<typeof fetch>(async () => {
        call++;
        if (call === 1) {
          return new Response(JSON.stringify({ umrah: 4500, group_tickets: 2000, flights: 0 }), { status: 200 });
        }
        return new Response("Bad Request", { status: 400 });
      }),
    );
    const first = await readPortalMarkupSafely({ refresh: true });
    expect(first.umrah).toBe(4500);
    const fallback = await readPortalMarkupSafely({ refresh: true });
    expect(fallback.umrah).toBe(4500);
  });

  it("E-070 & E-071: handles 0 ?? adult_fare, null missing child_fare, quint tier, mixedRoomQuote seats, and WhatsApp retailInfantPkr / without_flight", async () => {
    const tixRes = filterAndRankGroupTickets(
      [
        {
          id: "zero-guard",
          airline: "Saudia",
          origin: "LHE",
          destination: "JED",
          departure_date: "2026-12-05",
          available_seats: 6,
          adult_selling: 0,
          adult_fare: 175000,
          child_fare: 0,
          infant_fare: 20000,
        },
      ],
      { adults: 2, children: 0, infants: 1, markupPkr: 5000 },
      0,
    );
    const ticket = tixRes.matches[0]!;
    expect(ticket.saerAdultNetPkr).toBe(175000);
    expect(ticket.saerChildNetPkr).toBeNull();
    expect(ticket.familyTotalRetailPkr).toBe(360000);
    expect(ticket.retailInfantPkr).toBe(22500);

    // WhatsApp ticket quote MUST show retailInfantPkr (22,500), NEVER raw infantNetPkr (20,000)
    const msg = formatTicketWhatsAppQuote(ticket);
    expect(msg).toContain("PKR 22,500");
    expect(msg).not.toContain("20,000");

    // Land search parses quint tier object { adult } and uppercase QUINT key
    const cooldownFile = createTempFile("cooldown.json");
    setSaerPacerOptionsForTests({ cooldownFilePath: cooldownFile, enforceDelayInTest: false });
    wireBrowserEvaluatorWithFetch(
      vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/agencies/me/markup")) {
          return new Response(JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }), { status: 200 });
        }
        if (url.includes("/api/public-packages/search")) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: "l-quint",
                  package_name: "Quint Land Special",
                  num_days: 15,
                  transport: "AC Bus",
                  hotels: [
                    { name: "MAKKAH HOTEL", city: "Makkah", nights: 8, distance_meters: 500 },
                    { name: "MADINAH HOTEL", city: "Madinah", nights: 7, distance_meters: 200 },
                  ],
                  prices: {
                    SHARING: 95000,
                    QUINT: { adult: 99000 },
                    Quad: 105000,
                    triple: 118000,
                    double: 138000,
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    const landRes = await fetchLandPackages({
      landingCity: "Jeddah",
      returnFromCity: "Jeddah",
      departureDate: "2026-12-06",
      returnDate: "2026-12-21",
      makkahNights: 8,
      madinahNights: 7,
      adults: 5,
      childrenWithBed: 0,
      childrenWithoutBed: 0,
      infants: 0,
      isSharing: false,
      rooms: 1,
      roomTypes: ["quint"],
    });
    expect(landRes.candidates[0]?.rawPrices.quint).toBe(99000);

    // Mixed-room totalGuests=5 fails flight with only 3 seats even though billable party says 1
    const rankedSmallSeats = rankUmrahPackages(
      [
        {
          ...landRes.candidates[0]!,
          mode: "all_flights",
          seatsAvailable: 3,
          mixedRoomAllocation: undefined,
        },
      ],
      { mixedRoomAllocation: { triple: 1, double: 1 } },
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 0, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      0,
    );
    expect(rankedSmallSeats.matchedCount).toBe(0);
    expect(rankedSmallSeats.nearMisses[0]?.reasons[0]).toContain("need 5");

    // Multi WhatsApp comparison on without_flight omits "Return Air Ticket"
    const rankedLand = rankUmrahPackages(
      [landRes.candidates[0]!, { ...landRes.candidates[0]!, packageId: "land-2" }],
      { roomTypes: ["quint"], limit: 0 },
      { adults: 5, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 5000, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      0,
    );
    const landWa = formatMultiUmrahWhatsAppQuote(rankedLand.matches);
    expect(landWa).toContain("Quint PKR 104,000");
    expect(landWa).not.toContain("Return Air Ticket");
  });

  it("E-072: deduplicates flight-board and /markup calls per exportAlramlah, limits retry to 400/422, and gates export.ts on circuit breaker", async () => {
    const cooldownFile = createTempFile("cooldown.json");
    setSaerPacerOptionsForTests({ cooldownFilePath: cooldownFile, enforceDelayInTest: false });

    const calls: string[] = [];
    const board = {
      flights: [
        {
          flight_id: "fl-dedup",
          airline: "Saudia",
          airline_code: "SV",
          seats: 8,
          flight_details: {
            flight_number: "SV 735",
            departure_city: "LHE",
            arrival_city: "JED",
            departure_datetime: "2026-12-01T11:00:00",
          },
          package_days: 15,
          departure_date: "2026-12-01",
          rows: [
            {
              hotels: [{ name: "DEDUP HOTEL", city: "Makkah", nights: 14, distance_meters: 500 }],
              num_days: 14,
              package_name: "15D Dedup",
              prices: { sharing: 220000 },
            },
          ],
        },
      ],
      hotels: {
        "dedup hotel|makkah": {
          name: "DEDUP HOTEL",
          city: "Makkah",
          distance_meters: 500,
          shuttle: false,
          code: "MAK-999",
        },
      },
    };

    wireBrowserEvaluatorWithFetch(
      vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        calls.push(url.replace("https://api.saer.pk", ""));
        if (url.includes("/api/agencies/me/markup")) {
          return new Response(JSON.stringify({ umrah: 5000, group_tickets: 3000, flights: 0 }), { status: 200 });
        }
        if (url.includes("/api/public-packages/flight-board")) {
          return new Response(JSON.stringify(board), { status: 200 });
        }
        if (url.includes("/api/flights/agency")) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    const core = new LocalCore(8789);
    await core.exportAlramlah({
      includePackages: true,
      includeTickets: true,
      includeCalculatorCatalog: true,
      expandAllRows: false,
      refresh: true,
    });

    const markupCalls = calls.filter((c) => c.startsWith("/api/agencies/me/markup"));
    const boardCalls = calls.filter((c) => c.startsWith("/api/public-packages/flight-board"));
    expect(markupCalls).toHaveLength(1);
    expect(boardCalls).toHaveLength(1);

    // exportSaerCustomerSheet respects open circuit breaker before browser interaction
    tripSaerCircuitBreaker({
      status: 429,
      apiPath: "/api/public-packages/flight-board",
      reason: "Active cooldown",
      cooldownFile,
    });
    await expect(exportSaerCustomerSheet({ marginValue: 0, marginType: "pkr", format: "pdf" })).rejects.toThrow(
      SaerCooldownError,
    );
  });

  it("E-073 & E-081: decodes JWT exp, rejects building flight-board, detects Cloudflare HTML challenge before JSON.parse, and re-reads cooldown in status()", async () => {
    const expiredJwt = makeFakeJwt(Math.floor(Date.now() / 1000) - 3600);
    const validJwt = makeFakeJwt(Math.floor(Date.now() / 1000) + 3600);
    expect(isAccessTokenUnexpired(expiredJwt)).toBe(false);
    expect(isAccessTokenUnexpired(validJwt)).toBe(true);

    expect(detectChallengeResponse("<!doctype html><html><body>_cf_chl_opt</body></html>")).not.toBeNull();
    expect(detectChallengeResponse('{"ok":true}', "challenge")).not.toBeNull();
    expect(detectChallengeResponse('{"status":"Request failed"}')).toBeNull();

    const cooldownFile = createTempFile("cooldown.json");
    setSaerPacerOptionsForTests({ cooldownFilePath: cooldownFile, enforceDelayInTest: false });

    wireBrowserEvaluatorWithFetch(
      vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/agencies/me/markup")) {
          return new Response(JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }), { status: 200 });
        }
        return new Response(JSON.stringify({ flights: [], building: true, enabled: false }), { status: 200 });
      }),
    );
    await expect(fetchFlightBoardCandidates({ refresh: true })).rejects.toThrow(/building=true|unavailable/i);

    // HTTP 401 token refresh returning HTTP 429 trips breaker cleanly
    wireBrowserEvaluatorWithFetch(
      vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/auth/refresh")) {
          return new Response("Too Many Requests", { status: 429 });
        }
        return new Response("Unauthorized", { status: 401 });
      }),
    );
    await expect(saerApiJson("/api/agencies/me/markup")).rejects.toBeInstanceOf(SaerCooldownError);

    // status() re-reads cooldown after checkSaerSession() trips breaker
    resetSaerPacerForTests();
    const cooldown2 = createTempFile("cooldown2.json");
    setSaerPacerOptionsForTests({ cooldownFilePath: cooldown2, enforceDelayInTest: false });
    mockIsCdpUp.mockResolvedValue(true);
    mockCheckSaerSession.mockImplementationOnce(async () => {
      tripSaerCircuitBreaker({
        status: 403,
        apiPath: "https://agent.saer.pk/",
        reason: "Cloudflare challenge during auto-login",
        cooldownFile: cooldown2,
      });
      throw new SaerCooldownError({
        status: 403,
        reason: "Cloudflare challenge during auto-login",
        cooldownUntilIso: new Date(Date.now() + 60_000).toISOString(),
      });
    });
    const core = new LocalCore(8789);
    const st = await core.status({ checkLiveSession: true });
    expect(st.cooldown?.status).toBe(403);
    expect(st.hint).toContain("cooldown active");
  });

  it("E-074..E-079, E-081, E-082: handles tri-state shuttle, UK/Gulf aliases, land group keys, zero seats, 3-leg split stays, 12h time, jinnah enum, and safe regex", () => {
    // E-075 aliases & date/distance sanitization
    expect(normalizeCityCode("Manchester")).toBe("MAN");
    expect(normalizeCityCode("Bahawalpur")).toBe("BHV");
    expect(normalizeCityCode("Qassim")).toBe("ELQ");
    expect(normalizeCityCode("D.G. Khan")).toBe("DGK");
    expect(normalizeCityCode("Rahim Yar Khan")).toBe("RYK");
    expect(normalizeIsoDate("05/12/2026")).toBe("2026-12-05");
    expect(normalizeIsoDate("5 Dec 2026")).toBe("2026-12-05");
    expect(normalizeIsoDate("2026-02-31")).toBe("");
    expect(normalizeDistanceMeters(-12.4)).toBe(0);
    expect(normalizeDistanceMeters(75_400.6)).toBe(50_000);

    // E-079 carrier IATA & bare numeric flight numbers & 12h AM/PM & KSA/UAE categories
    expect(extractAirlineIataFromFlightNumber("PF716")).toBe("PF");
    expect(extractAirlineIataFromFlightNumber("9P586")).toBe("9P");
    expect(normalizeFlightNumber("3801", "", "Saudi Arabian Airlines")).toBe("SV 3801");
    expect(extractHhMm("2026-12-09 09:30 PM")).toBe("21:30");
    expect(extractHhMm("12:15 AM")).toBe("00:15");
    expect(classifySaerTicketCategory("LHE", false, "JED")).toBe("ksa_one_way");
    expect(classifySaerTicketCategory("RUH", true, "LHE")).toBe("ksa_one_way");
    expect(classifySaerTicketCategory("DXB", true, "LHE")).toBe("uae_one_way");

    // E-079 (DIRECT) stripping & baggage_checked + baggage_hand combining
    const ticketsOut = filterAndRankGroupTickets(
      [
        {
          id: "t-split-bag",
          airline: "AirSial",
          sector_name: "LHE-JED (DIRECT)",
          departure_date: "05/12/2026",
          departure_time: "09:30 PM",
          available_seats: 0,
          adult_fare: 92000,
          departure_trip: {
            flight_number: "PF716",
            departure_city: "LHE",
            arrival_city: "JED",
            departure_datetime: "2026-12-05 09:30 PM",
            baggage_checked: "23 KG",
            baggage_hand: "7 KG",
          },
        },
      ],
      { includeZeroSeats: true },
      0,
    );
    expect(ticketsOut.matchedCount).toBe(1);
    const t0 = ticketsOut.matches[0]!;
    expect(t0.originCode).toBe("LHE");
    expect(t0.destinationCode).toBe("JED");
    expect(t0.airlineCode).toBe("PF");
    expect(t0.outboundTime).toBe("21:30");
    expect(t0.baggage).toBe("23 KG + 7 KG Hand Carry");
    expect(t0.seatsAvailable).toBe(0);

    // E-074 tri-state shuttle + E-078 3-leg split Makkah stays + E-077 zero seats
    const splitStayOut = rankUmrahPackages(
      [
        {
          packageId: "fl-3leg#abc123def456",
          flightId: "fl-3leg",
          packageName: "21D Split Stay",
          mode: "all_flights",
          airline: "Saudia",
          airlineCode: "SV",
          flightNumberOut: "3801",
          flightNumberReturn: "3802",
          flightType: "Non-Stop",
          departureCity: "Lahore",
          departureAirportCode: "LHE",
          arrivalCity: "Jeddah",
          arrivalAirportCode: "JED",
          returnAirportOriginCode: "MED",
          returnAirportDestCode: "LHE",
          departureDate: "2026-12-05",
          departureDatetime: "2026-12-05T10:00:00",
          returnDate: "2026-12-26",
          returnDatetime: "2026-12-26T18:00:00",
          baggageOutbound: "23+7 KG",
          baggageReturn: "23+7 KG",
          seatsAvailable: 0,
          packageDays: 21,
          numNights: 20,
          infantFarePending: true,
          hotels: [
            {
              name: "HOTEL ALPHA",
              city: "Makkah",
              nights: 6,
              distanceMeters: 1400,
              walkingTimeMinutes: null,
              road: null,
              address: null,
              hotelType: "4 STAR",
              shuttle: null,
              code: null,
              googleMapsUrl: null,
              contactNumber: null,
            },
            {
              name: "MADINAH PALACE",
              city: "Madinah",
              nights: 10,
              distanceMeters: 300,
              walkingTimeMinutes: null,
              road: null,
              address: null,
              hotelType: "4 STAR",
              shuttle: null,
              code: null,
              googleMapsUrl: null,
              contactNumber: null,
            },
            {
              name: "HOTEL BETA",
              city: "Makkah",
              nights: 4,
              distanceMeters: 800,
              walkingTimeMinutes: null,
              road: null,
              address: null,
              hotelType: "4 STAR",
              shuttle: false,
              code: null,
              googleMapsUrl: null,
              contactNumber: null,
            },
          ],
          rawPrices: { sharing: 240000 },
          rawAlreadyNet: true,
        },
      ],
      { walkingOnly: true, includeZeroSeats: true, limit: 0 },
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 0, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      0,
    );
    // Makkah has HOTEL ALPHA (shuttle=null) and HOTEL BETA (shuttle=false) -> first shuttle=null@1400m -> combined shuttle=null -> rejected for walkingOnly!
    expect(splitStayOut.matchedCount).toBe(0);

    const includedAll = rankUmrahPackages(
      [
        {
          packageId: "fl-3leg#abc123def456",
          flightId: "fl-3leg",
          packageName: "21D Split Stay",
          mode: "all_flights",
          airline: "Saudia",
          airlineCode: "SV",
          flightNumberOut: "SV 3801",
          flightNumberReturn: "SV 3802",
          flightType: "Non-Stop",
          departureCity: "Lahore",
          departureAirportCode: "LHE",
          arrivalCity: "Jeddah",
          arrivalAirportCode: "JED",
          returnAirportOriginCode: "MED",
          returnAirportDestCode: "LHE",
          departureDate: "2026-12-05",
          departureDatetime: "2026-12-05T10:00:00",
          returnDate: "2026-12-26",
          returnDatetime: "2026-12-26T18:00:00",
          baggageOutbound: "23+7 KG",
          baggageReturn: "23+7 KG",
          seatsAvailable: 0,
          packageDays: 21,
          numNights: 20,
          infantFarePending: true,
          hotels: [
            {
              name: "HOTEL ALPHA",
              city: "Makkah",
              nights: 6,
              distanceMeters: 1400,
              walkingTimeMinutes: null,
              road: null,
              address: null,
              hotelType: "4 STAR",
              shuttle: null,
              code: null,
              googleMapsUrl: null,
              contactNumber: null,
            },
            {
              name: "MADINAH PALACE",
              city: "Madinah",
              nights: 10,
              distanceMeters: 300,
              walkingTimeMinutes: null,
              road: null,
              address: null,
              hotelType: "4 STAR",
              shuttle: false,
              code: null,
              googleMapsUrl: null,
              contactNumber: null,
            },
            {
              name: "HOTEL BETA",
              city: "Makkah",
              nights: 4,
              distanceMeters: 800,
              walkingTimeMinutes: null,
              road: null,
              address: null,
              hotelType: "4 STAR",
              shuttle: false,
              code: null,
              googleMapsUrl: null,
              contactNumber: null,
            },
          ],
          rawPrices: { sharing: 240000 },
          rawAlreadyNet: true,
        },
      ],
      { includeZeroSeats: true, limit: 0 },
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 0, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      0,
    );
    expect(includedAll.matches[0]?.makkahHotelName).toBe("HOTEL ALPHA (6N) + HOTEL BETA (4N)");

    // E-081 jinnah vendor enum & [::1] loopback URL
    expect(() =>
      assertAllowedAlRamlahSyncUrl("http://[::1]:3000/api/admin/vendor-sync"),
    ).not.toThrow();
    expect(() =>
      AlRamlahVendorSyncPayloadV2Schema.parse({
        schemaVersion: "al-ramlah-vendor-sync/v2",
        vendor: "jinnah",
        exportedAtIso: new Date().toISOString(),
        packages: [],
        tickets: [],
      }),
    ).not.toThrow();

    // E-082 contradictory minDays > maxDays never falsely passes
    expect(matchesDurationRange(15, 14, 15, 14)).toBe(false);
    expect(matchesDurationRange(15, 14, 14, 15)).toBe(true);
  });
  it("E-072b & E-078b & E-082b: retries land search only on 400/422, skips malformed rows cleanly, deduplicates physical flights when enabled, and persists pacing-state.json across instances", async () => {
    const cooldownFile = createTempFile("cooldown.json");
    const pacingFile = createTempFile("pacing-state.json");
    setSaerPacerOptionsForTests({
      cooldownFilePath: cooldownFile,
      pacingFilePath: pacingFile,
      enforceDelayInTest: false,
    });

    // 422 fallback allowed in fetchLandPackages; 500 trips breaker immediately without fallback retry
    let landAttempts = 0;
    wireBrowserEvaluatorWithFetch(
      vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/agencies/me/markup")) {
          return new Response(JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }), { status: 200 });
        }
        landAttempts++;
        return new Response("Internal Server Error", { status: 500 });
      }),
    );
    await expect(
      fetchLandPackages({
        landingCity: "Jeddah",
        returnFromCity: "Jeddah",
        departureDate: "2026-12-06",
        returnDate: "2026-12-21",
        makkahNights: 8,
        madinahNights: 7,
        adults: 2,
        childrenWithBed: 0,
        childrenWithoutBed: 0,
        infants: 0,
        isSharing: false,
        rooms: 1,
      }),
    ).rejects.toBeInstanceOf(SaerCooldownError);
    expect(landAttempts).toBe(1);

    // 422 triggers fallback payload once
    resetSaerPacerForTests();
    clearPackageCachesForTests();
    const cooldown2 = createTempFile("cooldown2.json");
    setSaerPacerOptionsForTests({ cooldownFilePath: cooldown2, enforceDelayInTest: false });
    let retryAttempts = 0;
    wireBrowserEvaluatorWithFetch(
      vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/agencies/me/markup")) {
          return new Response(JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }), { status: 200 });
        }
        retryAttempts++;
        if (retryAttempts === 1) {
          return new Response("Validation error", { status: 422 });
        }
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }),
    );
    const landFallback = await fetchLandPackages({
      landingCity: "Jeddah",
      returnFromCity: "Jeddah",
      departureDate: "2026-12-06",
      returnDate: "2026-12-21",
      makkahNights: 8,
      madinahNights: 7,
      adults: 2,
      childrenWithBed: 0,
      childrenWithoutBed: 0,
      infants: 0,
      isSharing: false,
      rooms: 1,
    });
    expect(landFallback.candidates).toEqual([]);
    expect(retryAttempts).toBe(2);

    // Malformed flight/ticket row isolation + physical duplicate annotation + dedup
    clearPackageCachesForTests();
    const dupBoard = {
      flights: [
        {
          flight_id: "fl-dup-1",
          airline: "AirSial",
          airline_code: "PF",
          seats: 10,
          flight_details: {
            flight_number: "PF716",
            departure_city: "LHE",
            arrival_city: "JED",
            departure_datetime: "2026-12-01T08:00:00",
          },
          package_days: 15,
          departure_date: "2026-12-01",
          rows: [
            {
              hotels: [{ name: "DUP HOTEL", city: "Makkah", nights: 14, distance_meters: 500 }],
              num_days: 14,
              package_name: "15D AirSial",
              prices: { sharing: 220000 },
            },
          ],
        },
        {
          flight_id: "fl-dup-2",
          airline: "AirSial",
          airline_code: "PF",
          seats: 10,
          flight_details: {
            flight_number: "PF716",
            departure_city: "LHE",
            arrival_city: "JED",
            departure_datetime: "2026-12-01T08:00:00",
          },
          package_days: 15,
          departure_date: "2026-12-01",
          rows: [
            {
              hotels: [{ name: "DUP HOTEL", city: "Makkah", nights: 14, distance_meters: 500 }],
              num_days: 14,
              package_name: "15D AirSial",
              prices: { sharing: 220000 },
            },
          ],
        },
        // Malformed flight record -> skipped cleanly without crashing sibling rows
        { flight_id: 12345 },
      ],
      hotels: {
        "dup hotel|makkah": {
          name: "DUP HOTEL",
          city: "Makkah",
          distance_meters: 500,
          shuttle: false,
        },
      },
    };

    wireBrowserEvaluatorWithFetch(
      vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/agencies/me/markup")) {
          return new Response(JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }), { status: 200 });
        }
        if (url.includes("flight=fl-dup-1")) {
          return new Response(JSON.stringify({ flight: dupBoard.flights[0], hotels: dupBoard.hotels }), { status: 200 });
        }
        if (url.includes("flight=fl-dup-2")) {
          return new Response(JSON.stringify({ flight: dupBoard.flights[1], hotels: dupBoard.hotels }), { status: 200 });
        }
        return new Response(JSON.stringify(dupBoard), { status: 200 });
      }),
    );

    const deepDup = await fetchDeepExpandedCandidates({}, { maxFlightsToExpand: 5, refresh: true });
    expect(deepDup.candidates).toHaveLength(2);
    expect(deepDup.candidates[0]?.duplicatePhysicalFlightIds).toEqual(["fl-dup-1", "fl-dup-2"]);

    const dedupedPayload = buildAlRamlahVendorSyncV2({
      packages: rankUmrahPackages(
        deepDup.candidates,
        { limit: 0 },
        { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
        { markupPkr: 0, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
        0,
      ).matches,
      deduplicatePhysicalFlights: true,
      todayPkt: "2026-11-27",
    });
    expect(dedupedPayload.packages).toHaveLength(1);

    // inventorySummary & ranking handle regex special characters safely (E-082)
    const core = new LocalCore(8789);
    const inv = await core.inventorySummary({ roadQuery: "[Ibrahim(" });
    expect(inv.hotelCount).toBe(0);
    const firstCityParsed = JSON.parse('{"firstCity":"[Makkah("}') as Parameters<
      typeof rankUmrahPackages
    >[1];
    const safeFirstCity = rankUmrahPackages(
      deepDup.candidates,
      firstCityParsed,
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 0, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      0,
    );
    expect(safeFirstCity.matchedCount).toBe(0);

    // Cross-instance pacing persistence via pacing-state.json (E-080)
    const { createSaerPacer } = await import("../../src/site/pacing.js");
    let fakePacingNow = Date.UTC(2026, 11, 9, 12, 0, 0);
    const p1 = createSaerPacer({
      cooldownFilePath: cooldown2,
      pacingFilePath: pacingFile,
      nowFn: () => fakePacingNow,
      randomFn: () => 0,
      sleepFn: async (ms) => {
        fakePacingNow += ms;
      },
      enforceDelayInTest: true,
    });
    await p1.waitForSlot("standard");
    p1.markCompleted();

    const p2Sleeps: number[] = [];
    const p2 = createSaerPacer({
      cooldownFilePath: cooldown2,
      pacingFilePath: pacingFile,
      nowFn: () => fakePacingNow,
      randomFn: () => 0,
      sleepFn: async (ms) => {
        p2Sleeps.push(ms);
        fakePacingNow += ms;
      },
      enforceDelayInTest: true,
    });
    const waited = await p2.waitForSlot("standard");
    expect(waited).toBe(4_000);
    expect(p2Sleeps).toEqual([4_000]);
  });
});

describe("Spec 0047: Live SAER raw fixture regression sanity (offline)", () => {
  it("builds stable content-hashed candidates from captured xhr-006 fixture with zero runtime crashes", () => {
    const raw = JSON.parse(
      readFileSync(
        join(process.cwd(), "tests", "fixtures", "saer", "raw", "xhr-006-umrah-all-flights.json"),
        "utf8",
      ),
    ) as unknown;
    const parsed = FlightBoardResponseSchema.parse(raw);
    expect(parsed.flights.length).toBeGreaterThan(200);
    expect(parsed.building).toBe(false);
    expect(parsed.enabled).toBe(true);
  });
});
