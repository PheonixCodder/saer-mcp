import { z } from "zod";
import { loadAlRamlahSyncConfig } from "../auth-vault.js";
import {
  normalizeAirlineCode,
  normalizeCityCode,
  parseHotelStars,
} from "../domain/aliases.js";
import type { NormalizedUmrahOption } from "../domain/ranking.js";
import { logger } from "../logger.js";
import type { FlightBoardHotelMeta } from "../site/packages.js";
import type { NormalizedGroupTicket } from "../site/tickets.js";

export interface AlRamlahStudioPackageV1 {
  schemaVersion: "al-ramlah-studio/v1";
  sourceSupplier: "saer";
  title: string;
  durationDays: number;
  departureDate: string;
  returnDate: string | null;
  gatewayAirport: string;
  arrivalAirport: string;
  airline: string;
  flightNumbers: string[];
  baggage: string | null;
  hotels: {
    city: string;
    name: string;
    nights: number;
    distanceMeters: number | null;
    road: string | null;
    hotelType: string | null;
    shuttle: boolean | null;
  }[];
  retailRatesPkr: {
    sharing: number | null;
    quad: number | null;
    triple: number | null;
    double: number | null;
  };
  inclusions: string[];
}

export function exportAlRamlahStudioJson(
  pkg: NormalizedUmrahOption,
): AlRamlahStudioPackageV1 {
  const flightNumbers = [pkg.flightNumberOut, pkg.flightNumberReturn].filter(
    (x): x is string => Boolean(x && x !== "OWN"),
  );

  return {
    schemaVersion: "al-ramlah-studio/v1",
    sourceSupplier: "saer",
    title: `${pkg.packageDays} Days Umrah Package`,
    durationDays: pkg.packageDays,
    departureDate: pkg.departureDate,
    returnDate: pkg.returnDate,
    gatewayAirport: pkg.departureAirportCode,
    arrivalAirport: pkg.arrivalAirportCode,
    airline: pkg.airline,
    flightNumbers,
    baggage: pkg.baggageOutbound,
    hotels: pkg.hotels.map((h) => ({
      city: h.city,
      name: h.name,
      nights: h.nights,
      distanceMeters: h.distanceMeters,
      road: h.road,
      hotelType: h.hotelType,
      shuttle: h.shuttle,
    })),
    retailRatesPkr: {
      sharing: pkg.tiers.sharing.retailPerAdultPkr,
      quad: pkg.tiers.quad.retailPerAdultPkr,
      triple: pkg.tiers.triple.retailPerAdultPkr,
      double: pkg.tiers.double.retailPerAdultPkr,
    },
    inclusions:
      pkg.mode === "all_flights"
        ? ["Return Air Ticket", "Umrah Visa", "Makkah & Madinah Hotels", "Ground Transport"]
        : ["Umrah Visa", "Makkah & Madinah Hotels", "Ground Transport"],
  };
}

const PositiveNetOrNullSchema = z.number().positive().nullable();

export const AlRamlahVendorSyncHotelOptionV2Schema = z.object({
  optionRef: z.string().min(1),
  title: z.string().min(1),
  makkahNights: z.number().int().min(0),
  madinahNights: z.number().int().min(0),
  makkahHotel: z.object({
    name: z.string().min(1),
    stars: z.number().nullable(),
    distanceMeters: z.number().nullable(),
    isShuttle: z.boolean(),
    road: z.string().nullable(),
  }),
  madinahHotel: z
    .object({
      name: z.string().min(1),
      stars: z.number().nullable(),
      distanceMeters: z.number().nullable(),
      isShuttle: z.boolean(),
      road: z.string().nullable(),
    })
    .nullable(),
  trueNetPkr: z.object({
    sharing: PositiveNetOrNullSchema,
    quint: PositiveNetOrNullSchema,
    quad: PositiveNetOrNullSchema,
    triple: PositiveNetOrNullSchema,
    double: PositiveNetOrNullSchema,
    childWithoutBed: PositiveNetOrNullSchema,
    infant: PositiveNetOrNullSchema,
  }),
});

export type AlRamlahVendorSyncHotelOptionV2 = z.infer<
  typeof AlRamlahVendorSyncHotelOptionV2Schema
>;

export const AlRamlahVendorSyncPackageV2Schema = z.object({
  vendorExternalRef: z.string().min(1),
  flightGroupKey: z.string().min(1),
  upstreamSource: z.string().nullable(),
  packageMode: z.enum(["with_flight", "land_only"]),
  title: z.string().min(1),
  durationDays: z.number().int().positive(),
  makkahNights: z.number().int().min(0),
  madinahNights: z.number().int().min(0),
  gatewayCode: z.string().min(1),
  arrivalAirportCode: z.string().min(1),
  returnAirportCode: z.string().min(1).nullable(),
  sectorSummary: z.string().min(1),
  airlineName: z.string().min(1),
  airlineIataCode: z.string().min(2).nullable(),
  outboundFlight: z
    .object({
      flightNumber: z.string().min(1),
      departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      departureTime: z.string().nullable(),
      arrivalTime: z.string().nullable(),
      baggage: z.string().nullable(),
      mealIncluded: z.boolean(),
      isDirect: z.boolean(),
    })
    .nullable(),
  returnFlight: z
    .object({
      flightNumber: z.string().min(1),
      departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      departureTime: z.string().nullable(),
      arrivalTime: z.string().nullable(),
      baggage: z.string().nullable(),
    })
    .nullable(),
  seatsAvailable: z.number().int().min(0),
  makkahHotel: z.object({
    name: z.string().min(1),
    stars: z.number().nullable(),
    distanceMeters: z.number().nullable(),
    isShuttle: z.boolean(),
    road: z.string().nullable(),
  }),
  madinahHotel: z
    .object({
      name: z.string().min(1),
      stars: z.number().nullable(),
      distanceMeters: z.number().nullable(),
      isShuttle: z.boolean(),
      road: z.string().nullable(),
    })
    .nullable(),
  includesVisa: z.boolean(),
  includesTransport: z.boolean(),
  includesZiyarat: z.boolean(),
  trueNetPkr: z.object({
    sharing: PositiveNetOrNullSchema,
    quint: PositiveNetOrNullSchema,
    quad: PositiveNetOrNullSchema,
    triple: PositiveNetOrNullSchema,
    double: PositiveNetOrNullSchema,
    childWithoutBed: PositiveNetOrNullSchema,
    infant: PositiveNetOrNullSchema,
  }),
  hotelOptions: z.array(AlRamlahVendorSyncHotelOptionV2Schema).optional(),
});

export type AlRamlahVendorSyncPackageV2 = z.infer<
  typeof AlRamlahVendorSyncPackageV2Schema
>;

export const AlRamlahVendorSyncTicketV2Schema = z.object({
  vendorExternalRef: z.string().min(1),
  upstreamSource: z.string().nullable(),
  category: z.enum([
    "umrah",
    "ksa_one_way",
    "uae_one_way",
    "gulf_other",
    "uk_other",
  ]),
  isRoundTrip: z.boolean(),
  originCode: z.string().min(1),
  destinationCode: z.string().min(1),
  sector: z.string().min(1),
  airlineName: z.string().min(1),
  airlineIataCode: z.string().min(2).nullable(),
  outboundFlightNumber: z.string().min(1),
  outboundDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  outboundTime: z.string().nullable(),
  returnFlightNumber: z.string().nullable(),
  returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  returnTime: z.string().nullable(),
  baggage: z.string().nullable(),
  mealIncluded: z.boolean(),
  seatsAvailable: z.number().int().min(0),
  trueNetPkr: z.object({
    adult: z.number().positive(),
    child: PositiveNetOrNullSchema,
    infant: PositiveNetOrNullSchema,
  }),
});

export const AlRamlahVendorSyncCalculatorCatalogV2Schema = z.object({
  hotels: z
    .array(
      z.object({
        vendorHotelRef: z.string().min(1),
        name: z.string().min(1),
        city: z.enum(["makkah", "madinah"]),
        stars: z.number().nullable(),
        distanceMeters: z.number().nullable(),
        isShuttle: z.boolean(),
        road: z.string().nullable(),
        sharingNetNightlyPkr: PositiveNetOrNullSchema.optional(),
        privateRoomNetNightlyPkr: PositiveNetOrNullSchema.optional(),
      }),
    )
    .optional(),
  visas: z
    .array(
      z.object({
        vendorVisaRef: z.string().min(1),
        title: z.string().min(1),
        includesTransport: z.boolean(),
        adultNetPkr: z.number().positive(),
        childNetPkr: PositiveNetOrNullSchema,
        infantNetPkr: PositiveNetOrNullSchema,
      }),
    )
    .optional(),
  transports: z
    .array(
      z.object({
        vendorTransportRef: z.string().min(1),
        vehicle: z.string().min(1),
        route: z.string().min(1),
        netPkr: z.number().positive(),
      }),
    )
    .optional(),
});

export type AlRamlahVendorSyncCalculatorCatalogV2 = z.infer<
  typeof AlRamlahVendorSyncCalculatorCatalogV2Schema
>;

export const AlRamlahVendorSyncPayloadV2Schema = z.object({
  schemaVersion: z.literal("al-ramlah-vendor-sync/v2"),
  vendor: z.enum(["upsky", "saer", "tfctours"]),
  exportedAtIso: z.string().min(1),
  portalMeta: z
    .object({
      portalMarkupStrippedPkr: z.number().nonnegative().optional(),
      upskyCommissionAppliedPkr: z.number().nonnegative().optional(),
    })
    .optional(),
  packages: z.array(AlRamlahVendorSyncPackageV2Schema),
  tickets: z.array(AlRamlahVendorSyncTicketV2Schema),
  calculatorCatalog: AlRamlahVendorSyncCalculatorCatalogV2Schema.optional(),
});

export type AlRamlahVendorSyncPayloadV2 = z.infer<
  typeof AlRamlahVendorSyncPayloadV2Schema
>;

const KSA_ONE_WAY_DESTS = new Set(["JED", "MED", "RUH", "DMM", "ELQ", "TUU", "AHB"]);
const UAE_DESTS = new Set(["DXB", "SHJ", "AUH", "RKT"]);
const GULF_OTHER_DESTS = new Set(["MCT", "BAH", "KWI", "DOH"]);

/**
 * Classifies SAER.PK group tickets into Al Ramlah Travels canonical categories.
 */
export function classifySaerTicketCategory(
  destinationCode: string,
  isRoundTrip: boolean,
): "umrah" | "ksa_one_way" | "uae_one_way" | "gulf_other" | "uk_other" {
  const dest = normalizeCityCode(destinationCode).toUpperCase();
  if (isRoundTrip && (dest === "JED" || dest === "MED")) return "umrah";
  if (!isRoundTrip && KSA_ONE_WAY_DESTS.has(dest)) return "ksa_one_way";
  if (UAE_DESTS.has(dest)) return "uae_one_way";
  if (GULF_OTHER_DESTS.has(dest)) return "gulf_other";
  return "uk_other";
}

function normalizePositiveNetPkr(val: number | null | undefined): number | null {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) {
    return null;
  }
  return Math.round(val);
}

function extractHhMm(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const isoMatch = raw.match(/[T\s](\d{2}:\d{2})(?::\d{2})?/);
  if (isoMatch?.[1]) return isoMatch[1];
  const bareMatch = raw.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (bareMatch?.[1] && bareMatch[2]) {
    return `${bareMatch[1].padStart(2, "0")}:${bareMatch[2]}`;
  }
  return null;
}

function extractAirlineIataCode(
  code: string | null | undefined,
  name: string | null | undefined,
): string | null {
  const codeNorm = normalizeAirlineCode(code);
  if (/^[A-Z0-9]{2}$/.test(codeNorm)) return codeNorm;
  const nameNorm = normalizeAirlineCode(name);
  if (/^[A-Z0-9]{2}$/.test(nameNorm)) return nameNorm;
  return null;
}

function buildPackageSectorSummary(
  pkg: NormalizedUmrahOption,
  gatewayCode: string,
  arrivalAirportCode: string,
  returnAirportCode: string | null,
): string {
  if (pkg.mode === "without_flight") {
    const cityCodes: string[] = [];
    for (const h of pkg.hotels) {
      if (/makkah|mecca/i.test(h.city) && !cityCodes.includes("MAK")) {
        cityCodes.push("MAK");
      } else if (/madinah|madina|medina/i.test(h.city) && !cityCodes.includes("MED")) {
        cityCodes.push("MED");
      }
    }
    if (cityCodes.length === 0) {
      if (pkg.makkahNights > 0 || pkg.makkahHotelName) cityCodes.push("MAK");
      if (pkg.madinahNights > 0 || pkg.madinahHotelName) cityCodes.push("MED");
    }
    if (cityCodes.length === 0) cityCodes.push("MAK", "MED");
    return ["OWN", ...cityCodes].join("-");
  }

  const retOrig = returnAirportCode ?? arrivalAirportCode;
  const retDest = pkg.returnAirportDestCode
    ? normalizeCityCode(pkg.returnAirportDestCode).toUpperCase()
    : gatewayCode;
  return retOrig === arrivalAirportCode
    ? `${gatewayCode}-${arrivalAirportCode}-${retDest}`
    : `${gatewayCode}-${arrivalAirportCode}-${retOrig}-${retDest}`;
}

export type AlRamlahVendorSyncCalculatorHotelV2 = NonNullable<
  AlRamlahVendorSyncCalculatorCatalogV2["hotels"]
>[number];

/**
 * Maps SAER.PK `flight-board.hotels` dictionary (`Record<string, FlightBoardHotelMeta>`)
 * into `calculatorCatalog.hotels` entries for Makkah & Madinah.
 */
export function mapBoardHotelsToCalculatorCatalog(
  hotelsMap: Record<string, FlightBoardHotelMeta>,
): AlRamlahVendorSyncCalculatorHotelV2[] {
  const seenRefs = new Set<string>();
  const mapped: AlRamlahVendorSyncCalculatorHotelV2[] = [];

  for (const [key, h] of Object.entries(hotelsMap)) {
    const name = h.name.trim();
    if (!name) continue;

    let city: "makkah" | "madinah" | null = null;
    if (/makkah|mecca/i.test(h.city)) {
      city = "makkah";
    } else if (/madinah|madina|medina/i.test(h.city)) {
      city = "madinah";
    }
    if (!city) continue;

    const codeSlug = h.code?.trim();
    const candidateRef = codeSlug ? `saer-hotel:${codeSlug}` : `saer-hotel:${key}`;
    const vendorHotelRef = seenRefs.has(candidateRef)
      ? `saer-hotel:${key}`
      : candidateRef;
    seenRefs.add(vendorHotelRef);

    mapped.push({
      vendorHotelRef,
      name,
      city,
      stars: parseHotelStars(h.hotel_type) ?? null,
      distanceMeters:
        typeof h.distance_meters === "number" && Number.isFinite(h.distance_meters)
          ? h.distance_meters
          : null,
      isShuttle: h.shuttle === true,
      road: h.road?.trim() ? h.road.trim() : null,
    });
  }

  mapped.sort((a, b) => {
    if (a.city !== b.city) return a.city === "makkah" ? -1 : 1;
    const distDiff = (a.distanceMeters ?? 99_999) - (b.distanceMeters ?? 99_999);
    if (distDiff !== 0) return distDiff;
    return a.name.localeCompare(b.name);
  });

  return mapped;
}

function lowestPositiveTierPrice(
  trueNetPkr: AlRamlahVendorSyncPackageV2["trueNetPkr"],
): number {
  const prices = [
    trueNetPkr.sharing,
    trueNetPkr.quint,
    trueNetPkr.quad,
    trueNetPkr.triple,
    trueNetPkr.double,
  ].filter((v): v is number => v !== null && v > 0);
  return prices.length > 0 ? Math.min(...prices) : Number.POSITIVE_INFINITY;
}

function collapsePackagesByFlightMatrix(
  mappedPackages: AlRamlahVendorSyncPackageV2[],
): AlRamlahVendorSyncPackageV2[] {
  const byFlightGroup = new Map<string, AlRamlahVendorSyncPackageV2[]>();
  for (const pkg of mappedPackages) {
    const existing = byFlightGroup.get(pkg.flightGroupKey);
    if (existing) {
      existing.push(pkg);
    } else {
      byFlightGroup.set(pkg.flightGroupKey, [pkg]);
    }
  }

  const collapsed: AlRamlahVendorSyncPackageV2[] = [];
  for (const [flightGroupKey, options] of byFlightGroup) {
    const sorted = [...options].sort(
      (a, b) =>
        lowestPositiveTierPrice(a.trueNetPkr) -
        lowestPositiveTierPrice(b.trueNetPkr),
    );
    const lead = sorted[0];
    if (!lead) continue;

    collapsed.push({
      ...lead,
      vendorExternalRef: flightGroupKey,
      hotelOptions: sorted.map((opt) => ({
        optionRef: opt.vendorExternalRef,
        title: opt.title,
        makkahNights: opt.makkahNights,
        madinahNights: opt.madinahNights,
        makkahHotel: opt.makkahHotel,
        madinahHotel: opt.madinahHotel,
        trueNetPkr: opt.trueNetPkr,
      })),
    });
  }

  return collapsed;
}

export interface BuildAlRamlahVendorSyncV2Input {
  packages?: NormalizedUmrahOption[];
  tickets?: NormalizedGroupTicket[];
  portalMarkupStrippedPkr?: number;
  exportedAtIso?: string;
  groupByFlightMatrix?: boolean;
  calculatorCatalog?: AlRamlahVendorSyncCalculatorCatalogV2;
}

/**
 * Builds and Zod-validates an agency-internal `al-ramlah-vendor-sync/v2` batch payload
 * covering Full Umrah (`all_flights`), Land (`without_flight`), and Group Air Tickets (`OD-07`).
 * Preserves `<= 0` / missing wholesale net tiers strictly as `null` ("On Request" per `CONST-DOM-01`).
 */
export function buildAlRamlahVendorSyncV2(
  input: BuildAlRamlahVendorSyncV2Input,
): AlRamlahVendorSyncPayloadV2 {
  const mappedPackages: AlRamlahVendorSyncPayloadV2["packages"] = (
    input.packages ?? []
  ).map((pkg) => {
    const isLandOnly = pkg.mode === "without_flight";
    const packageMode = isLandOnly ? "land_only" : "with_flight";
    const upstreamSource = isLandOnly ? "saer-without-flight" : "saer-all-flights";
    const gatewayCode = isLandOnly
      ? "OWN"
      : (
          normalizeCityCode(pkg.departureAirportCode || pkg.departureCity) || "OWN"
        ).toUpperCase();
    const arrivalAirportCode = (
      normalizeCityCode(pkg.arrivalAirportCode || pkg.arrivalCity) || "JED"
    ).toUpperCase();
    const returnAirportCode = pkg.returnAirportOriginCode
      ? normalizeCityCode(pkg.returnAirportOriginCode).toUpperCase()
      : null;

    const flightIdOrKey =
      pkg.flightId?.trim() ||
      `${pkg.airlineCode || pkg.airline}:${pkg.flightNumberOut}:${pkg.departureDate}`;
    const flightGroupKey = isLandOnly
      ? `saer:land:${pkg.packageDays}:${pkg.makkahNights}-${pkg.madinahNights}`
      : `saer:flight:${flightIdOrKey}`;

    const makkahLeg = pkg.hotels.find((h) => /makkah|mecca/i.test(h.city));
    const madinahLeg = pkg.hotels.find((h) => /madinah|madina|medina/i.test(h.city));

    const madinahName = pkg.madinahHotelName ?? madinahLeg?.name ?? null;
    const outboundDate = pkg.departureDate.slice(0, 10);
    const returnDate = pkg.returnDate ? pkg.returnDate.slice(0, 10) : null;

    return {
      vendorExternalRef: `saer:${pkg.packageId}`,
      flightGroupKey,
      upstreamSource,
      packageMode,
      title: pkg.packageName.trim() || `${pkg.packageDays} Days Umrah Package`,
      durationDays: pkg.packageDays,
      makkahNights: pkg.makkahNights,
      madinahNights: pkg.madinahNights,
      gatewayCode,
      arrivalAirportCode,
      returnAirportCode,
      sectorSummary: buildPackageSectorSummary(
        pkg,
        gatewayCode,
        arrivalAirportCode,
        returnAirportCode,
      ),
      airlineName: pkg.airline,
      airlineIataCode: isLandOnly
        ? null
        : extractAirlineIataCode(pkg.airlineCode, pkg.airline),
      outboundFlight: isLandOnly
        ? null
        : {
            flightNumber: pkg.flightNumberOut || pkg.airlineCode || "TBA",
            departureDate: outboundDate,
            departureTime: extractHhMm(pkg.departureDatetime),
            arrivalTime: extractHhMm(pkg.arrivalDatetime),
            baggage: pkg.baggageOutbound,
            mealIncluded: Boolean(pkg.mealIncluded),
            isDirect: /non[-\s]?stop|direct/i.test(pkg.flightType),
          },
      returnFlight:
        isLandOnly || !returnDate || !pkg.flightNumberReturn
          ? null
          : {
              flightNumber: pkg.flightNumberReturn,
              departureDate: returnDate,
              departureTime: extractHhMm(pkg.returnDatetime),
              arrivalTime: extractHhMm(pkg.returnArrivalDatetime),
              baggage: pkg.baggageReturn ?? pkg.baggageOutbound,
            },
      seatsAvailable: Math.max(0, Math.round(pkg.seatsAvailable)),
      makkahHotel: {
        name: pkg.makkahHotelName ?? makkahLeg?.name ?? "Makkah Hotel",
        stars:
          pkg.makkahStars ??
          parseHotelStars(pkg.makkahHotelType ?? makkahLeg?.hotelType) ??
          null,
        distanceMeters:
          pkg.makkahDistanceMeters ?? makkahLeg?.distanceMeters ?? null,
        isShuttle: (pkg.makkahShuttle ?? makkahLeg?.shuttle) === true,
        road: pkg.makkahRoad ?? makkahLeg?.road ?? null,
      },
      madinahHotel: madinahName
        ? {
            name: madinahName,
            stars:
              pkg.madinahStars ??
              parseHotelStars(pkg.madinahHotelType ?? madinahLeg?.hotelType) ??
              null,
            distanceMeters:
              pkg.madinahDistanceMeters ?? madinahLeg?.distanceMeters ?? null,
            isShuttle: (pkg.madinahShuttle ?? madinahLeg?.shuttle) === true,
            road: pkg.madinahRoad ?? madinahLeg?.road ?? null,
          }
        : null,
      includesVisa: true,
      includesTransport: pkg.includesTransport ?? true,
      includesZiyarat: pkg.family.ziyaratPerTravellerPkr > 0,
      trueNetPkr: {
        sharing: normalizePositiveNetPkr(pkg.tiers.sharing.saerNetPkr),
        quint: normalizePositiveNetPkr(pkg.quintNetPkr),
        quad: normalizePositiveNetPkr(pkg.tiers.quad.saerNetPkr),
        triple: normalizePositiveNetPkr(pkg.tiers.triple.saerNetPkr),
        double: normalizePositiveNetPkr(pkg.tiers.double.saerNetPkr),
        childWithoutBed: normalizePositiveNetPkr(pkg.childWithoutBedNetPkr),
        infant: normalizePositiveNetPkr(pkg.infantNetPkr),
      },
    };
  });

  const mappedTickets: AlRamlahVendorSyncPayloadV2["tickets"] = [];
  for (const ticket of input.tickets ?? []) {
    const adultNet = normalizePositiveNetPkr(ticket.saerAdultNetPkr);
    if (adultNet === null) continue;

    const originCode = (
      normalizeCityCode(ticket.originCode) || ticket.originCode
    )
      .trim()
      .toUpperCase();
    const destinationCode = (
      normalizeCityCode(ticket.destinationCode) || ticket.destinationCode
    )
      .trim()
      .toUpperCase();
    if (originCode.length < 2 || destinationCode.length < 2) continue;

    const outboundDate = ticket.departureDate.slice(0, 10);
    const rawReturnDate = ticket.returnDate ? ticket.returnDate.slice(0, 10) : null;
    const returnDate =
      rawReturnDate && rawReturnDate >= outboundDate ? rawReturnDate : null;
    const isRoundTrip =
      Boolean(returnDate) || /round/i.test(ticket.tripType);

    mappedTickets.push({
      vendorExternalRef: `saer-tix:${ticket.ticketId}`,
      upstreamSource: "saer-agency",
      category: classifySaerTicketCategory(destinationCode, isRoundTrip),
      isRoundTrip,
      originCode,
      destinationCode,
      sector: ticket.sector || `${originCode}-${destinationCode}`,
      airlineName: ticket.airline,
      airlineIataCode: extractAirlineIataCode(ticket.airlineCode, ticket.airline),
      outboundFlightNumber: ticket.flightNumberOut || ticket.airlineCode || "TBA",
      outboundDate: ticket.departureDate.slice(0, 10),
      outboundTime: extractHhMm(ticket.outboundTime),
      returnFlightNumber: isRoundTrip ? (ticket.flightNumberReturn ?? null) : null,
      returnDate,
      returnTime: isRoundTrip ? extractHhMm(ticket.returnTime) : null,
      baggage: ticket.baggage,
      mealIncluded: Boolean(ticket.mealIncluded),
      seatsAvailable: Math.max(0, Math.round(ticket.seatsAvailable)),
      trueNetPkr: {
        adult: adultNet,
        child: normalizePositiveNetPkr(ticket.saerChildNetPkr),
        infant: normalizePositiveNetPkr(ticket.infantNetPkr),
      },
    });
  }

  const portalMeta =
    input.portalMarkupStrippedPkr !== undefined
      ? {
          portalMarkupStrippedPkr: Math.max(
            0,
            Math.round(input.portalMarkupStrippedPkr),
          ),
        }
      : undefined;

  const packagesOutput =
    input.groupByFlightMatrix === true
      ? collapsePackagesByFlightMatrix(mappedPackages)
      : mappedPackages;

  const payload: AlRamlahVendorSyncPayloadV2 = {
    schemaVersion: "al-ramlah-vendor-sync/v2",
    vendor: "saer",
    exportedAtIso: input.exportedAtIso ?? new Date().toISOString(),
    ...(portalMeta ? { portalMeta } : {}),
    packages: packagesOutput,
    tickets: mappedTickets,
    ...(input.calculatorCatalog ? { calculatorCatalog: input.calculatorCatalog } : {}),
  };

  return AlRamlahVendorSyncPayloadV2Schema.parse(payload);
}

/**
 * Validates that vendor-sync target URL points strictly to Al Ramlah Travels (`https://alramlahtravels.com/...`,
 * local dev `http://localhost:...` / `http://127.0.0.1:...`, or explicitly configured `ALRAMLAH_SYNC_URL`)
 * and NEVER to `saer.pk` (`CONST-SEC-01`).
 */
export function assertAllowedAlRamlahSyncUrl(
  rawUrl: string,
  configuredSyncUrl?: string,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid vendor-sync URL "${rawUrl}".`);
  }

  const host = parsed.hostname.toLowerCase();
  if (host === "saer.pk" || host.endsWith(".saer.pk")) {
    throw new Error(
      `CONST-SEC-01 violation: refusing vendor-sync POST to SAER.PK host "${host}".`,
    );
  }

  const isLocalHttp =
    parsed.protocol === "http:" &&
    (host === "localhost" || host === "127.0.0.1");
  const isAlRamlahHttps =
    parsed.protocol === "https:" &&
    (host === "alramlahtravels.com" || host.endsWith(".alramlahtravels.com"));
  const matchesConfiguredHttps =
    parsed.protocol === "https:" &&
    Boolean(configuredSyncUrl) &&
    rawUrl === configuredSyncUrl;

  if (!isLocalHttp && !isAlRamlahHttps && !matchesConfiguredHttps) {
    throw new Error(
      `Disallowed vendor-sync URL "${rawUrl}". Only http://localhost:..., http://127.0.0.1:..., https://alramlahtravels.com/..., or configured ALRAMLAH_SYNC_URL is permitted.`,
    );
  }

  return parsed;
}

export interface PushAlRamlahVendorSyncConfigOverride {
  syncUrl?: string;
  syncToken?: string;
  credentialsFile?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface PushAlRamlahVendorSyncResult {
  ok: boolean;
  status: number;
  syncUrl: string;
  pushedAtIso: string;
  packageCount: number;
  totalHotelOptionsCount?: number;
  ticketCount: number;
  response: unknown;
}

/**
 * Pushes a validated `al-ramlah-vendor-sync/v2` payload via authenticated `POST`
 * to Al Ramlah Travels' admin-gated `/api/admin/vendor-sync` endpoint (`OD-07`).
 */
export async function pushAlRamlahVendorSync(
  payload: AlRamlahVendorSyncPayloadV2,
  configOverride?: PushAlRamlahVendorSyncConfigOverride,
): Promise<PushAlRamlahVendorSyncResult> {
  const validatedPayload = AlRamlahVendorSyncPayloadV2Schema.parse(payload);
  const loaded = loadAlRamlahSyncConfig(configOverride?.credentialsFile);

  const rawSyncUrl = configOverride?.syncUrl?.trim() || loaded.syncUrl;
  const validatedUrl = assertAllowedAlRamlahSyncUrl(rawSyncUrl, loaded.syncUrl);

  const syncToken = (
    configOverride?.syncToken?.trim() ||
    loaded.syncToken ||
    ""
  ).trim();
  if (!syncToken) {
    throw new Error(
      "ALRAMLAH_SYNC_TOKEN is not configured. Set ALRAMLAH_SYNC_TOKEN in environment or ~/.saer-mcp/.env before calling saer_push_alramlah.",
    );
  }

  const fetchImpl = configOverride?.fetchImpl ?? fetch;
  const res = await fetchImpl(validatedUrl.toString(), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${syncToken}`,
    },
    body: JSON.stringify(validatedPayload),
    signal: AbortSignal.timeout(configOverride?.timeoutMs ?? 120_000),
  });

  const text = await res.text();
  let responseData: unknown = null;
  if (text.trim().length > 0) {
    try {
      responseData = JSON.parse(text) as unknown;
    } catch {
      responseData = { rawText: text };
    }
  }

  const totalHotelOptionsCount = validatedPayload.packages.reduce(
    (sum, pkg) => sum + (pkg.hotelOptions?.length ?? 1),
    0,
  );

  if (res.ok) {
    logger.info("Pushed al-ramlah-vendor-sync/v2 payload", {
      syncUrl: validatedUrl.toString(),
      status: res.status,
      packages: validatedPayload.packages.length,
      totalHotelOptions: totalHotelOptionsCount,
      tickets: validatedPayload.tickets.length,
    });
  } else {
    logger.warn("Al Ramlah vendor-sync push returned non-OK status", {
      syncUrl: validatedUrl.toString(),
      status: res.status,
      packages: validatedPayload.packages.length,
      totalHotelOptions: totalHotelOptionsCount,
      tickets: validatedPayload.tickets.length,
    });
  }

  return {
    ok: res.ok,
    status: res.status,
    syncUrl: validatedUrl.toString(),
    pushedAtIso: new Date().toISOString(),
    packageCount: validatedPayload.packages.length,
    totalHotelOptionsCount,
    ticketCount: validatedPayload.tickets.length,
    response: responseData,
  };
}
