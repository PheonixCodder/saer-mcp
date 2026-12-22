import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeFamilyTotals,
  computeInfantRetailPricePkr,
  normalizeSaerTierPrice,
} from "../src/domain/pricing.js";
import type { NormalizedUmrahOption } from "../src/domain/ranking.js";
import {
  AlRamlahVendorSyncCalculatorCatalogV2Schema,
  AlRamlahVendorSyncHotelOptionV2Schema,
  AlRamlahVendorSyncHotelV2Schema,
  AlRamlahVendorSyncPackageV2Schema,
  AlRamlahVendorSyncPayloadV2Schema,
  AlRamlahVendorSyncTicketV2Schema,
  assertAllowedAlRamlahSyncUrl,
  buildAlRamlahVendorSyncV2,
  mapBoardHotelsToCalculatorCatalog,
  truncateHotelName,
} from "../src/formatters/alramlah-studio.js";
import {
  formatTicketWhatsAppQuote,
  formatUmrahWhatsAppQuote,
} from "../src/formatters/whatsapp-quote.js";
import { filterAndRankGroupTickets, type NormalizedGroupTicket } from "../src/site/tickets.js";

function makePackageOption(
  overrides: Partial<NormalizedUmrahOption> = {},
): NormalizedUmrahOption {
  const sharing = normalizeSaerTierPrice(
    "sharing",
    200_000,
    0,
    { markupPkr: 0, markupPercent: 0 },
    true,
  );
  const quad = normalizeSaerTierPrice(
    "quad",
    210_000,
    0,
    { markupPkr: 0, markupPercent: 0 },
    true,
  );
  const triple = normalizeSaerTierPrice(
    "triple",
    230_000,
    0,
    { markupPkr: 0, markupPercent: 0 },
    true,
  );
  const double = normalizeSaerTierPrice(
    "double",
    260_000,
    0,
    { markupPkr: 0, markupPercent: 0 },
    true,
  );
  const quint = normalizeSaerTierPrice(
    "quint",
    205_000,
    0,
    { markupPkr: 0, markupPercent: 0 },
    true,
  );

  return {
    packageId: "fl-101#0123456789ab",
    flightId: "fl-101",
    packageName: "14 Days Economy Umrah",
    mode: "all_flights",
    airline: "Saudia",
    airlineCode: "SV",
    flightNumberOut: "SV 735",
    flightNumberReturn: "SV 736",
    flightType: "Non-Stop",
    departureCity: "Lahore",
    departureAirportCode: "LHE",
    arrivalCity: "Jeddah",
    arrivalAirportCode: "JED",
    returnAirportOriginCode: "JED",
    returnAirportDestCode: "LHE",
    routeSummary: "LHE-JED-LHE",
    departureDate: "2027-01-15",
    departureDatetime: "2027-01-15T08:00:00",
    arrivalDatetime: "2027-01-15T12:00:00",
    returnDate: "2027-01-29",
    returnDatetime: "2027-01-29T14:00:00",
    returnArrivalDatetime: "2027-01-29T21:00:00",
    baggageOutbound: "46 KG",
    baggageReturn: "46 KG",
    mealIncluded: true,
    includesTransport: true,
    seatsAvailable: 10,
    lowSeatWarning: false,
    packageDays: 14,
    numNights: 13,
    makkahNights: 7,
    madinahNights: 6,
    infantFarePending: true,
    hotels: [
      {
        name: "Emaar Al Khalil",
        city: "Makkah",
        nights: 7,
        distanceMeters: 650,
        walkingTimeMinutes: 9,
        road: "Ibrahim Khalil Road",
        address: "Makkah",
        hotelType: "3 STAR",
        shuttle: false,
        code: "MAK-10",
        googleMapsUrl: "https://maps.google.com/?q=21.4167,39.8261",
        contactNumber: null,
      },
      {
        name: "Diyar Al Eiman",
        city: "Madinah",
        nights: 6,
        distanceMeters: 300,
        walkingTimeMinutes: 4,
        road: "Markazia",
        address: "Madinah",
        hotelType: "3 STAR",
        shuttle: false,
        code: "MED-20",
        googleMapsUrl: "https://maps.google.com/?q=24.4672,39.6112",
        contactNumber: null,
      },
    ],
    makkahHotelName: "Emaar Al Khalil",
    makkahHotelType: "3 STAR",
    makkahStars: 3,
    makkahDistanceMeters: 650,
    makkahShuttle: false,
    makkahRoad: "Ibrahim Khalil Road",
    madinahHotelName: "Diyar Al Eiman",
    madinahHotelType: "3 STAR",
    madinahStars: 3,
    madinahDistanceMeters: 300,
    madinahShuttle: false,
    madinahRoad: "Markazia",
    tiers: { sharing, quint, quad, triple, double },
    quintNetPkr: 205_000,
    childWithoutBedNetPkr: null,
    infantNetPkr: null,
    matchedRoomType: "sharing",
    matchedRoomTypes: ["sharing", "quint", "quad", "triple", "double"],
    distanceBandLabel: null,
    selectedTier: sharing,
    family: computeFamilyTotals(sharing, {
      adults: 1,
      childrenWithBed: 0,
      childrenWithoutBed: 0,
      infants: 0,
    }),
    ...overrides,
  };
}

function makeTicket(
  overrides: Partial<NormalizedGroupTicket> = {},
): NormalizedGroupTicket {
  return {
    ticketId: "tix-1",
    airline: "Saudia",
    airlineCode: "SV",
    tripType: "ROUND-TRIP",
    category: "Umrah Group Ticket",
    originCode: "LHE",
    destinationCode: "JED",
    sector: "LHE-JED-LHE",
    flightNumberOut: "SV 735",
    flightNumberReturn: "SV 736",
    departureDate: "2027-01-15",
    outboundTime: "08:00",
    returnDate: "2027-01-29",
    returnTime: "14:00",
    tripDays: 14,
    baggage: "46 KG",
    mealIncluded: true,
    seatsAvailable: 12,
    lowSeatWarning: false,
    saerAdultNetPkr: 145_000,
    saerChildNetPkr: 125_000,
    retailAdultPkr: 145_000,
    retailChildPkr: 125_000,
    retailInfantPkr: null,
    infantFareStatus: "on_request",
    infantNetPkr: null,
    portalMarkupDetectedPkr: 0,
    familyTotalNetPkr: 145_000,
    familyTotalRetailPkr: 145_000,
    familyTotalMarginPkr: 0,
    ...overrides,
  };
}

describe("Spec 0064 AC-5 (MCP-14, MCP-15): saer-mcp v2 Data-Integrity & Contract Upgrade", () => {
  it("enforces hotel.name.max(160) across schemas and safely truncates verbose upstream hotel names before validation", () => {
    const long161 = "A".repeat(161);
    const long220WithSpaces = `  ${"Grand Haram Hotel   ".repeat(15)}  `;

    expect(truncateHotelName(long220WithSpaces).length).toBeLessThanOrEqual(160);
    expect(truncateHotelName(long220WithSpaces)).not.toMatch(/\s{2,}/);
    expect(truncateHotelName("  Short Hotel  ")).toBe("Short Hotel");
    expect(truncateHotelName(`${"X".repeat(159)}   YY`)).toHaveLength(159);

    expect(
      AlRamlahVendorSyncHotelV2Schema.safeParse({
        name: long161,
        stars: 5,
        distanceMeters: 100,
        isShuttle: false,
        road: null,
      }).success,
    ).toBe(false);

    expect(
      AlRamlahVendorSyncCalculatorCatalogV2Schema.safeParse({
        hotels: [
          {
            vendorHotelRef: "saer-hotel:1",
            name: long161,
            city: "makkah",
            stars: 4,
            distanceMeters: 300,
            isShuttle: false,
            road: null,
          },
        ],
      }).success,
    ).toBe(false);

    const basePkg = makePackageOption();
    const payload = buildAlRamlahVendorSyncV2({
      todayPkt: "2026-12-21",
      groupByFlightMatrix: true,
      packages: [
        makePackageOption({
          makkahHotelName: long220WithSpaces,
          madinahHotelName: long220WithSpaces,
          hotels: [
            { ...basePkg.hotels[0]!, name: long220WithSpaces },
            { ...basePkg.hotels[1]!, name: long220WithSpaces },
          ],
        }),
      ],
    });

    expect(payload.packages).toHaveLength(1);
    expect(payload.packages[0]!.makkahHotel.name.length).toBeLessThanOrEqual(160);
    expect(payload.packages[0]!.madinahHotel!.name.length).toBeLessThanOrEqual(160);
    expect(payload.packages[0]!.hotelOptions![0]!.makkahHotel.name.length).toBeLessThanOrEqual(160);
    expect(payload.packages[0]!.hotelOptions![0]!.madinahHotel!.name.length).toBeLessThanOrEqual(160);

    const catalogHotels = mapBoardHotelsToCalculatorCatalog({
      long: {
        name: long220WithSpaces,
        city: "Makkah",
        distance_meters: 450,
        hotel_type: "4 STAR",
        shuttle: false,
        road: "Ajyad",
        code: "LONG1",
        google_location_link: "https://maps.app.goo.gl/abc123",
      },
      badUrl: {
        name: "Dar Al Taqwa",
        city: "Madinah",
        distance_meters: 50,
        hotel_type: "5 STAR",
        shuttle: false,
        code: "DAT1",
        google_location_link: "javascript:alert(1)",
      },
    });
    expect(catalogHotels).toHaveLength(2);
    expect(catalogHotels[0]!.name.length).toBeLessThanOrEqual(160);
    expect(catalogHotels[0]!.googleMapsUrl).toBe("https://maps.app.goo.gl/abc123");
    expect(catalogHotels[1]!.googleMapsUrl).toBeUndefined();
  });

  it("enforces strict Gregorian ISO dates, returnDate >= outboundDate, hotelOptions.max(2000), and filters expired/inverted rows", () => {
    const validBasePkg = buildAlRamlahVendorSyncV2({
      todayPkt: "2026-12-21",
      packages: [makePackageOption()],
    }).packages[0]!;

    // Impossible Gregorian calendar dates rejected
    expect(
      AlRamlahVendorSyncPackageV2Schema.safeParse({
        ...validBasePkg,
        outboundFlight: { ...validBasePkg.outboundFlight!, departureDate: "2026-02-30" },
      }).success,
    ).toBe(false);
    expect(
      AlRamlahVendorSyncPackageV2Schema.safeParse({
        ...validBasePkg,
        outboundFlight: { ...validBasePkg.outboundFlight!, departureDate: "2025-02-29" },
      }).success,
    ).toBe(false);
    // Real leap day accepted
    expect(
      AlRamlahVendorSyncPackageV2Schema.safeParse({
        ...validBasePkg,
        outboundFlight: { ...validBasePkg.outboundFlight!, departureDate: "2028-02-29" },
        returnFlight: { ...validBasePkg.returnFlight!, departureDate: "2028-03-10" },
      }).success,
    ).toBe(true);
    // Inverted returnFlight rejected
    expect(
      AlRamlahVendorSyncPackageV2Schema.safeParse({
        ...validBasePkg,
        outboundFlight: { ...validBasePkg.outboundFlight!, departureDate: "2027-02-10" },
        returnFlight: { ...validBasePkg.returnFlight!, departureDate: "2027-02-05" },
      }).success,
    ).toBe(false);

    // Ticket schema checks
    const validTicket = buildAlRamlahVendorSyncV2({
      todayPkt: "2026-12-21",
      tickets: [makeTicket()],
    }).tickets[0]!;
    expect(
      AlRamlahVendorSyncTicketV2Schema.safeParse({
        ...validTicket,
        outboundDate: "2027-02-30",
      }).success,
    ).toBe(false);
    expect(
      AlRamlahVendorSyncTicketV2Schema.safeParse({
        ...validTicket,
        outboundDate: "2027-02-10",
        returnDate: "2027-02-09",
      }).success,
    ).toBe(false);
    expect(
      AlRamlahVendorSyncTicketV2Schema.safeParse({
        ...validTicket,
        isRoundTrip: true,
        returnDate: null,
      }).success,
    ).toBe(false);

    // hotelOptions.max(2000)
    const sampleOption = AlRamlahVendorSyncHotelOptionV2Schema.parse({
      optionRef: "saer:opt-1",
      title: "Option 1",
      makkahNights: 7,
      madinahNights: 6,
      makkahHotel: validBasePkg.makkahHotel,
      madinahHotel: validBasePkg.madinahHotel,
      trueNetPkr: validBasePkg.trueNetPkr,
    });
    expect(
      AlRamlahVendorSyncPackageV2Schema.safeParse({
        ...validBasePkg,
        hotelOptions: Array.from({ length: 2000 }, (_, i) => ({
          ...sampleOption,
          optionRef: `saer:opt-${i}`,
        })),
      }).success,
    ).toBe(true);
    expect(
      AlRamlahVendorSyncPackageV2Schema.safeParse({
        ...validBasePkg,
        hotelOptions: Array.from({ length: 2001 }, (_, i) => ({
          ...sampleOption,
          optionRef: `saer:opt-${i}`,
        })),
      }).success,
    ).toBe(false);

    // buildAlRamlahVendorSyncV2 filters expired, inverted, and invalid dates
    const filtered = buildAlRamlahVendorSyncV2({
      todayPkt: "2026-12-21",
      packages: [
        makePackageOption({ packageId: "expired", departureDate: "2026-12-20", returnDate: "2027-01-03" }),
        makePackageOption({ packageId: "inverted", departureDate: "2027-01-20", returnDate: "2027-01-10" }),
        makePackageOption({ packageId: "bad-cal", departureDate: "2027-02-30", returnDate: "2027-03-10" }),
        makePackageOption({ packageId: "same-day", departureDate: "2026-12-21", returnDate: "2027-01-04" }),
      ],
      tickets: [
        makeTicket({ ticketId: "t-expired", departureDate: "2026-12-20", returnDate: "2027-01-01" }),
        makeTicket({ ticketId: "t-inverted", departureDate: "2027-02-10", returnDate: "2027-02-01" }),
        makeTicket({ ticketId: "t-bad-cal", departureDate: "2027-04-31", returnDate: null }),
        makeTicket({ ticketId: "t-valid", departureDate: "2026-12-21", returnDate: "2027-01-04" }),
      ],
    });

    expect(filtered.packages).toHaveLength(1);
    expect(filtered.packages[0]!.outboundFlight?.departureDate).toBe("2026-12-21");
    expect(filtered.tickets.map((t) => t.vendorExternalRef)).toEqual([
      "saer-tix:t-valid",
    ]);
  });

  it("exports google_location_link -> googleMapsUrl, portalMeta.priceBasis b2b_net, split stays, and aligned v2 fields", () => {
    const base = makePackageOption();
    const splitStayPkg = makePackageOption({
      packageId: "fl-202#abcdef123456",
      flightId: "fl-202",
      hotels: [
        { ...base.hotels[0]!, nights: 4 },
        { ...base.hotels[1]!, nights: 6 },
        {
          ...base.hotels[0]!,
          name: "Swissotel Makkah",
          nights: 3,
          code: "MAK-99",
          googleMapsUrl: "https://maps.google.com/?q=21.4189,39.8256",
        },
      ],
    });

    const payload = buildAlRamlahVendorSyncV2({
      todayPkt: "2026-12-21",
      groupByFlightMatrix: true,
      packages: [splitStayPkg],
      reconciliation: {
        activePackageRefs: ["saer:flight:fl-202"],
        scopeComplete: true,
        reconcileWithFlight: true,
      },
    });

    expect(payload.portalMeta?.priceBasis).toBe("b2b_net");
    expect(payload.reconciliation?.scopeComplete).toBe(true);
    expect(payload.packages[0]!.makkahHotel.googleMapsUrl).toBe(
      "https://maps.google.com/?q=21.4167,39.8261",
    );
    expect(payload.packages[0]!.makkahHotel.vendorHotelRef).toBe("saer-hotel:MAK-10");
    expect(payload.packages[0]!.madinahHotel?.googleMapsUrl).toBe(
      "https://maps.google.com/?q=24.4672,39.6112",
    );
    expect(payload.packages[0]!.stays).toHaveLength(3);
    expect(payload.packages[0]!.hotelOptions?.[0]?.stays).toHaveLength(3);

    // Optional v2 contract parity fields parse cleanly
    const enriched = AlRamlahVendorSyncPayloadV2Schema.safeParse({
      ...payload,
      portalMeta: {
        ...payload.portalMeta,
        commissionAppliedPkr: 0,
      },
      packages: [
        {
          ...payload.packages[0]!,
          giftedInclusions: ["Complimentary Ziyarat"],
          outboundFlight: {
            ...payload.packages[0]!.outboundFlight!,
            arrivesNextDay: true,
          },
          makkahHotel: {
            ...payload.packages[0]!.makkahHotel,
            orSimilar: true,
            latitude: 21.4167,
            longitude: 39.8261,
          },
        },
      ],
      calculatorCatalog: {
        hotels: [
          {
            vendorHotelRef: "saer-hotel:MAK-10",
            name: "Emaar Al Khalil",
            city: "makkah",
            stars: 3,
            distanceMeters: 650,
            isShuttle: false,
            road: "Ibrahim Khalil Road",
            orSimilar: true,
            googleMapsUrl: "https://maps.google.com/?q=21.4167,39.8261",
            latitude: 21.4167,
            longitude: 39.8261,
            images: ["https://cdn.alramlahtravels.com/hotels/emaar.jpg"],
          },
        ],
      },
    });
    expect(enriched.success).toBe(true);

    // airlineIataCode rejects 4-char codes
    expect(
      AlRamlahVendorSyncPackageV2Schema.safeParse({
        ...payload.packages[0]!,
        airlineIataCode: "ABCD",
      }).success,
    ).toBe(false);
  });

  it("tightens assertAllowedAlRamlahSyncUrl() to Al Ramlah HTTPS and loopback only", () => {
    expect(
      assertAllowedAlRamlahSyncUrl("https://alramlahtravels.com/api/admin/vendor-sync").hostname,
    ).toBe("alramlahtravels.com");
    expect(
      assertAllowedAlRamlahSyncUrl("https://www.alramlahtravels.com/api/admin/vendor-sync")
        .hostname,
    ).toBe("www.alramlahtravels.com");
    expect(
      assertAllowedAlRamlahSyncUrl("http://localhost:3000/api/admin/vendor-sync").hostname,
    ).toBe("localhost");
    expect(
      assertAllowedAlRamlahSyncUrl("http://127.0.0.1:3000/api/admin/vendor-sync").hostname,
    ).toBe("127.0.0.1");

    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://evil.example.com/api/admin/vendor-sync"),
    ).toThrow(/Disallowed/);
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://alramlahtravels.com.evil.example/api"),
    ).toThrow(/Disallowed/);
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://some-preview.vercel.app/api/admin/vendor-sync"),
    ).toThrow(/Disallowed/);
    expect(() =>
      assertAllowedAlRamlahSyncUrl("http://alramlahtravels.com/api/admin/vendor-sync"),
    ).toThrow(/Disallowed/);
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://agent.saer.pk/api/admin/vendor-sync"),
    ).toThrow(/CONST-SEC-01/);
  });

  it("wraps saer_package_vs_ticket in tracker.runPatient()", () => {
    const indexSrc = readFileSync(join(process.cwd(), "src/index.ts"), "utf8");
    expect(indexSrc).toMatch(
      /tracker\.runPatient\(\s*"saer_package_vs_ticket",\s*core\.packageVsTicket\(args\)/,
    );
  });

  it("never bills missing childWithoutBed at full adult rate and aligns infant markup with web/", () => {
    const tier = normalizeSaerTierPrice(
      "quad",
      200_000,
      0,
      { markupPkr: 10_000, markupPercent: 0 },
      true,
    );

    // Missing CWB -> TBC (never 100% adult rate!)
    for (const missingCwb of [undefined, null, 0]) {
      const fam = computeFamilyTotals(
        tier,
        { adults: 2, childrenWithBed: 0, childrenWithoutBed: 1, infants: 0 },
        { childWithoutBedNetPkr: missingCwb },
      );
      expect(fam.childWithoutBedFareStatus).toBe("tbc");
      expect(fam.childWithoutBedNote).toMatch(/TBC/);
      expect(fam.totalSaerNetPkr).toBeNull();
      expect(fam.totalRetailPkr).toBeNull();
      expect(fam.totalMarginPkr).toBeNull();
      expect(fam.meetsMinMargin).toBe(true);
    }

    // Explicit CWB rate -> priced accurately
    const pricedCwb = computeFamilyTotals(
      tier,
      { adults: 2, childrenWithBed: 0, childrenWithoutBed: 1, infants: 0 },
      { childWithoutBedNetPkr: 130_000 },
    );
    expect(pricedCwb.childWithoutBedFareStatus).toBe("priced");
    expect(pricedCwb.totalSaerNetPkr).toBe(530_000);
    expect(pricedCwb.totalMarginPkr).toBe(30_000);
    expect(pricedCwb.totalRetailPkr).toBe(560_000);

    // Unified infant markup parity with web/
    expect(computeInfantRetailPricePkr(null, { markupPkr: 10_000, markupPercent: 0 })).toBeNull();
    expect(computeInfantRetailPricePkr(undefined, { markupPkr: 0, markupPercent: 10 })).toBeNull();
    expect(computeInfantRetailPricePkr(0, { markupPkr: 10_000, markupPercent: 0 })).toBeNull();
    expect(computeInfantRetailPricePkr(-500, { markupPkr: 10_000, markupPercent: 0 })).toBeNull();
    // Zero markup returns exact net (no phantom +2,500)
    expect(computeInfantRetailPricePkr(72_000, { markupPkr: 0, markupPercent: 0 })).toBe(72_000);
    // Percent markup with 2,500 floor
    expect(computeInfantRetailPricePkr(72_000, { markupPkr: 0, markupPercent: 2 })).toBe(74_500);
    expect(computeInfantRetailPricePkr(72_000, { markupPkr: 0, markupPercent: 10 })).toBe(79_200);
    // Fixed PKR markup (25% with 2,500 floor)
    expect(computeInfantRetailPricePkr(72_000, { markupPkr: 4_000, markupPercent: 0 })).toBe(74_500);
    expect(computeInfantRetailPricePkr(72_000, { markupPkr: 20_000, markupPercent: 0 })).toBe(77_000);

    // Family totals with priced infant & unpriced infant
    const withPricedInfant = computeFamilyTotals(
      tier,
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 1 },
      { infantNetPkr: 50_000, markupPkr: 20_000, markupPercent: 0 },
    );
    expect(withPricedInfant.infantFareStatus).toBe("priced");
    expect(withPricedInfant.infantRetailPkr).toBe(55_000);
    expect(withPricedInfant.totalSaerNetPkr).toBe(250_000);
    expect(withPricedInfant.totalMarginPkr).toBe(15_000);
    expect(withPricedInfant.totalRetailPkr).toBe(265_000);

    const withUnpricedInfant = computeFamilyTotals(
      tier,
      { adults: 1, childrenWithBed: 0, childrenWithoutBed: 0, infants: 1 },
      { infantNetPkr: null, markupPkr: 20_000, markupPercent: 0 },
    );
    expect(withUnpricedInfant.infantFareStatus).toBe("tbc");
    expect(withUnpricedInfant.infantRetailPkr).toBeNull();
    expect(withUnpricedInfant.totalSaerNetPkr).toBe(200_000);

    // Ticket infant markup parity when zero markup vs fixed_pkr markup
    const zeroMarkupTickets = filterAndRankGroupTickets(
      [
        {
          id: "tk-inf",
          airline: "Saudia",
          airline_code: "SV",
          origin: "LHE",
          destination: "JED",
          departure_date: "2027-01-15",
          return_date: "2027-01-29",
          flight_number: "SV735",
          seats: 5,
          adult_fare: 140_000,
          infant_fare: 30_000,
        },
      ],
      { markupPkr: 0, markupPercent: 0 },
      0,
    );
    expect(zeroMarkupTickets.matches[0]!.retailInfantPkr).toBe(30_000);

    const fixedMarkupTickets = filterAndRankGroupTickets(
      [
        {
          id: "tk-inf-2",
          airline: "Saudia",
          airline_code: "SV",
          origin: "LHE",
          destination: "JED",
          departure_date: "2027-01-15",
          return_date: "2027-01-29",
          flight_number: "SV735",
          seats: 5,
          adult_fare: 140_000,
          infant_fare: 30_000,
        },
      ],
      { markupPkr: 20_000, markupPercent: 0 },
      0,
    );
    expect(fixedMarkupTickets.matches[0]!.retailInfantPkr).toBe(35_000);

    // WhatsApp formatters do not fabricate +2,500 or leak adult rate for missing CWB
    const tQuote = formatTicketWhatsAppQuote(
      makeTicket({
        retailInfantPkr: null,
        infantNetPkr: 30_000,
        infantFareStatus: "priced",
      }),
    );
    expect(tQuote).toContain("PKR 30,000");
    expect(tQuote).not.toContain("PKR 32,500");

    const umrahQuote = formatUmrahWhatsAppQuote(
      makePackageOption({
        family: computeFamilyTotals(
          tier,
          { adults: 2, childrenWithBed: 0, childrenWithoutBed: 1, infants: 1 },
          { childWithoutBedNetPkr: null, infantNetPkr: 50_000, markupPkr: 0, markupPercent: 0 },
        ),
      }),
    );
    expect(umrahQuote).toContain("On Request");
    expect(umrahQuote).toContain("CWB fare TBC");
    expect(umrahQuote).toContain("Infant fare: PKR 50,000 each");
  });
});
