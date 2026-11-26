import { describe, expect, it } from "vitest";
import { normalizeSaerTierPrice } from "../../src/domain/pricing.js";
import type { NormalizedUmrahOption } from "../../src/domain/ranking.js";
import { formatMultiUmrahWhatsAppQuote } from "../../src/formatters/whatsapp-quote.js";

function makeOpt(id: string, hotel: string, dist: number, net: number): NormalizedUmrahOption {
  const sharing = normalizeSaerTierPrice("sharing", net, 0, { markupPkr: 15000, markupPercent: 0 }, true);
  const quad = normalizeSaerTierPrice("quad", net + 10000, 0, { markupPkr: 15000, markupPercent: 0 }, true);
  const triple = normalizeSaerTierPrice("triple", net + 20000, 0, { markupPkr: 15000, markupPercent: 0 }, true);
  const double = normalizeSaerTierPrice("double", net + 35000, 0, { markupPkr: 15000, markupPercent: 0 }, true);
  return {
    packageId: id,
    flightId: "fl-1",
    packageName: "21 Days Umrah",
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
    routeSummary: "LHE-JED-LHE",
    departureDate: "2026-12-05",
    departureDatetime: "2026-12-05T10:30:00",
    returnDate: "2026-12-25",
    returnDatetime: "2026-12-25T16:15:00",
    baggageOutbound: "30+07 KG",
    baggageReturn: "30+07 KG",
    seatsAvailable: 12,
    lowSeatWarning: false,
    packageDays: 21,
    numNights: 20,
    makkahNights: 12,
    madinahNights: 8,
    infantFarePending: true,
    hotels: [],
    makkahHotelName: hotel,
    makkahDistanceMeters: dist,
    makkahShuttle: false,
    makkahRoad: "Ibrahim Khalil Road",
    madinahHotelName: "Dar Al Taqwa",
    madinahDistanceMeters: 150,
    madinahShuttle: false,
    madinahRoad: "King Fahad Road",
    tiers: { sharing, quad, triple, double },
    matchedRoomType: "sharing",
    matchedRoomTypes: ["sharing", "double"],
    distanceBandLabel: dist <= 500 ? "<=500m" : "501-800m",
    selectedTier: sharing,
    family: {
      billableSeats: 2,
      bedOccupants: 2,
      adults: 2,
      childrenWithBed: 0,
      childrenWithoutBed: 0,
      infants: 0,
      infantNote: null,
      ziyaratPerTravellerPkr: 0,
      totalSaerNetPkr: net * 2,
      totalRetailPkr: (net + 15000) * 2,
      totalMarginPkr: 30000,
      meetsMinMargin: true,
    },
  };
}

describe("Spec 0009: Multi-Option WhatsApp Quote Redaction", () => {
  it("formats 2 tiered options cleanly with 0% wholesale or SAER.PK leakage (covers: AC-3)", () => {
    const msg = formatMultiUmrahWhatsAppQuote([
      makeOpt("fl-1#10", "SHAZA AMAN", 750, 240000),
      makeOpt("fl-1#20", "ANJUM HOTEL", 400, 270000),
    ]);
    expect(msg).toContain("2 curated Umrah Package options");
    expect(msg).toContain("Option 1");
    expect(msg).toContain("Option 2");
    expect(msg).toContain("PKR 255,000"); // 240k + 15k retail
    expect(msg).toContain("PKR 285,000"); // 270k + 15k retail
    expect(msg).toContain("Al Ramlah Travels");

    // Zero wholesale net or supplier leaks (CONST-SEC-03)
    expect(msg).not.toContain("240,000");
    expect(msg).not.toContain("270,000");
    expect(msg).not.toMatch(/saer\.pk|saer karo|saerNetPkr/i);
  });
});
