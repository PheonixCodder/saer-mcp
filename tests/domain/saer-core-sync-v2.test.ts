import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockSaerApiJson, mockSaerApiJsonBatchDetailed } = vi.hoisted(() => ({
  mockSaerApiJson: vi.fn(),
  mockSaerApiJsonBatchDetailed: vi.fn(),
}));

vi.mock("../../src/site/api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/site/api.js")>();
  return {
    ...actual,
    saerApiJson: mockSaerApiJson,
    saerApiJsonBatchDetailed: mockSaerApiJsonBatchDetailed,
  };
});

import { LocalCore, shapes } from "../../src/core.js";
import { AlRamlahVendorSyncPayloadV2Schema } from "../../src/formatters/alramlah-studio.js";
import { clearPackageCachesForTests } from "../../src/site/packages.js";
import { clearTicketsCacheForTests } from "../../src/site/tickets.js";
import { z } from "zod";

const MOCK_BOARD = {
  flights: [
    {
      flight_id: "fl-core-1",
      airline: "Saudia",
      airline_code: "SV",
      seats: 12,
      flight_details: {
        flight_number: "SV 735",
        flight_type: "Non-Stop",
        departure_city: "LHE",
        departure_city_name: "Lahore",
        arrival_city: "JED",
        arrival_city_name: "Jeddah",
        departure_datetime: "2026-12-01T11:25:00",
        arrival_datetime: "2026-12-01T15:05:00",
        baggage_weight: "23+7 KG",
        return_trip: {
          flight_number: "SV 738",
          departure_city: "JED",
          arrival_city: "LHE",
          departure_datetime: "2026-12-21T17:15:00",
          arrival_datetime: "2026-12-21T23:55:00",
          baggage_weight: "23+23+7 KG",
        },
      },
      package_days: 21,
      infant_fare_pending: true,
      departure_date: "2026-12-01",
      departure_city: "Lahore",
      rows: [
        {
          hotels: [
            { name: "ANJUM HOTEL", city: "Makkah", nights: 10, distance_meters: 400 },
            { name: "DAR AL TAQWA", city: "Madinah", nights: 10, distance_meters: 150 },
          ],
          num_days: 20,
          package_name: "21D Executive",
          prices: { sharing: 245000, quad: 255000, triple: 268000, double: 0 },
        },
        {
          hotels: [
            { name: "SHAZA AMAN", city: "Makkah", nights: 10, distance_meters: 750 },
            { name: "DAR AL TAQWA", city: "Madinah", nights: 10, distance_meters: 150 },
          ],
          num_days: 20,
          package_name: "21D Economy",
          prices: { sharing: 225000, quad: 235000, triple: 245000, double: 265000 },
        },
      ],
    },
  ],
  hotels: {
    "anjum hotel|makkah": {
      name: "ANJUM HOTEL",
      city: "Makkah",
      distance_meters: 400,
      road: "Ibrahim Khalil Road",
      hotel_type: "5 STAR",
      shuttle: false,
    },
    "shaza aman|makkah": {
      name: "SHAZA AMAN",
      city: "Makkah",
      distance_meters: 750,
      road: "Ajyad",
      hotel_type: "3 STAR",
      shuttle: false,
    },
    "dar al taqwa|madinah": {
      name: "DAR AL TAQWA",
      city: "Madinah",
      distance_meters: 150,
      road: "King Fahad Road",
      hotel_type: "5 STAR",
      shuttle: false,
    },
  },
};

const MOCK_TICKETS = [
  {
    id: "tix-901",
    airline: "Saudia",
    airline_code: "SV",
    origin: "LHE",
    destination: "JED",
    departure_datetime: "2026-12-05T09:00:00",
    return_datetime: "2026-12-25T16:30:00",
    flight_number: "SV 735",
    return_flight_number: "SV 738",
    available_seats: 8,
    adult_fare: 182000,
    child_fare: 172000,
    infant_fare: null,
    baggage_weight: "30+7 KG",
    meal: true,
  },
];

const MOCK_LAND_SEARCH = {
  results: [
    {
      id: "land-88",
      package_name: "Land Economy 15N",
      num_days: 15,
      transport: "AC Bus",
      hotels: [
        { name: "ANJUM HOTEL", city: "Makkah", nights: 8, distance_meters: 400 },
        { name: "DAR AL TAQWA", city: "Madinah", nights: 7, distance_meters: 150 },
      ],
      prices: { sharing: 98000, quad: 110000, triple: 122000, double: 0 },
    },
  ],
};

function setupMockApi() {
  mockSaerApiJson.mockImplementation(async (path: string, opts?: { body?: { with_flight?: boolean } }) => {
    if (path.startsWith("/api/agencies/me/markup")) {
      return { umrah: 5000, group_tickets: 3000, flights: 0 };
    }
    if (path.startsWith("/api/public-packages/flight-board")) {
      return MOCK_BOARD;
    }
    if (path.startsWith("/api/flights/agency")) {
      return MOCK_TICKETS;
    }
    if (path === "/api/public-packages/search" && opts?.body?.with_flight === false) {
      return MOCK_LAND_SEARCH;
    }
    throw new Error(`Unexpected API path: ${path}`);
  });
}

describe("Spec 0011: LocalCore saer_export_alramlah (v2) & saer_push_alramlah", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    clearPackageCachesForTests();
    clearTicketsCacheForTests();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("supports single optionId, batch filter + includeTickets, and without_flight land packages (covers: AC-3)", async () => {
    setupMockApi();
    const core = new LocalCore(8789);
    const listed = await core.packagesSearch({ origin: "LHE" });
    const execPkgId = listed.matches.find((m) => m.packageName === "21D Executive")!.packageId;

    // 1. Single optionId compatibility (content-hashed E-066)
    const single = await core.exportAlramlah({ optionId: execPkgId });
    expect(single.packageCount).toBe(1);
    expect(single.ticketCount).toBe(0);
    expect(single.payload.schemaVersion).toBe("al-ramlah-vendor-sync/v2.1");
    expect(single.payload.packages[0]?.vendorExternalRef).toBe(`saer:${execPkgId}`);
    expect(single.payload.packages[0]?.trueNetPkr.double).toBeNull();
    expect(single.payload.portalMeta?.portalMarkupDetectedPkr).toBe(5000);
    expect(single.payload.portalMeta?.portalMarkupStrippedPkr).toBe(0);

    // 2. Batch all_flights + includeTickets
    const batch = await core.exportAlramlah({
      origin: "LHE",
      includeTickets: true,
    });
    expect(() => AlRamlahVendorSyncPayloadV2Schema.parse(batch.payload)).not.toThrow();
    expect(batch.packageCount).toBe(2);
    expect(batch.ticketCount).toBe(1);
    expect(batch.ticketsComplete).toBe(true);
    expect(batch.payload.packages.every((p) => p.flightGroupKey === "saer:flight:fl-core-1")).toBe(
      true,
    );
    expect(batch.payload.tickets[0]?.vendorExternalRef).toBe("saer-tix:tix-901");
    expect(batch.payload.tickets[0]?.category).toBe("umrah");

    // 3. Without-flight land packages (E-076 date range + airports + transport in flightGroupKey)
    const landOnly = await core.exportAlramlah({
      mode: "without_flight",
      landSearch: {
        landingCity: "Jeddah",
        returnFromCity: "Madinah",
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
      },
    });
    expect(landOnly.packageCount).toBe(1);
    expect(landOnly.payload.packages[0]?.packageMode).toBe("land_only");
    expect(landOnly.payload.packages[0]?.flightGroupKey).toBe(
      "saer:land:2026-12-06:2026-12-21:JED-MED:8-7:tr1",
    );
    expect(landOnly.payload.packages[0]?.trueNetPkr.sharing).toBe(98000);
  });

  it("pushes batch v2 payload via LocalCore.pushAlramlah with Bearer auth (covers: AC-4)", async () => {
    setupMockApi();
    const prevUrl = process.env.ALRAMLAH_SYNC_URL;
    const prevToken = process.env.ALRAMLAH_SYNC_TOKEN;
    process.env.ALRAMLAH_SYNC_URL = "http://localhost:3000/api/admin/vendor-sync";
    process.env.ALRAMLAH_SYNC_TOKEN = "core-push-secret-token";

    const fetchSpy = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ ok: true, upsertedPackages: 2, upsertedTickets: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchSpy);

    try {
      const core = new LocalCore(8789);
      const listed = await core.packagesSearch({ origin: "LHE" });
      const pkgIds = listed.matches.map((m) => m.packageId);
      const pushed = await core.pushAlramlah({
        optionIds: pkgIds,
        includeTickets: true,
      });

      expect(pushed.ok).toBe(true);
      expect(pushed.status).toBe(200);
      expect(pushed.packageCount).toBe(2);
      expect(pushed.ticketCount).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [, init] = fetchSpy.mock.calls[0]!;
      expect((init?.headers as Record<string, string>)["authorization"]).toBe(
        "Bearer core-push-secret-token",
      );
    } finally {
      if (prevUrl !== undefined) process.env.ALRAMLAH_SYNC_URL = prevUrl;
      else delete process.env.ALRAMLAH_SYNC_URL;
      if (prevToken !== undefined) process.env.ALRAMLAH_SYNC_TOKEN = prevToken;
      else delete process.env.ALRAMLAH_SYNC_TOKEN;
    }
  });

  it("deep-expands capped at 10 uncached per RPC (15 queue cap), emits Flight-Matrix, calculatorCatalog.hotels, and single-call tickets", async () => {
    const bulkFlights = Array.from({ length: 65 }, (_, i) => ({
      ...MOCK_BOARD.flights[0]!,
      flight_id: `fl-matrix-${String(i + 1).padStart(3, "0")}`,
      flight_details: {
        ...MOCK_BOARD.flights[0]!.flight_details,
        flight_number: `SV ${700 + i}`,
      },
    }));
    const bulkTickets = Array.from({ length: 691 }, (_, i) => ({
      ...MOCK_TICKETS[0]!,
      id: `tix-${1000 + i}`,
    }));

    mockSaerApiJson.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/agencies/me/markup")) {
        return { umrah: 5000, group_tickets: 3000, flights: 0 };
      }
      if (path.startsWith("/api/public-packages/flight-board")) {
        return { flights: bulkFlights, hotels: MOCK_BOARD.hotels };
      }
      if (path.startsWith("/api/flights/agency")) {
        return bulkTickets;
      }
      throw new Error(`Unexpected API path: ${path}`);
    });

    mockSaerApiJsonBatchDetailed.mockImplementation(async (paths: string[]) =>
      paths.map((p) => {
        const fid = decodeURIComponent(p.split("flight=")[1] ?? "");
        const fl = bulkFlights.find((f) => f.flight_id === fid);
        return fl
          ? {
              apiPath: p,
              ok: true,
              status: 200,
              notFound: false,
              data: { flight: fl, hotels: MOCK_BOARD.hotels },
            }
          : {
              apiPath: p,
              ok: false,
              status: 404,
              notFound: true,
              data: null,
              error: "Not Found",
            };
      }),
    );

    // Verify Zod schemas reject maxFlightsToExpand: 0 and >15, and accept 1..15 + flightIds (max 15)
    expect(() =>
      z.object(shapes.packagesSearch).parse({ maxFlightsToExpand: 0, limit: 200000 }),
    ).toThrow();
    expect(() =>
      z.object(shapes.packagesSearch).parse({ maxFlightsToExpand: 16, limit: 200000 }),
    ).toThrow();
    expect(() =>
      z.object(shapes.packagesSearch).parse({ maxFlightsToExpand: 15, limit: 200000 }),
    ).not.toThrow();
    expect(() =>
      z.object(shapes.ticketsSearch).parse({ limit: 10000 }),
    ).not.toThrow();
    expect(() =>
      z.object(shapes.exportAlramlah).parse({
        expandAllRows: true,
        flightIds: ["fl-matrix-033", "fl-matrix-005"],
        groupByFlightMatrix: true,
        includeCalculatorCatalog: true,
        includeTickets: true,
        ticketFilters: { limit: 10000 },
      }),
    ).not.toThrow();

    const core = new LocalCore(8789);
    const exported = await core.exportAlramlah({
      expandAllRows: true,
      groupByFlightMatrix: true,
      includeCalculatorCatalog: true,
      includeTickets: true,
      ticketFilters: { limit: 10000 },
      refresh: true,
    });

    expect(() => AlRamlahVendorSyncPayloadV2Schema.parse(exported.payload)).not.toThrow();
    expect(mockSaerApiJsonBatchDetailed).toHaveBeenCalledTimes(1);
    expect(mockSaerApiJsonBatchDetailed.mock.calls[0]?.[0]).toHaveLength(10);

    expect(exported.packageCount).toBe(10);
    expect(exported.deferredFlightIds).toHaveLength(5);
    expect(exported.totalHotelOptionsCount).toBe(20);
    expect(exported.ticketCount).toBe(691);
    expect(exported.ticketsComplete).toBe(true);
    expect(exported.payload.packages[0]?.vendorExternalRef).toBe("saer:flight:fl-matrix-001");
    expect(exported.payload.packages[0]?.hotelOptions).toHaveLength(2);
    expect(exported.payload.packages[0]?.trueNetPkr.sharing).toBe(225000);
    expect(exported.payload.calculatorCatalog?.hotels).toHaveLength(3);

    // Targeted drip hydration batch via flightIds preserves exact caller order
    mockSaerApiJsonBatchDetailed.mockClear();
    const targeted = await core.exportAlramlah({
      includePackages: true,
      expandAllRows: true,
      flightIds: ["fl-matrix-033", "fl-matrix-005"],
      groupByFlightMatrix: true,
      includeTickets: false,
      refresh: true,
    });
    expect(targeted.packageCount).toBe(2);
    expect(targeted.ticketCount).toBe(0);
    expect(mockSaerApiJsonBatchDetailed).toHaveBeenCalledTimes(1);
    expect(mockSaerApiJsonBatchDetailed.mock.calls[0]?.[0]).toEqual([
      "/api/public-packages/flight-board?flight=fl-matrix-033",
      "/api/public-packages/flight-board?flight=fl-matrix-005",
    ]);
    expect(targeted.payload.packages.map((p) => p.flightGroupKey)).toEqual([
      "saer:flight:fl-matrix-033",
      "saer:flight:fl-matrix-005",
    ]);
  });

  it("fetches group tickets in a single GET /api/flights/agency?limit=1000&landing=0 call without offset= pagination loops", async () => {
    const singlePage = Array.from({ length: 691 }, (_, i) => ({
      ...MOCK_TICKETS[0]!,
      id: `tix-p1-${i + 1}`,
    }));
    const seenPaths: string[] = [];

    mockSaerApiJson.mockImplementation(async (path: string) => {
      seenPaths.push(path);
      if (path.startsWith("/api/agencies/me/markup")) {
        return { umrah: 5000, group_tickets: 3000, flights: 0 };
      }
      if (path === "/api/flights/agency?limit=1000&landing=0") {
        return singlePage;
      }
      throw new Error(`Unexpected API path: ${path}`);
    });

    const core = new LocalCore(8789);
    const exported = await core.exportAlramlah({
      includePackages: false,
      includeTickets: true,
      ticketFilters: { limit: 10000, refresh: true },
    });

    expect(exported.packageCount).toBe(0);
    expect(exported.ticketCount).toBe(691);
    expect(exported.ticketsComplete).toBe(true);
    expect(seenPaths.filter((p) => p.startsWith("/api/flights/agency"))).toEqual([
      "/api/flights/agency?limit=1000&landing=0",
    ]);
  });
});
