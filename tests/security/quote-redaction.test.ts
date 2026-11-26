import { describe, expect, it } from "vitest";
import { normalizeSaerTierPrice } from "../../src/domain/pricing.js";
import type { NormalizedUmrahOption } from "../../src/domain/ranking.js";
import { exportAlRamlahStudioJson } from "../../src/formatters/alramlah-studio.js";
import { formatUmrahWhatsAppQuote } from "../../src/formatters/whatsapp-quote.js";
import { assertReadOnlyApiPath } from "../../src/site/api.js";

function makeSampleOption(): NormalizedUmrahOption {
  const sharing = normalizeSaerTierPrice("sharing", 240000, 5000, { markupPkr: 15000, markupPercent: 0 }, true);
  const quad = normalizeSaerTierPrice("quad", 250000, 5000, { markupPkr: 15000, markupPercent: 0 }, true);
  const triple = normalizeSaerTierPrice("triple", 265000, 5000, { markupPkr: 15000, markupPercent: 0 }, true);
  const double = normalizeSaerTierPrice("double", 0, 5000, { markupPkr: 15000, markupPercent: 0 }, true);

  return {
    packageId: "fl-1#0",
    flightId: "fl-1",
    packageName: "21 Days Economy",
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
    departureDate: "2026-12-01",
    departureDatetime: "2026-12-01T11:25:00",
    returnDate: "2026-12-21",
    returnDatetime: "2026-12-21T17:15:00",
    baggageOutbound: "23+7 KG",
    baggageReturn: "23+23+7 KG",
    seatsAvailable: 12,
    lowSeatWarning: false,
    packageDays: 21,
    numNights: 20,
    makkahNights: 10,
    madinahNights: 10,
    infantFarePending: true,
    hotels: [
      {
        name: "Anjum Hotel",
        city: "Makkah",
        nights: 10,
        distanceMeters: 400,
        walkingTimeMinutes: 5,
        road: "Ibrahim Khalil Road",
        address: "Ibrahim Al Khalil St",
        hotelType: "5 STAR",
        shuttle: false,
        code: "MAK-0001",
        googleMapsUrl: null,
        contactNumber: null,
      },
      {
        name: "Dar Al Taqwa",
        city: "Madinah",
        nights: 10,
        distanceMeters: 120,
        walkingTimeMinutes: 2,
        road: "King Fahd Road",
        address: null,
        hotelType: "5 STAR",
        shuttle: false,
        code: "MED-0001",
        googleMapsUrl: null,
        contactNumber: null,
      },
    ],
    makkahHotelName: "Anjum Hotel",
    makkahDistanceMeters: 400,
    makkahShuttle: false,
    makkahRoad: "Ibrahim Khalil Road",
    madinahHotelName: "Dar Al Taqwa",
    madinahDistanceMeters: 120,
    madinahShuttle: false,
    madinahRoad: "King Fahd Road",
    tiers: { sharing, quad, triple, double },
    matchedRoomType: "sharing",
    matchedRoomTypes: ["sharing"],
    distanceBandLabel: "<=500m",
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
      totalSaerNetPkr: 480000,
      totalRetailPkr: 510000,
      totalMarginPkr: 30000,
      meetsMinMargin: true,
    },
  };
}

describe("Spec 0005 & CONST-SEC-01/03: Quote Redaction, Studio Export & API Allowlist", () => {
  it("strips 100% of wholesale net rates, portal markup, and SAER.PK supplier branding from WhatsApp quotes (covers: AC-1)", () => {
    const msg = formatUmrahWhatsAppQuote(makeSampleOption());
    expect(msg).toContain("Al Ramlah Travels");
    expect(msg).toContain("+92 327 4029701");
    expect(msg).toContain("PKR 255,000"); // retail sharing
    expect(msg).toContain("Double: On Request");

    // Zero wholesale net or supplier leakage (CONST-SEC-03)
    expect(msg).not.toContain("240,000");
    expect(msg).not.toContain("480,000");
    expect(msg).not.toMatch(/saer\.pk|saer karo|saerNetPkr|portalMarkup/i);
  });

  it("emits al-ramlah-studio/v1 JSON with retail rates only (covers: AC-2)", () => {
    const studio = exportAlRamlahStudioJson(makeSampleOption());
    expect(studio.schemaVersion).toBe("al-ramlah-studio/v1");
    expect(studio.retailRatesPkr.sharing).toBe(255000);
    expect(studio.retailRatesPkr.double).toBeNull();
    expect(studio.hotels).toHaveLength(2);
  });

  it("rejects all mutating/booking/deposit API paths via CONST-SEC-01 allowlist", () => {
    expect(() => assertReadOnlyApiPath("/api/public-packages/flight-board")).not.toThrow();
    expect(() => assertReadOnlyApiPath("/api/flights/agency?limit=1000&landing=0")).not.toThrow();
    expect(() => assertReadOnlyApiPath("/api/umrah-orders/book")).toThrow(/CONST-SEC-01/);
    expect(() => assertReadOnlyApiPath("/api/umrah-orders/123/send-to-desk")).toThrow(/CONST-SEC-01/);
    expect(() => assertReadOnlyApiPath("/api/umrah-bookings/123/pay-ledger")).toThrow(/CONST-SEC-01/);
    expect(() => assertReadOnlyApiPath("/api/deposits")).toThrow(/CONST-SEC-01/);
  });
});
