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
});
