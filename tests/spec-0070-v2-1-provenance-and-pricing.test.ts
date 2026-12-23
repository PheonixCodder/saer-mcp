import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalCore } from "../src/core.js";
import {
  AlRamlahVendorSyncPayloadV2_1Schema,
  SAER_FULFILLMENT_WARNING,
} from "../src/formatters/alramlah-studio.js";
import {
  configureDefaultSaerClient,
  resetDefaultSaerClient,
} from "../src/site/api.js";
import {
  resetSaerPacerForTests,
  setSaerPacerOptionsForTests,
} from "../src/site/pacing.js";
import {
  clearPackageCachesForTests,
  fetchDiscountCanary,
  fetchHotelStaysTariffs,
  fetchLandPackages,
  verifyLivePackagePrice,
} from "../src/site/packages.js";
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
  SAUDIA_PORTAL_HASH,
  SKYPASS_PORTAL_HASH,
  UPSKY_PORTAL_HASH,
} from "./fixtures/saer-v2-fixtures.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "saer-0070-v21-"));
  tempDirs.push(dir);
  return dir;
}

describe("Spec 0070 AC-4 & AC-5: Portal Provenance, CWB/Infant Pricing, 12h SAR Tariffs & Discount Canary", () => {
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

  it("emits exact portal_6a47f347cb7e30814815e0c6 & portal_6a47f3cfcb7e30814815e0c8 provenance, ticket-joined CWB/Infant/meal, Saudia/IKG/MED-2-leg normalizations, and full v2.1 envelope (covers: AC-4, AC-5)", async () => {
    const dir = createTempDir();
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
        if (url.endsWith(`/api/discounts/${FIXTURE_DISCOUNT_GROUP._id}`)) {
          return new Response(JSON.stringify(FIXTURE_DISCOUNT_GROUP), {
            status: 200,
          });
        }
        if (url.endsWith("/api/public-packages/hotel-stays")) {
          return new Response(JSON.stringify(FIXTURE_HOTEL_STAYS), {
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

    const core = new LocalCore(8789);
    const exported = await core.exportSummary({
      todayPkt: FIXTURE_TODAY_PKT,
      includeHotelStays: true,
      refresh: true,
    });

    // Full v2.1 schema validation
    expect(() =>
      AlRamlahVendorSyncPayloadV2_1Schema.parse(exported.payload),
    ).not.toThrow();
    expect(exported.payload.schemaVersion).toBe("al-ramlah-vendor-sync/v2.1");
    expect(exported.payload.vendor).toBe("saer");

    // Top-level v2.1 metadata: authHealth, pricingModel, fulfillmentPolicy, discountCanary
    expect(exported.payload.authHealth?.authMode).toBe("bearer_jwt");
    expect(exported.payload.pricingModel).toMatchObject({
      priceBasis: "b2b_net",
      supportsCommissionDeduction: false,
      commissionAppliedPkr: 0,
      preDeductedDiscountPkr: 16_000,
    });
    expect(exported.payload.fulfillmentPolicy).toEqual({
      supplierTier: "consolidator",
      seatFulfillmentMode: "prepaid_unheld",
      holdTtlMinutes: 60,
      bankSettlementReady: true,
      warnings: [SAER_FULFILLMENT_WARNING],
    });
    expect(exported.payload.discountCanary).toMatchObject({
      checked: true,
      discountGroupId: "6b26e22d5fda651e281e9a1f",
      expectedPackageDiscountPkr: 16_000,
      observedPackageDiscountPkr: 16_000,
      expectedTicketDiscountPkr: 0,
      observedTicketDiscountPkr: 0,
      observedRoePkrPerSar: 75.5,
      drifted: false,
    });

    // Portal-level provenance on tickets (UpSky & SkyPass hashes match web/lib/domain/vendor-registry.ts!)
    const upSkyTicket = exported.payload.tickets.find(
      (t) => t.vendorExternalRef === `saer-tix:${UPSKY_PORTAL_HASH}_3701`,
    );
    expect(upSkyTicket?.upstreamSource).toBe(UPSKY_PORTAL_HASH);
    expect(upSkyTicket?.upstreamRefs).toMatchObject({
      raw_id: `${UPSKY_PORTAL_HASH}_3701`,
      portal_hash: UPSKY_PORTAL_HASH,
      upstream_ticket_id: "3701",
      tour_id: "3701",
      group_id: "grp-99",
      group_price_detail_id: "4412",
    });

    const skyPassTicket = exported.payload.tickets.find(
      (t) => t.vendorExternalRef === `saer-tix:${SKYPASS_PORTAL_HASH}_sky-b`,
    );
    expect(skyPassTicket?.upstreamSource).toBe(SKYPASS_PORTAL_HASH);
    expect(skyPassTicket?.seatsPlus).toBe(true);
    expect(skyPassTicket?.mealIncluded).toBeNull(); // tri-state null preserved!
    expect(skyPassTicket?.baggage).toContain("10 KG"); // IKG -> KG normalized!
    expect(skyPassTicket?.baggage).not.toContain("IKG");

    // Zero-cost ticket-to-board join on UpSky 3701 package:
    // - CWB = 175,000 + 68,025 = 243,025 PKR
    // - Infant = 72,230 PKR (because infant_fare_pending === false!)
    // - mealIncluded = true (joined from ticket)
    // - sharing = null (FUNDAQ BILAL omits sharing), fractional PKR rounded cleanly
    // - 3-leg stays[] with citySequence = "makkah_madinah_makkah"
    const upSkyPkg = exported.payload.packages.find(
      (p) => p.flightGroupKey === `saer:flight:${UPSKY_PORTAL_HASH}_3701`,
    );
    expect(upSkyPkg?.upstreamSource).toBe(UPSKY_PORTAL_HASH);
    expect(upSkyPkg?.upstreamRefs).toMatchObject({
      portal_hash: UPSKY_PORTAL_HASH,
      tour_id: "3701",
      group_id: "grp-99",
      group_price_detail_id: "4412",
    });
    expect(upSkyPkg?.inFlightMealIncluded).toBe(true);
    expect(upSkyPkg?.outboundFlight?.mealIncluded).toBe(true);
    expect(upSkyPkg?.outboundFlight?.baggage).toContain("10 KG");
    expect(upSkyPkg?.citySequence).toBe("makkah_madinah_makkah");
    expect(upSkyPkg?.stays).toHaveLength(3);
    expect(upSkyPkg?.trueNetPkr).toEqual({
      sharing: null,
      quint: 231_500,
      quad: 239_000,
      triple: 249_101,
      double: 268_401,
      childWithoutBed: 243_025,
      infant: 72_230,
    });

    // SkyPass package: infant_fare_pending === true -> infant strictly null; CWB = 162,000 + 68,025 = 230,025; meal null!
    const skyPassPkg = exported.payload.packages.find(
      (p) => p.flightGroupKey === `saer:flight:${SKYPASS_PORTAL_HASH}_sky-b`,
    );
    expect(skyPassPkg?.upstreamSource).toBe(SKYPASS_PORTAL_HASH);
    expect(skyPassPkg?.inFlightMealIncluded).toBeNull();
    expect(skyPassPkg?.seatsPlus).toBe(true);
    expect(skyPassPkg?.trueNetPkr.childWithoutBed).toBe(230_025);
    expect(skyPassPkg?.trueNetPkr.infant).toBeNull();
    // SAWAD & AFKAR 0m -> null!
    expect(skyPassPkg?.makkahHotel.distanceMeters).toBeNull();

    // Saudia bare flight number & airline_code="SAUDI ARABIAN AIRLINES" -> SV & "SV 739" / "SV 740"
    const svPkg = exported.payload.packages.find(
      (p) => p.flightGroupKey === `saer:flight:${SAUDIA_PORTAL_HASH}_901`,
    );
    expect(svPkg?.airlineIataCode).toBe("SV");
    expect(svPkg?.outboundFlight?.flightNumber).toBe("SV 739");
    expect(svPkg?.returnFlight?.flightNumber).toBe("SV 740");
    expect(svPkg?.makkahHotel.orSimilar).toBe(true); // AL KISWAH TOWER / EMMAR GRAND

    // Flydubai MED landing: 2-leg stays[] with citySequence = "madinah_makkah", stops = 1, via = DXB
    const fzPkg = exported.payload.packages.find(
      (p) => p.flightGroupKey === `saer:flight:${PLUS_PORTAL_HASH}_fz-med`,
    );
    expect(fzPkg?.arrivalAirportCode).toBe("MED");
    expect(fzPkg?.citySequence).toBe("madinah_makkah");
    expect(fzPkg?.stays).toHaveLength(2);
    expect(fzPkg?.stops).toBe(1);
    expect(fzPkg?.viaAirportCode).toBe("DXB");
    expect(fzPkg?.isDirect).toBe(false);
    expect(fzPkg?.outboundFlight?.segments).toHaveLength(2);

    // Calculator catalog hotels merged with 12h SAR tariffs:
    const catalogHotels = exported.payload.calculatorCatalog?.hotels ?? [];
    // Generic placeholder "ANY HOTEL IN MARKAZIA" MUST be excluded
    expect(
      catalogHotels.some((h) => /ANY HOTEL IN MARKAZIA/i.test(h.name)),
    ).toBe(false);
    // Contracted slash & OR SIMILAR hotels retained with orSimilar: true
    const kiswah = catalogHotels.find((h) =>
      h.name.includes("AL KISWAH TOWER"),
    );
    expect(kiswah?.orSimilar).toBe(true);
    expect(kiswah?.currency).toBe("SAR");
    expect(kiswah?.roePkrPerSar).toBe(75.5);
    expect(kiswah?.nightlyRatesSar?.quad).toBe(120);
    expect(kiswah?.nightlyRatesSar?.sharing).toBeNull();

    // SAWAD & AFKAR: blank code -> deterministic saer-hotel:<12hex>, 0m -> null, exact SAR rates
    const sawad = catalogHotels.find((h) => h.name === "SAWAD & AFKAR");
    expect(sawad?.vendorHotelRef).toMatch(/^saer-hotel:[0-9a-f]{12}$/);
    expect(sawad?.distanceMeters).toBeNull();
    expect(sawad?.nightlyRatesSar?.sharing).toBe(80);
    expect(sawad?.nightlyRatesSar?.quad).toBe(100);
    expect(sawad?.nightlyRatesSar?.double).toBe(200);
    expect(sawad?.nightlyRatesSar?.room).toBe(400);

    // AJIYAL TAIBA: placeholder v=YOUR_LINK stripped -> googleMapsUrl undefined
    const ajiyal = catalogHotels.find((h) => h.name === "AJIYAL TAIBA");
    expect(ajiyal?.googleMapsUrl).toBeUndefined();
    expect(ajiyal?.nightlyRatesSar?.sharing).toBe(100);
  });

  it("groups Land-Only packages into 1 compact card with hotelOptions[], exact 69,025 CWB & 42,230 Infant, and verifies /umrah-orders/quote canary (covers: AC-3, AC-5)", async () => {
    const dir = createTempDir();
    setSaerPacerOptionsForTests({
      cooldownFilePath: join(dir, "cooldown.json"),
      quotaFilePath: join(dir, "quota.json"),
      nowFn: () => Date.UTC(2026, 11, 23, 12, 35, 0),
      enforceDelayInTest: false,
    });

    let quoteCalledWithSid: string | null = null;
    configureDefaultSaerClient({
      accessToken: "opaque-test-token",
      sessionFilePath: null,
      fetchImpl: vi.fn<typeof fetch>(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/api/agencies/me/markup")) {
          return new Response(
            JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }),
            { status: 200 },
          );
        }
        if (url.endsWith("/api/public-packages/search")) {
          return new Response(JSON.stringify(FIXTURE_LAND_ONLY_SEARCH), {
            status: 200,
          });
        }
        if (url.endsWith("/api/agencies/me")) {
          return new Response(JSON.stringify(FIXTURE_AGENCY_ME), { status: 200 });
        }
        if (url.includes("/api/discounts/")) {
          return new Response(JSON.stringify(FIXTURE_DISCOUNT_GROUP), {
            status: 200,
          });
        }
        if (url.endsWith("/api/umrah-orders/quote")) {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as {
            sid?: string;
          };
          quoteCalledWithSid = parsed.sid ?? null;
          return new Response(
            JSON.stringify({ base_total: 169_000, total: 169_000 }),
            { status: 200 },
          );
        }
        return new Response("Not Found", { status: 404 });
      }),
    });

    const core = new LocalCore(8789);
    const land = await core.exportLandPackages({
      todayPkt: FIXTURE_TODAY_PKT,
      verifyQuoteCanary: true,
      refresh: true,
    });

    // 2 hotel combinations collapse into 1 grouped land_only card with 2 sorted hotelOptions[]
    expect(land.packageCount).toBe(1);
    expect(land.totalHotelOptionsCount).toBe(2);
    const card = land.payload.packages[0]!;
    expect(card.packageMode).toBe("land_only");
    expect(card.isLandOnly).toBe(true);
    expect(card.upstreamSource).toBe("saer-without-flight");
    expect(card.gatewayCode).toBe("OWN");
    expect(card.trueNetPkr.childWithoutBed).toBe(69_025);
    expect(card.trueNetPkr.infant).toBe(42_230);
    expect(card.stays?.[0]?.checkInDate).toBe("2027-01-13");
    expect(card.stays?.[0]?.checkOutDate).toBe("2027-01-20");
    expect(card.hotelOptions).toHaveLength(2);
    expect(card.hotelOptions?.[0]?.trueNetPkr.sharing).toBe(84_500);
    expect(card.hotelOptions?.[1]?.trueNetPkr.sharing).toBe(96_000);
    expect(quoteCalledWithSid).toBe("sid-land-101");
    expect(land.payload.discountCanary?.drifted).toBe(false);
  });

  it("flags drift warnings when package_discount != 16,000, ticket_discount > 0, quote drifts, or hotel-stays ROE drifts (covers: AC-5)", async () => {
    const dir = createTempDir();
    setSaerPacerOptionsForTests({
      cooldownFilePath: join(dir, "cooldown.json"),
      quotaFilePath: join(dir, "quota.json"),
      nowFn: () => Date.UTC(2026, 11, 23, 12, 40, 0),
      enforceDelayInTest: false,
    });

    configureDefaultSaerClient({
      accessToken: "opaque-test-token",
      sessionFilePath: null,
      fetchImpl: vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/api/agencies/me")) {
          return new Response(
            JSON.stringify({
              ...FIXTURE_AGENCY_ME,
              commission_group_id: "comm-new-01",
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/discounts/")) {
          return new Response(
            JSON.stringify({
              ...FIXTURE_DISCOUNT_GROUP,
              package_discount: 12_000,
              ticket_discount: 2_500,
            }),
            { status: 200 },
          );
        }
        if (url.endsWith("/api/umrah-orders/quote")) {
          return new Response(
            JSON.stringify({ base_total: 200_000, total: 204_500 }),
            { status: 200 },
          );
        }
        if (url.endsWith("/api/public-packages/hotel-stays")) {
          return new Response(
            JSON.stringify({ ...FIXTURE_HOTEL_STAYS, roe: 78.25 }),
            { status: 200 },
          );
        }
        return new Response("Not Found", { status: 404 });
      }),
    });

    const canary = await fetchDiscountCanary({
      refresh: true,
      quoteProbe: { sid: "sid-drift", expectedBaseTotalPkr: 200_000 },
    });
    expect(canary.drifted).toBe(true);
    expect(canary.observedPackageDiscountPkr).toBe(12_000);
    expect(canary.observedTicketDiscountPkr).toBe(2_500);
    expect(canary.quoteChecked).toBe(true);
    expect(canary.quoteDriftPkr).toBe(4_500);
    expect(canary.warnings.some((w) => /package_discount drifted/i.test(w))).toBe(
      true,
    );
    expect(canary.warnings.some((w) => /ticket_discount changed/i.test(w))).toBe(
      true,
    );
    expect(canary.warnings.some((w) => /commission_group_id/i.test(w))).toBe(
      true,
    );
    expect(canary.warnings.some((w) => /quote drift/i.test(w))).toBe(true);

    const stays = await fetchHotelStaysTariffs({
      refresh: true,
      todayPkt: FIXTURE_TODAY_PKT,
    });
    expect(stays.roeDrifted).toBe(true);
    expect(stays.observedRoePkrPerSar).toBe(78.25);
    expect(stays.warnings.some((w) => /ROE drift/i.test(w))).toBe(true);
    expect(stays.hotelTariffHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("sends exact live FastAPI request schemas for /hotel-stays, /search (land-only & with-flight) and parses live raw.stays[].options + object inclusions (covers: AC-3, AC-5)", async () => {
    const dir = createTempDir();
    setSaerPacerOptionsForTests({
      cooldownFilePath: join(dir, "cooldown.json"),
      quotaFilePath: join(dir, "quota.json"),
      nowFn: () => Date.UTC(2026, 11, 23, 12, 45, 0),
      enforceDelayInTest: false,
    });

    const capturedBodies: Record<string, Array<Record<string, unknown>>> = {};

    const LIVE_HOTEL_STAYS_RESPONSE = {
      search_id: "stays:live-uuid-01",
      expires_at: "2026-12-23T13:45:00Z",
      stays: [
        {
          city: "makkah",
          check_in: "2027-01-13",
          check_out: "2027-01-20",
          nights: 7,
          options: [
            {
              key: "0",
              name: "HOTEL NUMBER ONE 3",
              city: "Makkah",
              distance_meters: 1500,
              hotel_type: "",
              code: "MAK-0077",
              road: "Ibrahim Khalil Road",
              shuttle: true,
              prices: { double: 13_212.5 },
              total: 26_425,
            },
            {
              key: "1",
              name: "FUNDAQ BILAL",
              city: "Makkah",
              distance_meters: 1500,
              hotel_type: "ECONOMY",
              code: "MAK-0012",
              road: "Ibrahim Khalil Road",
              shuttle: null,
              prices: { double: 17_176.25 },
              total: 34_352.5,
            },
            {
              key: "6",
              name: "AL KISWAH TOWER",
              city: "Makkah",
              distance_meters: 900,
              hotel_type: "4 STAR",
              code: "MAK-0019",
              road: "Taysir",
              shuttle: false,
              prices: { double: 27_746.25 },
              total: 55_492.5,
            },
          ],
        },
        {
          city: "madinah",
          check_in: "2027-01-20",
          check_out: "2027-01-27",
          nights: 7,
          options: [
            {
              key: "0",
              name: "WAQAR SALMIYA/JOOD MARJAN",
              city: "Madinah",
              distance_meters: 1300,
              hotel_type: "1 STAR",
              code: "MED-0007",
              road: "Masjid Bilal side",
              shuttle: true,
              prices: { double: 33_031.25 },
              total: 66_062.5,
            },
            {
              key: "1",
              name: "RETAJ AL MADINA",
              city: "Madinah",
              distance_meters: 1200,
              hotel_type: "",
              code: "MED-0054",
              road: "Qurban Road",
              shuttle: true,
              prices: { double: 34_352.5 },
              total: 68_705,
            },
          ],
        },
      ],
      people: { double: 2 },
      room_types: ["double"],
    };

    const LIVE_LAND_SEARCH_RESPONSE = {
      results: [
        {
          sid: "54c29be1-d0b2-4233-aa8a-3362305fe715",
          expires_at: "2026-12-23T13:45:00Z",
          display_name: "15 Days Umrah Package Economy From Pakistan (Jeddah)",
          num_days: 15,
          departure_date: "2027-01-10",
          departure_location: "",
          return_date: "2027-01-24",
          arrival_airport: "JED",
          exit_airport: "JED",
          transport: "Jeddah-Makkah | Makkah-Madinah | Madinah-Makkah | Makkah-Jeddah",
          hotels: [
            {
              name: "QASAR AL SHARQ TOWER",
              city: "Makkah",
              nights: 7,
              distance_meters: 2500,
              check_in: "2027-01-10",
              check_out: "2027-01-17",
              code: "MAK-0007",
              road: "Mansoor Road",
            },
            {
              name: "WAQAR ROTANA",
              city: "Madinah",
              nights: 7,
              distance_meters: 0,
              check_in: "2027-01-17",
              check_out: "2027-01-24",
              code: "MED-0006",
              road: "ABU AYUB AL ANSARI",
            },
          ],
          ziyarats: [],
          prices: {
            double: { adult: 123_196.25 },
          },
          primary_room_type: "double",
          primary_price: 123_196.25,
          group_total: 246_392.5,
          inclusions: {
            visa: true,
            ticket: false,
            hotel: true,
            transport: true,
          },
          booking_tag: "flexible",
        },
      ],
    };

    configureDefaultSaerClient({
      accessToken: "opaque-test-token",
      sessionFilePath: null,
      fetchImpl: vi.fn<typeof fetch>(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const pathOnly = url.replace("https://api.saer.pk", "");
        if (init?.body && typeof init.body === "string") {
          capturedBodies[pathOnly] ??= [];
          capturedBodies[pathOnly]!.push(
            JSON.parse(init.body) as Record<string, unknown>,
          );
        }
        if (pathOnly === "/api/agencies/me/markup") {
          return new Response(
            JSON.stringify({ umrah: 0, group_tickets: 0, flights: 0 }),
            { status: 200 },
          );
        }
        if (pathOnly === "/api/public-packages/hotel-stays") {
          return new Response(JSON.stringify(LIVE_HOTEL_STAYS_RESPONSE), {
            status: 200,
          });
        }
        if (pathOnly === "/api/public-packages/search") {
          return new Response(JSON.stringify(LIVE_LAND_SEARCH_RESPONSE), {
            status: 200,
          });
        }
        return new Response("Not Found", { status: 404 });
      }),
    });

    // 1. POST /api/public-packages/hotel-stays exact live request & raw.stays[].options parsing
    const liveStays = await fetchHotelStaysTariffs({
      refresh: true,
      todayPkt: FIXTURE_TODAY_PKT,
    });
    expect(capturedBodies["/api/public-packages/hotel-stays"]).toEqual([
      {
        stays: [
          { city: "makkah", check_in: "2027-01-13", check_out: "2027-01-20" },
          { city: "madinah", check_in: "2027-01-20", check_out: "2027-01-27" },
        ],
        adults: 2,
        children: 0,
        children_without_bed: 0,
        infants: 0,
        is_sharing: false,
        room_distribution: { Double: 1 },
      },
    ]);
    expect(liveStays.hotels).toHaveLength(5);
    expect(liveStays.roeDrifted).toBe(false);

    const hNo1 = liveStays.hotels.find((h) => h.name === "HOTEL NUMBER ONE 3");
    expect(hNo1).toMatchObject({
      vendorHotelRef: "saer-hotel:MAK-0077",
      city: "makkah",
      distanceMeters: 1500,
      isShuttle: true,
      sharingExcluded: true,
      privateRoomNetNightlyPkr: 3_775,
      nightlyRatesSar: {
        sharing: null,
        quad: null,
        triple: null,
        double: 25,
        room: 50,
      },
    });
    const fundaqBilal = liveStays.hotels.find((h) => h.name === "FUNDAQ BILAL");
    expect(fundaqBilal?.nightlyRatesSar.room).toBe(65);
    expect(fundaqBilal?.nightlyRatesSar.double).toBe(32.5);
    expect(fundaqBilal?.privateRoomNetNightlyPkr).toBe(4_908);

    const kiswahLive = liveStays.hotels.find((h) => h.name === "AL KISWAH TOWER");
    expect(kiswahLive?.stars).toBe(4);
    expect(kiswahLive?.nightlyRatesSar.room).toBe(105);

    const waqarLive = liveStays.hotels.find(
      (h) => h.name === "WAQAR SALMIYA/JOOD MARJAN",
    );
    expect(waqarLive?.city).toBe("madinah");
    expect(waqarLive?.stars).toBe(1);
    expect(waqarLive?.orSimilar).toBe(true);
    expect(waqarLive?.nightlyRatesSar.room).toBe(125);
    expect(waqarLive?.privateRoomNetNightlyPkr).toBe(9_438);

    // 2. POST /api/public-packages/search (land-only) exact live request & object inclusions parsing
    const liveLand = await fetchLandPackages({
      landingCity: "Jeddah",
      returnFromCity: "Jeddah",
      departureDate: "2027-01-10",
      returnDate: "2027-01-24",
      makkahNights: 7,
      madinahNights: 7,
      adults: 2,
      childrenWithBed: 0,
      childrenWithoutBed: 0,
      infants: 0,
      isSharing: false,
      rooms: 1,
      roomTypes: ["double"],
    });
    expect(capturedBodies["/api/public-packages/search"]?.[0]).toEqual({
      adults: 2,
      children: 0,
      children_without_bed: 0,
      infants: 0,
      departure_date: "2027-01-10",
      departure_location: "",
      return_date: "2027-01-24",
      arrival_airport: "JED",
      exit_airport: "JED",
      custom_nights: [
        { city: "Makkah", nights: 7 },
        { city: "Madinah", nights: 7 },
      ],
      duration: "15 Days",
      rooms: 1,
      is_sharing: false,
      occupancy_type: "Double",
      room_distribution: { Double: 1 },
      children_room_split: null,
      with_flight: false,
    });
    expect(liveLand.candidates).toHaveLength(1);
    expect(liveLand.candidates[0]).toMatchObject({
      packageDays: 15,
      numNights: 14,
      includesVisa: true,
      includesTransport: true,
      rawPrices: {
        sharing: null,
        quint: null,
        quad: null,
        triple: null,
        double: 123_196,
      },
    });
    expect(liveLand.candidates[0]?.hotels[0]?.code).toBe("MAK-0007");
    expect(liveLand.candidates[0]?.hotels[1]?.distanceMeters).toBeNull();

    // 3. verifyLivePackagePrice sends children_room_split: null & Title-Case room_distribution
    await verifyLivePackagePrice({
      flightId: "portal_6a47f3cfcb7e30814815e0c8_sky-b",
      departureDate: "2027-01-05",
      departureLocation: "Lahore",
      durationDays: 14,
      adults: 2,
      childrenWithBed: 1,
      childrenWithoutBed: 1,
      infants: 1,
      isSharing: false,
      rooms: 1,
      roomDistribution: { triple: 1 },
    });
    expect(capturedBodies["/api/public-packages/search"]?.[1]).toEqual({
      adults: 2,
      children: 1,
      children_without_bed: 1,
      infants: 1,
      departure_date: "2027-01-05",
      departure_location: "Lahore",
      rooms: 1,
      is_sharing: false,
      occupancy_type: "Triple",
      room_distribution: { Triple: 1 },
      children_room_split: null,
      with_flight: true,
      flight_id: "portal_6a47f3cfcb7e30814815e0c8_sky-b",
      duration: "14 Days",
    });
  });
});
