import { describe, expect, it } from "vitest";
import {
  getIsoWeekday,
  matchesAirlineQuery,
  matchesRoadQuery,
  parseDirectionalBaggage,
  parseHotelStars,
} from "../../src/domain/aliases.js";
import { normalizeSaerTierPrice } from "../../src/domain/pricing.js";
import {
  rankUmrahPackages,
  type RawPackageCandidate,
} from "../../src/domain/ranking.js";

function makeCand(overrides: Partial<RawPackageCandidate>): RawPackageCandidate {
  return {
    packageId: "fl-1#187",
    flightId: "fl-1",
    packageName: "20 Days Umrah",
    mode: "all_flights",
    airline: "SAUDI AIRLINE",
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
    departureDate: "2026-12-04", // Friday
    departureDatetime: "2026-12-04T11:25:00",
    returnDate: "2026-12-24",
    returnDatetime: "2026-12-24T17:15:00",
    baggageOutbound: "OB 20/IB 30 KG IN 02 PCS+10 KG HAND CARRY",
    baggageReturn: "OB 20/IB 30 KG IN 02 PCS+10 KG HAND CARRY",
    seatsAvailable: 12,
    packageDays: 21,
    numNights: 20,
    infantFarePending: false,
    hotels: [
      {
        name: "ANJUM HOTEL",
        city: "Makkah",
        nights: 12,
        distanceMeters: 400,
        walkingTimeMinutes: 5,
        road: "Ibrahim Khalil Road",
        address: "Ibrahim Khalil",
        hotelType: "4 STAR",
        shuttle: false,
        code: "MAK-01",
        googleMapsUrl: null,
        contactNumber: null,
      },
      {
        name: "DAR AL TAQWA",
        city: "Madinah",
        nights: 8,
        distanceMeters: 150,
        walkingTimeMinutes: 2,
        road: "King Fahad Road",
        address: "Markazia (Central)",
        hotelType: "4 STAR",
        shuttle: false,
        code: "MED-01",
        googleMapsUrl: null,
        contactNumber: null,
      },
    ],
    rawPrices: { sharing: 223750.5, quad: 235000, triple: 248000, double: 270000 },
    rawAlreadyNet: true,
    ...overrides,
  };
}

describe("Spec 0008: Production Hardening, Directional Baggage, Road/Airline Aliases & Star Filters", () => {
  it("parses directional OB/IB checked baggage and 2-piece allowances accurately (covers: AC-3)", () => {
    expect(parseDirectionalBaggage("OB 20/IB 30 KG IN 02 PCS+10 KG HAND CARRY")).toEqual({
      outboundKg: 20,
      returnKg: 30,
      isTwoPiece: true,
    });
    expect(parseDirectionalBaggage("OB 23/IB 46+7KG HANDCARRY")).toEqual({
      outboundKg: 23,
      returnKg: 46,
      isTwoPiece: false,
    });
    expect(parseDirectionalBaggage("23KG/46KG + 07KG HANDCARRY")).toEqual({
      outboundKg: 23,
      returnKg: 46,
      isTwoPiece: true,
    });
    expect(parseDirectionalBaggage("23+23+7")).toEqual({
      outboundKg: 46,
      returnKg: 46,
      isTwoPiece: true,
    });
    expect(parseDirectionalBaggage("30+07 KG")).toEqual({
      outboundKg: 30,
      returnKg: 30,
      isTwoPiece: false,
    });
  });

  it("matches live road spelling variants and singular SAUDI AIRLINE (covers: AC-4)", () => {
    expect(matchesRoadQuery("Ibrahim Khalil Road", null, "Ibrahim Al Khalil")).toBe(true);
    expect(matchesRoadQuery("King Fahad Road", null, "King Fahd")).toBe(true);
    expect(matchesRoadQuery("Aziziyah", null, "Azizia")).toBe(true);
    expect(matchesRoadQuery("Markazia (Central)", null, "Markaziah")).toBe(true);
    expect(matchesAirlineQuery("SV", "SAUDI AIRLINE", "Saudia")).toBe(true);
    expect(parseHotelStars("4 STAR")).toBe(4);
    expect(parseHotelStars("ECONOMY PLUS")).toBe(0.5);
    expect(getIsoWeekday("2026-12-04")).toBe("Fri");
  });

  it("filters by directional OB/IB baggage, stars, 40-Salah nights, weekday, firstCity, infantPricedOnly & decimal rounding (covers: AC-3, AC-5)", () => {
    const c1 = makeCand({});
    const c2 = makeCand({
      packageId: "fl-2#44",
      infantFarePending: true,
      departureDate: "2026-12-07", // Monday
      hotels: [
        {
          name: "ECONOMY INN",
          city: "Makkah",
          nights: 12,
          distanceMeters: 400,
          walkingTimeMinutes: 5,
          road: "Ibrahim Khalil Road",
          address: null,
          hotelType: "ECONOMY",
          shuttle: false,
          code: null,
          googleMapsUrl: null,
          contactNumber: null,
        },
      ],
    });

    // Decimal rounding parity: 223750.5 -> 223751 (matching SAER.PK UI display)
    const rounded = normalizeSaerTierPrice("sharing", 223750.5, 0, { markupPkr: 0, markupPercent: 0 }, true);
    expect(rounded.saerNetPkr).toBe(223751);

    // Outbound 30KG must reject OB 20/IB 30 KG!
    const rejectOb30 = rankUmrahPackages(
      [c1],
      { minOutboundBaggageKg: 30 },
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 0, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      0,
    );
    expect(rejectOb30.matchedCount).toBe(0);

    // Outbound 20KG + Return 30KG + 2PC + 3+ stars + Ibrahim Al Khalil + Friday + 8+ Madinah nights + infant priced
    const passAll = rankUmrahPackages(
      [c1, c2],
      {
        airline: "Saudia",
        makkahRoadQuery: "Ibrahim Al Khalil",
        madinahRoadQuery: "King Fahd",
        minOutboundBaggageKg: 20,
        minReturnBaggageKg: 30,
        twoPieceBaggageOnly: true,
        minMakkahStars: 3,
        minNights: 20,
        maxNights: 20,
        minMadinahNights: 8,
        firstCity: "Makkah",
        departureWeekdays: ["Fri"],
        infantPricedOnly: true,
        madinahWalkingOnly: true,
      },
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 0 },
      { markupPkr: 0, markupPercent: 0, makkahZiyaratPkr: 0, madinahZiyaratPkr: 0 },
      0,
    );

    expect(passAll.matchedCount).toBe(1);
    expect(passAll.matches[0]?.packageId).toBe("fl-1#187");
    expect(passAll.matches[0]?.outboundBaggageKg).toBe(20);
    expect(passAll.matches[0]?.returnBaggageKg).toBe(30);
    expect(passAll.matches[0]?.isTwoPieceBaggage).toBe(true);
    expect(passAll.matches[0]?.makkahStars).toBe(4);
  });
});
