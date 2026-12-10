import { createHash } from "node:crypto";
import { z } from "zod";
import { loadAlRamlahSyncConfig } from "../auth-vault.js";
import {
  extractAirlineIataFromFlightNumber,
  extractHhMm,
  isPlaceholderOrCompoundHotelName,
  normalizeAirlineCode,
  normalizeCityCode,
  normalizeDistanceMeters,
  normalizeFlightNumber,
  normalizeIsoDate,
  parseHotelStars,
} from "../domain/aliases.js";
import { isSaerRawAlreadyNet } from "../domain/pricing.js";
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
  optionRef: z.string().min(1).max(160),
  title: z.string().min(1).max(240),
  makkahNights: z.number().int().min(0).max(90),
  madinahNights: z.number().int().min(0).max(90),
  makkahHotel: z.object({
    name: z.string().min(1).max(200),
    stars: z.number().min(0).max(7).nullable(),
    distanceMeters: z.number().int().min(0).max(50_000).nullable(),
    isShuttle: z.boolean(),
    road: z.string().max(160).nullable(),
  }),
  madinahHotel: z
    .object({
      name: z.string().min(1).max(200),
      stars: z.number().min(0).max(7).nullable(),
      distanceMeters: z.number().int().min(0).max(50_000).nullable(),
      isShuttle: z.boolean(),
      road: z.string().max(160).nullable(),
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
  vendorExternalRef: z.string().min(1).max(160),
  flightGroupKey: z.string().min(1).max(160),
  upstreamSource: z.string().max(64).nullable(),
  packageMode: z.enum(["with_flight", "land_only"]),
  title: z.string().min(1).max(240),
  durationDays: z.number().int().min(1).max(120),
  makkahNights: z.number().int().min(0).max(90),
  madinahNights: z.number().int().min(0).max(90),
  gatewayCode: z.string().min(2).max(8),
  arrivalAirportCode: z.string().min(2).max(8),
  returnAirportCode: z.string().min(2).max(8).nullable(),
  sectorSummary: z.string().min(1).max(120),
  airlineName: z.string().min(1).max(120),
  airlineIataCode: z.string().min(2).max(3).nullable(),
  outboundFlight: z
    .object({
      flightNumber: z.string().min(1).max(32),
      departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      departureTime: z.string().max(32).nullable(),
      arrivalTime: z.string().max(32).nullable(),
      baggage: z.string().max(160).nullable(),
      mealIncluded: z.boolean(),
      isDirect: z.boolean(),
    })
    .nullable(),
  returnFlight: z
    .object({
      flightNumber: z.string().min(1).max(32),
      departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      departureTime: z.string().max(32).nullable(),
      arrivalTime: z.string().max(32).nullable(),
      baggage: z.string().max(160).nullable(),
    })
    .nullable(),
  seatsAvailable: z.number().int().min(0).max(2000),
  makkahHotel: z.object({
    name: z.string().min(1).max(200),
    stars: z.number().min(0).max(7).nullable(),
    distanceMeters: z.number().int().min(0).max(50_000).nullable(),
    isShuttle: z.boolean(),
    road: z.string().max(160).nullable(),
  }),
  madinahHotel: z
    .object({
      name: z.string().min(1).max(200),
      stars: z.number().min(0).max(7).nullable(),
      distanceMeters: z.number().int().min(0).max(50_000).nullable(),
      isShuttle: z.boolean(),
      road: z.string().max(160).nullable(),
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
  vendorExternalRef: z.string().min(1).max(160),
  upstreamSource: z.string().max(64).nullable(),
  category: z.enum([
    "umrah",
    "ksa_one_way",
    "uae_one_way",
    "gulf_other",
    "uk_other",
  ]),
  isRoundTrip: z.boolean(),
  originCode: z.string().min(2).max(8),
  destinationCode: z.string().min(2).max(8),
  sector: z.string().min(3).max(64),
  airlineName: z.string().min(1).max(120),
  airlineIataCode: z.string().min(2).max(3).nullable(),
  outboundFlightNumber: z.string().min(1).max(32),
  outboundDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  outboundTime: z.string().max(16).nullable(),
  returnFlightNumber: z.string().max(32).nullable(),
  returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  returnTime: z.string().max(16).nullable(),
  baggage: z.string().max(160).nullable(),
  mealIncluded: z.boolean(),
  seatsAvailable: z.number().int().min(0).max(2000),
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
  vendor: z.enum(["upsky", "saer", "tfctours", "jinnah"]),
  exportedAtIso: z.string().min(1),
  portalMeta: z
    .object({
      portalMarkupStrippedPkr: z.number().nonnegative().optional(),
      portalMarkupDetectedPkr: z.number().nonnegative().optional(),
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

const UMRAH_AIRPORTS = new Set(["JED", "MED"]);
const KSA_ONE_WAY_DESTS = new Set([
  "JED",
  "MED",
  "RUH",
  "DMM",
  "ELQ",
  "TUU",
  "AHB",
  "TIF",
  "YNB",
  "GIZ",
]);
const UAE_DESTS = new Set(["DXB", "SHJ", "AUH", "RKT"]);
const GULF_OTHER_DESTS = new Set(["MCT", "BAH", "KWI", "DOH", "SLL"]);

/**
 * Classifies SAER.PK group tickets into Al Ramlah Travels canonical categories (`E-079`).
 * Checks both destination and origin so inbound (`JED-LHE`) and KSA/UAE round-trips
 * (`LHE-RUH` RT, `DXB-LHE` OW) are classified cleanly instead of falling back to `uk_other`.
 */
export function classifySaerTicketCategory(
  destinationCode: string,
  isRoundTrip: boolean,
  originCode?: string,
): "umrah" | "ksa_one_way" | "uae_one_way" | "gulf_other" | "uk_other" {
  const dest = normalizeCityCode(destinationCode).toUpperCase();
  const orig = originCode ? normalizeCityCode(originCode).toUpperCase() : "";
  if (isRoundTrip && (UMRAH_AIRPORTS.has(dest) || UMRAH_AIRPORTS.has(orig))) {
    return "umrah";
  }
  if (KSA_ONE_WAY_DESTS.has(dest) || KSA_ONE_WAY_DESTS.has(orig)) {
    return "ksa_one_way";
  }
  if (UAE_DESTS.has(dest) || UAE_DESTS.has(orig)) {
    return "uae_one_way";
  }
  if (GULF_OTHER_DESTS.has(dest) || GULF_OTHER_DESTS.has(orig)) {
    return "gulf_other";
  }
  return "uk_other";
}

function normalizePositiveNetPkr(val: number | null | undefined): number | null {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) {
    return null;
  }
  return Math.round(val);
}

function extractAirlineIataCode(
  code: string | null | undefined,
  name: string | null | undefined,
  flightNumber?: string | null | undefined,
): string | null {
  const fromFlight = extractAirlineIataFromFlightNumber(flightNumber);
  if (/^[A-Z0-9]{2,3}$/.test(fromFlight)) return fromFlight;
  const codeNorm = normalizeAirlineCode(code);
  if (/^[A-Z0-9]{2,3}$/.test(codeNorm)) return codeNorm;
  const nameNorm = normalizeAirlineCode(name);
  if (/^[A-Z0-9]{2,3}$/.test(nameNorm)) return nameNorm;
  return null;
}

function computeStablePackageExternalRef(
  pkg: NormalizedUmrahOption,
  flightIdOrKey: string,
  seenRefs: Set<string>,
): string {
  const alreadyHashed = /^[^#]+#[0-9a-f]{12}(?:~\d+)?$/i.test(pkg.packageId);
  const isPositional = /#\d+$/.test(pkg.packageId);
  let baseRef: string;
  if (alreadyHashed || (pkg.mode === "without_flight" && !isPositional)) {
    baseRef = `saer:${pkg.packageId}`;
  } else if (pkg.mode === "all_flights" && !isPositional && pkg.packageId.includes("#")) {
    baseRef = `saer:${pkg.packageId}`;
  } else {
    const legsKey = pkg.hotels
      .map(
        (h) =>
          `${h.city.trim().toLowerCase()}:${h.name.trim().toLowerCase().replace(/\s+/g, " ")}:${h.nights}`,
      )
      .join(",");
    const normKey = [
      flightIdOrKey.trim(),
      pkg.packageName.trim().toLowerCase().replace(/\s+/g, " "),
      String(pkg.makkahNights),
      String(pkg.madinahNights),
      legsKey,
    ].join("|");
    const hash12 = createHash("sha256").update(normKey).digest("hex").slice(0, 12);
    baseRef = `saer:${pkg.flightId || flightIdOrKey}#${hash12}`;
  }

  baseRef = baseRef.slice(0, 154);
  let candidate = baseRef;
  if (seenRefs.has(candidate)) {
    let suffix = 2;
    while (seenRefs.has(`${baseRef}~${suffix}`.slice(0, 160))) {
      suffix++;
    }
    candidate = `${baseRef}~${suffix}`.slice(0, 160);
  }
  seenRefs.add(candidate);
  return candidate;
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
    const name = h.name.trim().replace(/\s+/g, " ");
    if (!name || isPlaceholderOrCompoundHotelName(name)) continue;

    let city: "makkah" | "madinah" | null = null;
    if (/makkah|mecca|makka/i.test(h.city)) {
      city = "makkah";
    } else if (/madinah|madina|medina/i.test(h.city)) {
      city = "madinah";
    }
    if (!city) continue;

    const codeSlug = h.code?.trim();
    const candidateRef = (
      codeSlug ? `saer-hotel:${codeSlug}` : `saer-hotel:${key}`
    ).slice(0, 160);
    let vendorHotelRef = candidateRef;
    if (seenRefs.has(vendorHotelRef)) {
      const altBase = `saer-hotel:${key}`.slice(0, 152);
      vendorHotelRef = altBase;
      let suffix = 2;
      while (seenRefs.has(vendorHotelRef)) {
        vendorHotelRef = `${altBase}~${suffix++}`.slice(0, 160);
      }
    }
    seenRefs.add(vendorHotelRef);

    const parsedStars = parseHotelStars(h.hotel_type);
    const stars =
      parsedStars !== null && Number.isFinite(parsedStars)
        ? Math.min(7, Math.max(0, parsedStars))
        : null;

    mapped.push({
      vendorHotelRef,
      name: name.slice(0, 200),
      city,
      stars,
      distanceMeters: normalizeDistanceMeters(h.distance_meters),
      isShuttle: h.shuttle === true,
      road: h.road?.trim() ? h.road.trim().slice(0, 160) : null,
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
  portalMarkupDetectedPkr?: number;
  rawAlreadyNet?: boolean;
  exportedAtIso?: string;
  groupByFlightMatrix?: boolean;
  deduplicatePhysicalFlights?: boolean;
  calculatorCatalog?: AlRamlahVendorSyncCalculatorCatalogV2;
}

function clampStars(stars: number | null | undefined): number | null {
  if (stars === null || stars === undefined || !Number.isFinite(stars)) return null;
  return Math.min(7, Math.max(0, stars));
}

function clampIntRange(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, Math.round(val)));
}

/**
 * Builds and Zod-validates an agency-internal `al-ramlah-vendor-sync/v2` batch payload
 * covering Full Umrah (`all_flights`), Land (`without_flight`), and Group Air Tickets (`OD-07`).
 * Preserves `<= 0` / missing wholesale net tiers strictly as `null` ("On Request" per `CONST-DOM-01`).
 */
export function buildAlRamlahVendorSyncV2(
  input: BuildAlRamlahVendorSyncV2Input,
): AlRamlahVendorSyncPayloadV2 {
  const seenPackageRefs = new Set<string>();
  const primaryPhysicalFlightByKey = new Map<string, string>();
  const mappedPackages: AlRamlahVendorSyncPayloadV2["packages"] = [];

  for (const pkg of input.packages ?? []) {
    const isLandOnly = pkg.mode === "without_flight";
    const packageMode = isLandOnly ? "land_only" : "with_flight";
    const upstreamSource = isLandOnly ? "saer-without-flight" : "saer-all-flights";

    if (input.deduplicatePhysicalFlights === true && !isLandOnly && pkg.physicalFlightKey) {
      const winnerFlightId = primaryPhysicalFlightByKey.get(pkg.physicalFlightKey);
      if (winnerFlightId && winnerFlightId !== pkg.flightId) {
        continue;
      }
      if (!winnerFlightId) {
        primaryPhysicalFlightByKey.set(pkg.physicalFlightKey, pkg.flightId);
      }
    }

    const gatewayCode = (
      isLandOnly
        ? "OWN"
        : normalizeCityCode(pkg.departureAirportCode || pkg.departureCity) || "OWN"
    )
      .toUpperCase()
      .slice(0, 8);
    const arrivalAirportCode = (
      normalizeCityCode(pkg.arrivalAirportCode || pkg.arrivalCity) || "JED"
    )
      .toUpperCase()
      .slice(0, 8);
    const rawReturnOrig = pkg.returnAirportOriginCode
      ? normalizeCityCode(pkg.returnAirportOriginCode).toUpperCase().slice(0, 8)
      : null;
    const returnAirportCode =
      rawReturnOrig && rawReturnOrig.length >= 2 ? rawReturnOrig : null;

    if (gatewayCode.length < 2 || arrivalAirportCode.length < 2) {
      logger.warn("Skipped SAER package row with invalid airport code", {
        packageId: pkg.packageId,
        gatewayCode,
        arrivalAirportCode,
      });
      continue;
    }

    const outboundDate = normalizeIsoDate(pkg.departureDate) || pkg.departureDate.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(outboundDate)) {
      logger.warn("Skipped SAER package row with invalid departure date", {
        packageId: pkg.packageId,
        departureDate: pkg.departureDate,
      });
      continue;
    }
    const rawReturnDate = pkg.returnDate
      ? normalizeIsoDate(pkg.returnDate) || pkg.returnDate.slice(0, 10)
      : null;
    const returnDate =
      rawReturnDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(rawReturnDate) &&
      rawReturnDate >= outboundDate
        ? rawReturnDate
        : null;

    const flightIdOrKey =
      pkg.flightId?.trim() ||
      `${pkg.airlineCode || pkg.airline}:${pkg.flightNumberOut}:${outboundDate}`;
    const transportTag = (pkg.includesTransport ?? true) ? "tr1" : "tr0";
    const flightGroupKey = (
      isLandOnly
        ? [
            "saer",
            "land",
            outboundDate,
            returnDate ?? "flex",
            `${arrivalAirportCode}-${returnAirportCode ?? arrivalAirportCode}`,
            `${clampIntRange(pkg.makkahNights, 0, 90)}-${clampIntRange(pkg.madinahNights, 0, 90)}`,
            transportTag,
          ].join(":")
        : `saer:flight:${flightIdOrKey}`
    ).slice(0, 160);

    const makkahLeg = pkg.hotels.find((h) => /makkah|mecca|makka/i.test(h.city));
    const madinahLeg = pkg.hotels.find((h) => /madinah|madina|medina/i.test(h.city));
    const madinahName = (pkg.madinahHotelName ?? madinahLeg?.name ?? "").trim();

    const outboundFlightNum = normalizeFlightNumber(
      pkg.flightNumberOut || pkg.airlineCode || "TBA",
      pkg.airlineCode,
      pkg.airline,
    ).slice(0, 32);
    const returnFlightNum = pkg.flightNumberReturn
      ? normalizeFlightNumber(
          pkg.flightNumberReturn,
          pkg.airlineCode,
          pkg.airline,
        ).slice(0, 32)
      : null;

    const candidatePackage: AlRamlahVendorSyncPackageV2 = {
      vendorExternalRef: computeStablePackageExternalRef(
        pkg,
        flightIdOrKey,
        seenPackageRefs,
      ),
      flightGroupKey,
      upstreamSource,
      packageMode,
      title: (pkg.packageName.trim() || `${pkg.packageDays} Days Umrah Package`).slice(
        0,
        240,
      ),
      durationDays: clampIntRange(pkg.packageDays, 1, 120),
      makkahNights: clampIntRange(pkg.makkahNights, 0, 90),
      madinahNights: clampIntRange(pkg.madinahNights, 0, 90),
      gatewayCode,
      arrivalAirportCode,
      returnAirportCode,
      sectorSummary: buildPackageSectorSummary(
        pkg,
        gatewayCode,
        arrivalAirportCode,
        returnAirportCode,
      ).slice(0, 120),
      airlineName: (pkg.airline.trim() || "Airline").slice(0, 120),
      airlineIataCode: isLandOnly
        ? null
        : extractAirlineIataCode(pkg.airlineCode, pkg.airline, outboundFlightNum),
      outboundFlight: isLandOnly
        ? null
        : {
            flightNumber: outboundFlightNum || "TBA",
            departureDate: outboundDate,
            departureTime: extractHhMm(pkg.departureDatetime)?.slice(0, 32) ?? null,
            arrivalTime: extractHhMm(pkg.arrivalDatetime)?.slice(0, 32) ?? null,
            baggage: pkg.baggageOutbound ? pkg.baggageOutbound.slice(0, 160) : null,
            mealIncluded: Boolean(pkg.mealIncluded),
            isDirect: /non[-\s]?stop|direct/i.test(pkg.flightType),
          },
      returnFlight:
        isLandOnly || !returnDate || !returnFlightNum
          ? null
          : {
              flightNumber: returnFlightNum,
              departureDate: returnDate,
              departureTime: extractHhMm(pkg.returnDatetime)?.slice(0, 32) ?? null,
              arrivalTime: extractHhMm(pkg.returnArrivalDatetime)?.slice(0, 32) ?? null,
              baggage: (pkg.baggageReturn ?? pkg.baggageOutbound)
                ? (pkg.baggageReturn ?? pkg.baggageOutbound)!.slice(0, 160)
                : null,
            },
      seatsAvailable: clampIntRange(pkg.seatsAvailable, 0, 2000),
      makkahHotel: {
        name: (pkg.makkahHotelName ?? makkahLeg?.name ?? "Makkah Hotel")
          .trim()
          .slice(0, 200),
        stars: clampStars(
          pkg.makkahStars ??
            parseHotelStars(pkg.makkahHotelType ?? makkahLeg?.hotelType),
        ),
        distanceMeters: normalizeDistanceMeters(
          pkg.makkahDistanceMeters ?? makkahLeg?.distanceMeters ?? null,
        ),
        isShuttle: (pkg.makkahShuttle ?? makkahLeg?.shuttle) === true,
        road: (pkg.makkahRoad ?? makkahLeg?.road)?.trim()?.slice(0, 160) || null,
      },
      madinahHotel: madinahName
        ? {
            name: madinahName.slice(0, 200),
            stars: clampStars(
              pkg.madinahStars ??
                parseHotelStars(pkg.madinahHotelType ?? madinahLeg?.hotelType),
            ),
            distanceMeters: normalizeDistanceMeters(
              pkg.madinahDistanceMeters ?? madinahLeg?.distanceMeters ?? null,
            ),
            isShuttle: (pkg.madinahShuttle ?? madinahLeg?.shuttle) === true,
            road: (pkg.madinahRoad ?? madinahLeg?.road)?.trim()?.slice(0, 160) || null,
          }
        : null,
      includesVisa: true,
      includesTransport: pkg.includesTransport ?? true,
      includesZiyarat: pkg.family.ziyaratPerTravellerPkr > 0,
      trueNetPkr: {
        sharing: normalizePositiveNetPkr(pkg.tiers.sharing.saerNetPkr),
        quint: normalizePositiveNetPkr(
          pkg.tiers.quint?.saerNetPkr ?? pkg.quintNetPkr,
        ),
        quad: normalizePositiveNetPkr(pkg.tiers.quad.saerNetPkr),
        triple: normalizePositiveNetPkr(pkg.tiers.triple.saerNetPkr),
        double: normalizePositiveNetPkr(pkg.tiers.double.saerNetPkr),
        childWithoutBed: normalizePositiveNetPkr(pkg.childWithoutBedNetPkr),
        infant: normalizePositiveNetPkr(pkg.infantNetPkr),
      },
    };

    const validatedRow = AlRamlahVendorSyncPackageV2Schema.safeParse(candidatePackage);
    if (!validatedRow.success) {
      logger.warn("Skipped invalid mapped SAER package row in vendor-sync v2", {
        packageId: pkg.packageId,
        issue: validatedRow.error.issues[0]?.message ?? "package validation failed",
      });
      continue;
    }
    mappedPackages.push(validatedRow.data);
  }

  const mappedTickets: AlRamlahVendorSyncPayloadV2["tickets"] = [];
  for (const ticket of input.tickets ?? []) {
    const adultNet = normalizePositiveNetPkr(ticket.saerAdultNetPkr);
    if (adultNet === null) continue;

    const originCode = (
      normalizeCityCode(ticket.originCode) || ticket.originCode
    )
      .trim()
      .toUpperCase()
      .slice(0, 8);
    const destinationCode = (
      normalizeCityCode(ticket.destinationCode) || ticket.destinationCode
    )
      .trim()
      .toUpperCase()
      .slice(0, 8);
    if (originCode.length < 2 || destinationCode.length < 2) continue;

    const outboundDate =
      normalizeIsoDate(ticket.departureDate) || ticket.departureDate.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(outboundDate)) {
      logger.warn("Skipped SAER ticket row with invalid departure date", {
        ticketId: ticket.ticketId,
        departureDate: ticket.departureDate,
      });
      continue;
    }
    const rawReturnDate = ticket.returnDate
      ? normalizeIsoDate(ticket.returnDate) || ticket.returnDate.slice(0, 10)
      : null;
    const returnDate =
      rawReturnDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(rawReturnDate) &&
      rawReturnDate >= outboundDate
        ? rawReturnDate
        : null;
    const isRoundTrip = Boolean(returnDate);

    const outboundFlightNum = normalizeFlightNumber(
      ticket.flightNumberOut || ticket.airlineCode || "TBA",
      ticket.airlineCode,
      ticket.airline,
    ).slice(0, 32);
    const returnFlightNum =
      isRoundTrip && ticket.flightNumberReturn
        ? normalizeFlightNumber(
            ticket.flightNumberReturn,
            ticket.airlineCode,
            ticket.airline,
          ).slice(0, 32)
        : null;

    const sector = (ticket.sector || `${originCode}-${destinationCode}`)
      .trim()
      .slice(0, 64);

    const candidateTicket: z.infer<typeof AlRamlahVendorSyncTicketV2Schema> = {
      vendorExternalRef: `saer-tix:${ticket.ticketId}`.slice(0, 160),
      upstreamSource: "saer-agency",
      category: classifySaerTicketCategory(destinationCode, isRoundTrip, originCode),
      isRoundTrip,
      originCode,
      destinationCode,
      sector: sector.length >= 3 ? sector : `${originCode}-${destinationCode}`,
      airlineName: (ticket.airline.trim() || "Airline").slice(0, 120),
      airlineIataCode: extractAirlineIataCode(
        ticket.airlineCode,
        ticket.airline,
        outboundFlightNum,
      ),
      outboundFlightNumber: outboundFlightNum || "TBA",
      outboundDate,
      outboundTime: extractHhMm(ticket.outboundTime)?.slice(0, 16) ?? null,
      returnFlightNumber: returnFlightNum,
      returnDate,
      returnTime: isRoundTrip ? (extractHhMm(ticket.returnTime)?.slice(0, 16) ?? null) : null,
      baggage: ticket.baggage ? ticket.baggage.slice(0, 160) : null,
      mealIncluded: Boolean(ticket.mealIncluded),
      seatsAvailable: clampIntRange(ticket.seatsAvailable, 0, 2000),
      trueNetPkr: {
        adult: adultNet,
        child: normalizePositiveNetPkr(ticket.saerChildNetPkr),
        infant: normalizePositiveNetPkr(ticket.infantNetPkr),
      },
    };

    const validatedTicket = AlRamlahVendorSyncTicketV2Schema.safeParse(candidateTicket);
    if (!validatedTicket.success) {
      logger.warn("Skipped invalid mapped SAER ticket row in vendor-sync v2", {
        ticketId: ticket.ticketId,
        issue: validatedTicket.error.issues[0]?.message ?? "ticket validation failed",
      });
      continue;
    }
    mappedTickets.push(validatedTicket.data);
  }

  const hasMarkupMeta =
    input.portalMarkupDetectedPkr !== undefined ||
    input.portalMarkupStrippedPkr !== undefined;
  const detectedMarkup = hasMarkupMeta
    ? Math.max(
        0,
        Math.round(
          input.portalMarkupDetectedPkr ??
            input.portalMarkupStrippedPkr ??
            0,
        ),
      )
    : undefined;
  const rawAlreadyNet = input.rawAlreadyNet ?? isSaerRawAlreadyNet();
  const portalMeta =
    detectedMarkup !== undefined
      ? {
          portalMarkupDetectedPkr: detectedMarkup,
          portalMarkupStrippedPkr: rawAlreadyNet ? 0 : detectedMarkup,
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
    (host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      host === "::1");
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
