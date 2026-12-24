import { createHash } from "node:crypto";
import { z } from "zod";
import { SAER_UMRAH_URL } from "../chrome.js";
import {
  computeArrivesNextDay,
  detectOrSimilarHotelName,
  extractAirlineIataFromFlightNumber,
  extractHhMm,
  extractSaerPortalHash,
  extractSaerUpstreamTicketId,
  matchesAirlineQuery,
  matchesCityQuery,
  matchesRoutePattern,
  normalizeAirlineCode,
  normalizeBaggageText,
  normalizeCanonicalFlightCodeToken,
  normalizeCityCode,
  normalizeDistanceMeters,
  normalizeFlightNumber,
  normalizeIsoDate,
  parseHotelStars,
  resolveSaerPortalUpstreamSource,
  sanitizeHotelUrl,
} from "../domain/aliases.js";
import { isSaerRawAlreadyNet, type RoomType } from "../domain/pricing.js";
import {
  matchesDurationRange,
  type EnrichedHotelLeg,
  type FlightSegmentDraft,
  type PackageFilterCriteria,
  type RawPackageCandidate,
} from "../domain/ranking.js";
import { logger } from "../logger.js";
import {
  addCalendarDaysIso,
  diffCalendarDaysIso,
  formatPktTimestamp,
  getTodayPktIsoDate,
} from "../platform.js";
import { saerApiJson, saerApiJsonBatchDetailed } from "./api.js";
import {
  SaerAuthExpiredError,
  SaerCooldownError,
  SaerTransientReloadError,
} from "./pacing.js";
import type { QuarantinedSaerItem, RawTicketRecord } from "./tickets.js";

/**
 * Zod backward-compatible cap (pre-Wave-2 `web/` callers may pass up to 15).
 */
export const MAX_FLIGHTS_TO_EXPAND_CAP = 15;

/**
 * Hard uncached `?flight=` HTTP expansion cap per single RPC so worst-case latency
 * stays `<= 10 × 14s = 140s`, safely beneath the `300s` RemoteCore timeout (`SG-04`).
 */
export const MAX_UNCACHED_FLIGHTS_PER_RPC = 10;
export const DEFAULT_FLIGHTS_TO_EXPAND = 5;

export const BOARD_CACHE_TTL_MS = 25 * 60_000;
export const MARKUP_CACHE_TTL_MS = 6 * 3_600_000;
export const SECONDARY_CATALOG_TTL_MS = 12 * 3_600_000;

export const SAER_EXPECTED_ROE_PKR_PER_SAR = 75.5;
export const SAER_EXPECTED_PACKAGE_DISCOUNT_PKR = 16_000;
export const SAER_LAND_CWB_NET_PKR = 69_025;
export const SAER_LAND_INFANT_NET_PKR = 42_230;
export const SAER_WITH_FLIGHT_CWB_DELTA_PKR = 68_025;
export const SAER_WITH_FLIGHT_INFANT_NET_PKR = 72_230;

export const FlightBoardHotelMetaSchema = z
  .object({
    name: z.string(),
    city: z.string(),
    distance_meters: z.number().nullable().optional(),
    walking_distance_meters: z.number().nullable().optional(),
    walking_time_minutes: z.number().nullable().optional(),
    address: z.string().nullable().optional(),
    landmark: z.string().nullable().optional(),
    google_location_link: z.string().nullable().optional(),
    video_url: z.string().nullable().optional(),
    hotel_type: z.string().nullable().optional(),
    contact_number: z.string().nullable().optional(),
    code: z.string().nullable().optional(),
    road: z.string().nullable().optional(),
    shuttle: z.boolean().nullable().optional(),
    images: z.array(z.string()).optional(),
  })
  .passthrough();

export type FlightBoardHotelMeta = z.infer<typeof FlightBoardHotelMetaSchema>;

const FlightBoardSegmentSchema = z
  .object({
    flight_number: z.string().nullable().optional(),
    flight_no: z.string().nullable().optional(),
    airline_code: z.string().nullable().optional(),
    origin: z.string().nullable().optional(),
    from: z.string().nullable().optional(),
    departure_city: z.string().nullable().optional(),
    destination: z.string().nullable().optional(),
    to: z.string().nullable().optional(),
    arrival_city: z.string().nullable().optional(),
    dep_date: z.string().nullable().optional(),
    date: z.string().nullable().optional(),
    arr_date: z.string().nullable().optional(),
    departure_datetime: z.string().nullable().optional(),
    arrival_datetime: z.string().nullable().optional(),
    dep_time: z.string().nullable().optional(),
    arr_time: z.string().nullable().optional(),
    equipment: z.string().nullable().optional(),
  })
  .passthrough();

const FlightBoardRowSchema = z
  .object({
    hotels: z.array(
      z
        .object({
          name: z.string(),
          city: z.string(),
          nights: z.number(),
          distance_meters: z.number().nullable().optional(),
          check_in: z.string().nullable().optional(),
          check_out: z.string().nullable().optional(),
        })
        .passthrough(),
    ),
    num_days: z.number(),
    package_name: z.string().optional().default("Umrah Package"),
    prices: z
      .object({
        sharing: z.number().nullable().optional(),
        quint: z.number().nullable().optional(),
        double: z.number().nullable().optional(),
        triple: z.number().nullable().optional(),
        quad: z.number().nullable().optional(),
        child_without_bed: z.number().nullable().optional(),
        infant: z.number().nullable().optional(),
      })
      .passthrough()
      .default({}),
    from_price: z.number().nullable().optional(),
  })
  .passthrough();

const FlightBoardFlightSchema = z
  .object({
    flight_id: z.string(),
    airline: z.string(),
    airline_code: z.string().nullable().optional().default(""),
    seats: z.number().default(0),
    seats_plus: z.boolean().optional(),
    from_price: z.number().nullable().optional(),
    flight_details: z
      .object({
        flight_number: z.string().optional().default(""),
        flight_type: z.string().optional().default("Non-Stop"),
        departure_city: z.string().optional().default(""),
        departure_city_name: z.string().optional().default(""),
        arrival_city: z.string().optional().default(""),
        arrival_city_name: z.string().optional().default(""),
        departure_datetime: z.string().optional().default(""),
        arrival_datetime: z.string().optional().default(""),
        baggage_weight: z.string().nullable().optional(),
        meal: z.union([z.boolean(), z.string()]).nullable().optional(),
        meal_included: z.boolean().nullable().optional(),
        segments: z.array(FlightBoardSegmentSchema).optional(),
        return_trip: z
          .object({
            airline_code: z.string().nullable().optional(),
            flight_number: z.string().optional().default(""),
            flight_type: z.string().nullable().optional(),
            departure_city: z.string().optional().default(""),
            arrival_city: z.string().optional().default(""),
            departure_datetime: z.string().optional().default(""),
            arrival_datetime: z.string().optional().default(""),
            baggage_weight: z.string().nullable().optional(),
            segments: z.array(FlightBoardSegmentSchema).optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough(),
    package_days: z.number().default(14),
    infant_fare_pending: z.boolean().optional().default(true),
    rows: z.array(FlightBoardRowSchema).default([]),
    by_days: z.record(z.string(), z.unknown()).optional(),
    departure_date: z.string(),
    departure_city: z.string().optional().default(""),
    row_count: z.number().optional().default(0),
  })
  .passthrough();

export type FlightBoardFlight = z.infer<typeof FlightBoardFlightSchema>;

export const FlightBoardResponseSchema = z.object({
  flights: z.array(FlightBoardFlightSchema).default([]),
  hotels: z.record(z.string(), FlightBoardHotelMetaSchema).default({}),
  generated_at: z.string().optional(),
  enabled: z.boolean().optional(),
  building: z.boolean().optional(),
});

export type FlightBoardResponse = z.infer<typeof FlightBoardResponseSchema>;

export const AgencyMarkupResponseSchema = z.object({
  group_tickets: z.number().optional().default(0),
  umrah: z.number().optional().default(0),
  flights: z.number().optional().default(0),
});

export interface HotelStayTariffEntry {
  vendorHotelRef: string;
  name: string;
  city: "makkah" | "madinah";
  stars: number | null;
  distanceMeters: number | null;
  isShuttle: boolean;
  road: string | null;
  orSimilar: boolean;
  googleMapsUrl: string | null;
  currency: "SAR";
  roePkrPerSar: number;
  validFrom: string;
  validUntil: string;
  mealPlan: "room_only";
  sharingExcluded: boolean;
  nightlyRatesSar: {
    sharing: number | null;
    quad: number | null;
    triple: number | null;
    double: number | null;
    room: number | null;
  };
  sharingNetNightlyPkr: number | null;
  privateRoomNetNightlyPkr: number | null;
}

export interface HotelStaysTariffSnapshot {
  fetchedAtPkt: string;
  cacheHit: boolean;
  validFrom: string;
  validUntil: string;
  expectedRoePkrPerSar: number;
  observedRoePkrPerSar: number;
  roeDrifted: boolean;
  hotelTariffHash: string;
  hotels: HotelStayTariffEntry[];
  warnings: string[];
}

export interface DiscountCanarySnapshot {
  checkedAtIso: string;
  cacheHit: boolean;
  discountGroupId: string | null;
  discountGroupName: string | null;
  commissionGroupId: string | null;
  creditLimitPkr: number | null;
  isActive: boolean;
  expectedPackageDiscountPkr: number;
  observedPackageDiscountPkr: number | null;
  observedChildDiscountPkr: number | null;
  observedChildNoBedDiscountPkr: number | null;
  observedInfantDiscountPkr: number | null;
  observedTicketDiscountPkr: number | null;
  quoteChecked: boolean;
  quoteDriftPkr: number | null;
  drifted: boolean;
  warnings: string[];
}

interface CachedBoard {
  fetchedAtMs: number;
  fetchedAtPkt: string;
  portalMarkupUmrahPkr: number;
  portalMarkupGroupTicketsPkr: number;
  board: FlightBoardResponse;
  candidates: RawPackageCandidate[];
  quarantinedItems: QuarantinedSaerItem[];
}

let boardCache: CachedBoard | null = null;
let markupCache: {
  fetchedAtMs: number;
  value: { umrah: number; groupTickets: number; flights: number };
} | null = null;
const perFlightCache = new Map<
  string,
  {
    fetchedAtMs: number;
    candidates: RawPackageCandidate[];
    quarantinedItems: QuarantinedSaerItem[];
  }
>();
let hotelStaysCache: {
  fetchedAtMs: number;
  snapshot: HotelStaysTariffSnapshot;
} | null = null;
let discountCanaryCache: {
  fetchedAtMs: number;
  snapshot: DiscountCanarySnapshot;
} | null = null;
const landSearchCache = new Map<
  string,
  {
    fetchedAtMs: number;
    fetchedAtPkt: string;
    portalMarkupUmrahPkr: number;
    candidates: RawPackageCandidate[];
    sourceUrl: string;
  }
>();

export function clearPackageCachesForTests(): void {
  boardCache = null;
  markupCache = null;
  perFlightCache.clear();
  hotelStaysCache = null;
  discountCanaryCache = null;
  landSearchCache.clear();
}

export function isBoardCacheFresh(nowMs: number = Date.now()): boolean {
  return Boolean(
    boardCache &&
      nowMs - boardCache.fetchedAtMs < BOARD_CACHE_TTL_MS &&
      boardCache.candidates.length > 0,
  );
}

export function getCachedHotelStaysTariffs(
  nowMs: number = Date.now(),
): HotelStaysTariffSnapshot | null {
  if (
    hotelStaysCache &&
    nowMs - hotelStaysCache.fetchedAtMs < SECONDARY_CATALOG_TTL_MS
  ) {
    return { ...hotelStaysCache.snapshot, cacheHit: true };
  }
  return null;
}

export function getCachedDiscountCanary(
  nowMs: number = Date.now(),
): DiscountCanarySnapshot | null {
  if (
    discountCanaryCache &&
    nowMs - discountCanaryCache.fetchedAtMs < SECONDARY_CATALOG_TTL_MS
  ) {
    return { ...discountCanaryCache.snapshot, cacheHit: true };
  }
  return null;
}

function normalizeHotelLookupPart(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeHotelCityLookup(raw: string): string {
  const cleaned = normalizeHotelLookupPart(raw);
  if (/^(?:makkah|mecca|makka)$/.test(cleaned)) return "makkah";
  if (/^(?:madinah|madina|medina)$/.test(cleaned)) return "madinah";
  return cleaned;
}

function lookupHotelMeta(
  hotelsMap: FlightBoardResponse["hotels"],
  name: string,
  city: string,
) {
  const normName = normalizeHotelLookupPart(name);
  const normCity = normalizeHotelCityLookup(city);
  const canonicalKey = `${normName}|${normCity}`;
  if (hotelsMap[canonicalKey]) return hotelsMap[canonicalKey]!;
  const rawKey = `${name.trim().toLowerCase()}|${city.trim().toLowerCase()}`;
  if (hotelsMap[rawKey]) return hotelsMap[rawKey]!;
  for (const entry of Object.values(hotelsMap)) {
    if (
      normalizeHotelLookupPart(entry.name) === normName &&
      normalizeHotelCityLookup(entry.city) === normCity
    ) {
      return entry;
    }
  }
  return null;
}

/**
 * Computes a deterministic content-hashed option ID (`${flightId}#${hash12}`) based on
 * `flight_id | package_name | makkahNights | madinahNights | legs`, appending `~2`/`~3` only on exact collisions (`E-066`).
 */
export function buildContentHashedPackageId(
  flightId: string,
  row: z.infer<typeof FlightBoardRowSchema>,
  seenIds: Set<string>,
): string {
  const makkahNights = row.hotels
    .filter((h) => /makkah|mecca|makka/i.test(h.city))
    .reduce((sum, h) => sum + h.nights, 0);
  const madinahNights = row.hotels
    .filter((h) => /madinah|madina|medina/i.test(h.city))
    .reduce((sum, h) => sum + h.nights, 0);
  const legsKey = row.hotels
    .map(
      (h) =>
        `${normalizeHotelCityLookup(h.city)}:${normalizeHotelLookupPart(h.name)}:${h.nights}`,
    )
    .join(",");
  const normalizedKey = [
    flightId.trim(),
    row.package_name.trim().toLowerCase().replace(/\s+/g, " "),
    String(makkahNights),
    String(madinahNights),
    legsKey,
  ].join("|");
  const hash12 = createHash("sha256")
    .update(normalizedKey)
    .digest("hex")
    .slice(0, 12);
  const baseId = `${flightId}#${hash12}`;
  let candidateId = baseId;
  if (seenIds.has(candidateId)) {
    let suffix = 2;
    while (seenIds.has(`${baseId}~${suffix}`)) {
      suffix++;
    }
    candidateId = `${baseId}~${suffix}`;
  }
  seenIds.add(candidateId);
  return candidateId;
}

function parseFlightBoardSafely(raw: unknown): FlightBoardResponse {
  const envelope = z
    .object({
      flights: z.array(z.unknown()).default([]),
      hotels: z.record(z.string(), z.unknown()).default({}),
      generated_at: z.string().optional(),
      enabled: z.boolean().optional(),
      building: z.boolean().optional(),
    })
    .parse(raw);

  if (envelope.building === true || envelope.enabled === false) {
    throw new Error(
      `SAER.PK flight-board is unavailable (building=${String(envelope.building)}, enabled=${String(envelope.enabled)}).`,
    );
  }

  const hotels: Record<string, FlightBoardHotelMeta> = {};
  for (const [k, v] of Object.entries(envelope.hotels)) {
    const parsed = FlightBoardHotelMetaSchema.safeParse(v);
    if (parsed.success) {
      hotels[k] = parsed.data;
    } else {
      logger.warn("Skipped malformed SAER hotel metadata entry", {
        key: k,
        issue: parsed.error.issues[0]?.message ?? "invalid hotel meta",
      });
    }
  }

  const flights: FlightBoardFlight[] = [];
  for (let i = 0; i < envelope.flights.length; i++) {
    const parsed = FlightBoardFlightSchema.safeParse(envelope.flights[i]);
    if (parsed.success) {
      flights.push(parsed.data);
    } else {
      logger.warn("Skipped malformed SAER flight entry", {
        index: i,
        issue: parsed.error.issues[0]?.message ?? "invalid flight record",
      });
    }
  }

  return {
    flights,
    hotels,
    generated_at: envelope.generated_at,
    enabled: envelope.enabled,
    building: envelope.building,
  };
}

function normalizeBoardAirlineIata(
  fl: FlightBoardFlight,
  flightNumberRaw?: string | null,
): string {
  const normCode = normalizeAirlineCode(fl.airline_code);
  if (/^[A-Z0-9]{2,3}$/.test(normCode)) return normCode;
  const inferred = extractAirlineIataFromFlightNumber(
    flightNumberRaw ?? fl.flight_details.flight_number,
  );
  if (/^[A-Z0-9]{2,3}$/.test(inferred)) return inferred;
  const fromName = normalizeAirlineCode(fl.airline);
  if (/^[A-Z0-9]{2,3}$/.test(fromName)) return fromName;
  return "";
}

function parseBoardSegments(
  rawSegments: z.infer<typeof FlightBoardSegmentSchema>[] | undefined,
  airlineCode: string,
  airlineName: string,
  fallbackDate: string,
): FlightSegmentDraft[] {
  if (!rawSegments || rawSegments.length === 0) return [];
  const out: FlightSegmentDraft[] = [];
  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i]!;
    const originCode = normalizeCityCode(
      seg.origin ?? seg.from ?? seg.departure_city,
    );
    const destinationCode = normalizeCityCode(
      seg.destination ?? seg.to ?? seg.arrival_city,
    );
    const depDate =
      normalizeIsoDate(seg.dep_date ?? seg.date ?? seg.departure_datetime) ||
      fallbackDate;
    const arrDateRaw = normalizeIsoDate(seg.arr_date ?? seg.arrival_datetime);
    const depTime = extractHhMm(seg.dep_time ?? seg.departure_datetime);
    const arrTime = extractHhMm(seg.arr_time ?? seg.arrival_datetime);
    const segCarrier =
      normalizeAirlineCode(seg.airline_code) || airlineCode;
    const rawFn = (seg.flight_no ?? seg.flight_number ?? "").trim();
    const flightNumber = rawFn
      ? normalizeFlightNumber(rawFn, segCarrier, airlineName)
      : segCarrier
        ? `${segCarrier} TBA`
        : "TBA";
    if (!originCode || !destinationCode || !depDate) continue;
    const carrierIata =
      extractAirlineIataFromFlightNumber(flightNumber) ||
      (/^[A-Z0-9]{2,3}$/.test(segCarrier) ? segCarrier : null);
    const arrivesNextDay = computeArrivesNextDay(
      seg.departure_datetime ?? depTime,
      seg.arrival_datetime ?? arrTime,
      depDate,
      arrDateRaw || null,
    );
    out.push({
      leg: i + 1,
      carrierIata,
      flightNumber: flightNumber.slice(0, 64),
      originCode,
      destinationCode,
      departureDate: depDate,
      departureTime: depTime,
      arrivalDate: arrDateRaw || null,
      arrivalTime: arrTime,
      ...(arrivesNextDay ? { arrivesNextDay: true } : {}),
      ...(seg.equipment?.trim() ? { equipment: seg.equipment.trim() } : {}),
    });
  }
  return out;
}

/**
 * Evaluates flight-level date sanity before `?flight=` expansion (`SAER-EC-06` / `SG-18`).
 * Catches inverted return dates (e.g. UpSky `fixid=3797` dep `2027-01-15` / ret `2027-01-04`, `-11d`)
 * and contradictory `returnDate - departureDate` vs `num_days` spans (`|span - numDays| > 2`).
 */
export function evaluateFlightBoardSanity(
  fl: FlightBoardFlight,
): { ok: true } | { ok: false; reason: string; detail: string } {
  const fd = fl.flight_details;
  const departureDate = normalizeIsoDate(
    fl.departure_date || fd.departure_datetime,
  );
  if (!departureDate) {
    return {
      ok: false,
      reason: "invalid_departure_date",
      detail: `Unparseable departure_date "${fl.departure_date}"`,
    };
  }
  const returnDt = fd.return_trip?.departure_datetime ?? null;
  const rawReturnDate = returnDt ? normalizeIsoDate(returnDt) : "";
  if (rawReturnDate && rawReturnDate <= departureDate) {
    return {
      ok: false,
      reason: "inverted_return_date",
      detail: `returnDate ${rawReturnDate} <= departureDate ${departureDate}`,
    };
  }
  if (rawReturnDate) {
    const spanDays = diffCalendarDaysIso(departureDate, rawReturnDate);
    const expectedNights =
      fl.rows[0]?.num_days ?? (fl.package_days > 1 ? fl.package_days - 1 : null);
    if (
      spanDays !== null &&
      expectedNights !== null &&
      expectedNights > 0 &&
      Math.abs(spanDays - expectedNights) > 2 &&
      Math.abs(spanDays - fl.package_days) > 2
    ) {
      return {
        ok: false,
        reason: "duration_span_mismatch",
        detail: `Calendar span ${spanDays}d disagrees with package_days=${fl.package_days} / num_days=${expectedNights}`,
      };
    }
  }
  return { ok: true };
}

export function computeFlightPhysicalKey(fl: FlightBoardFlight): string {
  const fd = fl.flight_details;
  const airlineCode = normalizeBoardAirlineIata(fl);
  const outSegments = parseBoardSegments(
    fd.segments,
    airlineCode,
    fl.airline,
    normalizeIsoDate(fl.departure_date) || "",
  );
  const retSegments = parseBoardSegments(
    fd.return_trip?.segments,
    normalizeAirlineCode(fd.return_trip?.airline_code) || airlineCode,
    fl.airline,
    normalizeIsoDate(fd.return_trip?.departure_datetime) || "",
  );

  const outToken =
    outSegments.length > 0
      ? outSegments
          .map((s) =>
            normalizeCanonicalFlightCodeToken(
              s.flightNumber,
              s.carrierIata ?? airlineCode,
              fl.airline,
            ),
          )
          .join("+")
      : normalizeCanonicalFlightCodeToken(
          fd.flight_number,
          airlineCode,
          fl.airline,
        );
  const retToken =
    retSegments.length > 0
      ? retSegments
          .map((s) =>
            normalizeCanonicalFlightCodeToken(
              s.flightNumber,
              s.carrierIata ?? airlineCode,
              fl.airline,
            ),
          )
          .join("+")
      : fd.return_trip?.flight_number
        ? normalizeCanonicalFlightCodeToken(
            fd.return_trip.flight_number,
            normalizeAirlineCode(fd.return_trip.airline_code) || airlineCode,
            fl.airline,
          )
        : "";
  const depDate =
    normalizeIsoDate(fl.departure_date || fd.departure_datetime) ||
    fl.departure_date.slice(0, 10);
  const retDate = normalizeIsoDate(fd.return_trip?.departure_datetime) || "";
  const outOrig =
    outSegments[0]?.originCode ||
    normalizeCityCode(fd.departure_city || fl.departure_city);
  const outDest =
    outSegments[outSegments.length - 1]?.destinationCode ||
    normalizeCityCode(fd.arrival_city);

  return [
    airlineCode,
    outToken,
    depDate,
    outOrig,
    outDest,
    retDate,
    retToken,
  ].join("|");
}

function getFlightReferenceFromPrice(fl: FlightBoardFlight): number {
  if (
    typeof fl.from_price === "number" &&
    Number.isFinite(fl.from_price) &&
    fl.from_price > 0
  ) {
    return fl.from_price;
  }
  let lowest = Number.POSITIVE_INFINITY;
  for (const row of fl.rows) {
    const prices = [
      row.from_price,
      row.prices.sharing,
      row.prices.quint,
      row.prices.quad,
      row.prices.triple,
      row.prices.double,
    ];
    for (const p of prices) {
      if (typeof p === "number" && Number.isFinite(p) && p > 0 && p < lowest) {
        lowest = p;
      }
    }
  }
  return lowest;
}

/**
 * Collapses physically identical duplicate flight cards BEFORE `?flight=` HTTP expansion
 * (`SAER-EC-09` / `SG-14`), saving ~40 wasted `?flight=` quota calls per cycle.
 * Picks lowest positive `from_price`, then highest `seats`, then deterministic `flight_id`.
 */
export function deduplicateBoardFlights(flights: FlightBoardFlight[]): {
  winners: FlightBoardFlight[];
  duplicateIdsByWinner: Map<string, string[]>;
  droppedFlightIds: string[];
} {
  const byKey = new Map<string, FlightBoardFlight[]>();
  const keyOrder: string[] = [];

  for (const fl of flights) {
    const pKey = computeFlightPhysicalKey(fl);
    const list = byKey.get(pKey);
    if (list) {
      list.push(fl);
    } else {
      byKey.set(pKey, [fl]);
      keyOrder.push(pKey);
    }
  }

  const winners: FlightBoardFlight[] = [];
  const duplicateIdsByWinner = new Map<string, string[]>();
  const droppedFlightIds: string[] = [];

  for (const pKey of keyOrder) {
    const group = byKey.get(pKey)!;
    if (group.length === 1) {
      winners.push(group[0]!);
      continue;
    }
    const sorted = [...group].sort((a, b) => {
      const priceDiff =
        getFlightReferenceFromPrice(a) - getFlightReferenceFromPrice(b);
      if (priceDiff !== 0) return priceDiff;
      const seatDiff = (b.seats ?? 0) - (a.seats ?? 0);
      if (seatDiff !== 0) return seatDiff;
      return a.flight_id.localeCompare(b.flight_id);
    });
    const winner = sorted[0]!;
    winners.push(winner);
    const allIds = sorted.map((f) => f.flight_id);
    duplicateIdsByWinner.set(winner.flight_id, allIds);
    for (let i = 1; i < sorted.length; i++) {
      droppedFlightIds.push(sorted[i]!.flight_id);
    }
  }

  return { winners, duplicateIdsByWinner, droppedFlightIds };
}

export function buildCandidatesFromBoardWithQuarantine(
  board: FlightBoardResponse,
): {
  candidates: RawPackageCandidate[];
  quarantinedItems: QuarantinedSaerItem[];
} {
  const out: RawPackageCandidate[] = [];
  const quarantinedItems: QuarantinedSaerItem[] = [];
  const rawAlreadyNet = isSaerRawAlreadyNet();

  const flightIdsByPhysicalKey = new Map<string, string[]>();
  for (const fl of board.flights) {
    const pKey = computeFlightPhysicalKey(fl);
    const list = flightIdsByPhysicalKey.get(pKey) ?? [];
    list.push(fl.flight_id);
    flightIdsByPhysicalKey.set(pKey, list);
  }

  for (const fl of board.flights) {
    const sanity = evaluateFlightBoardSanity(fl);
    if (!sanity.ok) {
      logger.warn("Quarantined SAER flight board entry", {
        flightId: fl.flight_id,
        reason: sanity.reason,
        detail: sanity.detail,
      });
      quarantinedItems.push({
        vendorExternalRef: `saer:flight:${fl.flight_id}`,
        entityType: "package",
        reason: sanity.reason,
        detail: sanity.detail,
      });
      continue;
    }

    const fd = fl.flight_details;
    const departureDate = normalizeIsoDate(
      fl.departure_date || fd.departure_datetime,
    );
    const returnDt = fd.return_trip?.departure_datetime ?? null;
    const rawReturnDate = returnDt ? normalizeIsoDate(returnDt) : "";
    const returnDate =
      rawReturnDate && rawReturnDate >= departureDate ? rawReturnDate : null;

    const airlineCode = normalizeBoardAirlineIata(fl);
    const retAirlineCode =
      normalizeAirlineCode(fd.return_trip?.airline_code) || airlineCode;

    const outboundSegments = parseBoardSegments(
      fd.segments,
      airlineCode,
      fl.airline,
      departureDate,
    );
    const returnSegments = returnDate
      ? parseBoardSegments(
          fd.return_trip?.segments,
          retAirlineCode,
          fl.airline,
          returnDate,
        )
      : [];

    const outOrig =
      outboundSegments[0]?.originCode ||
      normalizeCityCode(fd.departure_city || fl.departure_city);
    const outDest =
      outboundSegments[outboundSegments.length - 1]?.destinationCode ||
      normalizeCityCode(fd.arrival_city);
    const retOrig =
      returnSegments[0]?.originCode ||
      normalizeCityCode(fd.return_trip?.departure_city || outDest);
    const retDest =
      returnSegments[returnSegments.length - 1]?.destinationCode ||
      normalizeCityCode(
        fd.return_trip?.arrival_city || fd.departure_city || fl.departure_city,
      );

    const flightNumberOut =
      outboundSegments.length > 0
        ? outboundSegments.map((s) => s.flightNumber).join(" / ")
        : fd.flight_number.includes("/")
          ? fd.flight_number
              .split("/")
              .map((part) => normalizeFlightNumber(part, airlineCode, fl.airline))
              .filter(Boolean)
              .join(" / ")
          : normalizeFlightNumber(fd.flight_number, airlineCode, fl.airline);

    const flightNumberReturn =
      returnSegments.length > 0
        ? returnSegments.map((s) => s.flightNumber).join(" / ")
        : fd.return_trip?.flight_number
          ? fd.return_trip.flight_number.includes("/")
            ? fd.return_trip.flight_number
                .split("/")
                .map((part) =>
                  normalizeFlightNumber(part, retAirlineCode, fl.airline),
                )
                .filter(Boolean)
                .join(" / ")
            : normalizeFlightNumber(
                fd.return_trip.flight_number,
                retAirlineCode,
                fl.airline,
              )
          : null;

    let stops = 0;
    let viaAirportCode: string | null = null;
    if (outboundSegments.length > 0) {
      stops = Math.max(0, outboundSegments.length - 1);
      if (outboundSegments.length >= 2) {
        const via = outboundSegments[0]!.destinationCode;
        viaAirportCode = /^[A-Z]{3}$/.test(via) ? via : null;
      }
    } else if (flightNumberOut.includes("/")) {
      stops = Math.max(1, flightNumberOut.split("/").length - 1);
    } else if (/2[-\s]?stop/i.test(fd.flight_type)) {
      stops = 2;
    } else if (/1[-\s]?stop|via/i.test(fd.flight_type)) {
      stops = 1;
    } else {
      stops = 0;
    }
    const isDirect = stops === 0;

    const outboundArrivesNextDay =
      outboundSegments.some((s) => s.arrivesNextDay === true) ||
      computeArrivesNextDay(fd.departure_datetime, fd.arrival_datetime);
    const returnArrivesNextDay = returnDate
      ? returnSegments.some((s) => s.arrivesNextDay === true) ||
        computeArrivesNextDay(
          fd.return_trip?.departure_datetime,
          fd.return_trip?.arrival_datetime,
        )
      : false;

    const portalHash = extractSaerPortalHash(fl.flight_id);
    const upstreamSource = resolveSaerPortalUpstreamSource(
      portalHash,
      "saer-all-flights",
    );
    const upstreamTicketId = extractSaerUpstreamTicketId(fl.flight_id);
    const upstreamRefs: Record<string, string> = {
      raw_id: fl.flight_id,
      ...(portalHash ? { portal_hash: portalHash } : {}),
      ...(upstreamTicketId ? { upstream_ticket_id: upstreamTicketId } : {}),
    };

    const physicalFlightKey = computeFlightPhysicalKey(fl);
    const duplicatePhysicalFlightIds = (
      flightIdsByPhysicalKey.get(physicalFlightKey) ?? []
    ).filter((id) => id !== fl.flight_id);

    const seenPackageIds = new Set<string>();
    for (const row of fl.rows) {
      const enrichedHotels: EnrichedHotelLeg[] = row.hotels.map((h) => {
        const meta = lookupHotelMeta(board.hotels, h.name, h.city);
        const rawDist =
          h.distance_meters ??
          meta?.distance_meters ??
          meta?.walking_distance_meters ??
          null;
        return {
          name: h.name,
          city: h.city,
          nights: h.nights,
          distanceMeters: normalizeDistanceMeters(rawDist),
          walkingTimeMinutes: meta?.walking_time_minutes ?? null,
          road: meta?.road || null,
          address: meta?.address || null,
          hotelType: meta?.hotel_type || null,
          shuttle: meta?.shuttle ?? null,
          code: meta?.code?.trim() || null,
          googleMapsUrl: sanitizeHotelUrl(meta?.google_location_link),
          contactNumber: meta?.contact_number || null,
          orSimilar: detectOrSimilarHotelName(h.name),
          ...(h.check_in ? { checkInDate: normalizeIsoDate(h.check_in) || null } : {}),
          ...(h.check_out ? { checkOutDate: normalizeIsoDate(h.check_out) || null } : {}),
        };
      });

      const rawPrices: Partial<Record<RoomType, number | null>> = {
        sharing:
          row.prices.sharing !== undefined &&
          row.prices.sharing !== null &&
          row.prices.sharing > 0
            ? Math.round(row.prices.sharing)
            : null,
        quint:
          row.prices.quint !== undefined &&
          row.prices.quint !== null &&
          row.prices.quint > 0
            ? Math.round(row.prices.quint)
            : null,
        quad:
          row.prices.quad !== undefined &&
          row.prices.quad !== null &&
          row.prices.quad > 0
            ? Math.round(row.prices.quad)
            : null,
        triple:
          row.prices.triple !== undefined &&
          row.prices.triple !== null &&
          row.prices.triple > 0
            ? Math.round(row.prices.triple)
            : null,
        double:
          row.prices.double !== undefined &&
          row.prices.double !== null &&
          row.prices.double > 0
            ? Math.round(row.prices.double)
            : null,
      };

      const mealIncluded =
        typeof fd.meal_included === "boolean"
          ? fd.meal_included
          : typeof fd.meal === "boolean"
            ? fd.meal
            : typeof fd.meal === "string"
              ? /\b(?:yes|included|true|meal)\b/i.test(fd.meal)
                ? true
                : /\b(?:no|none|false|excluded)\b/i.test(fd.meal)
                  ? false
                  : null
              : null;

      const packageId = buildContentHashedPackageId(
        fl.flight_id,
        row,
        seenPackageIds,
      );

      const rowCwb =
        typeof row.prices.child_without_bed === "number" &&
        row.prices.child_without_bed > 0
          ? Math.round(row.prices.child_without_bed)
          : null;
      const rowInfant =
        typeof row.prices.infant === "number" && row.prices.infant > 0
          ? Math.round(row.prices.infant)
          : fl.infant_fare_pending === false
            ? SAER_WITH_FLIGHT_INFANT_NET_PKR
            : null;

      out.push({
        packageId,
        flightId: fl.flight_id,
        packageName: row.package_name,
        mode: "all_flights",
        upstreamSource,
        upstreamRefs,
        airline: fl.airline,
        airlineCode,
        flightNumberOut,
        flightNumberReturn,
        flightType: isDirect ? "Non-Stop" : `${stops}-Stop`,
        isDirect,
        stops,
        viaAirportCode,
        ...(outboundSegments.length > 0 ? { outboundSegments } : {}),
        ...(returnSegments.length > 0 ? { returnSegments } : {}),
        outboundArrivesNextDay,
        returnArrivesNextDay,
        departureCity:
          fl.departure_city || fd.departure_city_name || fd.departure_city,
        departureAirportCode: outOrig,
        arrivalCity: fd.arrival_city_name || fd.arrival_city || outDest,
        arrivalAirportCode: outDest,
        returnAirportOriginCode: retOrig,
        returnAirportDestCode: retDest,
        departureDate,
        departureDatetime: fd.departure_datetime,
        arrivalDatetime: fd.arrival_datetime || null,
        returnDate,
        returnDatetime: returnDt,
        returnArrivalDatetime: fd.return_trip?.arrival_datetime || null,
        baggageOutbound: normalizeBaggageText(fd.baggage_weight),
        baggageReturn: normalizeBaggageText(fd.return_trip?.baggage_weight),
        mealIncluded,
        includesVisa: true,
        includesTransport: true,
        includesZiyarat: false,
        seatsAvailable: Math.max(0, Math.round(fl.seats)),
        seatsPlus: fl.seats_plus === true,
        seatsEstimated: false,
        packageDays: fl.package_days,
        numNights: row.num_days,
        infantFarePending: fl.infant_fare_pending,
        hotels: enrichedHotels,
        rawPrices,
        quintNetPkr: rawPrices.quint ?? null,
        childWithoutBedNetPkr: rowCwb,
        infantNetPkr: rowInfant,
        rawAlreadyNet,
        physicalFlightKey,
        ...(duplicatePhysicalFlightIds.length > 0
          ? { duplicatePhysicalFlightIds }
          : {}),
      });
    }
  }

  return { candidates: out, quarantinedItems };
}

export function buildCandidatesFromBoard(
  board: FlightBoardResponse,
): RawPackageCandidate[] {
  return buildCandidatesFromBoardWithQuarantine(board).candidates;
}

/**
 * Joins cached `/api/flights/agency` records into With-Flight Umrah candidates by `_id === flight_id`
 * for `0` extra HTTP requests (`SG-06`, `SG-15`, `SAER-EC-16`), enriching:
 * - `mealIncluded` (tri-state), `seatsPlus`, `upstreamRefs.{tour_id, group_id, group_price_detail_id}`
 * - Exact With-Flight CWB net (`Math.round(adultSelling + 68_025)`)
 * - Exact With-Flight Infant net (`72_230` when `infantFarePending === false`; strictly `null` when pending)
 */
export function joinTicketContextToCandidates(
  candidates: RawPackageCandidate[],
  rawTickets: readonly RawTicketRecord[],
): RawPackageCandidate[] {
  if (candidates.length === 0 || rawTickets.length === 0) return candidates;
  const byTicketId = new Map<string, RawTicketRecord>();
  for (const r of rawTickets) {
    const id = String(r._id ?? r.id ?? "").trim();
    if (id) byTicketId.set(id, r);
  }
  if (byTicketId.size === 0) return candidates;

  return candidates.map((cand) => {
    if (cand.mode !== "all_flights") return cand;
    const ticket = byTicketId.get(cand.flightId);
    if (!ticket) return cand;

    const adultSellingCandidates = [
      ticket.adult_selling,
      ticket.adult_fare,
      ticket.adult_price,
      ticket.price,
    ];
    let adultSelling: number | null = null;
    for (const v of adultSellingCandidates) {
      if (typeof v === "number" && Number.isFinite(v) && v > 0) {
        adultSelling = Math.round(v);
        break;
      }
    }

    const ticketMeal =
      typeof ticket.meal === "boolean"
        ? ticket.meal
        : typeof ticket.meal === "string"
          ? /\b(?:yes|included|true|meal)\b/i.test(ticket.meal)
            ? true
            : /\b(?:no|none|false|excluded)\b/i.test(ticket.meal)
              ? false
              : null
          : null;

    const mergedRefs: Record<string, string> = {
      ...(cand.upstreamRefs ?? { raw_id: cand.flightId }),
    };
    if (
      ticket.tour_id !== undefined &&
      ticket.tour_id !== null &&
      String(ticket.tour_id).trim()
    ) {
      mergedRefs.tour_id = String(ticket.tour_id).trim();
    }
    if (
      ticket.group_id !== undefined &&
      ticket.group_id !== null &&
      String(ticket.group_id).trim()
    ) {
      mergedRefs.group_id = String(ticket.group_id).trim();
    }
    if (
      ticket.group_price_detail_id !== undefined &&
      ticket.group_price_detail_id !== null &&
      String(ticket.group_price_detail_id).trim()
    ) {
      mergedRefs.group_price_detail_id = String(
        ticket.group_price_detail_id,
      ).trim();
    }

    const derivedCwb =
      cand.childWithoutBedNetPkr ??
      (adultSelling !== null
        ? Math.round(adultSelling + SAER_WITH_FLIGHT_CWB_DELTA_PKR)
        : null);
    const derivedInfant =
      cand.infantNetPkr ??
      (cand.infantFarePending === false
        ? SAER_WITH_FLIGHT_INFANT_NET_PKR
        : null);

    return {
      ...cand,
      mealIncluded: cand.mealIncluded ?? ticketMeal,
      seatsPlus: cand.seatsPlus || ticket.seats_plus === true,
      upstreamRefs: mergedRefs,
      childWithoutBedNetPkr: derivedCwb,
      infantNetPkr: derivedInfant,
    };
  });
}

export async function getActivePortalMarkup(options?: {
  refresh?: boolean;
  signal?: AbortSignal;
}): Promise<{
  umrah: number;
  groupTickets: number;
  flights: number;
}> {
  const now = Date.now();
  if (
    !options?.refresh &&
    markupCache &&
    now - markupCache.fetchedAtMs < MARKUP_CACHE_TTL_MS
  ) {
    return markupCache.value;
  }
  const raw = await saerApiJson<unknown>("/api/agencies/me/markup", {
    signal: options?.signal,
  });
  const parsed = AgencyMarkupResponseSchema.parse(raw);
  const value = {
    umrah: parsed.umrah,
    groupTickets: parsed.group_tickets,
    flights: parsed.flights,
  };
  markupCache = { fetchedAtMs: now, value };
  return value;
}

export async function readPortalMarkupSafely(options?: {
  refresh?: boolean;
  signal?: AbortSignal;
}): Promise<{ umrah: number; groupTickets: number; flights: number }> {
  try {
    return await getActivePortalMarkup(options);
  } catch (err: unknown) {
    if (
      err instanceof SaerCooldownError ||
      err instanceof SaerTransientReloadError ||
      err instanceof SaerAuthExpiredError
    ) {
      throw err;
    }
    return markupCache?.value ?? { umrah: 0, groupTickets: 0, flights: 0 };
  }
}

export async function fetchFlightBoardCandidates(options?: {
  refresh?: boolean;
  refreshMarkup?: boolean;
  signal?: AbortSignal;
}): Promise<{
  candidates: RawPackageCandidate[];
  quarantinedItems: QuarantinedSaerItem[];
  board: FlightBoardResponse;
  fetchedAtPkt: string;
  cacheHit: boolean;
  cacheAgeSeconds: number;
  portalMarkupUmrahPkr: number;
  sourceUrl: string;
}> {
  const now = Date.now();
  if (
    !options?.refresh &&
    boardCache &&
    now - boardCache.fetchedAtMs < BOARD_CACHE_TTL_MS &&
    boardCache.candidates.length > 0
  ) {
    return {
      candidates: boardCache.candidates,
      quarantinedItems: boardCache.quarantinedItems,
      board: boardCache.board,
      fetchedAtPkt: boardCache.fetchedAtPkt,
      cacheHit: true,
      cacheAgeSeconds: Math.round((now - boardCache.fetchedAtMs) / 1000),
      portalMarkupUmrahPkr: boardCache.portalMarkupUmrahPkr,
      sourceUrl: SAER_UMRAH_URL,
    };
  }

  const markup = await readPortalMarkupSafely({
    refresh: options?.refreshMarkup ?? options?.refresh,
    signal: options?.signal,
  });
  const rawBoard = options?.refresh
    ? await saerApiJson<unknown>(
        "/api/public-packages/flight-board?refresh=true",
        { signal: options?.signal },
      ).catch((err: unknown) => {
        if (
          err instanceof SaerCooldownError ||
          err instanceof SaerTransientReloadError ||
          err instanceof SaerAuthExpiredError
        ) {
          throw err;
        }
        const isBadRefreshParam =
          err instanceof Error && /\bHTTP (?:400|422)\b/.test(err.message);
        if (!isBadRefreshParam) throw err;
        return saerApiJson<unknown>("/api/public-packages/flight-board", {
          signal: options?.signal,
        });
      })
    : await saerApiJson<unknown>("/api/public-packages/flight-board", {
        signal: options?.signal,
      });

  const board = parseFlightBoardSafely(rawBoard);
  const { candidates, quarantinedItems } =
    buildCandidatesFromBoardWithQuarantine(board);
  const fetchedAtPkt = formatPktTimestamp();

  if (candidates.length > 0) {
    boardCache = {
      fetchedAtMs: now,
      fetchedAtPkt,
      portalMarkupUmrahPkr: markup.umrah,
      portalMarkupGroupTicketsPkr: markup.groupTickets,
      board,
      candidates,
      quarantinedItems,
    };
  }

  return {
    candidates,
    quarantinedItems,
    board,
    fetchedAtPkt,
    cacheHit: false,
    cacheAgeSeconds: 0,
    portalMarkupUmrahPkr: markup.umrah,
    sourceUrl: SAER_UMRAH_URL,
  };
}

export async function getCachedOrLiveBoardHotels(options?: {
  refresh?: boolean;
  refreshMarkup?: boolean;
  signal?: AbortSignal;
}): Promise<Record<string, FlightBoardHotelMeta>> {
  const now = Date.now();
  if (
    !options?.refresh &&
    boardCache &&
    now - boardCache.fetchedAtMs < BOARD_CACHE_TTL_MS &&
    Object.keys(boardCache.board.hotels).length > 0
  ) {
    return boardCache.board.hotels;
  }
  const summary = await fetchFlightBoardCandidates({
    refresh: options?.refresh,
    refreshMarkup: options?.refreshMarkup,
    signal: options?.signal,
  });
  return summary.board.hotels;
}

export async function fetchFullRowsForFlight(
  flightId: string,
  options?: { refresh?: boolean; refreshMarkup?: boolean; signal?: AbortSignal },
): Promise<{
  candidates: RawPackageCandidate[];
  portalMarkupUmrahPkr: number;
  fetchedAtPkt: string;
}> {
  const now = Date.now();
  const cached = perFlightCache.get(flightId);
  if (
    !options?.refresh &&
    cached &&
    now - cached.fetchedAtMs < BOARD_CACHE_TTL_MS
  ) {
    return {
      candidates: cached.candidates,
      portalMarkupUmrahPkr:
        boardCache?.portalMarkupUmrahPkr ?? markupCache?.value.umrah ?? 0,
      fetchedAtPkt: formatPktTimestamp(),
    };
  }

  const markup = await readPortalMarkupSafely({
    refresh: options?.refreshMarkup ?? options?.refresh,
    signal: options?.signal,
  });
  const raw = await saerApiJson<unknown>(
    `/api/public-packages/flight-board?flight=${encodeURIComponent(flightId)}`,
    { signal: options?.signal },
  );

  const obj = raw as {
    flight?: unknown;
    hotels?: Record<string, unknown>;
    enabled?: boolean;
    building?: boolean;
  };
  if (obj.building === true || obj.enabled === false) {
    throw new Error(
      `SAER.PK flight-board?flight=${flightId} is unavailable (building=${String(obj.building)}, enabled=${String(obj.enabled)}).`,
    );
  }
  const board = parseFlightBoardSafely({
    flights: obj.flight ? [obj.flight] : [],
    hotels: obj.hotels ?? boardCache?.board.hotels ?? {},
    enabled: obj.enabled,
    building: obj.building,
  });

  const { candidates, quarantinedItems } =
    buildCandidatesFromBoardWithQuarantine(board);
  if (candidates.length > 0) {
    perFlightCache.set(flightId, {
      fetchedAtMs: now,
      candidates,
      quarantinedItems,
    });
  }

  return {
    candidates,
    portalMarkupUmrahPkr: markup.umrah,
    fetchedAtPkt: formatPktTimestamp(),
  };
}

/**
 * Automatically expands hotel rows for matching flights with strict Spec `0070` quota safety:
 * - Pre-queue sanity quarantine (`fixid=3797` inverted return dates, span mismatches).
 * - Optional lead-time filter (`minLeadDays`, default `0` for search, `2` for sync exports).
 * - Optional pre-queue duplicate physical flight deduplication (`SG-14`).
 * - Hard cap of `<= MAX_UNCACHED_FLIGHTS_PER_RPC (10)` uncached `?flight=` calls per RPC,
 *   returning any overflow in `deferredFlightIds[]` (never `failedFlightIds[]`).
 * - Single-flight `HTTP 404` -> evicted from cache + reported in `churnedFlightIds[]` (never `failedFlightIds[]`).
 */
export async function fetchDeepExpandedCandidates(
  criteria: PackageFilterCriteria,
  options?: {
    billableSeats?: number;
    includeZeroSeats?: boolean;
    maxFlightsToExpand?: number;
    maxUncachedPerRpc?: number;
    flightIds?: string[];
    minLeadDays?: number;
    todayPkt?: string;
    deduplicatePhysicalFlights?: boolean;
    refresh?: boolean;
    refreshPerFlight?: boolean;
    refreshMarkup?: boolean;
    signal?: AbortSignal;
  },
): Promise<{
  candidates: RawPackageCandidate[];
  flightsExpanded: number;
  flightsEligible: number;
  expandedFlightIds: string[];
  deferredFlightIds: string[];
  churnedFlightIds: string[];
  failedFlightIds: string[];
  quarantinedItems: QuarantinedSaerItem[];
  deduplicatedFlightCount: number;
  fetchedAtPkt: string;
  cacheHit: boolean;
  cacheAgeSeconds: number;
  portalMarkupUmrahPkr: number;
  sourceUrl: string;
}> {
  const shouldRefreshBoard =
    options?.refreshPerFlight !== undefined
      ? Boolean(options.refresh)
      : Boolean(options?.refresh) &&
        !(
          options?.flightIds &&
          options.flightIds.length > 0 &&
          isBoardCacheFresh()
        );

  const summary = await fetchFlightBoardCandidates({
    refresh: shouldRefreshBoard,
    refreshMarkup: options?.refreshMarkup ?? shouldRefreshBoard,
    signal: options?.signal,
  });
  const billableSeats = options?.billableSeats ?? 1;
  const requestedMaxFlights = options?.maxFlightsToExpand;
  const maxUncached = Math.min(
    MAX_UNCACHED_FLIGHTS_PER_RPC,
    Math.max(1, options?.maxUncachedPerRpc ?? MAX_UNCACHED_FLIGHTS_PER_RPC),
  );
  const todayPkt = options?.todayPkt ?? getTodayPktIsoDate();
  const minLeadDateIso =
    options?.minLeadDays && options.minLeadDays > 0
      ? addCalendarDaysIso(todayPkt, options.minLeadDays)
      : null;

  const originList = [
    ...(criteria.origin ? [criteria.origin] : []),
    ...(criteria.origins ?? []),
  ];
  const airlineList = [
    ...(criteria.airline ? [criteria.airline] : []),
    ...(criteria.airlines ?? []),
  ];

  const quarantinedItems: QuarantinedSaerItem[] = [
    ...summary.quarantinedItems,
  ];
  const quarantinedSet = new Set(
    quarantinedItems.map((q) => q.vendorExternalRef),
  );

  const requestedFlightIds = [
    ...new Set(
      (options?.flightIds ?? criteria.flightIds ?? [])
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ].slice(0, MAX_FLIGHTS_TO_EXPAND_CAP);
  const requestedFlightIdSet = new Set(requestedFlightIds);

  const matchingFlights = summary.board.flights.filter((fl) => {
    const sanity = evaluateFlightBoardSanity(fl);
    if (!sanity.ok) {
      const ref = `saer:flight:${fl.flight_id}`;
      if (!quarantinedSet.has(ref)) {
        quarantinedSet.add(ref);
        quarantinedItems.push({
          vendorExternalRef: ref,
          entityType: "package",
          reason: sanity.reason,
          detail: sanity.detail,
        });
      }
      return false;
    }

    const fd = fl.flight_details;
    const depDateIso = normalizeIsoDate(
      fl.departure_date || fd.departure_datetime,
    );
    if (!depDateIso) return false;
    if (
      minLeadDateIso &&
      depDateIso < minLeadDateIso &&
      !requestedFlightIdSet.has(fl.flight_id)
    ) {
      return false;
    }

    const airlineCode = normalizeBoardAirlineIata(fl);
    const outSegments = parseBoardSegments(
      fd.segments,
      airlineCode,
      fl.airline,
      depDateIso,
    );
    const outOrig =
      outSegments[0]?.originCode ||
      normalizeCityCode(fd.departure_city || fl.departure_city);
    const outDest =
      outSegments[outSegments.length - 1]?.destinationCode ||
      normalizeCityCode(fd.arrival_city);
    const retOrig = normalizeCityCode(
      fd.return_trip?.departure_city || outDest,
    );
    const retDest = normalizeCityCode(
      fd.return_trip?.arrival_city || fd.departure_city || fl.departure_city,
    );

    if (
      criteria.routePattern &&
      !matchesRoutePattern(
        outOrig,
        outDest,
        retOrig,
        retDest,
        criteria.routePattern,
      )
    ) {
      return false;
    }
    if (
      originList.length > 0 &&
      !originList.some(
        (o) =>
          matchesCityQuery(outOrig, o) ||
          matchesCityQuery(fl.departure_city, o),
      )
    ) {
      return false;
    }
    if (
      criteria.landingCity &&
      !matchesCityQuery(outDest, criteria.landingCity) &&
      !matchesCityQuery(fd.arrival_city_name, criteria.landingCity)
    ) {
      return false;
    }
    if (
      airlineList.length > 0 &&
      !airlineList.some((a) =>
        matchesAirlineQuery(airlineCode, fl.airline, a),
      )
    ) {
      return false;
    }
    if (criteria.departureDateFrom && depDateIso < criteria.departureDateFrom) {
      return false;
    }
    if (criteria.departureDateTo && depDateIso > criteria.departureDateTo) {
      return false;
    }
    const retDate = normalizeIsoDate(fd.return_trip?.departure_datetime);
    if (criteria.returnDateTo && retDate && retDate > criteria.returnDateTo) {
      return false;
    }
    const numNights = fl.rows[0]?.num_days ?? fl.package_days - 1;
    if (
      !matchesDurationRange(
        fl.package_days,
        numNights,
        criteria.minDays,
        criteria.maxDays,
      )
    ) {
      return false;
    }
    if (criteria.directOnly) {
      const isDirect =
        outSegments.length > 0
          ? outSegments.length === 1
          : !fd.flight_number.includes("/") &&
            /non[-\s]?stop|direct/i.test(fd.flight_type);
      if (!isDirect) return false;
    }
    if (!options?.includeZeroSeats && fl.seats < billableSeats) {
      return false;
    }
    return true;
  });

  let orderedMatchingFlights = matchingFlights;
  let deduplicatedFlightCount = 0;

  if (requestedFlightIds.length > 0) {
    const byFlightId = new Map(matchingFlights.map((fl) => [fl.flight_id, fl]));
    orderedMatchingFlights = requestedFlightIds
      .map((id) => byFlightId.get(id))
      .filter((fl): fl is NonNullable<typeof fl> => Boolean(fl));
    if (options?.deduplicatePhysicalFlights === true) {
      const dedup = deduplicateBoardFlights(orderedMatchingFlights);
      orderedMatchingFlights = dedup.winners;
      deduplicatedFlightCount = dedup.droppedFlightIds.length;
    }
  } else if (options?.deduplicatePhysicalFlights === true) {
    const dedup = deduplicateBoardFlights(orderedMatchingFlights);
    orderedMatchingFlights = dedup.winners;
    deduplicatedFlightCount = dedup.droppedFlightIds.length;
  }

  const defaultMaxFlights =
    requestedFlightIds.length > 0
      ? Math.min(MAX_FLIGHTS_TO_EXPAND_CAP, requestedFlightIds.length)
      : DEFAULT_FLIGHTS_TO_EXPAND;
  const maxFlights = Math.min(
    MAX_FLIGHTS_TO_EXPAND_CAP,
    Math.max(1, requestedMaxFlights ?? defaultMaxFlights),
  );
  const toExpand = orderedMatchingFlights.slice(0, maxFlights);

  const allExpanded: RawPackageCandidate[] = [];
  const expandedFlightIds: string[] = [];
  const deferredFlightIds: string[] = [];
  const churnedFlightIds: string[] = [];
  const failedFlightIds: string[] = [];
  const now = Date.now();
  const uncachedFlights: FlightBoardFlight[] = [];
  const refreshFlights = options?.refreshPerFlight ?? options?.refresh;

  for (const fl of toExpand) {
    const cached = perFlightCache.get(fl.flight_id);
    if (
      !refreshFlights &&
      cached &&
      now - cached.fetchedAtMs < BOARD_CACHE_TTL_MS
    ) {
      allExpanded.push(...cached.candidates);
      expandedFlightIds.push(fl.flight_id);
    } else if (uncachedFlights.length < maxUncached) {
      uncachedFlights.push(fl);
    } else {
      deferredFlightIds.push(fl.flight_id);
    }
  }

  if (uncachedFlights.length > 0) {
    const paths = uncachedFlights.map(
      (fl) =>
        `/api/public-packages/flight-board?flight=${encodeURIComponent(fl.flight_id)}`,
    );
    const batchResults = await saerApiJsonBatchDetailed<{
      flight?: unknown;
      hotels?: Record<string, unknown>;
      enabled?: boolean;
      building?: boolean;
    }>(paths, { signal: options?.signal });

    batchResults.forEach((item, idx) => {
      const fl = uncachedFlights[idx];
      if (!fl) return;

      if (item.notFound) {
        // Single-flight 404 = natural churn (sold out / departed); evict cache & report as churned (`SG-10`)
        perFlightCache.delete(fl.flight_id);
        churnedFlightIds.push(fl.flight_id);
        logger.info("SAER flight returned HTTP 404 during deep expansion (churn)", {
          flightId: fl.flight_id,
          detail: item.error,
        });
        return;
      }

      const raw = item.data;
      if (
        !item.ok ||
        !raw?.flight ||
        raw.building === true ||
        raw.enabled === false
      ) {
        logger.warn(
          "SAER deep flight expansion returned empty or building response",
          {
            flightId: fl.flight_id,
            status: item.status,
            building: raw?.building,
            enabled: raw?.enabled,
          },
        );
        failedFlightIds.push(fl.flight_id);
        return;
      }

      try {
        const parsed = parseFlightBoardSafely({
          flights: [raw.flight],
          hotels: raw.hotels ?? summary.board.hotels,
          enabled: raw.enabled,
          building: raw.building,
        });
        const built = buildCandidatesFromBoardWithQuarantine(parsed);
        for (const q of built.quarantinedItems) {
          if (!quarantinedSet.has(q.vendorExternalRef)) {
            quarantinedSet.add(q.vendorExternalRef);
            quarantinedItems.push(q);
          }
        }
        if (built.candidates.length > 0) {
          perFlightCache.set(fl.flight_id, {
            fetchedAtMs: now,
            candidates: built.candidates,
            quarantinedItems: built.quarantinedItems,
          });
          allExpanded.push(...built.candidates);
          expandedFlightIds.push(fl.flight_id);
        } else if (built.quarantinedItems.length === 0) {
          failedFlightIds.push(fl.flight_id);
        }
      } catch (err: unknown) {
        logger.warn("SAER deep flight expansion row failed validation", {
          flightId: fl.flight_id,
          error: err instanceof Error ? err.message : String(err),
        });
        failedFlightIds.push(fl.flight_id);
      }
    });
  }

  const boardFlightIdsByPhysicalKey = new Map<string, string[]>();
  for (const fl of summary.board.flights) {
    const pKey = computeFlightPhysicalKey(fl);
    const list = boardFlightIdsByPhysicalKey.get(pKey) ?? [];
    list.push(fl.flight_id);
    boardFlightIdsByPhysicalKey.set(pKey, list);
  }
  const annotatedExpanded = allExpanded.map((cand) => {
    const dupList = cand.physicalFlightKey
      ? boardFlightIdsByPhysicalKey.get(cand.physicalFlightKey)
      : undefined;
    return dupList && dupList.length > 1
      ? { ...cand, duplicatePhysicalFlightIds: dupList }
      : cand;
  });

  return {
    candidates: annotatedExpanded,
    flightsExpanded: expandedFlightIds.length,
    flightsEligible: orderedMatchingFlights.length,
    expandedFlightIds,
    deferredFlightIds,
    churnedFlightIds,
    failedFlightIds,
    quarantinedItems,
    deduplicatedFlightCount,
    fetchedAtPkt: summary.fetchedAtPkt,
    cacheHit: summary.cacheHit,
    cacheAgeSeconds: summary.cacheAgeSeconds,
    portalMarkupUmrahPkr: summary.portalMarkupUmrahPkr,
    sourceUrl: summary.sourceUrl,
  };
}

export interface LivePriceVerifyInput {
  flightId: string;
  departureDate: string;
  departureLocation: string;
  durationDays: number;
  adults: number;
  childrenWithBed: number;
  childrenWithoutBed: number;
  infants: number;
  isSharing: boolean;
  rooms: number;
  roomDistribution?: Record<string, number>;
}

function toTitleCaseRoomKey(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "Double";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function normalizeRoomDistributionTitleCase(
  raw: Record<string, number> | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw) return out;
  for (const [key, count] of Object.entries(raw)) {
    if (!Number.isFinite(count) || count <= 0) continue;
    const titleKey = toTitleCaseRoomKey(key);
    out[titleKey] = (out[titleKey] ?? 0) + Math.floor(count);
  }
  return out;
}

/**
 * Runs SAER.PK's read-only live price check (`POST /api/public-packages/search` with `with_flight: true`)
 * to confirm exact live checkout pricing & mixed-room totals (Spec 0007 AC-6).
 */
export async function verifyLivePackagePrice(
  input: LivePriceVerifyInput,
  options?: { signal?: AbortSignal },
): Promise<{
  verifiedAtPkt: string;
  flightId: string;
  resultCount: number;
  results: unknown[];
}> {
  const normalizedDistribution = input.isSharing
    ? {}
    : normalizeRoomDistributionTitleCase(input.roomDistribution);
  const distributionKeys = Object.keys(normalizedDistribution);
  const occupancyType = input.isSharing
    ? "Sharing"
    : (distributionKeys[0] ?? "Double");
  const effectiveRooms = input.isSharing ? 0 : Math.max(1, input.rooms);
  const roomDistribution = input.isSharing
    ? {}
    : distributionKeys.length > 0
      ? normalizedDistribution
      : { [occupancyType]: effectiveRooms };

  const payload = {
    adults: input.adults,
    children: input.childrenWithBed,
    children_without_bed: input.childrenWithoutBed,
    infants: input.infants,
    departure_date: input.departureDate,
    departure_location: input.departureLocation,
    rooms: effectiveRooms,
    is_sharing: input.isSharing,
    occupancy_type: occupancyType,
    room_distribution: roomDistribution,
    children_room_split: null,
    with_flight: true,
    flight_id: input.flightId,
    duration: `${input.durationDays} Days`,
  };

  const raw = await saerApiJson<{ results?: unknown[] }>(
    "/api/public-packages/search",
    {
      method: "POST",
      body: payload,
      signal: options?.signal,
    },
  );

  const results = Array.isArray(raw.results) ? raw.results : [];
  return {
    verifiedAtPkt: formatPktTimestamp(),
    flightId: input.flightId,
    resultCount: results.length,
    results: results.slice(0, 20),
  };
}

export interface LandPackageSearchInput {
  landingCity: "Jeddah" | "Madinah";
  returnFromCity: "Jeddah" | "Madinah";
  departureDate: string;
  returnDate: string;
  makkahNights: number;
  madinahNights: number;
  adults: number;
  childrenWithBed: number;
  childrenWithoutBed: number;
  infants: number;
  isSharing: boolean;
  rooms: number;
  roomTypes?: RoomType[];
}

const LandPriceTierObjectSchema = z
  .object({
    adult: z.number().nullable().optional(),
    child_with_bed: z.number().nullable().optional(),
    child_without_bed: z.number().nullable().optional(),
    infant: z.number().nullable().optional(),
  })
  .passthrough();

const LandSearchResultItemSchema = z
  .object({
    id: z.union([z.string(), z.number()]).optional(),
    sid: z.string().nullable().optional(),
    display_name: z.string().nullable().optional(),
    package_name: z.string().optional().default("Land Umrah Package"),
    booking_tag: z.string().nullable().optional(),
    num_days: z.number().optional(),
    makkahDistance: z.number().nullable().optional(),
    madinahDistance: z.number().nullable().optional(),
    transport: z.string().optional().default(""),
    inclusions: z
      .union([
        z.array(z.string()),
        z.string(),
        z.record(z.string(), z.unknown()),
      ])
      .nullable()
      .optional(),
    primary_room_type: z.string().optional().default("quad"),
    primary_price: z.number().optional().default(0),
    group_total: z.number().optional().default(0),
    hotels: z
      .array(
        z
          .object({
            name: z.string(),
            city: z.string(),
            nights: z.number().optional().default(0),
            distance_meters: z.number().nullable().optional(),
            check_in: z.string().nullable().optional(),
            check_out: z.string().nullable().optional(),
          })
          .passthrough(),
      )
      .optional()
      .default([]),
    prices: z
      .record(
        z.string(),
        z.union([z.number(), z.null(), LandPriceTierObjectSchema]),
      )
      .optional()
      .default({}),
  })
  .passthrough();

export async function fetchLandPackages(
  input: LandPackageSearchInput,
  options?: {
    refreshMarkup?: boolean;
    useCache?: boolean;
    refresh?: boolean;
    signal?: AbortSignal;
  },
): Promise<{
  candidates: RawPackageCandidate[];
  fetchedAtPkt: string;
  cacheHit: boolean;
  portalMarkupUmrahPkr: number;
  sourceUrl: string;
}> {
  const totalNights = input.makkahNights + input.madinahNights;
  const primaryRoom = input.roomTypes?.[0];
  const occupancyType = input.isSharing
    ? "Sharing"
    : primaryRoom
      ? primaryRoom.charAt(0).toUpperCase() + primaryRoom.slice(1)
      : "Double";
  const roomDistributionKey = occupancyType.toLowerCase();

  const cacheKey = [
    input.landingCity,
    input.returnFromCity,
    input.departureDate,
    input.returnDate,
    input.makkahNights,
    input.madinahNights,
    input.adults,
    input.isSharing ? "sh" : roomDistributionKey,
    input.rooms,
  ].join("|");

  const now = Date.now();
  if (options?.useCache && !options?.refresh) {
    const cached = landSearchCache.get(cacheKey);
    if (cached && now - cached.fetchedAtMs < SECONDARY_CATALOG_TTL_MS) {
      return {
        candidates: cached.candidates,
        fetchedAtPkt: cached.fetchedAtPkt,
        cacheHit: true,
        portalMarkupUmrahPkr: cached.portalMarkupUmrahPkr,
        sourceUrl: cached.sourceUrl,
      };
    }
  }

  const arrivalAirport = normalizeCityCode(input.landingCity) || "JED";
  const exitAirport = normalizeCityCode(input.returnFromCity) || "JED";
  const effectiveRooms = input.isSharing ? 0 : Math.max(1, input.rooms);
  const customNights: Array<{ city: string; nights: number }> = [];
  if (input.makkahNights > 0) {
    customNights.push({ city: "Makkah", nights: input.makkahNights });
  }
  if (input.madinahNights > 0) {
    customNights.push({ city: "Madinah", nights: input.madinahNights });
  }

  const payload = {
    adults: input.adults,
    children: input.childrenWithBed,
    children_without_bed: input.childrenWithoutBed,
    infants: input.infants,
    departure_date: input.departureDate,
    departure_location: "",
    return_date: input.returnDate,
    arrival_airport: arrivalAirport,
    exit_airport: exitAirport,
    custom_nights: customNights,
    duration: `${totalNights + 1} Days`,
    rooms: effectiveRooms,
    is_sharing: input.isSharing,
    occupancy_type: occupancyType,
    room_distribution: input.isSharing
      ? {}
      : { [occupancyType]: effectiveRooms },
    children_room_split: null,
    with_flight: false,
  };

  const markup = await readPortalMarkupSafely({
    refresh: options?.refreshMarkup ?? false,
    signal: options?.signal,
  });

  let raw: { results?: unknown[] };
  try {
    raw = await saerApiJson<{ results?: unknown[] }>(
      "/api/public-packages/search",
      {
        method: "POST",
        body: payload,
        signal: options?.signal,
      },
    );
  } catch (err: unknown) {
    if (
      err instanceof SaerCooldownError ||
      err instanceof SaerTransientReloadError ||
      err instanceof SaerAuthExpiredError
    ) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (!/\bHTTP\s+(?:400|422)\b/i.test(msg)) {
      throw err;
    }
    const fallbackOccupancy = input.isSharing ? "Sharing" : "Double";
    raw = await saerApiJson<{ results?: unknown[] }>(
      "/api/public-packages/search",
      {
        method: "POST",
        body: {
          adults: Math.max(1, input.adults),
          children: input.childrenWithBed,
          children_without_bed: input.childrenWithoutBed,
          infants: input.infants,
          departure_date: input.departureDate,
          departure_location: "",
          return_date: input.returnDate,
          arrival_airport: arrivalAirport,
          exit_airport: exitAirport,
          custom_nights: customNights,
          duration: `${totalNights + 1} Days`,
          rooms: effectiveRooms,
          is_sharing: input.isSharing,
          occupancy_type: fallbackOccupancy,
          room_distribution: input.isSharing
            ? {}
            : { [fallbackOccupancy]: effectiveRooms },
          children_room_split: null,
          with_flight: false,
        },
        signal: options?.signal,
      },
    );
  }

  const rawList = Array.isArray(raw.results) ? raw.results : [];
  const hotelsMap = boardCache?.board.hotels ?? {};
  const rawAlreadyNet = isSaerRawAlreadyNet();
  const depIso = normalizeIsoDate(input.departureDate) || input.departureDate;
  const retIso = normalizeIsoDate(input.returnDate) || input.returnDate;

  const candidates: RawPackageCandidate[] = [];
  rawList.forEach((rawItem, idx) => {
    const parsedItem = LandSearchResultItemSchema.safeParse(rawItem);
    if (!parsedItem.success) {
      logger.warn("Skipped malformed SAER land package row", {
        index: idx,
        issue: parsedItem.error.issues[0]?.message ?? "invalid land package",
      });
      return;
    }
    const item = parsedItem.data;

    const normalizedPrices = new Map<string, (typeof item.prices)[string]>();
    for (const [k, v] of Object.entries(item.prices)) {
      normalizedPrices.set(k.trim().toLowerCase(), v);
    }

    const extractTier = (key: RoomType): number | null => {
      const val = normalizedPrices.get(key);
      if (typeof val === "number") return val > 0 ? Math.round(val) : null;
      if (val && typeof val === "object" && typeof val.adult === "number") {
        return val.adult > 0 ? Math.round(val.adult) : null;
      }
      if (
        item.primary_room_type.trim().toLowerCase() === key &&
        item.primary_price > 0
      ) {
        return Math.round(item.primary_price);
      }
      return null;
    };

    const extractTierSubRate = (
      field: "child_without_bed" | "infant",
    ): number | null => {
      for (const val of normalizedPrices.values()) {
        if (val && typeof val === "object") {
          const num = val[field];
          if (typeof num === "number" && Number.isFinite(num) && num > 0) {
            return Math.round(num);
          }
        }
      }
      return null;
    };

    const enrichedHotels: EnrichedHotelLeg[] = item.hotels.map((h) => {
      const meta = lookupHotelMeta(hotelsMap, h.name, h.city);
      const rawRoad =
        typeof h.road === "string" && h.road.trim() ? h.road.trim() : null;
      const rawCode =
        typeof h.code === "string" && h.code.trim() ? h.code.trim() : null;
      return {
        name: h.name,
        city: h.city,
        nights: h.nights,
        distanceMeters: normalizeDistanceMeters(
          h.distance_meters ?? meta?.distance_meters ?? null,
        ),
        walkingTimeMinutes: meta?.walking_time_minutes ?? null,
        road: rawRoad ?? (meta?.road || null),
        address: meta?.address || null,
        hotelType: meta?.hotel_type || null,
        shuttle: meta?.shuttle ?? null,
        code: rawCode ?? (meta?.code?.trim() || null),
        googleMapsUrl: sanitizeHotelUrl(meta?.google_location_link),
        contactNumber: meta?.contact_number || null,
        orSimilar: detectOrSimilarHotelName(h.name),
        ...(h.check_in ? { checkInDate: normalizeIsoDate(h.check_in) || null } : {}),
        ...(h.check_out ? { checkOutDate: normalizeIsoDate(h.check_out) || null } : {}),
      };
    });

    const inclusionsRecord =
      item.inclusions &&
      typeof item.inclusions === "object" &&
      !Array.isArray(item.inclusions)
        ? item.inclusions
        : null;
    const hotelNightsSum = enrichedHotels.reduce((sum, h) => sum + h.nights, 0);
    const resolvedNights =
      hotelNightsSum > 0 ? hotelNightsSum : (item.num_days ?? totalNights);
    const resolvedDays =
      item.num_days && item.num_days >= resolvedNights + 1
        ? item.num_days
        : resolvedNights + 1;

    const sharingVal = extractTier("sharing");
    const quintVal = extractTier("quint");
    const quadVal = extractTier("quad");
    const tripleVal = extractTier("triple");
    const doubleVal = extractTier("double");
    const hasAnyAdultPrice =
      sharingVal !== null ||
      quintVal !== null ||
      quadVal !== null ||
      tripleVal !== null ||
      doubleVal !== null;

    const cwbNetPkr =
      extractTierSubRate("child_without_bed") ??
      (hasAnyAdultPrice ? SAER_LAND_CWB_NET_PKR : null);
    const infantNetPkr =
      extractTierSubRate("infant") ??
      (hasAnyAdultPrice ? SAER_LAND_INFANT_NET_PKR : null);

    const displayName = (item.display_name || item.package_name).trim();
    const fallbackHash = createHash("sha256")
      .update(
        [
          displayName,
          depIso,
          retIso,
          ...item.hotels.map((h) => `${h.city}:${h.name}:${h.nights}`),
        ].join("|"),
      )
      .digest("hex")
      .slice(0, 12);

    candidates.push({
      packageId: `land-${item.id ?? fallbackHash}`,
      flightId: "without_flight",
      packageName: displayName,
      mode: "without_flight",
      upstreamSource: "saer-without-flight",
      upstreamRefs: {
        raw_id: String(item.id ?? fallbackHash),
        ...(item.sid ? { sid: item.sid } : {}),
        ...(item.booking_tag ? { booking_tag: item.booking_tag } : {}),
      },
      airline: "Own Flight (Land Only)",
      airlineCode: "LAND",
      flightNumberOut: "OWN",
      flightNumberReturn: null,
      flightType: "Land Only",
      departureCity: "Own Flight",
      departureAirportCode: "OWN",
      arrivalCity: input.landingCity,
      arrivalAirportCode: arrivalAirport,
      returnAirportOriginCode: exitAirport,
      returnAirportDestCode: "OWN",
      departureDate: depIso,
      departureDatetime: `${depIso}T00:00:00`,
      arrivalDatetime: null,
      returnDate: retIso,
      returnDatetime: `${retIso}T00:00:00`,
      returnArrivalDatetime: null,
      baggageOutbound: null,
      baggageReturn: null,
      mealIncluded: null,
      includesVisa: inclusionsRecord?.visa === false ? false : true,
      includesTransport:
        inclusionsRecord?.transport === false
          ? false
          : !/\b(?:no\s*transport|none|without\s*transport)\b/i.test(
              item.transport,
            ),
      includesZiyarat: false,
      seatsAvailable: 99,
      seatsPlus: false,
      seatsEstimated: true,
      packageDays: resolvedDays,
      numNights: resolvedNights,
      infantFarePending: infantNetPkr === null,
      hotels: enrichedHotels,
      rawPrices: {
        sharing: sharingVal,
        quint: quintVal,
        quad: quadVal,
        triple: tripleVal,
        double: doubleVal,
      },
      quintNetPkr: quintVal,
      childWithoutBedNetPkr: cwbNetPkr,
      infantNetPkr,
      rawAlreadyNet,
      bookingTag: item.booking_tag ?? null,
      sid: item.sid ?? null,
    });
  });

  const fetchedAtPkt = formatPktTimestamp();
  const sourceUrl = `${SAER_UMRAH_URL}?mode=without`;
  if (candidates.length > 0) {
    landSearchCache.set(cacheKey, {
      fetchedAtMs: now,
      fetchedAtPkt,
      portalMarkupUmrahPkr: markup.umrah,
      candidates,
      sourceUrl,
    });
  }

  return {
    candidates,
    fetchedAtPkt,
    cacheHit: false,
    portalMarkupUmrahPkr: markup.umrah,
    sourceUrl,
  };
}

const RawHotelStayItemSchema = z
  .object({
    id: z.union([z.string(), z.number()]).optional(),
    _id: z.string().optional(),
    code: z.string().nullable().optional(),
    name: z.string(),
    city: z.string().optional(),
    hotel_type: z.string().nullable().optional(),
    stars: z.number().nullable().optional(),
    distance_meters: z.number().nullable().optional(),
    walking_distance_meters: z.number().nullable().optional(),
    road: z.string().nullable().optional(),
    shuttle: z.boolean().nullable().optional(),
    google_location_link: z.string().nullable().optional(),
    nights: z.number().positive().optional(),
    sharing_rate_pkr: z.number().nullable().optional(),
    quad_rate_pkr: z.number().nullable().optional(),
    triple_rate_pkr: z.number().nullable().optional(),
    double_rate_pkr: z.number().nullable().optional(),
    room_rate_pkr: z.number().nullable().optional(),
    nightly_pkr: z.number().nullable().optional(),
    rate_per_night: z.number().nullable().optional(),
    price_per_night: z.number().nullable().optional(),
    total_pkr: z.number().nullable().optional(),
    total: z.number().nullable().optional(),
    prices: z
      .record(
        z.string(),
        z.union([
          z.number(),
          z.null(),
          z
            .object({
              nightly_pkr: z.number().nullable().optional(),
              per_night: z.number().nullable().optional(),
              total_pkr: z.number().nullable().optional(),
              total: z.number().nullable().optional(),
              sar: z.number().nullable().optional(),
            })
            .passthrough(),
        ]),
      )
      .optional(),
  })
  .passthrough();

function toStableHotelRef(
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

function parseHotelStayNightlyPkrExact(
  item: z.infer<typeof RawHotelStayItemSchema>,
  key: "sharing" | "quad" | "triple" | "double" | "room",
  defaultNights: number,
  pricesAreStayTotals: boolean,
): number | null {
  const nights = item.nights ?? defaultNights;
  const directMap: Record<typeof key, number | null | undefined> = {
    sharing: item.sharing_rate_pkr,
    quad: item.quad_rate_pkr,
    triple: item.triple_rate_pkr,
    double: item.double_rate_pkr,
    room:
      item.room_rate_pkr ??
      item.nightly_pkr ??
      item.rate_per_night ??
      item.price_per_night,
  };
  const direct = directMap[key];
  if (typeof direct === "number" && Number.isFinite(direct) && direct > 0) {
    return direct;
  }
  if (item.prices) {
    for (const [k, v] of Object.entries(item.prices)) {
      if (k.trim().toLowerCase() !== key) continue;
      if (typeof v === "number" && Number.isFinite(v) && v > 0) {
        return pricesAreStayTotals && nights > 0 ? v / nights : v;
      }
      if (v && typeof v === "object") {
        if (typeof v.nightly_pkr === "number" && v.nightly_pkr > 0) {
          return v.nightly_pkr;
        }
        if (typeof v.per_night === "number" && v.per_night > 0) {
          return v.per_night;
        }
        if (typeof v.sar === "number" && v.sar > 0) {
          return v.sar * SAER_EXPECTED_ROE_PKR_PER_SAR;
        }
        const total = v.total_pkr ?? v.total;
        if (typeof total === "number" && total > 0 && nights > 0) {
          return total / nights;
        }
      }
    }
  }
  if (key === "room") {
    const stayTotal = item.total_pkr ?? item.total;
    if (
      typeof stayTotal === "number" &&
      Number.isFinite(stayTotal) &&
      stayTotal > 0 &&
      nights > 0
    ) {
      return stayTotal / nights;
    }
  }
  return null;
}

function roundPositivePkr(exact: number | null): number | null {
  if (exact === null || !Number.isFinite(exact) || exact <= 0) return null;
  return Math.round(exact);
}

function pkrToSar(pkr: number | null, roe: number): number | null {
  if (pkr === null || !Number.isFinite(pkr) || pkr <= 0) return null;
  return Math.round((pkr / roe) * 100) / 100;
}

/**
 * Fetches SAER's contracted Makkah/Madinah hotel stay tariffs via read-only
 * `POST /api/public-packages/hotel-stays` (`12h` TTL cache, `SG-05` / `SG-12` / `SG-13`).
 * Converts nightly PKR to native SAR (`÷ 75.50`), detects ROE drift, flags hotels omitting
 * `sharing`, and computes a deterministic `hotelTariffHash`.
 */
export async function fetchHotelStaysTariffs(options?: {
  refresh?: boolean;
  todayPkt?: string;
  signal?: AbortSignal;
}): Promise<HotelStaysTariffSnapshot> {
  const now = Date.now();
  if (
    !options?.refresh &&
    hotelStaysCache &&
    now - hotelStaysCache.fetchedAtMs < SECONDARY_CATALOG_TTL_MS
  ) {
    return { ...hotelStaysCache.snapshot, cacheHit: true };
  }

  const todayPkt = options?.todayPkt ?? getTodayPktIsoDate();
  const validFrom = addCalendarDaysIso(todayPkt, 21);
  const makkahNights = 7;
  const madinahNights = 7;
  const makkahCheckOut = addCalendarDaysIso(validFrom, makkahNights);
  const validUntil = addCalendarDaysIso(makkahCheckOut, madinahNights);

  const raw = await saerApiJson<Record<string, unknown>>(
    "/api/public-packages/hotel-stays",
    {
      method: "POST",
      body: {
        stays: [
          { city: "makkah", check_in: validFrom, check_out: makkahCheckOut },
          { city: "madinah", check_in: makkahCheckOut, check_out: validUntil },
        ],
        adults: 2,
        children: 0,
        children_without_bed: 0,
        infants: 0,
        is_sharing: false,
        room_distribution: { Double: 1 },
      },
      signal: options?.signal,
    },
  );

  const rawRoe =
    typeof raw.roe === "number" && Number.isFinite(raw.roe) && raw.roe > 0
      ? raw.roe
      : typeof raw.roe_pkr_per_sar === "number" &&
          Number.isFinite(raw.roe_pkr_per_sar) &&
          raw.roe_pkr_per_sar > 0
        ? raw.roe_pkr_per_sar
        : SAER_EXPECTED_ROE_PKR_PER_SAR;

  const combinedRaw: Array<{
    item: unknown;
    defaultCity?: "makkah" | "madinah";
    stayNights?: number;
    pricesAreStayTotals: boolean;
  }> = [];

  if (Array.isArray(raw.stays)) {
    for (const rawStay of raw.stays) {
      if (!rawStay || typeof rawStay !== "object" || Array.isArray(rawStay)) {
        continue;
      }
      const stayObj = rawStay as Record<string, unknown>;
      const rawStayCity = typeof stayObj.city === "string" ? stayObj.city : "";
      const stayCity: "makkah" | "madinah" | undefined =
        /makkah|mecca|makka/i.test(rawStayCity)
          ? "makkah"
          : /madinah|madina|medina/i.test(rawStayCity)
            ? "madinah"
            : undefined;
      const stayNights =
        typeof stayObj.nights === "number" &&
        Number.isFinite(stayObj.nights) &&
        stayObj.nights > 0
          ? stayObj.nights
          : undefined;
      if (Array.isArray(stayObj.options)) {
        for (const opt of stayObj.options) {
          combinedRaw.push({
            item: opt,
            defaultCity: stayCity,
            stayNights,
            pricesAreStayTotals: true,
          });
        }
      }
    }
  }
  if (Array.isArray(raw.makkah_hotels)) {
    for (const h of raw.makkah_hotels) {
      combinedRaw.push({
        item: h,
        defaultCity: "makkah",
        pricesAreStayTotals: false,
      });
    }
  }
  if (Array.isArray(raw.madinah_hotels)) {
    for (const h of raw.madinah_hotels) {
      combinedRaw.push({
        item: h,
        defaultCity: "madinah",
        pricesAreStayTotals: false,
      });
    }
  }
  if (Array.isArray(raw.hotels)) {
    for (const h of raw.hotels) {
      combinedRaw.push({ item: h, pricesAreStayTotals: false });
    }
  }
  if (Array.isArray(raw.results)) {
    for (const h of raw.results) {
      combinedRaw.push({ item: h, pricesAreStayTotals: false });
    }
  }

  const hotelsMap = boardCache?.board.hotels ?? {};
  const entries: HotelStayTariffEntry[] = [];
  const seenRefs = new Set<string>();
  let totalSarSamples = 0;
  let integerSarMatches = 0;

  for (const { item, defaultCity, stayNights, pricesAreStayTotals } of combinedRaw) {
    const parsed = RawHotelStayItemSchema.safeParse(item);
    if (!parsed.success) continue;
    const h = parsed.data;
    const rawCity = h.city ?? defaultCity ?? "";
    const city: "makkah" | "madinah" | null = /makkah|mecca|makka/i.test(rawCity)
      ? "makkah"
      : /madinah|madina|medina/i.test(rawCity)
        ? "madinah"
        : null;
    if (!city) continue;

    const cleanName = h.name.trim().replace(/\s+/g, " ");
    if (!cleanName) continue;
    const meta = lookupHotelMeta(hotelsMap, cleanName, city);
    const vendorHotelRef = toStableHotelRef(
      cleanName,
      city,
      h.code ?? meta?.code,
    );
    if (seenRefs.has(vendorHotelRef)) continue;
    seenRefs.add(vendorHotelRef);

    const nights =
      stayNights ?? (city === "makkah" ? makkahNights : madinahNights);
    const sharingExactPkr = parseHotelStayNightlyPkrExact(
      h,
      "sharing",
      nights,
      pricesAreStayTotals,
    );
    const quadExactPkr = parseHotelStayNightlyPkrExact(
      h,
      "quad",
      nights,
      pricesAreStayTotals,
    );
    const tripleExactPkr = parseHotelStayNightlyPkrExact(
      h,
      "triple",
      nights,
      pricesAreStayTotals,
    );
    const doubleExactPkr = parseHotelStayNightlyPkrExact(
      h,
      "double",
      nights,
      pricesAreStayTotals,
    );
    const roomExactPkr =
      parseHotelStayNightlyPkrExact(h, "room", nights, pricesAreStayTotals) ??
      (doubleExactPkr !== null ? doubleExactPkr * 2 : null);

    const sharingPkr = roundPositivePkr(sharingExactPkr);
    const roomPkr = roundPositivePkr(roomExactPkr);

    const nightlyRatesSar = {
      sharing: pkrToSar(sharingExactPkr, rawRoe),
      quad: pkrToSar(quadExactPkr, rawRoe),
      triple: pkrToSar(tripleExactPkr, rawRoe),
      double: pkrToSar(doubleExactPkr, rawRoe),
      room: pkrToSar(roomExactPkr, rawRoe),
    };

    const roeSampleValues =
      pricesAreStayTotals && nightlyRatesSar.room !== null
        ? [nightlyRatesSar.room]
        : Object.values(nightlyRatesSar);
    for (const sar of roeSampleValues) {
      if (sar !== null) {
        totalSarSamples++;
        if (Math.abs(sar - Math.round(sar)) <= 0.05) {
          integerSarMatches++;
        }
      }
    }

    const starNum =
      typeof h.stars === "number" && Number.isFinite(h.stars)
        ? Math.min(7, Math.max(0, h.stars))
        : parseHotelStars(h.hotel_type ?? meta?.hotel_type);

    entries.push({
      vendorHotelRef,
      name: cleanName,
      city,
      stars: starNum,
      distanceMeters: normalizeDistanceMeters(
        h.distance_meters ??
          h.walking_distance_meters ??
          meta?.distance_meters ??
          null,
      ),
      isShuttle: (h.shuttle ?? meta?.shuttle) === true,
      road: (h.road ?? meta?.road)?.trim() || null,
      orSimilar: detectOrSimilarHotelName(cleanName),
      googleMapsUrl: sanitizeHotelUrl(
        h.google_location_link ?? meta?.google_location_link,
      ),
      currency: "SAR",
      roePkrPerSar: rawRoe,
      validFrom,
      validUntil,
      mealPlan: "room_only",
      sharingExcluded: sharingPkr === null,
      nightlyRatesSar,
      sharingNetNightlyPkr: sharingPkr,
      privateRoomNetNightlyPkr: roomPkr,
    });
  }

  entries.sort((a, b) => {
    if (a.city !== b.city) return a.city === "makkah" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const warnings: string[] = [];
  const explicitRoeDrift = Math.abs(rawRoe - SAER_EXPECTED_ROE_PKR_PER_SAR) > 0.01;
  const inferredRoeDrift =
    totalSarSamples >= 4 && integerSarMatches / totalSarSamples < 0.5;
  const roeDrifted = explicitRoeDrift || inferredRoeDrift;
  if (roeDrifted) {
    warnings.push(
      `SAER hotel-stays ROE drift detected: expected ${SAER_EXPECTED_ROE_PKR_PER_SAR} PKR/SAR, observed ${rawRoe} PKR/SAR (${integerSarMatches}/${totalSarSamples} integer SAR hits).`,
    );
  }

  const hashPayload = entries
    .map((e) =>
      [
        e.vendorHotelRef,
        e.city,
        e.nightlyRatesSar.sharing ?? "",
        e.nightlyRatesSar.quad ?? "",
        e.nightlyRatesSar.triple ?? "",
        e.nightlyRatesSar.double ?? "",
        e.nightlyRatesSar.room ?? "",
      ].join("|"),
    )
    .join("\n");
  const hotelTariffHash = createHash("sha256")
    .update(hashPayload)
    .digest("hex");

  const snapshot: HotelStaysTariffSnapshot = {
    fetchedAtPkt: formatPktTimestamp(),
    cacheHit: false,
    validFrom,
    validUntil,
    expectedRoePkrPerSar: SAER_EXPECTED_ROE_PKR_PER_SAR,
    observedRoePkrPerSar: rawRoe,
    roeDrifted,
    hotelTariffHash,
    hotels: entries,
    warnings,
  };

  hotelStaysCache = { fetchedAtMs: now, snapshot };
  return snapshot;
}

const AgencyMeCanarySchema = z
  .object({
    id: z.union([z.string(), z.number()]).optional(),
    _id: z.string().optional(),
    agency_name: z.string().nullable().optional(),
    name: z.string().nullable().optional(),
    discount_group_id: z.string().nullable().optional(),
    commission_group_id: z.string().nullable().optional(),
    credit_limit: z.number().nullable().optional(),
  })
  .passthrough();

const DiscountGroupCanarySchema = z
  .object({
    id: z.string().optional(),
    _id: z.string().optional(),
    name: z.string().nullable().optional(),
    is_active: z.boolean().optional().default(true),
    package_discount: z.number().nullable().optional(),
    package_discount_child: z.number().nullable().optional(),
    package_discount_child_no_bed: z.number().nullable().optional(),
    package_discount_infant: z.number().nullable().optional(),
    ticket_discount: z.number().nullable().optional(),
  })
  .passthrough();

const UmrahQuoteCanarySchema = z
  .object({
    base_total: z.number().nullable().optional(),
    total: z.number().nullable().optional(),
    child_without_bed: z.number().nullable().optional(),
    infant: z.number().nullable().optional(),
  })
  .passthrough();

export interface QuoteCanaryProbe {
  sid: string;
  expectedBaseTotalPkr?: number;
  expectedCwbPkr?: number;
  expectedInfantPkr?: number;
}

/**
 * Verifies SAER's pre-deducted `16,000 PKR` agency discount group (`NEW AGENCIES DISCOUNT`),
 * `commission_group_id: null`, `ticket_discount: 0`, and optional read-only `POST /api/umrah-orders/quote`
 * fidelity (`12h` TTL cache, `SG-09` / `SAER-EC-03`).
 */
export async function fetchDiscountCanary(options?: {
  refresh?: boolean;
  quoteProbe?: QuoteCanaryProbe;
  signal?: AbortSignal;
}): Promise<DiscountCanarySnapshot> {
  const now = Date.now();
  if (
    !options?.refresh &&
    !options?.quoteProbe &&
    discountCanaryCache &&
    now - discountCanaryCache.fetchedAtMs < SECONDARY_CATALOG_TTL_MS
  ) {
    return { ...discountCanaryCache.snapshot, cacheHit: true };
  }

  const rawMe = await saerApiJson<unknown>("/api/agencies/me", {
    signal: options?.signal,
  });
  const me = AgencyMeCanarySchema.parse(rawMe);

  const discountGroupId = me.discount_group_id?.trim() || null;
  const commissionGroupId = me.commission_group_id?.trim() || null;
  const creditLimitPkr =
    typeof me.credit_limit === "number" && Number.isFinite(me.credit_limit)
      ? Math.round(me.credit_limit)
      : null;

  const warnings: string[] = [];
  let drifted = false;
  let discountGroupName: string | null = null;
  let isActive = true;
  let observedPackageDiscountPkr: number | null = null;
  let observedChildDiscountPkr: number | null = null;
  let observedChildNoBedDiscountPkr: number | null = null;
  let observedInfantDiscountPkr: number | null = null;
  let observedTicketDiscountPkr: number | null = null;

  if (commissionGroupId !== null) {
    drifted = true;
    warnings.push(
      `SAER commission_group_id changed from null to "${commissionGroupId}"; review pricingModel.supportsCommissionDeduction.`,
    );
  }

  if (discountGroupId) {
    const rawDiscount = await saerApiJson<unknown>(
      `/api/discounts/${encodeURIComponent(discountGroupId)}`,
      { signal: options?.signal },
    );
    const discount = DiscountGroupCanarySchema.parse(rawDiscount);
    discountGroupName = discount.name?.trim() || null;
    isActive = discount.is_active !== false;
    observedPackageDiscountPkr =
      typeof discount.package_discount === "number"
        ? Math.round(discount.package_discount)
        : null;
    observedChildDiscountPkr =
      typeof discount.package_discount_child === "number"
        ? Math.round(discount.package_discount_child)
        : null;
    observedChildNoBedDiscountPkr =
      typeof discount.package_discount_child_no_bed === "number"
        ? Math.round(discount.package_discount_child_no_bed)
        : null;
    observedInfantDiscountPkr =
      typeof discount.package_discount_infant === "number"
        ? Math.round(discount.package_discount_infant)
        : null;
    observedTicketDiscountPkr =
      typeof discount.ticket_discount === "number"
        ? Math.round(discount.ticket_discount)
        : null;

    if (!isActive) {
      drifted = true;
      warnings.push(
        `SAER discount group "${discountGroupId}" is INACTIVE; pre-deducted 16,000 PKR wholesale discount may have expired!`,
      );
    }
    if (
      observedPackageDiscountPkr === null ||
      observedPackageDiscountPkr !== SAER_EXPECTED_PACKAGE_DISCOUNT_PKR
    ) {
      drifted = true;
      warnings.push(
        `SAER package_discount drifted: expected ${SAER_EXPECTED_PACKAGE_DISCOUNT_PKR} PKR, observed ${String(observedPackageDiscountPkr)} PKR.`,
      );
    }
    if (
      observedTicketDiscountPkr !== null &&
      observedTicketDiscountPkr !== 0
    ) {
      drifted = true;
      warnings.push(
        `SAER ticket_discount changed from 0 to ${observedTicketDiscountPkr} PKR.`,
      );
    }
  } else {
    drifted = true;
    warnings.push(
      "SAER agency has no active discount_group_id (expected 16,000 PKR pre-deducted discount group).",
    );
  }

  let quoteChecked = false;
  let quoteDriftPkr: number | null = null;
  if (options?.quoteProbe?.sid) {
    const rawQuote = await saerApiJson<unknown>("/api/umrah-orders/quote", {
      method: "POST",
      body: {
        sid: options.quoteProbe.sid,
        ziyarat_selections: {},
      },
      signal: options?.signal,
    });
    const quote = UmrahQuoteCanarySchema.parse(rawQuote);
    quoteChecked = true;
    const baseTotal = quote.base_total ?? null;
    const total = quote.total ?? null;
    if (baseTotal !== null && total !== null) {
      quoteDriftPkr = Math.round(Math.abs(baseTotal - total));
      if (quoteDriftPkr > 1) {
        drifted = true;
        warnings.push(
          `SAER /api/umrah-orders/quote drift detected: base_total=${baseTotal}, total=${total} (diff=${quoteDriftPkr} PKR).`,
        );
      }
    }
    if (
      options.quoteProbe.expectedBaseTotalPkr !== undefined &&
      total !== null
    ) {
      const expectedDiff = Math.round(
        Math.abs(total - options.quoteProbe.expectedBaseTotalPkr),
      );
      if (expectedDiff > 1) {
        drifted = true;
        quoteDriftPkr = Math.max(quoteDriftPkr ?? 0, expectedDiff);
        warnings.push(
          `SAER /api/umrah-orders/quote total (${total}) drifted from expected (${options.quoteProbe.expectedBaseTotalPkr}) by ${expectedDiff} PKR.`,
        );
      }
    }
  }

  const snapshot: DiscountCanarySnapshot = {
    checkedAtIso: new Date(now).toISOString(),
    cacheHit: false,
    discountGroupId,
    discountGroupName,
    commissionGroupId,
    creditLimitPkr,
    isActive,
    expectedPackageDiscountPkr: SAER_EXPECTED_PACKAGE_DISCOUNT_PKR,
    observedPackageDiscountPkr,
    observedChildDiscountPkr,
    observedChildNoBedDiscountPkr,
    observedInfantDiscountPkr,
    observedTicketDiscountPkr,
    quoteChecked,
    quoteDriftPkr,
    drifted,
    warnings,
  };

  discountCanaryCache = { fetchedAtMs: now, snapshot };
  return snapshot;
}
