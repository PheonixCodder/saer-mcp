import { createHash } from "node:crypto";
import { z } from "zod";
import { loadAlRamlahSyncConfig } from "../auth-vault.js";
import {
  detectOrSimilarHotelName,
  extractAirlineIataFromFlightNumber,
  extractHhMm,
  extractSaerPortalHash,
  extractSaerUpstreamTicketId,
  isGenericPlaceholderHotelName,
  isValidIsoCalendarDate,
  normalizeAirlineCode,
  normalizeBaggageText,
  normalizeCityCode,
  normalizeDistanceMeters,
  normalizeFlightNumber,
  normalizeIsoDate,
  parseHotelStars,
  resolveSaerPortalUpstreamSource,
  sanitizeHotelUrl,
} from "../domain/aliases.js";
import { isSaerRawAlreadyNet } from "../domain/pricing.js";
import type {
  FlightSegmentDraft,
  NormalizedUmrahOption,
} from "../domain/ranking.js";
import { logger, redactSecrets } from "../logger.js";
import { getTodayPktIsoDate } from "../platform.js";
import {
  SAER_EXPECTED_PACKAGE_DISCOUNT_PKR,
  SAER_EXPECTED_ROE_PKR_PER_SAR,
  type DiscountCanarySnapshot,
  type FlightBoardHotelMeta,
  type HotelStayTariffEntry,
  type HotelStaysTariffSnapshot,
} from "../site/packages.js";
import type {
  NormalizedGroupTicket,
  QuarantinedSaerItem,
} from "../site/tickets.js";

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
        ? [
            "Return Air Ticket",
            "Umrah Visa",
            "Makkah & Madinah Hotels",
            "Ground Transport",
          ]
        : ["Umrah Visa", "Makkah & Madinah Hotels", "Ground Transport"],
  };
}

export const MAX_HOTEL_NAME_LEN = 160;
export const SAER_FULFILLMENT_WARNING =
  "Prepaid wallet only (credit_limit: 0); Umrah seats are NOT held on order creation until manual WhatsApp hotel confirmation + send-to-desk.";

/**
 * Collapses whitespace and safely trims upstream hotel names to `<= 160` characters
 * before schema validation so verbose SAER hotel names never trigger HTTP 400 batch rejections (`MCP-14`).
 */
export function truncateHotelName(
  name: string,
  maxLen: number = MAX_HOTEL_NAME_LEN,
): string {
  const normalized = name.trim().replace(/\s+/g, " ");
  if (normalized.length <= maxLen) return normalized;
  return normalized.slice(0, maxLen).trim();
}

const isoCalendarDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Format: YYYY-MM-DD")
  .refine(
    isValidIsoCalendarDate,
    "Must be a real Gregorian calendar date (YYYY-MM-DD)",
  );

const iataAirportCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(
    /^[A-Z]{3}$/,
    "Airport code must be a 3-letter IATA code (e.g. LHE, JED, MED)",
  );

const nullableIataAirportCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .refine(
    (v) => v === null || /^[A-Z]{3}$/.test(v),
    "Airport code must be a 3-letter IATA code (e.g. JED, MED, DXB)",
  );

const PositiveNetOrNullSchema = z
  .number()
  .finite()
  .positive()
  .max(500_000_000)
  .nullable();

const NullableNonNegativeNetPkrSchema = z
  .number()
  .finite()
  .min(0)
  .max(500_000_000)
  .nullable();

const vendorSyncDistanceMetersSchema = z
  .number()
  .int()
  .min(0)
  .max(50_000)
  .nullable()
  .transform((v) => (v !== null && v < 50 ? null : v));

const nullableAirlineCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .refine(
    (v) => v === null || /^[A-Z0-9]{2,3}$/.test(v),
    "Airline code must be 2–3 alphanumeric IATA/ICAO characters",
  );

const nullableHhMmTimeSchema = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .refine(
    (v) => v === null || /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(v),
    "Time must be 24-hour HH:MM",
  );

const upstreamRefsRecordSchema = z.record(
  z.string().trim().min(1).max(64),
  z.string().trim().max(1024),
);

export const AlRamlahVendorSyncAuthHealthV2_1Schema = z.object({
  authenticated: z.boolean(),
  authMode: z.enum([
    "none",
    "session_cookie",
    "bearer_jwt",
    "totp_seed",
    "totp_manual_24h",
    "cdp_session",
  ]),
  sessionExpiresAtIso: z
    .string()
    .trim()
    .min(1)
    .nullable()
    .optional()
    .default(null),
  requiresOperatorLogin: z.boolean().optional().default(false),
  cooldownActive: z.boolean().optional().default(false),
  cooldownUntilIso: z
    .string()
    .trim()
    .min(1)
    .nullable()
    .optional()
    .default(null),
  reason: z.string().trim().max(500).nullable().optional().default(null),
});

export type AlRamlahVendorSyncAuthHealthV2_1 = z.infer<
  typeof AlRamlahVendorSyncAuthHealthV2_1Schema
>;

export const AlRamlahVendorSyncPricingModelV2_1Schema = z.object({
  priceBasis: z.enum(["b2b_net", "commission_gross", "public_retail"]),
  supportsCommissionDeduction: z.boolean().optional().default(false),
  commissionAppliedPkr: z
    .number()
    .finite()
    .min(0)
    .max(500_000)
    .optional()
    .default(0),
  portalMarkupDetectedPkr: z.number().finite().nullable().optional().default(null),
  portalMarkupStrippedPkr: z.number().finite().nullable().optional().default(null),
  preDeductedDiscountPkr: z.number().finite().nullable().optional().default(null),
});

export type AlRamlahVendorSyncPricingModelV2_1 = z.infer<
  typeof AlRamlahVendorSyncPricingModelV2_1Schema
>;

export const AlRamlahVendorSyncFulfillmentPolicyV2_1Schema = z.object({
  supplierTier: z.enum(["direct", "consolidator", "reseller"]),
  seatFulfillmentMode: z.enum([
    "held_allotment",
    "prepaid_unheld",
    "on_request",
  ]),
  holdTtlMinutes: z
    .number()
    .int()
    .min(0)
    .max(43_200)
    .nullable()
    .optional()
    .default(null),
  bankSettlementReady: z.boolean().optional().default(true),
  warnings: z
    .array(z.string().trim().min(1).max(300))
    .max(50)
    .optional()
    .default([]),
});

export type AlRamlahVendorSyncFulfillmentPolicyV2_1 = z.infer<
  typeof AlRamlahVendorSyncFulfillmentPolicyV2_1Schema
>;

export const AlRamlahVendorSyncDiscountCanaryV2_1Schema = z.object({
  checked: z.boolean(),
  checkedAtIso: z.string().trim().min(1).nullable().optional().default(null),
  discountGroupId: z.string().trim().max(120).nullable().optional().default(null),
  expectedPackageDiscountPkr: z
    .number()
    .finite()
    .nullable()
    .optional()
    .default(null),
  observedPackageDiscountPkr: z
    .number()
    .finite()
    .nullable()
    .optional()
    .default(null),
  expectedTicketDiscountPkr: z
    .number()
    .finite()
    .nullable()
    .optional()
    .default(null),
  observedTicketDiscountPkr: z
    .number()
    .finite()
    .nullable()
    .optional()
    .default(null),
  observedRoePkrPerSar: z
    .number()
    .finite()
    .positive()
    .max(10_000)
    .nullable()
    .optional()
    .default(null),
  drifted: z.boolean().optional().default(false),
  note: z.string().trim().max(500).nullable().optional().default(null),
});

export type AlRamlahVendorSyncDiscountCanaryV2_1 = z.infer<
  typeof AlRamlahVendorSyncDiscountCanaryV2_1Schema
>;

export const AlRamlahVendorSyncFlightSegmentV2_1Schema = z.object({
  leg: z.number().int().min(1).max(6),
  carrierIata: nullableAirlineCodeSchema.optional().default(null),
  flightNumber: z.string().trim().min(1).max(32),
  originCode: iataAirportCodeSchema,
  destinationCode: iataAirportCodeSchema,
  departureDate: isoCalendarDateSchema,
  departureTime: nullableHhMmTimeSchema.optional().default(null),
  arrivalDate: isoCalendarDateSchema.nullable().optional().default(null),
  arrivalTime: nullableHhMmTimeSchema.optional().default(null),
  arrivesNextDay: z.boolean().optional().default(false),
  equipment: z.string().trim().max(64).nullable().optional().default(null),
});

export type AlRamlahVendorSyncFlightSegmentV2_1 = z.infer<
  typeof AlRamlahVendorSyncFlightSegmentV2_1Schema
>;

export const AlRamlahVendorSyncQuarantinedItemV2_1Schema = z.object({
  itemKind: z.enum(["umrah_package", "group_ticket", "catalog_rate"]),
  vendorExternalRef: z.string().trim().min(1).max(160),
  reason: z.string().trim().min(1).max(300),
});

export type AlRamlahVendorSyncQuarantinedItemV2_1 = z.infer<
  typeof AlRamlahVendorSyncQuarantinedItemV2_1Schema
>;

export const AlRamlahVendorSyncHotelStayV2Schema = z.object({
  leg: z.number().int().min(1).max(10),
  city: z.enum(["makkah", "madinah"]),
  hotelName: z.string().trim().min(1).max(MAX_HOTEL_NAME_LEN),
  vendorHotelRef: z.string().trim().max(160).nullable().optional(),
  stars: z.number().finite().min(0).max(7).nullable().optional(),
  distanceMeters: vendorSyncDistanceMetersSchema.optional(),
  isShuttle: z.boolean().optional(),
  orSimilar: z.boolean().optional(),
  nights: z.number().int().min(0).max(90),
  checkInDate: isoCalendarDateSchema.nullable().optional(),
  checkOutDate: isoCalendarDateSchema.nullable().optional(),
  mealPlan: z.string().trim().max(64).nullable().optional(),
});

export type AlRamlahVendorSyncHotelStayV2 = z.infer<
  typeof AlRamlahVendorSyncHotelStayV2Schema
>;

export const AlRamlahVendorSyncHotelV2Schema = z.object({
  name: z.string().trim().min(1).max(MAX_HOTEL_NAME_LEN),
  stars: z.number().finite().min(0).max(7).nullable(),
  distanceMeters: vendorSyncDistanceMetersSchema,
  isShuttle: z.boolean(),
  road: z.string().trim().max(160).nullable().optional().default(null),
  orSimilar: z.boolean().optional(),
  googleMapsUrl: z.string().trim().max(2048).nullable().optional(),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  vendorHotelRef: z.string().trim().max(160).nullable().optional(),
});

export type AlRamlahVendorSyncHotelV2 = z.infer<
  typeof AlRamlahVendorSyncHotelV2Schema
>;

export const AlRamlahVendorSyncHotelOptionV2Schema = z.object({
  optionRef: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(240),
  makkahNights: z.number().int().min(0).max(90),
  madinahNights: z.number().int().min(0).max(90),
  makkahHotel: AlRamlahVendorSyncHotelV2Schema,
  madinahHotel: AlRamlahVendorSyncHotelV2Schema.nullable(),
  stays: z.array(AlRamlahVendorSyncHotelStayV2Schema).max(10).optional(),
  hotelMealPlan: z.string().trim().max(64).nullable().optional(),
  upstreamRefs: upstreamRefsRecordSchema.optional(),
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

export const AlRamlahVendorSyncPackageV2Schema = z
  .object({
    vendorExternalRef: z.string().trim().min(1).max(160),
    flightGroupKey: z.string().trim().min(1).max(160),
    upstreamSource: z.string().trim().max(64).nullable(),
    upstreamRefs: upstreamRefsRecordSchema.optional(),
    packageMode: z.enum(["with_flight", "land_only"]),
    isLandOnly: z.boolean().optional(),
    citySequence: z
      .enum([
        "makkah_madinah",
        "madinah_makkah",
        "makkah_madinah_makkah",
        "madinah_makkah_madinah",
        "makkah_only",
        "madinah_only",
      ])
      .nullable()
      .optional(),
    title: z.string().trim().min(1).max(240),
    durationDays: z.number().int().min(1).max(120),
    makkahNights: z.number().int().min(0).max(90),
    madinahNights: z.number().int().min(0).max(90),
    gatewayCode: iataAirportCodeSchema,
    arrivalAirportCode: iataAirportCodeSchema,
    returnAirportCode: nullableIataAirportCodeSchema,
    sectorSummary: z.string().trim().min(1).max(120),
    airlineName: z.string().trim().min(1).max(120),
    airlineIataCode: nullableAirlineCodeSchema,
    outboundFlight: z
      .object({
        flightNumber: z.string().trim().min(1).max(64),
        departureDate: isoCalendarDateSchema,
        departureTime: z.string().trim().max(32).nullable(),
        arrivalTime: z.string().trim().max(32).nullable(),
        arrivesNextDay: z.boolean().optional(),
        baggage: z.string().trim().max(160).nullable(),
        baggageKg: z.number().int().min(0).max(200).nullable().optional(),
        mealIncluded: z.boolean().nullable().optional().default(null),
        isDirect: z.boolean(),
        stops: z.number().int().min(0).max(3).optional(),
        viaAirportCode: nullableIataAirportCodeSchema.optional(),
        segments: z
          .array(AlRamlahVendorSyncFlightSegmentV2_1Schema)
          .max(6)
          .optional(),
      })
      .nullable(),
    returnFlight: z
      .object({
        flightNumber: z.string().trim().min(1).max(64),
        departureDate: isoCalendarDateSchema,
        departureTime: z.string().trim().max(32).nullable(),
        arrivalTime: z.string().trim().max(32).nullable(),
        arrivesNextDay: z.boolean().optional(),
        baggage: z.string().trim().max(160).nullable(),
        baggageKg: z.number().int().min(0).max(200).nullable().optional(),
        isDirect: z.boolean().optional(),
        stops: z.number().int().min(0).max(3).optional(),
        viaAirportCode: nullableIataAirportCodeSchema.optional(),
        segments: z
          .array(AlRamlahVendorSyncFlightSegmentV2_1Schema)
          .max(6)
          .optional(),
      })
      .nullable(),
    isDirect: z.boolean().optional(),
    stops: z.number().int().min(0).max(3).optional(),
    viaAirportCode: nullableIataAirportCodeSchema.optional(),
    seatsAvailable: z.number().int().min(0).max(2000),
    seatsPlus: z.boolean().optional(),
    seatsEstimated: z.boolean().optional(),
    makkahHotel: AlRamlahVendorSyncHotelV2Schema,
    madinahHotel: AlRamlahVendorSyncHotelV2Schema.nullable(),
    stays: z.array(AlRamlahVendorSyncHotelStayV2Schema).max(10).optional(),
    hotelMealPlan: z.string().trim().max(64).nullable().optional(),
    inFlightMealIncluded: z.boolean().nullable().optional(),
    includesVisa: z.boolean(),
    includesTransport: z.boolean(),
    includesZiyarat: z.boolean(),
    giftedInclusions: z
      .array(z.string().trim().min(1).max(160))
      .max(20)
      .optional(),
    trueNetPkr: z.object({
      sharing: PositiveNetOrNullSchema,
      quint: PositiveNetOrNullSchema,
      quad: PositiveNetOrNullSchema,
      triple: PositiveNetOrNullSchema,
      double: PositiveNetOrNullSchema,
      childWithoutBed: PositiveNetOrNullSchema,
      infant: PositiveNetOrNullSchema,
    }),
    hotelOptions: z
      .array(AlRamlahVendorSyncHotelOptionV2Schema)
      .max(2000)
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.outboundFlight &&
      data.returnFlight &&
      data.returnFlight.departureDate < data.outboundFlight.departureDate
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["returnFlight", "departureDate"],
        message: `returnFlight departureDate (${data.returnFlight.departureDate}) must be on or after outboundFlight departureDate (${data.outboundFlight.departureDate})`,
      });
    }
  });

export type AlRamlahVendorSyncPackageV2 = z.infer<
  typeof AlRamlahVendorSyncPackageV2Schema
>;

export const AlRamlahVendorSyncTicketV2Schema = z
  .object({
    vendorExternalRef: z.string().trim().min(1).max(160),
    upstreamSource: z.string().trim().max(64).nullable(),
    upstreamRefs: upstreamRefsRecordSchema.optional(),
    category: z.enum([
      "umrah",
      "ksa_one_way",
      "uae_one_way",
      "gulf_other",
      "uk_other",
    ]),
    isRoundTrip: z.boolean(),
    originCode: iataAirportCodeSchema,
    destinationCode: iataAirportCodeSchema,
    sector: z.string().trim().min(3).max(64),
    airlineName: z.string().trim().min(1).max(120),
    airlineIataCode: nullableAirlineCodeSchema,
    outboundFlightNumber: z.string().trim().min(1).max(64),
    outboundDate: isoCalendarDateSchema,
    outboundTime: z.string().trim().max(16).nullable(),
    outboundArrivesNextDay: z.boolean().optional(),
    returnFlightNumber: z.string().trim().max(64).nullable(),
    returnDate: isoCalendarDateSchema.nullable(),
    returnTime: z.string().trim().max(16).nullable(),
    returnArrivesNextDay: z.boolean().optional(),
    isDirect: z.boolean().optional(),
    stops: z.number().int().min(0).max(3).optional(),
    viaAirportCode: nullableIataAirportCodeSchema.optional(),
    outboundSegments: z
      .array(AlRamlahVendorSyncFlightSegmentV2_1Schema)
      .max(6)
      .optional(),
    returnSegments: z
      .array(AlRamlahVendorSyncFlightSegmentV2_1Schema)
      .max(6)
      .optional(),
    baggage: z.string().trim().max(160).nullable(),
    outboundBaggageKg: z.number().int().min(0).max(200).nullable().optional(),
    returnBaggageKg: z.number().int().min(0).max(200).nullable().optional(),
    mealIncluded: z.boolean().nullable().optional().default(null),
    seatsAvailable: z.number().int().min(0).max(2000),
    seatsPlus: z.boolean().optional(),
    seatsEstimated: z.boolean().optional(),
    adultOnly: z.boolean().optional(),
    allowsChildren: z.boolean().optional(),
    allowsInfants: z.boolean().optional(),
    infantPolicy: z.enum(["priced", "on_call", "not_allowed"]).optional(),
    trueNetPkr: z.object({
      adult: z.number().finite().positive().max(500_000_000),
      child: PositiveNetOrNullSchema,
      infant: PositiveNetOrNullSchema,
    }),
  })
  .superRefine((data, ctx) => {
    if (
      data.isRoundTrip &&
      (!data.returnDate || data.returnDate.trim() === "")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["returnDate"],
        message: "returnDate is required for round-trip tickets",
      });
    }
    if (data.returnDate && data.returnDate < data.outboundDate) {
      ctx.addIssue({
        code: "custom",
        path: ["returnDate"],
        message: `returnDate (${data.returnDate}) must be on or after outboundDate (${data.outboundDate})`,
      });
    }
  });

const NightlyRatesSarSchema = z.object({
  sharing: NullableNonNegativeNetPkrSchema.optional(),
  quint: NullableNonNegativeNetPkrSchema.optional(),
  quad: NullableNonNegativeNetPkrSchema.optional(),
  triple: NullableNonNegativeNetPkrSchema.optional(),
  double: NullableNonNegativeNetPkrSchema.optional(),
  room: NullableNonNegativeNetPkrSchema.optional(),
  hexa: NullableNonNegativeNetPkrSchema.optional(),
});

export const AlRamlahVendorSyncCalculatorCatalogV2Schema = z.object({
  hotels: z
    .array(
      z.object({
        vendorHotelRef: z.string().trim().min(1).max(160),
        name: z.string().trim().min(1).max(MAX_HOTEL_NAME_LEN),
        city: z.enum(["makkah", "madinah"]),
        stars: z.number().finite().min(0).max(7).nullable(),
        distanceMeters: vendorSyncDistanceMetersSchema,
        isShuttle: z.boolean(),
        road: z.string().trim().max(160).nullable().optional().default(null),
        orSimilar: z.boolean().optional(),
        googleMapsUrl: z.string().trim().max(2048).nullable().optional(),
        latitude: z.number().finite().min(-90).max(90).nullable().optional(),
        longitude: z.number().finite().min(-180).max(180).nullable().optional(),
        images: z.array(z.string().trim().min(1).max(2048)).max(20).optional(),
        currency: z.enum(["PKR", "SAR"]).optional(),
        roePkrPerSar: z
          .number()
          .finite()
          .positive()
          .max(10_000)
          .nullable()
          .optional(),
        validFrom: isoCalendarDateSchema.nullable().optional(),
        validUntil: isoCalendarDateSchema.nullable().optional(),
        mealPlan: z.string().trim().max(64).nullable().optional(),
        nightlyRatesSar: NightlyRatesSarSchema.optional(),
        sharingNetNightlyPkr: NullableNonNegativeNetPkrSchema.optional(),
        privateRoomNetNightlyPkr: NullableNonNegativeNetPkrSchema.optional(),
      }),
    )
    .max(1000)
    .optional(),
  visas: z
    .array(
      z.object({
        vendorVisaRef: z.string().trim().min(1).max(160),
        title: z.string().trim().min(1).max(200),
        includesTransport: z.boolean(),
        adultNetPkr: z.number().finite().positive().max(500_000_000),
        childNetPkr: PositiveNetOrNullSchema,
        infantNetPkr: PositiveNetOrNullSchema,
      }),
    )
    .max(100)
    .optional(),
  transports: z
    .array(
      z.object({
        vendorTransportRef: z.string().trim().min(1).max(160),
        vehicle: z.string().trim().min(1).max(160),
        route: z.string().trim().min(1).max(240),
        netPkr: z.number().finite().positive().max(500_000_000),
      }),
    )
    .max(500)
    .optional(),
});

export type AlRamlahVendorSyncCalculatorCatalogV2 = z.infer<
  typeof AlRamlahVendorSyncCalculatorCatalogV2Schema
>;

export const AlRamlahVendorSyncPortalMetaV2Schema = z.object({
  portalMarkupStrippedPkr: z.number().finite().optional(),
  portalMarkupDetectedPkr: z.number().finite().optional(),
  commissionAppliedPkr: z.number().finite().min(0).max(500_000).optional(),
  upskyCommissionAppliedPkr: z.number().finite().optional(),
  priceBasis: z
    .enum(["b2b_net", "commission_gross", "public_retail"])
    .optional(),
  warnings: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
});

export const AlRamlahVendorSyncReconciliationV2Schema = z.object({
  activePackageRefs: z
    .array(z.string().trim().min(1).max(160))
    .max(10_000)
    .optional(),
  activeTicketRefs: z
    .array(z.string().trim().min(1).max(160))
    .max(20_000)
    .optional(),
  scopeComplete: z.boolean().optional(),
  reconcileWithFlight: z.boolean().optional(),
  reconcileLandOnly: z.boolean().optional(),
  reconcileTickets: z.boolean().optional(),
  explicitEmptyPackageScope: z.boolean().optional(),
  explicitEmptyTicketScope: z.boolean().optional(),
  pagination: z
    .object({
      page: z.number().int().min(1),
      pageSize: z.number().int().min(1).max(10_000),
      totalPages: z.number().int().min(1).nullable().optional(),
      paginationReliable: z.boolean().optional(),
      total: z.number().int().min(0).nullable().optional(),
    })
    .optional(),
});

export type AlRamlahVendorSyncReconciliationV2 = z.infer<
  typeof AlRamlahVendorSyncReconciliationV2Schema
>;

export const AlRamlahVendorSyncPayloadV2_1Schema = z.object({
  schemaVersion: z.enum([
    "al-ramlah-vendor-sync/v2",
    "al-ramlah-vendor-sync/v2.1",
  ]),
  vendor: z.enum([
    "upsky",
    "rahimia",
    "skypass",
    "kpttravels",
    "jinnah",
    "saer",
    "tfctours",
    "travelnetwork",
  ]),
  exportedAtIso: z.string().trim().min(1),
  authHealth: AlRamlahVendorSyncAuthHealthV2_1Schema.optional(),
  pricingModel: AlRamlahVendorSyncPricingModelV2_1Schema.optional(),
  fulfillmentPolicy: AlRamlahVendorSyncFulfillmentPolicyV2_1Schema.optional(),
  discountCanary: AlRamlahVendorSyncDiscountCanaryV2_1Schema.optional(),
  portalMeta: AlRamlahVendorSyncPortalMetaV2Schema.optional(),
  churnedExternalIds: z
    .array(z.string().trim().min(1).max(160))
    .max(10_000)
    .optional(),
  failedIds: z
    .array(z.string().trim().min(1).max(160))
    .max(10_000)
    .optional(),
  quarantineWarnings: z
    .array(z.string().trim().min(1).max(300))
    .max(50)
    .optional(),
  quarantinedItems: z
    .array(AlRamlahVendorSyncQuarantinedItemV2_1Schema)
    .max(200)
    .optional(),
  packages: z.array(AlRamlahVendorSyncPackageV2Schema).max(5000),
  tickets: z.array(AlRamlahVendorSyncTicketV2Schema).max(5000),
  calculatorCatalog: AlRamlahVendorSyncCalculatorCatalogV2Schema.optional(),
  reconciliation: AlRamlahVendorSyncReconciliationV2Schema.optional(),
});

export type AlRamlahVendorSyncPayloadV2_1 = z.infer<
  typeof AlRamlahVendorSyncPayloadV2_1Schema
>;

/**
 * Backward-compatible schema & type aliases (`Spec 0070` emits `schemaVersion: "al-ramlah-vendor-sync/v2.1"`).
 */
export const AlRamlahVendorSyncPayloadV2Schema =
  AlRamlahVendorSyncPayloadV2_1Schema;
export type AlRamlahVendorSyncPayloadV2 = AlRamlahVendorSyncPayloadV2_1;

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
  "HAS",
  "ABT",
]);
const UAE_DESTS = new Set(["DXB", "SHJ", "AUH", "RKT", "AAN", "FJR"]);
const GULF_OTHER_DESTS = new Set(["MCT", "BAH", "KWI", "DOH", "SLL", "OHS"]);

/**
 * Classifies SAER.PK group tickets into Al Ramlah Travels canonical categories (`E-079`).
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

function deriveCitySequence(
  stays: readonly AlRamlahVendorSyncHotelStayV2[],
): AlRamlahVendorSyncPackageV2["citySequence"] {
  if (stays.length === 0) return null;
  const collapsed: Array<"makkah" | "madinah"> = [];
  for (const s of stays) {
    if (collapsed[collapsed.length - 1] !== s.city) {
      collapsed.push(s.city);
    }
  }
  const key = collapsed.join("_");
  if (
    key === "makkah_madinah" ||
    key === "madinah_makkah" ||
    key === "makkah_madinah_makkah" ||
    key === "madinah_makkah_madinah"
  ) {
    return key;
  }
  if (collapsed.length === 1) {
    return collapsed[0] === "makkah" ? "makkah_only" : "madinah_only";
  }
  return collapsed[0] === "madinah" ? "madinah_makkah" : "makkah_madinah";
}

function buildStableHotelRef(
  name: string,
  city: "makkah" | "madinah",
  code?: string | null,
): string {
  const cleanCode = code?.trim();
  if (cleanCode) {
    return `saer-hotel:${cleanCode}`.slice(0, 160);
  }
  const hash12 = createHash("sha256")
    .update(`${name.trim().toLowerCase().replace(/\s+/g, " ")}|${city}`)
    .digest("hex")
    .slice(0, 12);
  return `saer-hotel:${hash12}`;
}

function mapSegmentsForV2_1(
  segments: readonly FlightSegmentDraft[] | undefined,
): AlRamlahVendorSyncFlightSegmentV2_1[] | undefined {
  if (!segments || segments.length === 0) return undefined;
  const out: AlRamlahVendorSyncFlightSegmentV2_1[] = [];
  for (let i = 0; i < Math.min(6, segments.length); i++) {
    const s = segments[i]!;
    const orig = normalizeCityCode(s.originCode).toUpperCase();
    const dest = normalizeCityCode(s.destinationCode).toUpperCase();
    const depDate = normalizeIsoDate(s.departureDate);
    if (!/^[A-Z]{3}$/.test(orig) || !/^[A-Z]{3}$/.test(dest) || !depDate) {
      continue;
    }
    const arrDate = s.arrivalDate ? normalizeIsoDate(s.arrivalDate) || null : null;
    const candidate = {
      leg: out.length + 1,
      carrierIata: s.carrierIata ?? null,
      flightNumber: (s.flightNumber.trim() || "TBA").slice(0, 32),
      originCode: orig,
      destinationCode: dest,
      departureDate: depDate,
      departureTime: extractHhMm(s.departureTime),
      arrivalDate: arrDate,
      arrivalTime: extractHhMm(s.arrivalTime),
      arrivesNextDay: Boolean(s.arrivesNextDay),
      equipment: s.equipment?.trim()?.slice(0, 64) ?? null,
    };
    const parsed = AlRamlahVendorSyncFlightSegmentV2_1Schema.safeParse(candidate);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  return out.length > 0 ? out : undefined;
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
  } else if (
    pkg.mode === "all_flights" &&
    !isPositional &&
    pkg.packageId.includes("#")
  ) {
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
    const hash12 = createHash("sha256")
      .update(normKey)
      .digest("hex")
      .slice(0, 12);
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
 * Maps SAER.PK `flight-board.hotels` + optional 12h `hotel-stays` SAR tariffs into
 * `calculatorCatalog.hotels` (`SG-12`, `SG-13`, `SAER-EC-14`, `SAER-EC-15`).
 * - Retains contracted slash-compound & `OR SIMILAR` hotels with `orSimilar: true`.
 * - Filters true generic placeholders (`ANY HOTEL IN MARKAZIA`, `TBA`, `testing hotel`).
 * - Emits deterministic hash `vendorHotelRef` when `code === ""` (`SAWAD & AFKAR`).
 * - Converts placeholder `< 50m` (`0m`) distances to `null`.
 * - Strips placeholder video/map URLs (`v=YOUR_LINK`, `youtube.com/results?`).
 */
export function mapBoardHotelsToCalculatorCatalog(
  hotelsMap: Record<string, FlightBoardHotelMeta>,
  hotelStaysTariffs?: readonly HotelStayTariffEntry[],
): AlRamlahVendorSyncCalculatorHotelV2[] {
  const seenRefs = new Set<string>();
  const tariffByNameCity = new Map<string, HotelStayTariffEntry>();
  const tariffByRef = new Map<string, HotelStayTariffEntry>();

  for (const t of hotelStaysTariffs ?? []) {
    tariffByRef.set(t.vendorHotelRef, t);
    tariffByNameCity.set(
      `${t.name.trim().toLowerCase().replace(/\s+/g, " ")}|${t.city}`,
      t,
    );
  }

  const mapped: AlRamlahVendorSyncCalculatorHotelV2[] = [];

  for (const h of Object.values(hotelsMap)) {
    const rawName = h.name.trim().replace(/\s+/g, " ");
    if (!rawName || isGenericPlaceholderHotelName(rawName)) continue;
    const name = truncateHotelName(rawName);

    let city: "makkah" | "madinah" | null = null;
    if (/makkah|mecca|makka/i.test(h.city)) {
      city = "makkah";
    } else if (/madinah|madina|medina/i.test(h.city)) {
      city = "madinah";
    }
    if (!city) continue;

    const baseRef = buildStableHotelRef(name, city, h.code);
    let vendorHotelRef = baseRef;
    if (seenRefs.has(vendorHotelRef)) {
      let suffix = 2;
      while (seenRefs.has(`${baseRef}~${suffix}`.slice(0, 160))) {
        suffix++;
      }
      vendorHotelRef = `${baseRef}~${suffix}`.slice(0, 160);
    }
    seenRefs.add(vendorHotelRef);

    const matchedTariff =
      tariffByRef.get(vendorHotelRef) ??
      tariffByNameCity.get(`${name.toLowerCase()}|${city}`);

    const parsedStars = parseHotelStars(h.hotel_type) ?? matchedTariff?.stars ?? null;
    const stars =
      parsedStars !== null && Number.isFinite(parsedStars)
        ? Math.min(7, Math.max(0, parsedStars))
        : null;

    const googleMapsUrl =
      sanitizeHotelUrl(h.google_location_link) ??
      matchedTariff?.googleMapsUrl ??
      null;
    const cleanImages = (h.images ?? [])
      .map((u) => sanitizeHotelUrl(u))
      .filter((u): u is string => Boolean(u))
      .slice(0, 20);

    mapped.push({
      vendorHotelRef,
      name,
      city,
      stars,
      distanceMeters: normalizeDistanceMeters(
        h.distance_meters ??
          h.walking_distance_meters ??
          matchedTariff?.distanceMeters ??
          null,
      ),
      isShuttle: h.shuttle === true || matchedTariff?.isShuttle === true,
      road: h.road?.trim()?.slice(0, 160) || matchedTariff?.road || null,
      orSimilar: detectOrSimilarHotelName(rawName),
      ...(googleMapsUrl ? { googleMapsUrl } : {}),
      ...(cleanImages.length > 0 ? { images: cleanImages } : {}),
      ...(matchedTariff
        ? {
            currency: matchedTariff.currency,
            roePkrPerSar: matchedTariff.roePkrPerSar,
            validFrom: matchedTariff.validFrom,
            validUntil: matchedTariff.validUntil,
            mealPlan: matchedTariff.mealPlan,
            nightlyRatesSar: matchedTariff.nightlyRatesSar,
            sharingNetNightlyPkr: matchedTariff.sharingNetNightlyPkr,
            privateRoomNetNightlyPkr: matchedTariff.privateRoomNetNightlyPkr,
          }
        : { mealPlan: "room_only" }),
    });
  }

  // Include any contracted hotel-stays tariff entry not already present in flight-board.hotels
  for (const t of hotelStaysTariffs ?? []) {
    if (isGenericPlaceholderHotelName(t.name)) continue;
    if (seenRefs.has(t.vendorHotelRef)) continue;
    const nameKey = `${t.name.trim().toLowerCase().replace(/\s+/g, " ")}|${t.city}`;
    const alreadyPresent = mapped.some(
      (m) => `${m.name.toLowerCase()}|${m.city}` === nameKey,
    );
    if (alreadyPresent) continue;
    seenRefs.add(t.vendorHotelRef);

    mapped.push({
      vendorHotelRef: t.vendorHotelRef,
      name: truncateHotelName(t.name),
      city: t.city,
      stars: t.stars,
      distanceMeters: normalizeDistanceMeters(t.distanceMeters),
      isShuttle: t.isShuttle,
      road: t.road?.slice(0, 160) ?? null,
      orSimilar: t.orSimilar,
      ...(t.googleMapsUrl ? { googleMapsUrl: t.googleMapsUrl } : {}),
      currency: t.currency,
      roePkrPerSar: t.roePkrPerSar,
      validFrom: t.validFrom,
      validUntil: t.validUntil,
      mealPlan: t.mealPlan,
      nightlyRatesSar: t.nightlyRatesSar,
      sharingNetNightlyPkr: t.sharingNetNightlyPkr,
      privateRoomNetNightlyPkr: t.privateRoomNetNightlyPkr,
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
        ...(opt.stays && opt.stays.length > 0 ? { stays: opt.stays } : {}),
        ...(opt.hotelMealPlan ? { hotelMealPlan: opt.hotelMealPlan } : {}),
        ...(opt.upstreamRefs ? { upstreamRefs: opt.upstreamRefs } : {}),
        trueNetPkr: opt.trueNetPkr,
      })),
    });
  }

  return collapsed;
}

function mapQuarantinedItemToV2_1(
  q: QuarantinedSaerItem,
): AlRamlahVendorSyncQuarantinedItemV2_1 {
  const itemKind =
    q.entityType === "ticket"
      ? "group_ticket"
      : q.entityType === "hotel"
        ? "catalog_rate"
        : "umrah_package";
  const reasonText = q.detail ? `${q.reason}: ${q.detail}` : q.reason;
  return {
    itemKind,
    vendorExternalRef: q.vendorExternalRef.slice(0, 160),
    reason: redactSecrets(reasonText).slice(0, 300),
  };
}

export interface BuildAlRamlahVendorSyncV2Input {
  packages?: NormalizedUmrahOption[];
  tickets?: NormalizedGroupTicket[];
  portalMarkupStrippedPkr?: number;
  portalMarkupDetectedPkr?: number;
  rawAlreadyNet?: boolean;
  exportedAtIso?: string;
  todayPkt?: string;
  groupByFlightMatrix?: boolean;
  deduplicatePhysicalFlights?: boolean;
  calculatorCatalog?: AlRamlahVendorSyncCalculatorCatalogV2;
  reconciliation?: AlRamlahVendorSyncReconciliationV2;
  authHealth?: Partial<AlRamlahVendorSyncAuthHealthV2_1>;
  discountCanary?: DiscountCanarySnapshot | null;
  hotelStaysSnapshot?: HotelStaysTariffSnapshot | null;
  churnedExternalIds?: string[];
  failedIds?: string[];
  quarantinedItems?: QuarantinedSaerItem[];
  warnings?: string[];
}

function clampStars(stars: number | null | undefined): number | null {
  if (stars === null || stars === undefined || !Number.isFinite(stars))
    return null;
  return Math.min(7, Math.max(0, stars));
}

function clampIntRange(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, Math.round(val)));
}

/**
 * Builds and Zod-validates an agency-internal `al-ramlah-vendor-sync/v2.1` batch payload
 * covering Full Umrah (`all_flights`), grouped Land-Only (`without_flight`), Group Air Tickets,
 * 12h SAR contracted hotels, portal provenance (`portal_<24hex>`), fulfillment policy,
 * pricing model, discount/ROE canary, and quarantine/churn metadata (`Spec 0070`).
 */
export function buildAlRamlahVendorSyncV2_1(
  input: BuildAlRamlahVendorSyncV2Input,
): AlRamlahVendorSyncPayloadV2_1 {
  const todayPkt =
    input.todayPkt && isValidIsoCalendarDate(input.todayPkt)
      ? input.todayPkt.trim()
      : getTodayPktIsoDate();
  const seenPackageRefs = new Set<string>();
  const primaryPhysicalFlightByKey = new Map<string, string>();
  const mappedWithFlight: AlRamlahVendorSyncPackageV2[] = [];
  const mappedLandOnly: AlRamlahVendorSyncPackageV2[] = [];
  const quarantinedList: AlRamlahVendorSyncQuarantinedItemV2_1[] = (
    input.quarantinedItems ?? []
  ).map(mapQuarantinedItemToV2_1);
  const seenQuarantined = new Set(
    quarantinedList.map((q) => `${q.itemKind}:${q.vendorExternalRef}`),
  );

  const pushQuarantined = (
    itemKind: "umrah_package" | "group_ticket" | "catalog_rate",
    vendorExternalRef: string,
    reason: string,
  ): void => {
    const key = `${itemKind}:${vendorExternalRef}`;
    if (seenQuarantined.has(key) || quarantinedList.length >= 200) return;
    seenQuarantined.add(key);
    quarantinedList.push({
      itemKind,
      vendorExternalRef: vendorExternalRef.slice(0, 160),
      reason: redactSecrets(reason).slice(0, 300),
    });
  };

  for (const pkg of input.packages ?? []) {
    const isLandOnly = pkg.mode === "without_flight";
    const packageMode = isLandOnly ? "land_only" : "with_flight";
    const portalHash = isLandOnly ? null : extractSaerPortalHash(pkg.flightId);
    const upstreamSource = isLandOnly
      ? "saer-without-flight"
      : pkg.upstreamSource
        ? resolveSaerPortalUpstreamSource(
            extractSaerPortalHash(pkg.upstreamSource),
            pkg.upstreamSource,
          )
        : resolveSaerPortalUpstreamSource(portalHash, "saer-all-flights");

    if (
      input.deduplicatePhysicalFlights === true &&
      !isLandOnly &&
      pkg.physicalFlightKey
    ) {
      const winnerFlightId = primaryPhysicalFlightByKey.get(
        pkg.physicalFlightKey,
      );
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
        : normalizeCityCode(pkg.departureAirportCode || pkg.departureCity)
    )
      .toUpperCase()
      .slice(0, 3);
    const arrivalAirportCode = (
      normalizeCityCode(pkg.arrivalAirportCode || pkg.arrivalCity) || "JED"
    )
      .toUpperCase()
      .slice(0, 3);
    const rawReturnOrig = pkg.returnAirportOriginCode
      ? normalizeCityCode(pkg.returnAirportOriginCode).toUpperCase()
      : null;
    const returnAirportCode =
      rawReturnOrig && /^[A-Z]{3}$/.test(rawReturnOrig) ? rawReturnOrig : null;

    if (
      !/^[A-Z]{3}$/.test(gatewayCode) ||
      !/^[A-Z]{3}$/.test(arrivalAirportCode)
    ) {
      pushQuarantined(
        "umrah_package",
        `saer:${pkg.packageId}`,
        `Invalid IATA airport code (gateway="${gatewayCode}", arrival="${arrivalAirportCode}")`,
      );
      continue;
    }

    const outboundDate = normalizeIsoDate(pkg.departureDate);
    if (!outboundDate || !isValidIsoCalendarDate(outboundDate)) {
      pushQuarantined(
        "umrah_package",
        `saer:${pkg.packageId}`,
        `Invalid departureDate "${pkg.departureDate}"`,
      );
      continue;
    }
    if (outboundDate < todayPkt) {
      pushQuarantined(
        "umrah_package",
        `saer:${pkg.packageId}`,
        `Expired departureDate ${outboundDate} < ${todayPkt} PKT`,
      );
      continue;
    }

    let returnDate: string | null = null;
    if (pkg.returnDate !== null && pkg.returnDate.trim() !== "") {
      const parsedReturnDate = normalizeIsoDate(pkg.returnDate);
      if (!parsedReturnDate || !isValidIsoCalendarDate(parsedReturnDate)) {
        pushQuarantined(
          "umrah_package",
          `saer:${pkg.packageId}`,
          `Invalid returnDate "${pkg.returnDate}"`,
        );
        continue;
      }
      if (parsedReturnDate < outboundDate) {
        pushQuarantined(
          "umrah_package",
          `saer:${pkg.packageId}`,
          `Inverted returnDate ${parsedReturnDate} < ${outboundDate}`,
        );
        continue;
      }
      returnDate = parsedReturnDate;
    }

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
    const madinahLeg = pkg.hotels.find((h) =>
      /madinah|madina|medina/i.test(h.city),
    );
    const makkahName =
      truncateHotelName(
        pkg.makkahHotelName ?? makkahLeg?.name ?? "Makkah Hotel",
      ) || "Makkah Hotel";
    const madinahName = truncateHotelName(
      pkg.madinahHotelName ?? madinahLeg?.name ?? "",
    );
    const makkahGoogleMapsUrl = sanitizeHotelUrl(makkahLeg?.googleMapsUrl);
    const madinahGoogleMapsUrl = sanitizeHotelUrl(madinahLeg?.googleMapsUrl);
    const makkahVendorHotelRef = makkahLeg
      ? buildStableHotelRef(makkahLeg.name, "makkah", makkahLeg.code)
      : undefined;
    const madinahVendorHotelRef = madinahLeg
      ? buildStableHotelRef(madinahLeg.name, "madinah", madinahLeg.code)
      : undefined;

    // Emit stays[] for ALL legs (2-leg madinah_makkah & 3-leg makkah_madinah_makkah) (`SG-13` / `SAER-EC-13`)
    const stays: AlRamlahVendorSyncHotelStayV2[] = pkg.hotels
      .map((h, idx): AlRamlahVendorSyncHotelStayV2 | null => {
        const city: "makkah" | "madinah" | null = /makkah|mecca|makka/i.test(
          h.city,
        )
          ? "makkah"
          : /madinah|madina|medina/i.test(h.city)
            ? "madinah"
            : null;
        const hotelName = truncateHotelName(h.name);
        if (!city || !hotelName) return null;
        const checkIn = h.checkInDate ? normalizeIsoDate(h.checkInDate) || null : null;
        const checkOut = h.checkOutDate ? normalizeIsoDate(h.checkOutDate) || null : null;
        return {
          leg: idx + 1,
          city,
          hotelName,
          vendorHotelRef: buildStableHotelRef(h.name, city, h.code),
          stars: clampStars(parseHotelStars(h.hotelType)),
          distanceMeters: normalizeDistanceMeters(h.distanceMeters),
          isShuttle: h.shuttle === true,
          orSimilar: h.orSimilar ?? detectOrSimilarHotelName(h.name),
          nights: clampIntRange(h.nights, 0, 90),
          ...(checkIn ? { checkInDate: checkIn } : {}),
          ...(checkOut ? { checkOutDate: checkOut } : {}),
          mealPlan: "room_only",
        };
      })
      .filter((s): s is AlRamlahVendorSyncHotelStayV2 => s !== null)
      .slice(0, 10);

    const citySequence = deriveCitySequence(stays);

    const outboundFlightNum = normalizeFlightNumber(
      pkg.flightNumberOut || pkg.airlineCode || "TBA",
      pkg.airlineCode,
      pkg.airline,
    ).slice(0, 64);
    const returnFlightNum = pkg.flightNumberReturn
      ? normalizeFlightNumber(
          pkg.flightNumberReturn,
          pkg.airlineCode,
          pkg.airline,
        ).slice(0, 64)
      : null;

    const isDirect = isLandOnly
      ? undefined
      : (pkg.isDirect ??
        (!outboundFlightNum.includes("/") &&
          /non[-\s]?stop|direct/i.test(pkg.flightType)));
    const stops = isLandOnly
      ? undefined
      : (pkg.stops ?? (isDirect ? 0 : 1));
    const viaAirportCode =
      !isLandOnly &&
      pkg.viaAirportCode &&
      /^[A-Z]{3}$/.test(pkg.viaAirportCode.toUpperCase())
        ? pkg.viaAirportCode.toUpperCase()
        : null;

    const outboundSegments = isLandOnly
      ? undefined
      : mapSegmentsForV2_1(pkg.outboundSegments);
    const returnSegments = isLandOnly
      ? undefined
      : mapSegmentsForV2_1(pkg.returnSegments);

    const normalizedOutBaggage = normalizeBaggageText(pkg.baggageOutbound);
    const normalizedRetBaggage = normalizeBaggageText(
      pkg.baggageReturn ?? pkg.baggageOutbound,
    );

    const upstreamRefs: Record<string, string> = {
      ...(pkg.upstreamRefs ?? { raw_id: pkg.flightId || pkg.packageId }),
    };
    if (portalHash && !upstreamRefs.portal_hash) {
      upstreamRefs.portal_hash = portalHash;
    }
    const upstreamTicketId = extractSaerUpstreamTicketId(pkg.flightId);
    if (upstreamTicketId && !upstreamRefs.upstream_ticket_id) {
      upstreamRefs.upstream_ticket_id = upstreamTicketId;
    }

    const mealTriState: boolean | null =
      typeof pkg.mealIncluded === "boolean" ? pkg.mealIncluded : null;

    const candidatePackage: AlRamlahVendorSyncPackageV2 = {
      vendorExternalRef: computeStablePackageExternalRef(
        pkg,
        flightIdOrKey,
        seenPackageRefs,
      ),
      flightGroupKey,
      upstreamSource,
      upstreamRefs,
      packageMode,
      isLandOnly,
      ...(citySequence ? { citySequence } : {}),
      title: (
        pkg.packageName.trim() || `${pkg.packageDays} Days Umrah Package`
      ).slice(0, 240),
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
            departureTime:
              extractHhMm(pkg.departureDatetime)?.slice(0, 32) ?? null,
            arrivalTime: extractHhMm(pkg.arrivalDatetime)?.slice(0, 32) ?? null,
            ...(pkg.outboundArrivesNextDay !== undefined
              ? { arrivesNextDay: pkg.outboundArrivesNextDay }
              : {}),
            baggage: normalizedOutBaggage
              ? normalizedOutBaggage.slice(0, 160)
              : null,
            baggageKg:
              pkg.outboundBaggageKg !== undefined && pkg.outboundBaggageKg !== null
                ? clampIntRange(pkg.outboundBaggageKg, 0, 200)
                : null,
            mealIncluded: mealTriState,
            isDirect: Boolean(isDirect),
            ...(stops !== undefined ? { stops } : {}),
            ...(viaAirportCode ? { viaAirportCode } : {}),
            ...(outboundSegments ? { segments: outboundSegments } : {}),
          },
      returnFlight:
        isLandOnly || !returnDate || !returnFlightNum
          ? null
          : {
              flightNumber: returnFlightNum,
              departureDate: returnDate,
              departureTime:
                extractHhMm(pkg.returnDatetime)?.slice(0, 32) ?? null,
              arrivalTime:
                extractHhMm(pkg.returnArrivalDatetime)?.slice(0, 32) ?? null,
              ...(pkg.returnArrivesNextDay !== undefined
                ? { arrivesNextDay: pkg.returnArrivesNextDay }
                : {}),
              baggage: normalizedRetBaggage
                ? normalizedRetBaggage.slice(0, 160)
                : null,
              baggageKg:
                pkg.returnBaggageKg !== undefined && pkg.returnBaggageKg !== null
                  ? clampIntRange(pkg.returnBaggageKg, 0, 200)
                  : null,
              ...(returnSegments
                ? {
                    isDirect: returnSegments.length <= 1,
                    stops: Math.max(0, returnSegments.length - 1),
                    ...(returnSegments.length >= 2
                      ? { viaAirportCode: returnSegments[0]!.destinationCode }
                      : {}),
                    segments: returnSegments,
                  }
                : {}),
            },
      ...(isDirect !== undefined ? { isDirect } : {}),
      ...(stops !== undefined ? { stops } : {}),
      ...(viaAirportCode ? { viaAirportCode } : {}),
      seatsAvailable: clampIntRange(pkg.seatsAvailable, 0, 2000),
      seatsPlus: pkg.seatsPlus === true,
      seatsEstimated: pkg.seatsEstimated ?? isLandOnly,
      makkahHotel: {
        name: makkahName,
        stars: clampStars(
          pkg.makkahStars ??
            parseHotelStars(pkg.makkahHotelType ?? makkahLeg?.hotelType),
        ),
        distanceMeters: normalizeDistanceMeters(
          pkg.makkahDistanceMeters ?? makkahLeg?.distanceMeters ?? null,
        ),
        isShuttle: (pkg.makkahShuttle ?? makkahLeg?.shuttle) === true,
        road: (pkg.makkahRoad ?? makkahLeg?.road)?.trim()?.slice(0, 160) || null,
        orSimilar: makkahLeg?.orSimilar ?? detectOrSimilarHotelName(makkahName),
        ...(makkahGoogleMapsUrl ? { googleMapsUrl: makkahGoogleMapsUrl } : {}),
        ...(makkahVendorHotelRef ? { vendorHotelRef: makkahVendorHotelRef } : {}),
      },
      madinahHotel: madinahName
        ? {
            name: madinahName,
            stars: clampStars(
              pkg.madinahStars ??
                parseHotelStars(pkg.madinahHotelType ?? madinahLeg?.hotelType),
            ),
            distanceMeters: normalizeDistanceMeters(
              pkg.madinahDistanceMeters ?? madinahLeg?.distanceMeters ?? null,
            ),
            isShuttle: (pkg.madinahShuttle ?? madinahLeg?.shuttle) === true,
            road:
              (pkg.madinahRoad ?? madinahLeg?.road)?.trim()?.slice(0, 160) ||
              null,
            orSimilar:
              madinahLeg?.orSimilar ?? detectOrSimilarHotelName(madinahName),
            ...(madinahGoogleMapsUrl
              ? { googleMapsUrl: madinahGoogleMapsUrl }
              : {}),
            ...(madinahVendorHotelRef
              ? { vendorHotelRef: madinahVendorHotelRef }
              : {}),
          }
        : null,
      ...(stays.length > 0 ? { stays } : {}),
      hotelMealPlan: "room_only",
      inFlightMealIncluded: mealTriState,
      includesVisa: pkg.includesVisa ?? true,
      includesTransport: pkg.includesTransport ?? true,
      includesZiyarat:
        pkg.includesZiyarat ?? pkg.family.ziyaratPerTravellerPkr > 0,
      giftedInclusions: [],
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

    const validatedRow =
      AlRamlahVendorSyncPackageV2Schema.safeParse(candidatePackage);
    if (!validatedRow.success) {
      const issue =
        validatedRow.error.issues[0]?.message ?? "package validation failed";
      logger.warn("Skipped invalid mapped SAER package row in vendor-sync v2.1", {
        packageId: pkg.packageId,
        issue,
      });
      pushQuarantined("umrah_package", `saer:${pkg.packageId}`, issue);
      continue;
    }
    if (isLandOnly) {
      mappedLandOnly.push(validatedRow.data);
    } else {
      mappedWithFlight.push(validatedRow.data);
    }
  }

  const mappedTickets: AlRamlahVendorSyncPayloadV2_1["tickets"] = [];
  for (const ticket of input.tickets ?? []) {
    const adultNet = normalizePositiveNetPkr(ticket.saerAdultNetPkr);
    if (adultNet === null) continue;

    const originCode = (normalizeCityCode(ticket.originCode) || ticket.originCode)
      .trim()
      .toUpperCase();
    const destinationCode = (
      normalizeCityCode(ticket.destinationCode) || ticket.destinationCode
    )
      .trim()
      .toUpperCase();
    if (!/^[A-Z]{3}$/.test(originCode) || !/^[A-Z]{3}$/.test(destinationCode)) {
      pushQuarantined(
        "group_ticket",
        `saer-tix:${ticket.ticketId}`,
        `Invalid IATA airport code (origin="${originCode}", dest="${destinationCode}")`,
      );
      continue;
    }

    const outboundDate = normalizeIsoDate(ticket.departureDate);
    if (!outboundDate || !isValidIsoCalendarDate(outboundDate)) {
      pushQuarantined(
        "group_ticket",
        `saer-tix:${ticket.ticketId}`,
        `Invalid outboundDate "${ticket.departureDate}"`,
      );
      continue;
    }
    if (outboundDate < todayPkt) {
      pushQuarantined(
        "group_ticket",
        `saer-tix:${ticket.ticketId}`,
        `Expired outboundDate ${outboundDate} < ${todayPkt} PKT`,
      );
      continue;
    }

    let returnDate: string | null = null;
    if (ticket.returnDate !== null && ticket.returnDate.trim() !== "") {
      const parsedReturnDate = normalizeIsoDate(ticket.returnDate);
      if (!parsedReturnDate || !isValidIsoCalendarDate(parsedReturnDate)) {
        pushQuarantined(
          "group_ticket",
          `saer-tix:${ticket.ticketId}`,
          `Invalid returnDate "${ticket.returnDate}"`,
        );
        continue;
      }
      if (parsedReturnDate < outboundDate) {
        pushQuarantined(
          "group_ticket",
          `saer-tix:${ticket.ticketId}`,
          `Inverted returnDate ${parsedReturnDate} < ${outboundDate}`,
        );
        continue;
      }
      returnDate = parsedReturnDate;
    }
    const isRoundTrip = Boolean(returnDate);

    const outboundFlightNum = normalizeFlightNumber(
      ticket.flightNumberOut || ticket.airlineCode || "TBA",
      ticket.airlineCode,
      ticket.airline,
    ).slice(0, 64);
    const returnFlightNum =
      isRoundTrip && ticket.flightNumberReturn
        ? normalizeFlightNumber(
            ticket.flightNumberReturn,
            ticket.airlineCode,
            ticket.airline,
          ).slice(0, 64)
        : null;

    const sector = (ticket.sector || `${originCode}-${destinationCode}`)
      .trim()
      .slice(0, 64);

    const portalHash = extractSaerPortalHash(ticket.ticketId);
    const upstreamSource = ticket.upstreamSource
      ? resolveSaerPortalUpstreamSource(
          extractSaerPortalHash(ticket.upstreamSource),
          ticket.upstreamSource,
        )
      : resolveSaerPortalUpstreamSource(portalHash, "saer-agency");
    const upstreamRefs = ticket.upstreamRefs ?? {
      raw_id: ticket.ticketId,
      ...(portalHash ? { portal_hash: portalHash } : {}),
    };

    const viaAirportCode =
      ticket.viaAirportCode && /^[A-Z]{3}$/.test(ticket.viaAirportCode.toUpperCase())
        ? ticket.viaAirportCode.toUpperCase()
        : null;

    const outboundSegments = mapSegmentsForV2_1(ticket.outboundSegments);
    const returnSegments = isRoundTrip
      ? mapSegmentsForV2_1(ticket.returnSegments)
      : undefined;
    const mealTriState: boolean | null =
      typeof ticket.mealIncluded === "boolean" ? ticket.mealIncluded : null;

    const infantNet = normalizePositiveNetPkr(ticket.infantNetPkr);
    const candidateTicket: z.infer<typeof AlRamlahVendorSyncTicketV2Schema> = {
      vendorExternalRef: `saer-tix:${ticket.ticketId}`.slice(0, 160),
      upstreamSource,
      upstreamRefs,
      category: classifySaerTicketCategory(
        destinationCode,
        isRoundTrip,
        originCode,
      ),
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
      ...(ticket.outboundArrivesNextDay !== undefined
        ? { outboundArrivesNextDay: ticket.outboundArrivesNextDay }
        : {}),
      returnFlightNumber: returnFlightNum,
      returnDate,
      returnTime: isRoundTrip
        ? (extractHhMm(ticket.returnTime)?.slice(0, 16) ?? null)
        : null,
      ...(isRoundTrip && ticket.returnArrivesNextDay !== undefined
        ? { returnArrivesNextDay: ticket.returnArrivesNextDay }
        : {}),
      isDirect: ticket.isDirect ?? (ticket.stops === undefined || ticket.stops === 0),
      stops: ticket.stops ?? 0,
      ...(viaAirportCode ? { viaAirportCode } : {}),
      ...(outboundSegments ? { outboundSegments } : {}),
      ...(returnSegments ? { returnSegments } : {}),
      baggage: normalizeBaggageText(ticket.baggage)?.slice(0, 160) ?? null,
      outboundBaggageKg:
        ticket.outboundBaggageKg !== undefined && ticket.outboundBaggageKg !== null
          ? clampIntRange(ticket.outboundBaggageKg, 0, 200)
          : null,
      returnBaggageKg:
        isRoundTrip &&
        ticket.returnBaggageKg !== undefined &&
        ticket.returnBaggageKg !== null
          ? clampIntRange(ticket.returnBaggageKg, 0, 200)
          : null,
      mealIncluded: mealTriState,
      seatsAvailable: clampIntRange(ticket.seatsAvailable, 0, 2000),
      seatsPlus: ticket.seatsPlus === true,
      seatsEstimated: ticket.seatsEstimated === true,
      adultOnly: ticket.adultOnly ?? false,
      allowsChildren: ticket.allowsChildren ?? true,
      allowsInfants: ticket.allowsInfants ?? true,
      infantPolicy:
        ticket.infantPolicy ?? (infantNet !== null ? "priced" : "on_call"),
      trueNetPkr: {
        adult: adultNet,
        child: normalizePositiveNetPkr(ticket.saerChildNetPkr),
        infant: infantNet,
      },
    };

    const validatedTicket =
      AlRamlahVendorSyncTicketV2Schema.safeParse(candidateTicket);
    if (!validatedTicket.success) {
      const issue =
        validatedTicket.error.issues[0]?.message ?? "ticket validation failed";
      logger.warn("Skipped invalid mapped SAER ticket row in vendor-sync v2.1", {
        ticketId: ticket.ticketId,
        issue,
      });
      pushQuarantined("group_ticket", `saer-tix:${ticket.ticketId}`, issue);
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
          input.portalMarkupDetectedPkr ?? input.portalMarkupStrippedPkr ?? 0,
        ),
      )
    : undefined;
  const rawAlreadyNet = input.rawAlreadyNet ?? isSaerRawAlreadyNet();
  const strippedMarkup =
    detectedMarkup !== undefined ? (rawAlreadyNet ? 0 : detectedMarkup) : undefined;

  const combinedWarnings: string[] = [
    ...(input.warnings ?? []),
    ...(input.discountCanary?.warnings ?? []),
    ...(input.hotelStaysSnapshot?.warnings ?? []),
  ]
    .map((w) => redactSecrets(w).trim().slice(0, 300))
    .filter(Boolean);
  const uniqueWarnings = [...new Set(combinedWarnings)].slice(0, 50);

  const portalMeta: z.infer<typeof AlRamlahVendorSyncPortalMetaV2Schema> = {
    priceBasis: "b2b_net",
    ...(detectedMarkup !== undefined
      ? {
          portalMarkupDetectedPkr: detectedMarkup,
          portalMarkupStrippedPkr: strippedMarkup,
        }
      : {}),
    ...(uniqueWarnings.length > 0 ? { warnings: uniqueWarnings } : {}),
  };

  const authHealth: AlRamlahVendorSyncAuthHealthV2_1 = {
    authenticated: input.authHealth?.authenticated ?? true,
    authMode: input.authHealth?.authMode ?? "bearer_jwt",
    sessionExpiresAtIso: input.authHealth?.sessionExpiresAtIso ?? null,
    requiresOperatorLogin: input.authHealth?.requiresOperatorLogin ?? false,
    cooldownActive: input.authHealth?.cooldownActive ?? false,
    cooldownUntilIso: input.authHealth?.cooldownUntilIso ?? null,
    reason: input.authHealth?.reason
      ? redactSecrets(input.authHealth.reason).slice(0, 500)
      : null,
  };

  const preDeductedDiscountPkr =
    input.discountCanary?.observedPackageDiscountPkr ??
    SAER_EXPECTED_PACKAGE_DISCOUNT_PKR;

  const pricingModel: AlRamlahVendorSyncPricingModelV2_1 = {
    priceBasis: "b2b_net",
    supportsCommissionDeduction: false,
    commissionAppliedPkr: 0,
    portalMarkupDetectedPkr: detectedMarkup ?? null,
    portalMarkupStrippedPkr: strippedMarkup ?? null,
    preDeductedDiscountPkr,
  };

  const fulfillmentPolicy: AlRamlahVendorSyncFulfillmentPolicyV2_1 = {
    supplierTier: "consolidator",
    seatFulfillmentMode: "prepaid_unheld",
    holdTtlMinutes: 60,
    bankSettlementReady: true,
    warnings: [SAER_FULFILLMENT_WARNING],
  };

  const discountCanary: AlRamlahVendorSyncDiscountCanaryV2_1 | undefined =
    input.discountCanary || input.hotelStaysSnapshot
      ? {
          checked: Boolean(input.discountCanary),
          checkedAtIso: input.discountCanary?.checkedAtIso ?? null,
          discountGroupId: input.discountCanary?.discountGroupId ?? null,
          expectedPackageDiscountPkr:
            input.discountCanary?.expectedPackageDiscountPkr ??
            SAER_EXPECTED_PACKAGE_DISCOUNT_PKR,
          observedPackageDiscountPkr:
            input.discountCanary?.observedPackageDiscountPkr ?? null,
          expectedTicketDiscountPkr: 0,
          observedTicketDiscountPkr:
            input.discountCanary?.observedTicketDiscountPkr ?? null,
          observedRoePkrPerSar:
            input.hotelStaysSnapshot?.observedRoePkrPerSar ??
            SAER_EXPECTED_ROE_PKR_PER_SAR,
          drifted: Boolean(
            input.discountCanary?.drifted ||
              input.hotelStaysSnapshot?.roeDrifted,
          ),
          note:
            uniqueWarnings.length > 0
              ? uniqueWarnings.join(" | ").slice(0, 500)
              : null,
        }
      : undefined;

  // Always group Land-Only rows into compact Flight-Matrix cards with hotelOptions[] (never 207 flat cards!) (`SG-05`)
  const withFlightOutput =
    input.groupByFlightMatrix === true
      ? collapsePackagesByFlightMatrix(mappedWithFlight)
      : mappedWithFlight;
  const landOnlyOutput =
    mappedLandOnly.length > 1 || input.groupByFlightMatrix === true
      ? collapsePackagesByFlightMatrix(mappedLandOnly)
      : mappedLandOnly;
  const packagesOutput = [...withFlightOutput, ...landOnlyOutput];

  const churnedExternalIds = input.churnedExternalIds
    ? [...new Set(input.churnedExternalIds.map((s) => s.trim()).filter(Boolean))]
    : undefined;
  const failedIds = input.failedIds
    ? [...new Set(input.failedIds.map((s) => s.trim()).filter(Boolean))]
    : undefined;
  const quarantineWarnings =
    quarantinedList.length > 0
      ? quarantinedList
          .slice(0, 50)
          .map((q) => `${q.vendorExternalRef}: ${q.reason}`.slice(0, 300))
      : undefined;

  const payload: AlRamlahVendorSyncPayloadV2_1 = {
    schemaVersion: "al-ramlah-vendor-sync/v2.1",
    vendor: "saer",
    exportedAtIso: input.exportedAtIso ?? new Date().toISOString(),
    authHealth,
    pricingModel,
    fulfillmentPolicy,
    ...(discountCanary ? { discountCanary } : {}),
    portalMeta,
    ...(churnedExternalIds && churnedExternalIds.length > 0
      ? { churnedExternalIds }
      : {}),
    ...(failedIds && failedIds.length > 0 ? { failedIds } : {}),
    ...(quarantineWarnings && quarantineWarnings.length > 0
      ? { quarantineWarnings }
      : {}),
    ...(quarantinedList.length > 0 ? { quarantinedItems: quarantinedList } : {}),
    packages: packagesOutput,
    tickets: mappedTickets,
    ...(input.calculatorCatalog
      ? { calculatorCatalog: input.calculatorCatalog }
      : {}),
    ...(input.reconciliation ? { reconciliation: input.reconciliation } : {}),
  };

  return AlRamlahVendorSyncPayloadV2_1Schema.parse(payload);
}

/**
 * Backward-compatible alias that builds a validated `al-ramlah-vendor-sync/v2.1` payload.
 */
export const buildAlRamlahVendorSyncV2 = buildAlRamlahVendorSyncV2_1;

/**
 * Validates that vendor-sync target URL points strictly to Al Ramlah Travels
 * (`https://alramlahtravels.com/...`, `https://www.alramlahtravels.com/...`, or `https://*.alramlahtravels.com/...`)
 * or local dev loopback (`http(s)://localhost:...`, `http(s)://127.0.0.1:...`, `http(s)://[::1]:...`),
 * rejecting arbitrary third-party HTTPS hosts and NEVER targeting `saer.pk` (`CONST-SEC-01`).
 */
export function assertAllowedAlRamlahSyncUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid vendor-sync URL "${rawUrl}".`);
  }

  const host = parsed.hostname.toLowerCase();
  if (host === "saer.pk" || host.endsWith(".saer.pk")) {
    throw new Error(
      `CONST-SEC-01 violation: refusing vendor-sync POST to SAER.PK host "${host}".`,
    );
  }

  const isLoopback =
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    (host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      host === "::1");
  const isAlRamlahHttps =
    parsed.protocol === "https:" &&
    (host === "alramlahtravels.com" || host.endsWith(".alramlahtravels.com"));

  if (!isLoopback && !isAlRamlahHttps) {
    throw new Error(
      `Disallowed vendor-sync URL "${rawUrl}". Only http://localhost:..., http://127.0.0.1:..., or https://alramlahtravels.com/... is permitted.`,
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
 * Pushes a validated `al-ramlah-vendor-sync/v2.1` payload via authenticated `POST`
 * to Al Ramlah Travels' admin-gated `/api/admin/vendor-sync` endpoint (`OD-07`).
 */
export async function pushAlRamlahVendorSync(
  payload: AlRamlahVendorSyncPayloadV2_1,
  configOverride?: PushAlRamlahVendorSyncConfigOverride,
): Promise<PushAlRamlahVendorSyncResult> {
  const validatedPayload = AlRamlahVendorSyncPayloadV2_1Schema.parse(payload);
  const loaded = loadAlRamlahSyncConfig(configOverride?.credentialsFile);

  const rawSyncUrl = configOverride?.syncUrl?.trim() || loaded.syncUrl;
  const validatedUrl = assertAllowedAlRamlahSyncUrl(rawSyncUrl);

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
    logger.info("Pushed al-ramlah-vendor-sync/v2.1 payload", {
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
