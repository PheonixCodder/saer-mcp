import { describe, expect, it } from "vitest";
import {
  classifyTimeWindow,
  matchesRoutePattern,
  parseCheckedBaggageKg,
} from "../../src/domain/aliases.js";
import {
  computeMixedRoomTotals,
  normalizeSaerTierPrice,
} from "../../src/domain/pricing.js";
import {
  rankUmrahPackages,
  type RawPackageCandidate,
} from "../../src/domain/ranking.js";

function makeCandidate(overrides: Partial<RawPackageCandidate>): RawPackageCandidate {
  return {
    packageId: "fl-1#0",
    flightId: "fl-1",
    packageName: "20 Days Umrah Package",
    mode: "all_flights",
    airline: "Saudia",
    airlineCode: "SV",
    flightNumberOut: "SV 735",
    flightNumberReturn: "SV 738",
    flightType: "Non-Stop",
    departureCity: "Lahore",
    departureAirportCode: "LHE",
    arrivalCity: "Jeddah",
    arrivalAirportCode: "JED",
    returnAirportOriginCode: "JED",
    returnAirportDestCode: "LHE",
    departureDate: "2026-12-05",
    departureDatetime: "2026-12-05T10:30:00",
    returnDate: "2026-12-25",
    returnDatetime: "2026-12-25T16:15:00",
    baggageOutbound: "30+07 KG",
    baggageReturn: "30+07 KG",
    seatsAvailable: 14,
    packageDays: 21,
    numNights: 20,
    infantFarePending: true,
    hotels: [
      {
        name: "ANJUM HOTEL",
        city: "Makkah",
        nights: 10,
        distanceMeters: 420,
        walkingTimeMinutes: 5,
        road: "Ibrahim Khalil Road",
        address: null,
        hotelType: "5 STAR",
        shuttle: false,
        code: "MAK-01",
        googleMapsUrl: null,
        contactNumber: null,
      },
      {
        name: "DAR AL TAQWA",
        city: "Madinah",
        nights: 10,
        distanceMeters: 150,
        walkingTimeMinutes: 2,
        road: "King Fahd Road",
        address: null,
        hotelType: "5 STAR",
        shuttle: false,
        code: "MED-01",
        googleMapsUrl: null,
        contactNumber: null,
      },
    ],
    rawPrices: { sharing: 260000, quad: 270000, triple: 285000, double: 295000 },
    rawAlreadyNet: true,
    ...overrides,
  };
}

describe("Spec 0007: Deep Expansion, Progressive Bands, Multi-Room Budget, Route Patterns & Grouping", () => {
  it("matches exact 3-leg LHE-JED-LHE and rejects open-jaw LHE-JED/MED-LHE (covers: AC-4)", () => {
    expect(matchesRoutePattern("LHE", "JED", "JED", "LHE", "LHE-JED-LHE")).toBe(true);
    expect(matchesRoutePattern("LHE", "JED", "MED", "LHE", "LHE-JED-LHE")).toBe(false);
    expect(matchesRoutePattern("LHE", "JED", "MED", "LHE", "LHE-JED-MED-LHE")).toBe(true);
    expect(parseCheckedBaggageKg("23+23+7")).toBe(46);
    expect(parseCheckedBaggageKg("30+07 KG")).toBe(30);
    expect(classifyTimeWindow("2026-12-05T10:30:00")).toBe("morning");
    expect(classifyTimeWindow("2026-12-25T23:30:00")).toBe("night");
  });

  it("buckets progressive Haram distance bands (<=500m, 501-600m, 601-800m), tracks per-room budget parity, and groups by flight (covers: AC-2, AC-3, AC-5)", () => {
    const candidates: RawPackageCandidate[] = [
      // Band <=500m: both sharing (260k) and double (295k) pass <= 300k
      makeCandidate({ packageId: "fl-1#0", rawPrices: { sharing: 260000, double: 295000 } }),
      // Band 501-600m: sharing (275k) passes <= 300k, double (315k) exceeds 300k
      makeCandidate({
        packageId: "fl-1#1",
        hotels: [
          {
            name: "ELAF KINDA",
            city: "Makkah",
            nights: 10,
            distanceMeters: 560,
            walkingTimeMinutes: 7,
            road: "Ajyad",
            address: null,
            hotelType: "4 STAR",
            shuttle: false,
            code: "MAK-02",
            googleMapsUrl: null,
            contactNumber: null,
          },
        ],
        rawPrices: { sharing: 275000, double: 315000 },
      }),
      // Band 601-800m: walking 750m
      makeCandidate({
        packageId: "fl-2#0",
        flightId: "fl-2",
        airline: "PIA",
        airlineCode: "PK",
        hotels: [
          {
            name: "SHAZA AMAN",
            city: "Makkah",
            nights: 10,
            distanceMeters: 750,
            walkingTimeMinutes: 10,
            road: "Ibrahim Khalil Road",
            address: null,
            hotelType: "3 STAR",
            shuttle: false,
            code: "MAK-03",
            googleMapsUrl: null,
            contactNumber: null,
          },
        ],
        rawPrices: { sharing: 255000, double: 290000 },
      }),
      // Open-jaw LHE-JED / MED-LHE -> MUST be rejected by routePattern "LHE-JED-LHE"
      makeCandidate({
        packageId: "fl-openjaw#0",
        flightId: "fl-openjaw",
        returnAirportOriginCode: "MED",
        returnAirportDestCode: "LHE",
      }),
      // Shuttle hotel at 780m -> rejected when walkingOnly: true
      makeCandidate({
        packageId: "fl-shuttle#0",
        flightId: "fl-shuttle",
        hotels: [
          {
            name: "SHUTTLE INN",
            city: "Makkah",
            nights: 10,
            distanceMeters: 780,
            walkingTimeMinutes: 12,
            road: "Aziziyah",
            address: null,
            hotelType: "ECONOMY",
            shuttle: true,
            code: "MAK-04",
            googleMapsUrl: null,
            contactNumber: null,
          },
        ],
      }),
    ];

    const out = rankUmrahPackages(
      candidates,
      {
        routePattern: "LHE-JED-LHE",
        minDays: 21,
        maxDays: 21,
        roomTypes: ["double", "sharing"],
        maxRetailPerAdultPkr: 300000,
        distanceBandsMeters: [500, 600, 800],
        walkingOnly: true,
        groupByFlight: true,
        limit: 0,
      },
      { adults: 2, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 0, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      0,
    );

    expect(out.matchedCount).toBe(3);
    expect(out.distanceBands?.map((b) => [b.label, b.count])).toEqual([
      ["<=500m", 1],
      ["501-600m", 1],
      ["601-800m", 1],
    ]);

    const fl1Row0 = out.matches.find((m) => m.packageId === "fl-1#0");
    const fl1Row1 = out.matches.find((m) => m.packageId === "fl-1#1");
    expect(fl1Row0?.matchedRoomTypes).toEqual(["sharing", "double"]);
    expect(fl1Row1?.matchedRoomTypes).toEqual(["sharing"]);

    expect(out.groupedByFlight).toHaveLength(2);
    expect(out.nearMisses.some((n) => n.packageId === "fl-shuttle#0")).toBe(true);
  });

  it("computes mixed-room family totals (1 Triple + 1 Double = 5 guests) accurately (covers: AC-3)", () => {
    const tiers = {
      sharing: normalizeSaerTierPrice("sharing", 240000, 0, { markupPkr: 10000, markupPercent: 0 }, true),
      quad: normalizeSaerTierPrice("quad", 250000, 0, { markupPkr: 10000, markupPercent: 0 }, true),
      triple: normalizeSaerTierPrice("triple", 260000, 0, { markupPkr: 10000, markupPercent: 0 }, true),
      double: normalizeSaerTierPrice("double", 280000, 0, { markupPkr: 10000, markupPercent: 0 }, true),
    };
    const mixed = computeMixedRoomTotals(tiers, { triple: 1, double: 1 }, 0);
    expect(mixed.totalGuests).toBe(5);
    expect(mixed.totalSaerNetPkr).toBe(3 * 260000 + 2 * 280000);
    expect(mixed.totalRetailPkr).toBe(3 * 270000 + 2 * 290000);
    expect(mixed.totalMarginPkr).toBe(50000);
  });
});
