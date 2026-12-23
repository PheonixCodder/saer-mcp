import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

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

import { rankUmrahPackages, type RawPackageCandidate } from "../../src/domain/ranking.js";
import {
  AlRamlahVendorSyncPayloadV2Schema,
  assertAllowedAlRamlahSyncUrl,
  buildAlRamlahVendorSyncV2,
  classifySaerTicketCategory,
  mapBoardHotelsToCalculatorCatalog,
  pushAlRamlahVendorSync,
} from "../../src/formatters/alramlah-studio.js";
import {
  buildCandidatesFromBoard,
  fetchDeepExpandedCandidates,
  FlightBoardResponseSchema,
} from "../../src/site/packages.js";
import { filterAndRankGroupTickets } from "../../src/site/tickets.js";

const BOARD_SAMPLE = FlightBoardResponseSchema.parse({
  flights: [
    {
      flight_id: "fl-sv-lhe-101",
      airline: "Saudi Arabian Airlines",
      airline_code: "SV",
      seats: 18,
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
        meal_included: true,
        return_trip: {
          flight_number: "SV 738",
          departure_city: "MED",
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
          package_name: "21 Days Umrah Executive",
          prices: { sharing: 245000, quad: 255000, triple: 268000, double: 0 },
          from_price: 245000,
        },
        {
          hotels: [
            { name: "SHAZA AMAN", city: "Makkah", nights: 10, distance_meters: 750 },
            { name: "DAR AL TAQWA", city: "Madinah", nights: 10, distance_meters: 150 },
          ],
          num_days: 20,
          package_name: "21 Days Umrah Standard",
          prices: { sharing: 230000, quad: 240000, triple: 252000, double: 270000 },
          from_price: 230000,
        },
      ],
    },
    {
      flight_id: "fl-9p-isb-202",
      airline: "Fly Jinnah",
      airline_code: "9P",
      seats: 10,
      flight_details: {
        flight_number: "9P 700",
        flight_type: "Non-Stop",
        departure_city: "ISB",
        departure_city_name: "Islamabad",
        arrival_city: "JED",
        arrival_city_name: "Jeddah",
        departure_datetime: "2026-12-02T06:40:00",
        arrival_datetime: "2026-12-02T10:05:00",
        baggage_weight: "20+10 KG",
        return_trip: {
          flight_number: "9P 701",
          departure_city: "JED",
          arrival_city: "ISB",
          departure_datetime: "2026-12-16T11:05:00",
          arrival_datetime: "2026-12-16T18:05:00",
          baggage_weight: "30+10 KG",
        },
      },
      package_days: 15,
      infant_fare_pending: true,
      departure_date: "2026-12-02",
      departure_city: "Islamabad",
      rows: [
        {
          hotels: [
            { name: "HOTEL NUMBER ONE 3", city: "Makkah", nights: 7, distance_meters: 1500 },
          ],
          num_days: 14,
          package_name: "15 Days Economy Makkah Only",
          prices: { sharing: 215000, quad: 225000, triple: 0, double: null },
          from_price: 215000,
        },
      ],
    },
  ],
  hotels: {
    "anjum hotel|makkah": {
      name: "ANJUM HOTEL",
      city: "Makkah",
      distance_meters: 400,
      walking_time_minutes: 5,
      road: "Ibrahim Khalil Road",
      hotel_type: "5 STAR",
      shuttle: false,
    },
    "shaza aman|makkah": {
      name: "SHAZA AMAN",
      city: "Makkah",
      distance_meters: 750,
      walking_time_minutes: 10,
      road: "Ajyad",
      hotel_type: "3 STAR",
      shuttle: false,
    },
    "dar al taqwa|madinah": {
      name: "DAR AL TAQWA",
      city: "Madinah",
      distance_meters: 150,
      walking_time_minutes: 2,
      road: "King Fahad Road",
      hotel_type: "5 STAR",
      shuttle: false,
    },
    "hotel number one 3|makkah": {
      name: "HOTEL NUMBER ONE 3",
      city: "Makkah",
      distance_meters: 1500,
      walking_time_minutes: 20,
      road: "Aziziyah",
      hotel_type: "ECONOMY",
      shuttle: true,
    },
  },
});

const LAND_CANDIDATE: RawPackageCandidate = {
  packageId: "land-701",
  flightId: "without_flight",
  packageName: "Land Package 15N Economy",
  mode: "without_flight",
  airline: "Own Flight (Land Only)",
  airlineCode: "LAND",
  flightNumberOut: "OWN",
  flightNumberReturn: null,
  flightType: "Land Only",
  departureCity: "Own Flight",
  departureAirportCode: "OWN",
  arrivalCity: "Jeddah",
  arrivalAirportCode: "JED",
  returnAirportOriginCode: "MED",
  returnAirportDestCode: "OWN",
  departureDate: "2026-12-06",
  departureDatetime: "2026-12-06T00:00:00",
  arrivalDatetime: null,
  returnDate: "2026-12-21",
  returnDatetime: "2026-12-21T00:00:00",
  returnArrivalDatetime: null,
  baggageOutbound: null,
  baggageReturn: null,
  mealIncluded: null,
  includesTransport: true,
  seatsAvailable: 99,
  packageDays: 16,
  numNights: 15,
  infantFarePending: true,
  hotels: [
    {
      name: "VOCO MAKKAH",
      city: "Makkah",
      nights: 8,
      distanceMeters: 1400,
      walkingTimeMinutes: 18,
      road: "Ibrahim Khalil Road",
      address: null,
      hotelType: "4 STAR",
      shuttle: true,
      code: null,
      googleMapsUrl: null,
      contactNumber: null,
    },
    {
      name: "EMAAR ROYAL",
      city: "Madinah",
      nights: 7,
      distanceMeters: 250,
      walkingTimeMinutes: 3,
      road: "Markazia (Central)",
      address: null,
      hotelType: "4 STAR",
      shuttle: false,
      code: null,
      googleMapsUrl: null,
      contactNumber: null,
    },
  ],
  rawPrices: { sharing: 95000, quad: 108000, triple: 122000, double: 0 },
  rawAlreadyNet: true,
};

describe("Spec 0011: al-ramlah-vendor-sync/v2 Batch Export & Push (OD-07)", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });
  it("builds valid v2 payload across all_flights (multi-row flightGroupKey) & without_flight with On-Request null integrity (covers: AC-1)", () => {
    const flightCandidates = buildCandidatesFromBoard(BOARD_SAMPLE);
    const rankedWithFlight = rankUmrahPackages(
      flightCandidates,
      { limit: 0 },
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 15000, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      5000,
    );
    const rankedLand = rankUmrahPackages(
      [LAND_CANDIDATE],
      { limit: 0 },
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 10000, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      5000,
    );

    const payload = buildAlRamlahVendorSyncV2({
      packages: [...rankedWithFlight.matches, ...rankedLand.matches],
      portalMarkupStrippedPkr: 5000,
      exportedAtIso: "2026-11-27T18:00:00.000Z",
      todayPkt: "2026-11-27",
    });

    expect(() => AlRamlahVendorSyncPayloadV2Schema.parse(payload)).not.toThrow();
    expect(payload.schemaVersion).toBe("al-ramlah-vendor-sync/v2.1");
    expect(payload.vendor).toBe("saer");
    expect(payload.portalMeta?.portalMarkupDetectedPkr).toBe(5000);
    expect(payload.portalMeta?.portalMarkupStrippedPkr).toBe(0);
    expect(payload.packages).toHaveLength(4);

    // Multi-hotel rows under the same SAER flight MUST share the exact same flightGroupKey
    // and use deterministic SHA-256 content-hashed option refs (never positional #0/#1)
    const svRow0 = payload.packages.find(
      (p) =>
        p.vendorExternalRef.startsWith("saer:fl-sv-lhe-101#") &&
        p.title === "21 Days Umrah Executive",
    );
    const svRow1 = payload.packages.find(
      (p) =>
        p.vendorExternalRef.startsWith("saer:fl-sv-lhe-101#") &&
        p.title === "21 Days Umrah Standard",
    );
    const flyJinnahRow = payload.packages.find((p) =>
      p.vendorExternalRef.startsWith("saer:fl-9p-isb-202#"),
    );
    const landRow = payload.packages.find((p) => p.vendorExternalRef === "saer:land-701");

    expect(svRow0?.vendorExternalRef).toMatch(/^saer:fl-sv-lhe-101#[0-9a-f]{12}$/);
    expect(svRow1?.vendorExternalRef).toMatch(/^saer:fl-sv-lhe-101#[0-9a-f]{12}$/);
    expect(flyJinnahRow?.vendorExternalRef).toMatch(/^saer:fl-9p-isb-202#[0-9a-f]{12}$/);

    expect(svRow0?.flightGroupKey).toBe("saer:flight:fl-sv-lhe-101");
    expect(svRow1?.flightGroupKey).toBe("saer:flight:fl-sv-lhe-101");
    expect(flyJinnahRow?.flightGroupKey).toBe("saer:flight:fl-9p-isb-202");
    expect(svRow0?.upstreamSource).toBe("saer-all-flights");
    expect(svRow0?.packageMode).toBe("with_flight");
    expect(svRow0?.gatewayCode).toBe("LHE");
    expect(svRow0?.arrivalAirportCode).toBe("JED");
    expect(svRow0?.returnAirportCode).toBe("MED");
    expect(svRow0?.sectorSummary).toBe("LHE-JED-MED-LHE");
    expect(svRow0?.airlineIataCode).toBe("SV");
    expect(svRow0?.outboundFlight).toMatchObject({
      flightNumber: "SV 735",
      departureDate: "2026-12-01",
      departureTime: "11:25",
      arrivalTime: "15:05",
      baggage: "23+7 KG",
      mealIncluded: true,
      isDirect: true,
      stops: 0,
    });
    expect(svRow0?.returnFlight).toMatchObject({
      flightNumber: "SV 738",
      departureDate: "2026-12-21",
      departureTime: "17:15",
      arrivalTime: "23:55",
      baggage: "23+23+7 KG",
    });
    expect(svRow0?.makkahHotel).toMatchObject({
      name: "ANJUM HOTEL",
      stars: 5,
      distanceMeters: 400,
      isShuttle: false,
      road: "Ibrahim Khalil Road",
    });
    expect(svRow0?.madinahHotel).toMatchObject({
      name: "DAR AL TAQWA",
      stars: 5,
      distanceMeters: 150,
      isShuttle: false,
      road: "King Fahad Road",
    });
    // CONST-DOM-01: trueNetPkr excludes Al Ramlah's 15,000 retail margin AND keeps 0/missing (double, quint) strictly null
    expect(svRow0?.trueNetPkr).toEqual({
      sharing: 245000,
      quint: null,
      quad: 255000,
      triple: 268000,
      double: null,
      childWithoutBed: null,
      infant: null,
    });

    // Economy Makkah-only flight: madinahHotel null, 3-leg sector ISB-JED-ISB, triple 0 -> null
    expect(flyJinnahRow?.sectorSummary).toBe("ISB-JED-ISB");
    expect(flyJinnahRow?.madinahHotel).toBeNull();
    expect(flyJinnahRow?.makkahHotel.stars).toBe(0);
    expect(flyJinnahRow?.makkahHotel.isShuttle).toBe(true);
    expect(flyJinnahRow?.trueNetPkr.triple).toBeNull();
    expect(flyJinnahRow?.trueNetPkr.double).toBeNull();

    // Land-only package checks (E-076 date range + airports + transport in flightGroupKey)
    expect(landRow?.flightGroupKey).toBe("saer:land:2026-12-06:2026-12-21:JED-MED:8-7:tr1");
    expect(landRow?.upstreamSource).toBe("saer-without-flight");
    expect(landRow?.packageMode).toBe("land_only");
    expect(landRow?.gatewayCode).toBe("OWN");
    expect(landRow?.sectorSummary).toBe("OWN-MAK-MED");
    expect(landRow?.airlineIataCode).toBeNull();
    expect(landRow?.outboundFlight).toBeNull();
    expect(landRow?.returnFlight).toBeNull();
    expect(landRow?.trueNetPkr).toEqual({
      sharing: 95000,
      quint: null,
      quad: 108000,
      triple: 122000,
      double: null,
      childWithoutBed: null,
      infant: null,
    });
  });

  it("maps group tickets across all 5 categories with trueNetPkr and skips unpriced rows (covers: AC-2)", () => {
    expect(classifySaerTicketCategory("JED", true)).toBe("umrah");
    expect(classifySaerTicketCategory("MED", true)).toBe("umrah");
    expect(classifySaerTicketCategory("RUH", false)).toBe("ksa_one_way");
    expect(classifySaerTicketCategory("JED", false)).toBe("ksa_one_way");
    expect(classifySaerTicketCategory("DXB", false)).toBe("uae_one_way");
    expect(classifySaerTicketCategory("DOH", false)).toBe("gulf_other");
    expect(classifySaerTicketCategory("LHR", true)).toBe("uk_other");

    const rankedTickets = filterAndRankGroupTickets(
      [
        {
          id: "101",
          airline: "Saudia",
          airline_code: "SV",
          origin: "LHE",
          destination: "JED",
          departure_datetime: "2026-12-05T09:15:00",
          return_datetime: "2026-12-25T16:45:00",
          flight_number: "SV 735",
          return_flight_number: "SV 738",
          available_seats: 9,
          adult_fare: 185000,
          child_fare: 175000,
          infant_fare: null,
          baggage_weight: "30+7 KG",
          meal: true,
        },
        {
          id: "102",
          airline: "Flynas",
          airline_code: "XY",
          origin: "ISB",
          destination: "RUH",
          departure_date: "2026-12-07",
          departure_time: "04:30",
          flight_number: "XY 316",
          available_seats: 6,
          adult_fare: 92000,
          child_fare: 0,
          infant_fare: 25000,
          meal: false,
        },
        {
          id: "103",
          airline: "Air Arabia",
          airline_code: "G9",
          origin: "MUX",
          destination: "SHJ",
          departure_date: "2026-12-08",
          flight_number: "G9 559",
          available_seats: 4,
          adult_fare: 68000,
        },
        {
          id: "104",
          airline: "Qatar Airways",
          airline_code: "QR",
          origin: "LHE",
          destination: "DOH",
          departure_date: "2026-12-09",
          flight_number: "QR 629",
          available_seats: 3,
          adult_fare: 112000,
        },
        {
          id: "105",
          airline: "PIA",
          airline_code: "PK",
          origin: "ISB",
          destination: "LHR",
          departure_date: "2026-12-10",
          return_date: "2026-12-30",
          flight_number: "PK 785",
          return_flight_number: "PK 786",
          available_seats: 5,
          adult_fare: 240000,
        },
        {
          id: "106",
          airline: "Unpriced",
          origin: "KHI",
          destination: "JED",
          departure_date: "2026-12-11",
          available_seats: 2,
          adult_fare: 0,
        },
      ],
      { limit: 0 },
      4000,
    );

    const payload = buildAlRamlahVendorSyncV2({
      tickets: rankedTickets.matches,
      portalMarkupStrippedPkr: 4000,
      todayPkt: "2026-11-27",
    });

    expect(() => AlRamlahVendorSyncPayloadV2Schema.parse(payload)).not.toThrow();
    expect(payload.tickets).toHaveLength(5);

    const byRef = new Map(payload.tickets.map((t) => [t.vendorExternalRef, t]));
    expect(byRef.get("saer-tix:101")?.category).toBe("umrah");
    expect(byRef.get("saer-tix:101")?.isRoundTrip).toBe(true);
    expect(byRef.get("saer-tix:101")?.outboundTime).toBe("09:15");
    expect(byRef.get("saer-tix:101")?.returnTime).toBe("16:45");
    expect(byRef.get("saer-tix:101")?.mealIncluded).toBe(true);
    expect(byRef.get("saer-tix:101")?.trueNetPkr).toEqual({
      adult: 185000,
      child: 175000,
      infant: null,
    });

    expect(byRef.get("saer-tix:102")?.category).toBe("ksa_one_way");
    expect(byRef.get("saer-tix:102")?.outboundTime).toBe("04:30");
    expect(byRef.get("saer-tix:102")?.trueNetPkr.infant).toBe(25000);
    expect(byRef.get("saer-tix:103")?.category).toBe("uae_one_way");
    expect(byRef.get("saer-tix:104")?.category).toBe("gulf_other");
    expect(byRef.get("saer-tix:105")?.category).toBe("uk_other");
    expect(byRef.has("saer-tix:106")).toBe(false);
  });

  it("enforces URL allowlist and sends Bearer POST via pushAlRamlahVendorSync (covers: AC-4)", async () => {
    // Allowlisted URLs
    expect(() =>
      assertAllowedAlRamlahSyncUrl("http://localhost:3000/api/admin/vendor-sync"),
    ).not.toThrow();
    expect(() =>
      assertAllowedAlRamlahSyncUrl("http://127.0.0.1:3000/api/admin/vendor-sync"),
    ).not.toThrow();
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://alramlahtravels.com/api/admin/vendor-sync"),
    ).not.toThrow();
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://www.alramlahtravels.com/api/admin/vendor-sync"),
    ).not.toThrow();
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://staging-preview.vercel.app/api/admin/vendor-sync"),
    ).toThrow(/Disallowed vendor-sync URL/);

    // Hard CONST-SEC-01 & external origin rejections
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://agent.saer.pk/api/umrah-orders/book"),
    ).toThrow(/CONST-SEC-01/);
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://api.saer.pk/api/umrah-orders/book"),
    ).toThrow(/CONST-SEC-01/);
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://evil.example.com/api/admin/vendor-sync"),
    ).toThrow(/Disallowed vendor-sync URL/);
    expect(() =>
      assertAllowedAlRamlahSyncUrl("http://alramlahtravels.com/api/admin/vendor-sync"),
    ).toThrow(/Disallowed vendor-sync URL/);

    const payload = buildAlRamlahVendorSyncV2({
      packages: rankUmrahPackages(
        buildCandidatesFromBoard(BOARD_SAMPLE),
        { limit: 1 },
        { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
        { markupPkr: 0, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
        0,
      ).matches,
      todayPkt: "2026-11-27",
    });

    const mockFetch = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ imported: 1, updated: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const pushed = await pushAlRamlahVendorSync(payload, {
      syncUrl: "https://alramlahtravels.com/api/admin/vendor-sync",
      syncToken: "test-sync-bearer-token-99",
      fetchImpl: mockFetch,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = mockFetch.mock.calls[0]!;
    expect(calledUrl).toBe("https://alramlahtravels.com/api/admin/vendor-sync");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>)["authorization"]).toBe(
      "Bearer test-sync-bearer-token-99",
    );
    expect(pushed.ok).toBe(true);
    expect(pushed.status).toBe(200);
    expect(pushed.packageCount).toBe(1);
    expect(pushed.ticketCount).toBe(0);
    expect(pushed.response).toEqual({ imported: 1, updated: 0 });

    // Non-OK status returns structured result with ok: false
    const mockFailFetch = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    });
    const failed = await pushAlRamlahVendorSync(payload, {
      syncUrl: "http://localhost:3000/api/admin/vendor-sync",
      syncToken: "bad-token",
      fetchImpl: mockFailFetch,
    });
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe(401);
    expect(failed.response).toEqual({ error: "Unauthorized" });

    // Missing token fails loudly
    const prevEnvToken = process.env.ALRAMLAH_SYNC_TOKEN;
    delete process.env.ALRAMLAH_SYNC_TOKEN;
    try {
      await expect(
        pushAlRamlahVendorSync(payload, {
          syncUrl: "http://localhost:3000/api/admin/vendor-sync",
          credentialsFile: "Z:\\non-existent-saer-test-dir\\.env",
        }),
      ).rejects.toThrow(/ALRAMLAH_SYNC_TOKEN is not configured/);
    } finally {
      if (prevEnvToken !== undefined) {
        process.env.ALRAMLAH_SYNC_TOKEN = prevEnvToken;
      }
    }
  });

  it("collapses multi-row flight groups into 1 package with sorted hotelOptions[] when groupByFlightMatrix is true", () => {
    const quintCheapestBoard = FlightBoardResponseSchema.parse({
      flights: [
        {
          ...BOARD_SAMPLE.flights[0]!,
          rows: [
            BOARD_SAMPLE.flights[0]!.rows[0]!,
            BOARD_SAMPLE.flights[0]!.rows[1]!,
            {
              hotels: [
                { name: "HOTEL NUMBER ONE 3", city: "Makkah", nights: 10, distance_meters: 1500 },
                { name: "DAR AL TAQWA", city: "Madinah", nights: 10, distance_meters: 150 },
              ],
              num_days: 20,
              package_name: "21 Days Quint Saver",
              prices: { sharing: null, quint: 222000, quad: 235000, triple: null, double: null },
              from_price: 222000,
            },
          ],
        },
        BOARD_SAMPLE.flights[1]!,
      ],
      hotels: BOARD_SAMPLE.hotels,
    });

    const flightCandidates = buildCandidatesFromBoard(quintCheapestBoard);
    const rankedWithFlight = rankUmrahPackages(
      flightCandidates,
      { limit: 0 },
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 15000, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      5000,
    );
    const rankedLand = rankUmrahPackages(
      [LAND_CANDIDATE],
      { limit: 0 },
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 10000, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      5000,
    );

    const payload = buildAlRamlahVendorSyncV2({
      packages: [...rankedWithFlight.matches, ...rankedLand.matches],
      portalMarkupStrippedPkr: 5000,
      exportedAtIso: "2026-11-28T14:00:00.000Z",
      todayPkt: "2026-11-27",
      groupByFlightMatrix: true,
    });

    expect(() => AlRamlahVendorSyncPayloadV2Schema.parse(payload)).not.toThrow();
    // 5 total rows collapse into 3 flight groups: fl-sv-lhe-101 (3), fl-9p-isb-202 (1), land-701 (1)
    expect(payload.packages).toHaveLength(3);

    const svGroup = payload.packages.find(
      (p) => p.flightGroupKey === "saer:flight:fl-sv-lhe-101",
    );
    expect(svGroup).toBeDefined();
    expect(svGroup?.vendorExternalRef).toBe("saer:flight:fl-sv-lhe-101");
    // Cheapest lead option is #2 (quint: 222000 < sharing: 230000 < sharing: 245000)
    expect(svGroup?.title).toBe("21 Days Quint Saver");
    expect(svGroup?.makkahHotel.name).toBe("HOTEL NUMBER ONE 3");
    expect(svGroup?.trueNetPkr.quint).toBe(222000);
    expect(svGroup?.trueNetPkr.sharing).toBeNull();
    expect(svGroup?.hotelOptions).toHaveLength(3);
    expect(svGroup?.hotelOptions?.map((o) => o.title)).toEqual([
      "21 Days Quint Saver",
      "21 Days Umrah Standard",
      "21 Days Umrah Executive",
    ]);
    for (const opt of svGroup?.hotelOptions ?? []) {
      expect(opt.optionRef).toMatch(/^saer:fl-sv-lhe-101#[0-9a-f]{12}$/);
    }

    const totalHotelOptionsCount = payload.packages.reduce(
      (sum, pkg) => sum + (pkg.hotelOptions?.length ?? 1),
      0,
    );
    expect(totalHotelOptionsCount).toBe(5);
  });

  it("caps deep flight expansion at 10 uncached per RPC (15 queue cap, default 5), respects flightIds priority order, and defers overflow cleanly", async () => {
    const baseFlight = BOARD_SAMPLE.flights[0]!;
    const manyFlights = Array.from({ length: 75 }, (_, i) => ({
      ...baseFlight,
      flight_id: `fl-bulk-${String(i + 1).padStart(3, "0")}`,
      rows: [baseFlight.rows[0]!],
    }));

    mockSaerApiJson.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/agencies/me/markup")) {
        return { umrah: 0, group_tickets: 0, flights: 0 };
      }
      if (path.startsWith("/api/public-packages/flight-board")) {
        return { flights: manyFlights, hotels: BOARD_SAMPLE.hotels };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    mockSaerApiJsonBatchDetailed.mockImplementation(async (paths: string[]) =>
      paths.map((p) => {
        const fid = decodeURIComponent(p.split("flight=")[1] ?? "");
        const matched = manyFlights.find((f) => f.flight_id === fid);
        return matched
          ? {
              apiPath: p,
              ok: true,
              status: 200,
              notFound: false,
              data: { flight: matched, hotels: BOARD_SAMPLE.hotels },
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

    const capped = await fetchDeepExpandedCandidates(
      {},
      { maxFlightsToExpand: 99, refresh: true },
    );
    expect(capped.flightsEligible).toBe(75);
    expect(capped.flightsExpanded).toBe(10);
    expect(capped.deferredFlightIds).toHaveLength(5);
    expect(capped.failedFlightIds).toHaveLength(0);
    expect(capped.candidates).toHaveLength(10);
    expect(mockSaerApiJsonBatchDetailed).toHaveBeenCalledTimes(1);
    expect(mockSaerApiJsonBatchDetailed.mock.calls[0]?.[0]).toHaveLength(10);

    mockSaerApiJsonBatchDetailed.mockClear();
    const zeroClamped = await fetchDeepExpandedCandidates(
      {},
      { maxFlightsToExpand: 0, refresh: true },
    );
    expect(zeroClamped.flightsExpanded).toBe(1);
    expect(mockSaerApiJsonBatchDetailed.mock.calls[0]?.[0]).toHaveLength(1);

    mockSaerApiJsonBatchDetailed.mockClear();
    const defaultCapped = await fetchDeepExpandedCandidates({}, { refresh: true });
    expect(defaultCapped.flightsEligible).toBe(75);
    expect(defaultCapped.flightsExpanded).toBe(5);
    expect(mockSaerApiJsonBatchDetailed.mock.calls[0]?.[0]).toHaveLength(5);

    mockSaerApiJsonBatchDetailed.mockClear();
    const prioritized = await fetchDeepExpandedCandidates(
      { flightIds: ["fl-bulk-042", "fl-bulk-007", "fl-bulk-019"] },
      { refresh: true },
    );
    expect(prioritized.flightsEligible).toBe(3);
    expect(prioritized.flightsExpanded).toBe(3);
    expect(mockSaerApiJsonBatchDetailed.mock.calls[0]?.[0]).toEqual([
      "/api/public-packages/flight-board?flight=fl-bulk-042",
      "/api/public-packages/flight-board?flight=fl-bulk-007",
      "/api/public-packages/flight-board?flight=fl-bulk-019",
    ]);
  });

  it("maps Haramain hotels from SAER flight-board into calculatorCatalog.hotels excluding generic placeholders while flagging slash/OR SIMILAR contracts", () => {
    const rawFixture = JSON.parse(
      readFileSync(
        join(process.cwd(), "tests", "fixtures", "saer", "raw", "xhr-006-umrah-all-flights.json"),
        "utf8",
      ),
    ) as unknown;
    const parsedBoard = FlightBoardResponseSchema.parse(rawFixture);
    const hotelsCatalog = mapBoardHotelsToCalculatorCatalog(parsedBoard.hotels);

    // Excludes true generic placeholders (ANY HOTEL IN MARKAZIA, —) while retaining contracted slash-compound hotels with orSimilar: true (SG-13)
    expect(hotelsCatalog.length).toBeGreaterThanOrEqual(63);
    expect(hotelsCatalog.some((h) => /^ANY HOTEL|^[—-]+$/i.test(h.name))).toBe(false);
    expect(hotelsCatalog.every((h) => h.city === "makkah" || h.city === "madinah")).toBe(true);
    expect(new Set(hotelsCatalog.map((h) => h.vendorHotelRef)).size).toBe(hotelsCatalog.length);
    for (const h of hotelsCatalog) {
      if (h.name.includes("/")) {
        expect(h.orSimilar).toBe(true);
      }
      if (h.distanceMeters !== null) {
        expect(h.distanceMeters).toBeGreaterThanOrEqual(50);
      }
    }

    const arafat = hotelsCatalog.find((h) => h.name === "ARAFAT ZAHBI");
    expect(arafat).toMatchObject({
      vendorHotelRef: "saer-hotel:MAK-0040",
      name: "ARAFAT ZAHBI",
      city: "makkah",
      stars: 0,
      distanceMeters: 1100,
      isShuttle: false,
      road: "Ibrahim Khalil Road",
      orSimilar: false,
      mealPlan: "room_only",
    });

    const payload = buildAlRamlahVendorSyncV2({
      packages: [],
      tickets: [],
      calculatorCatalog: { hotels: hotelsCatalog },
    });
    expect(() => AlRamlahVendorSyncPayloadV2Schema.parse(payload)).not.toThrow();
    expect(payload.calculatorCatalog?.hotels).toHaveLength(hotelsCatalog.length);
  });
});
