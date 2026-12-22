import { describe, expect, it } from "vitest";
import {
  matchesAirlineQuery,
  matchesCityQuery,
  normalizeAirlineCode,
  normalizeCityCode,
} from "../../src/domain/aliases.js";
import {
  computeFamilyTotals,
  normalizeSaerTierPrice,
} from "../../src/domain/pricing.js";
import { rankUmrahPackages } from "../../src/domain/ranking.js";
import {
  buildCandidatesFromBoard,
  FlightBoardResponseSchema,
} from "../../src/site/packages.js";

const SAMPLE_BOARD = FlightBoardResponseSchema.parse({
  flights: [
    {
      flight_id: "fl-sv-lhe-01",
      airline: "Saudi Arabian Airlines",
      airline_code: "SV",
      seats: 12,
      flight_details: {
        flight_number: "SV 735",
        flight_type: "Non-Stop",
        departure_city: "LAHORE",
        departure_city_name: "Lahore",
        arrival_city: "JEDDAH",
        arrival_city_name: "Jeddah",
        departure_datetime: "2026-12-01T11:25:00",
        baggage_weight: "23+7",
        return_trip: {
          flight_number: "SV 738",
          departure_datetime: "2026-12-21T17:15:00",
          baggage_weight: "23+23+7",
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
          package_name: "20 Days Umrah Economy",
          prices: { sharing: 245000, quad: 255000, triple: 268000, double: 0 },
          from_price: 245000,
        },
        {
          hotels: [
            { name: "FAR AZIZIA HOTEL", city: "Makkah", nights: 10, distance_meters: 2500 },
            { name: "DAR AL TAQWA", city: "Madinah", nights: 10, distance_meters: 150 },
          ],
          num_days: 20,
          package_name: "20 Days Umrah Budget",
          prices: { sharing: 220000, quad: 230000, triple: 240000, double: 260000 },
          from_price: 220000,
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
      address: "Ibrahim Al Khalil St",
      hotel_type: "5 STAR",
      shuttle: false,
      code: "MAK-0001",
    },
    "far azizia hotel|makkah": {
      name: "FAR AZIZIA HOTEL",
      city: "Makkah",
      distance_meters: 2500,
      walking_time_minutes: 35,
      road: "Aziziyah",
      shuttle: true,
    },
  },
});

describe("Spec 0003: Aliases, Portal Markup Stripping, Family Math & Ranking", () => {
  it("normalizes Pakistani travel-trade airline & city aliases (covers: AC-2)", () => {
    expect(normalizeCityCode("Pindi")).toBe("ISB");
    expect(normalizeCityCode("Lahore")).toBe("LHE");
    expect(normalizeAirlineCode("Saudia")).toBe("SV");
    expect(normalizeAirlineCode("Fly Jinnah")).toBe("9P");
    expect(matchesCityQuery("ISLAMABAD", "pindi")).toBe(true);
    expect(matchesAirlineQuery("SV", "Saudi Arabian Airlines", "saudia")).toBe(true);
  });

  it("strips active portal markup cleanly and preserves 0/null tiers as On Request (covers: AC-1, AC-3)", () => {
    // UI display price 255,000 with active 5,000 portal markup => true net 250,000 + 10,000 Al Ramlah margin = 260,000
    const stripped = normalizeSaerTierPrice(
      "quad",
      255000,
      5000,
      { markupPkr: 10000, markupPercent: 0 },
      false,
    );
    expect(stripped.saerNetPkr).toBe(250000);
    expect(stripped.retailPerAdultPkr).toBe(260000);
    expect(stripped.portalMarkupStrippedPkr).toBe(5000);

    // 0-priced Double tier MUST stay null ("on_request"), never 0 + markupPkr
    const zeroTier = normalizeSaerTierPrice(
      "double",
      0,
      5000,
      { markupPkr: 10000, markupPercent: 0 },
      true,
    );
    expect(zeroTier.status).toBe("on_request");
    expect(zeroTier.retailPerAdultPkr).toBeNull();
  });

  it("computes Haramain family seats, infant TBC note, and Ziyarat add-ons (covers: AC-3)", () => {
    const tier = normalizeSaerTierPrice(
      "quad",
      250000,
      0,
      { markupPkr: 10000, markupPercent: 0 },
      true,
    );
    const familyMissingCwb = computeFamilyTotals(
      tier,
      { adults: 2, childrenWithBed: 1, childrenWithoutBed: 1, infants: 1 },
      { makkahZiyaratPkr: 3500, madinahZiyaratPkr: 3500, minMarginPkr: 8000 },
    );
    expect(familyMissingCwb.billableSeats).toBe(4);
    expect(familyMissingCwb.bedOccupants).toBe(3);
    expect(familyMissingCwb.ziyaratPerTravellerPkr).toBe(7000);
    // Missing CWB must never be billed at 100% full adult rate (MCP-14)
    expect(familyMissingCwb.childWithoutBedFareStatus).toBe("tbc");
    expect(familyMissingCwb.totalSaerNetPkr).toBeNull();
    expect(familyMissingCwb.totalRetailPkr).toBeNull();
    expect(familyMissingCwb.infantNote).toContain("0 seats/0 beds");
    expect(familyMissingCwb.meetsMinMargin).toBe(true);

    const family = computeFamilyTotals(
      tier,
      { adults: 2, childrenWithBed: 1, childrenWithoutBed: 1, infants: 1 },
      {
        childWithoutBedNetPkr: 150000,
        makkahZiyaratPkr: 3500,
        madinahZiyaratPkr: 3500,
        minMarginPkr: 8000,
      },
    );
    expect(family.childWithoutBedFareStatus).toBe("priced");
    expect(family.totalSaerNetPkr).toBe(3 * 250000 + 150000 + 4 * 7000);
    expect(family.totalRetailPkr).toBe(3 * 250000 + 150000 + 4 * 7000 + 4 * 10000);
    expect(family.infantNote).toContain("0 seats/0 beds");
    expect(family.meetsMinMargin).toBe(true);
  });

  it("enriches flight-board hotels, filters by road & Haram distance, and reports near-misses (covers: AC-1, AC-2)", () => {
    const candidates = buildCandidatesFromBoard(SAMPLE_BOARD);
    expect(candidates).toHaveLength(2);
    expect(candidates[0]?.hotels[0]?.road).toBe("Ibrahim Khalil Road");

    const ranked = rankUmrahPackages(
      candidates,
      {
        origin: "LHE",
        airline: "Saudia",
        maxMakkahDistanceMeters: 800,
        roomTypes: ["sharing", "quad"],
      },
      { adults: 2, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 10000, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      5000,
    );

    expect(ranked.matchedCount).toBe(1);
    expect(ranked.matches[0]?.makkahHotelName).toBe("ANJUM HOTEL");
    expect(ranked.matches[0]?.selectedTier.saerNetPkr).toBe(245000);
    expect(ranked.matches[0]?.selectedTier.retailPerAdultPkr).toBe(255000);
    expect(ranked.nearMisses).toHaveLength(1);
    expect(ranked.nearMisses[0]?.reasons[0]).toContain("2500m > 800m");
  });
});
