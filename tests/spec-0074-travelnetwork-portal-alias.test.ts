import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalCore } from "../src/core.js";
import {
  SAER_PORTAL_UPSTREAM_SOURCE_ALIASES,
  resolveSaerPortalUpstreamSource,
} from "../src/domain/aliases.js";
import { AlRamlahVendorSyncPayloadV2_1Schema } from "../src/formatters/alramlah-studio.js";
import {
  configureDefaultSaerClient,
  resetDefaultSaerClient,
} from "../src/site/api.js";
import {
  resetSaerPacerForTests,
  setSaerPacerOptionsForTests,
} from "../src/site/pacing.js";
import { clearPackageCachesForTests } from "../src/site/packages.js";
import { clearTicketsCacheForTests } from "../src/site/tickets.js";
import {
  FIXTURE_AGENCY_ME,
  FIXTURE_AGENCY_TICKETS,
  FIXTURE_DISCOUNT_GROUP,
  FIXTURE_FLIGHT_BOARD,
  FIXTURE_HOTEL_STAYS,
  FIXTURE_TODAY_PKT,
  SKYPASS_PORTAL_HASH,
  UPSKY_PORTAL_HASH,
} from "./fixtures/saer-v2-fixtures.js";

const TRAVELNETWORK_PORTAL_HASH = "portal_6a64a79de34569f29b78f454";
const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "saer-0074-tvn-alias-"));
  tempDirs.push(dir);
  return dir;
}

describe("Spec 0074 E-111: SAER portal_6a64a79de34569f29b78f454 -> travelnetwork Alias Mapping", () => {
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

  it("maps portal_6a64a79de34569f29b78f454 to 'travelnetwork' while preserving UpSky & SkyPass hashes", () => {
    expect(SAER_PORTAL_UPSTREAM_SOURCE_ALIASES[TRAVELNETWORK_PORTAL_HASH]).toBe(
      "travelnetwork",
    );
    expect(
      resolveSaerPortalUpstreamSource(TRAVELNETWORK_PORTAL_HASH, "saer-agency"),
    ).toBe("travelnetwork");
    expect(
      resolveSaerPortalUpstreamSource(
        TRAVELNETWORK_PORTAL_HASH.toUpperCase(),
        "saer-agency",
      ),
    ).toBe("travelnetwork");
    expect(
      resolveSaerPortalUpstreamSource(UPSKY_PORTAL_HASH, "saer-agency"),
    ).toBe(UPSKY_PORTAL_HASH);
    expect(
      resolveSaerPortalUpstreamSource(SKYPASS_PORTAL_HASH, "saer-agency"),
    ).toBe(SKYPASS_PORTAL_HASH);
    expect(resolveSaerPortalUpstreamSource(null, "saer-agency")).toBe(
      "saer-agency",
    );
  });

  it("tags SAER Travel Network tickets and Umrah flights with upstreamSource: 'travelnetwork' while preserving upstreamRefs.portal_hash", async () => {
    const dir = createTempDir();
    setSaerPacerOptionsForTests({
      cooldownFilePath: join(dir, "cooldown.json"),
      quotaFilePath: join(dir, "quota.json"),
      nowFn: () => Date.UTC(2026, 11, 24, 12, 0, 0),
      enforceDelayInTest: false,
    });

    const tvnFlightBoard = {
      ...FIXTURE_FLIGHT_BOARD,
      flights: [
        ...FIXTURE_FLIGHT_BOARD.flights,
        {
          flight_id: `${TRAVELNETWORK_PORTAL_HASH}_12634`,
          airline: "Saudi Arabian Airlines",
          airline_code: "SV",
          seats: 12,
          from_price: 270_000,
          flight_details: {
            flight_number: "SV 739",
            flight_type: "Non-Stop",
            departure_city: "LHE",
            departure_city_name: "Lahore",
            arrival_city: "JED",
            arrival_city_name: "Jeddah",
            departure_datetime: "2027-01-01T01:35:00",
            arrival_datetime: "2027-01-01T05:15:00",
            baggage_weight: "23+23+7 KG",
            return_trip: {
              flight_number: "SV 734",
              departure_city: "JED",
              arrival_city: "LHE",
              departure_datetime: "2027-01-21T03:05:00",
              arrival_datetime: "2027-01-21T09:45:00",
              baggage_weight: "23+23+7 KG",
            },
          },
          package_days: 21,
          infant_fare_pending: false,
          departure_date: "2027-01-01",
          departure_city: "Lahore",
          rows: [
            {
              hotels: [
                {
                  name: "AL KISWAH TOWER",
                  city: "Makkah",
                  nights: 5,
                  distance_meters: 900,
                },
                {
                  name: "AJIYAL TAIBA",
                  city: "Madinah",
                  nights: 8,
                  distance_meters: 250,
                },
                {
                  name: "AL KISWAH TOWER",
                  city: "Makkah",
                  nights: 7,
                  distance_meters: 900,
                },
              ],
              num_days: 20,
              package_name: "21D Makkah & Madinah Economy",
              prices: {
                sharing: 270_000,
                quad: 280_000,
                triple: 295_000,
                double: 320_000,
              },
              from_price: 270_000,
            },
          ],
        },
      ],
    };

    const tvnAgencyTickets = [
      ...FIXTURE_AGENCY_TICKETS,
      {
        _id: `${TRAVELNETWORK_PORTAL_HASH}_12443`,
        trip_type: "One-way",
        departure_trip: {
          flight_type: "Non-Stop",
          airline: "Pakistan International Airlines",
          airline_code: "PK",
          flight_number: "PK 203",
          departure_datetime: "2026-12-30T04:00:00",
          arrival_datetime: "2026-12-30T06:50:00",
          departure_city: "LHE",
          arrival_city: "DXB",
          baggage_weight: "20+7 KG",
        },
        return_trip: null,
        adult_selling: 65_000,
        child_selling: 0,
        infant_selling: 0,
        available_seats: 2,
        seats_plus: false,
        umrah_seat: false,
        is_active: true,
        meal: true,
        tour_id: "12443",
        group_id: "12443",
        group_price_detail_id: 26780,
        group_cat: "UAE One Way",
        sector: "LHE-DXB",
        legs: [
          {
            flight_no: "PK 203",
            origin: "LHE",
            destination: "DXB",
            dep_date: "2026-12-30",
            dep_time: "04:00",
            arr_time: "06:50",
            baggage: "20+7 KG",
          },
        ],
      },
    ];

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
          return new Response(JSON.stringify(FIXTURE_AGENCY_ME), {
            status: 200,
          });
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
        if (
          url.startsWith("https://api.saer.pk/api/public-packages/flight-board")
        ) {
          return new Response(JSON.stringify(tvnFlightBoard), { status: 200 });
        }
        if (url.startsWith("https://api.saer.pk/api/flights/agency")) {
          return new Response(JSON.stringify(tvnAgencyTickets), {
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

    expect(() =>
      AlRamlahVendorSyncPayloadV2_1Schema.parse(exported.payload),
    ).not.toThrow();

    const tvnTicket = exported.payload.tickets.find(
      (t) =>
        t.vendorExternalRef === `saer-tix:${TRAVELNETWORK_PORTAL_HASH}_12443`,
    );
    expect(tvnTicket).toBeDefined();
    expect(tvnTicket?.upstreamSource).toBe("travelnetwork");
    expect(tvnTicket?.upstreamRefs).toMatchObject({
      portal_hash: TRAVELNETWORK_PORTAL_HASH,
      upstream_ticket_id: "12443",
      tour_id: "12443",
      group_price_detail_id: "26780",
    });

    const tvnPkg = exported.payload.packages.find(
      (p) =>
        p.flightGroupKey ===
        `saer:flight:${TRAVELNETWORK_PORTAL_HASH}_12634`,
    );
    expect(tvnPkg).toBeDefined();
    expect(tvnPkg?.upstreamSource).toBe("travelnetwork");
    expect(tvnPkg?.upstreamRefs).toMatchObject({
      portal_hash: TRAVELNETWORK_PORTAL_HASH,
      upstream_ticket_id: "12634",
    });
  });
});
