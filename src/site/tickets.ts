import { z } from "zod";
import { SAER_TICKETS_URL } from "../chrome.js";
import {
  matchesAirlineQuery,
  matchesDirectionalSector,
  normalizeCityCode,
} from "../domain/aliases.js";
import { formatPktTimestamp } from "../platform.js";
import { saerApiJson } from "./api.js";
import { getActivePortalMarkup } from "./packages.js";

const RawTicketTripLegSchema = z
  .object({
    flight_type: z.string().nullable().optional(),
    airline: z.string().nullable().optional(),
    flight_number: z.string().nullable().optional(),
    departure_datetime: z.string().nullable().optional(),
    arrival_datetime: z.string().nullable().optional(),
    departure_city: z.string().nullable().optional(),
    arrival_city: z.string().nullable().optional(),
    baggage_weight: z.string().nullable().optional(),
    baggage_checked: z.string().nullable().optional(),
    baggage_hand: z.string().nullable().optional(),
  })
  .passthrough();

const RawTicketLegItemSchema = z
  .object({
    flight_number: z.string().nullable().optional(),
    from: z.string().nullable().optional(),
    to: z.string().nullable().optional(),
    date: z.string().nullable().optional(),
    dep_time: z.string().nullable().optional(),
    arr_time: z.string().nullable().optional(),
    baggage: z.string().nullable().optional(),
  })
  .passthrough();

const RawTicketRecordSchema = z
  .object({
    id: z.union([z.string(), z.number()]).optional(),
    _id: z.string().optional(),
    is_active: z.boolean().optional(),
    umrah_seat: z.boolean().optional(),
    group_cat: z.string().nullable().optional(),
    group_name: z.string().nullable().optional(),
    sector_name: z.string().nullable().optional(),
    departure_trip: RawTicketTripLegSchema.nullable().optional(),
    return_trip: RawTicketTripLegSchema.nullable().optional(),
    legs: z.array(RawTicketLegItemSchema).optional(),
    all_flights: z.array(z.string()).optional(),
    ret_raw: z.string().nullable().optional(),
    airline: z.string().optional(),
    airline_name: z.string().optional(),
    airline_code: z.string().optional(),
    trip_type: z.string().optional(),
    category: z.string().optional(),
    sector: z.string().optional(),
    origin: z.string().optional(),
    destination: z.string().optional(),
    departure_city: z.string().optional(),
    arrival_city: z.string().optional(),
    departure_date: z.string().optional(),
    departure_datetime: z.string().optional(),
    departure_time: z.string().optional(),
    outbound_time: z.string().optional(),
    return_date: z.string().optional(),
    return_datetime: z.string().optional(),
    return_time: z.string().optional(),
    inbound_time: z.string().optional(),
    flight_number: z.string().optional(),
    return_flight_number: z.string().optional(),
    baggage: z.union([z.string(), z.array(z.string())]).nullable().optional(),
    baggage_weight: z.string().nullable().optional(),
    meal: z.union([z.boolean(), z.string()]).nullable().optional(),
    seats: z.number().optional(),
    available_seats: z.number().optional(),
    total_seats: z.number().optional(),
    adult_selling: z.number().nullable().optional(),
    adult_fare: z.number().nullable().optional(),
    adult_price: z.number().nullable().optional(),
    price: z.number().nullable().optional(),
    child_selling: z.number().nullable().optional(),
    child_fare: z.number().nullable().optional(),
    child_price: z.number().nullable().optional(),
    infant_selling: z.number().nullable().optional(),
    infant_fare: z.number().nullable().optional(),
    infant_price: z.number().nullable().optional(),
    trip_days: z.number().nullable().optional(),
    days: z.number().nullable().optional(),
  })
  .passthrough();

export interface NormalizedGroupTicket {
  ticketId: string;
  airline: string;
  airlineCode: string;
  tripType: string;
  category: string;
  originCode: string;
  destinationCode: string;
  sector: string;
  flightNumberOut: string;
  flightNumberReturn: string | null;
  departureDate: string;
  outboundTime?: string | null;
  returnDate: string | null;
  returnTime?: string | null;
  tripDays: number | null;
  baggage: string | null;
  mealIncluded: boolean | null;
  seatsAvailable: number;
  lowSeatWarning: boolean;
  saerAdultNetPkr: number | null;
  saerChildNetPkr: number | null;
  retailAdultPkr: number | null;
  retailChildPkr: number | null;
  infantFareStatus: "on_request" | "priced";
  infantNetPkr: number | null;
  portalMarkupDetectedPkr: number;
  familyTotalNetPkr: number | null;
  familyTotalRetailPkr: number | null;
  familyTotalMarginPkr: number | null;
}

export interface TicketFilterCriteria {
  sector?: string;
  origin?: string;
  destination?: string;
  airline?: string;
  tripType?: string;
  departureDateFrom?: string;
  departureDateTo?: string;
  minTripDays?: number;
  maxTripDays?: number;
  maxRetailAdultPkr?: number;
  minRetailAdultPkr?: number;
  mealOnly?: boolean;
  adults?: number;
  children?: number;
  infants?: number;
  markupPkr?: number;
  markupPercent?: number;
  minMarginPkr?: number;
  limit?: number;
  refresh?: boolean;
}

export interface TicketNearMiss {
  ticketId: string;
  airline: string;
  sector: string;
  departureDate: string;
  seatsAvailable: number;
  retailAdultPkr: number | null;
  reasons: string[];
}

export interface TicketsSearchOutput {
  fetchedAtPkt: string;
  cacheHit: boolean;
  cacheAgeSeconds: number;
  portalMarkupDetectedPkr: number;
  sourceUrl: string;
  totalEvaluated: number;
  matchedCount: number;
  matches: NormalizedGroupTicket[];
  nearMisses: TicketNearMiss[];
}

const CACHE_TTL_MS = 180_000;
let ticketsCache: {
  fetchedAtMs: number;
  fetchedAtPkt: string;
  portalMarkupPkr: number;
  records: z.infer<typeof RawTicketRecordSchema>[];
} | null = null;

function extractHhMm(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const iso = raw.match(/[T\s](\d{2}:\d{2})(?::\d{2})?/);
  if (iso?.[1]) return iso[1];
  const bare = raw.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  return bare?.[1] && bare[2] ? `${bare[1].padStart(2, "0")}:${bare[2]}` : null;
}

function normalizeTicketIsoDate(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  const isoPrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoPrefix?.[1]) return isoPrefix[1];
  const dmy = trimmed.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmy?.[1] && dmy[2] && dmy[3]) {
    return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  }
  return "";
}

function normalizeBaggageString(
  baggage: string | string[] | null | undefined,
  fallbackWeight: string | null | undefined,
): string | null {
  if (Array.isArray(baggage)) {
    const cleaned = [...new Set(baggage.map((b) => b.trim()).filter(Boolean))];
    if (cleaned.length > 0) return cleaned.join(" / ");
  } else if (typeof baggage === "string" && baggage.trim().length > 0) {
    return baggage.trim();
  }
  if (fallbackWeight && fallbackWeight.trim().length > 0) {
    return fallbackWeight.trim();
  }
  return null;
}

function computeTripDays(dep: string, ret: string | null): number | null {
  if (!dep || !ret) return null;
  const d1 = Date.parse(dep.slice(0, 10));
  const d2 = Date.parse(ret.slice(0, 10));
  if (Number.isNaN(d1) || Number.isNaN(d2) || d2 < d1) return null;
  return Math.round((d2 - d1) / 86_400_000);
}

export function filterAndRankGroupTickets(
  rawRecords: z.infer<typeof RawTicketRecordSchema>[],
  criteria: TicketFilterCriteria,
  portalMarkupPkr: number,
): {
  totalEvaluated: number;
  matchedCount: number;
  matches: NormalizedGroupTicket[];
  nearMisses: TicketNearMiss[];
} {
  const adults = criteria.adults ?? 1;
  const children = criteria.children ?? 0;
  const billableSeats = adults + children;
  const markupPkr = Math.round(criteria.markupPkr ?? 0);
  const markupPercent = criteria.markupPercent ?? 0;

  const matches: NormalizedGroupTicket[] = [];
  const nearMisses: TicketNearMiss[] = [];

  for (let i = 0; i < rawRecords.length; i++) {
    const r = rawRecords[i]!;
    if (r.is_active === false) continue;

    const depTrip = r.departure_trip ?? null;
    const retTrip = r.return_trip ?? null;
    const legs = r.legs ?? [];
    const isExplicitOneWay = /one[\s-]*way/i.test(
      `${r.group_cat ?? ""} ${r.trip_type ?? ""}`,
    );

    const sectorNameParts = (r.sector_name ?? "")
      .split(/[-–/\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const sectorParts = (r.sector ?? "")
      .split(/[-–/\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const rawOrigin =
      r.origin ??
      r.departure_city ??
      (isExplicitOneWay && sectorNameParts.length >= 2
        ? sectorNameParts[0]
        : depTrip?.departure_city) ??
      sectorParts[0];
    const rawDest =
      r.destination ??
      r.arrival_city ??
      (isExplicitOneWay && sectorNameParts.length >= 2
        ? sectorNameParts[sectorNameParts.length - 1]
        : depTrip?.arrival_city) ??
      sectorParts[1];

    const originCode = normalizeCityCode(rawOrigin);
    const destinationCode = normalizeCityCode(rawDest);
    const sector =
      (r.sector_name && r.sector_name.trim()) ||
      r.sector ||
      (originCode && destinationCode ? `${originCode}-${destinationCode}` : "UNKNOWN");

    const airline =
      r.airline_name ??
      r.airline ??
      depTrip?.airline ??
      "Unknown Airline";
    const flightOut =
      r.flight_number ??
      depTrip?.flight_number ??
      legs[0]?.flight_number ??
      r.all_flights?.[0] ??
      "";
    const inferredIata = flightOut.match(/^([A-Z0-9]{2})\b/i)?.[1]?.toUpperCase() ?? "";
    const airlineCode = r.airline_code || inferredIata;

    const departureDate = normalizeTicketIsoDate(
      r.departure_date ??
        r.departure_datetime ??
        depTrip?.departure_datetime ??
        legs[0]?.date,
    );

    const returnLeg =
      !isExplicitOneWay && legs.length >= 2 ? legs[legs.length - 1] : null;
    const rawReturnDate = isExplicitOneWay
      ? ""
      : normalizeTicketIsoDate(
          r.return_date ??
            r.return_datetime ??
            retTrip?.departure_datetime ??
            r.ret_raw ??
            returnLeg?.date,
        );
    const returnDate =
      rawReturnDate && (!departureDate || rawReturnDate >= departureDate)
        ? rawReturnDate
        : null;

    const flightReturn = isExplicitOneWay
      ? null
      : (r.return_flight_number ??
        retTrip?.flight_number ??
        returnLeg?.flight_number ??
        (returnDate && r.all_flights && r.all_flights.length >= 2
          ? r.all_flights[r.all_flights.length - 1]
          : null) ??
        null);

    const tripDays =
      r.trip_days ??
      (r.days && r.days > 0 ? r.days : null) ??
      computeTripDays(departureDate, returnDate);
    const seatsAvailable = r.available_seats ?? r.seats ?? 0;

    // SAER.PK `/api/flights/agency` returns raw wholesale net PKR (`adult_selling` / `adult_fare`);
    // `portalMarkupPkr` (`group_tickets`) is recorded for observability without double-stripping.
    const rawAdult =
      r.adult_fare ?? r.adult_selling ?? r.adult_price ?? r.price ?? null;
    const saerAdultNetPkr =
      rawAdult !== null && rawAdult > 0 ? Math.round(rawAdult) : null;

    const rawChild = r.child_fare ?? r.child_selling ?? r.child_price ?? null;
    const saerChildNetPkr =
      rawChild !== null && rawChild > 0 ? Math.round(rawChild) : saerAdultNetPkr;

    const rawInfant = r.infant_fare ?? r.infant_selling ?? r.infant_price ?? null;
    const infantNetPkr =
      rawInfant !== null && rawInfant > 0 ? Math.round(rawInfant) : null;

    const marginAdult =
      saerAdultNetPkr !== null
        ? markupPkr + Math.round((saerAdultNetPkr * markupPercent) / 100)
        : null;
    const retailAdultPkr =
      saerAdultNetPkr !== null && marginAdult !== null
        ? saerAdultNetPkr + marginAdult
        : null;

    const marginChild =
      saerChildNetPkr !== null
        ? markupPkr + Math.round((saerChildNetPkr * markupPercent) / 100)
        : null;
    const retailChildPkr =
      saerChildNetPkr !== null && marginChild !== null
        ? saerChildNetPkr + marginChild
        : null;

    const mealIncluded =
      typeof r.meal === "boolean"
        ? r.meal
        : typeof r.meal === "string"
          ? /yes|included|true/i.test(r.meal)
          : null;

    // Hard structural filters
    if (
      criteria.sector &&
      !matchesDirectionalSector(originCode, destinationCode, criteria.sector)
    ) {
      continue;
    }
    if (criteria.origin && normalizeCityCode(criteria.origin) !== originCode) {
      continue;
    }
    if (
      criteria.destination &&
      normalizeCityCode(criteria.destination) !== destinationCode
    ) {
      continue;
    }
    if (criteria.airline && !matchesAirlineQuery(airlineCode, airline, criteria.airline)) {
      continue;
    }
    if (
      criteria.tripType &&
      !(r.trip_type ?? r.category ?? "")
        .toLowerCase()
        .includes(criteria.tripType.toLowerCase())
    ) {
      continue;
    }
    if (criteria.departureDateFrom && departureDate && departureDate < criteria.departureDateFrom) {
      continue;
    }
    if (criteria.departureDateTo && departureDate && departureDate > criteria.departureDateTo) {
      continue;
    }
    if (
      criteria.minTripDays !== undefined &&
      (tripDays === null || tripDays < criteria.minTripDays)
    ) {
      continue;
    }
    if (
      criteria.maxTripDays !== undefined &&
      (tripDays === null || tripDays > criteria.maxTripDays)
    ) {
      continue;
    }
    if (criteria.mealOnly && mealIncluded !== true) {
      continue;
    }

    // Soft/diagnostic checks
    const reasons: string[] = [];
    if (seatsAvailable < billableSeats) {
      reasons.push(`Only ${seatsAvailable} seat(s) left; need ${billableSeats}`);
    }
    if (
      criteria.maxRetailAdultPkr !== undefined &&
      retailAdultPkr !== null &&
      retailAdultPkr > criteria.maxRetailAdultPkr
    ) {
      reasons.push(
        `Retail adult PKR ${retailAdultPkr.toLocaleString()} > max PKR ${criteria.maxRetailAdultPkr.toLocaleString()}`,
      );
    }
    if (
      criteria.minRetailAdultPkr !== undefined &&
      retailAdultPkr !== null &&
      retailAdultPkr < criteria.minRetailAdultPkr
    ) {
      reasons.push(
        `Retail adult PKR ${retailAdultPkr.toLocaleString()} < min PKR ${criteria.minRetailAdultPkr.toLocaleString()}`,
      );
    }
    if (
      criteria.minMarginPkr !== undefined &&
      marginAdult !== null &&
      marginAdult < criteria.minMarginPkr
    ) {
      reasons.push(`Margin PKR ${marginAdult} < minMarginPkr ${criteria.minMarginPkr}`);
    }

    const ticketId = String(r.id ?? r._id ?? `gt-${i}`);

    if (reasons.length > 0) {
      if (reasons.length <= 2) {
        nearMisses.push({
          ticketId,
          airline,
          sector,
          departureDate,
          seatsAvailable,
          retailAdultPkr,
          reasons,
        });
      }
      continue;
    }

    const familyTotalNetPkr =
      saerAdultNetPkr !== null && saerChildNetPkr !== null
        ? adults * saerAdultNetPkr + children * saerChildNetPkr
        : null;
    const familyTotalRetailPkr =
      retailAdultPkr !== null && retailChildPkr !== null
        ? adults * retailAdultPkr + children * retailChildPkr
        : null;
    const familyTotalMarginPkr =
      familyTotalNetPkr !== null && familyTotalRetailPkr !== null
        ? familyTotalRetailPkr - familyTotalNetPkr
        : null;

    matches.push({
      ticketId,
      airline,
      airlineCode,
      tripType: isExplicitOneWay
        ? "ONE-WAY"
        : (r.trip_type ?? (returnDate ? "ROUND-TRIP" : "ONE-WAY")),
      category: r.umrah_seat ? "Umrah Group Ticket" : (r.category ?? r.group_cat ?? "Group Ticket"),
      originCode,
      destinationCode,
      sector,
      flightNumberOut: flightOut,
      flightNumberReturn: flightReturn,
      departureDate,
      outboundTime: extractHhMm(
        r.departure_time ??
          r.outbound_time ??
          r.departure_datetime ??
          depTrip?.departure_datetime ??
          legs[0]?.dep_time,
      ),
      returnDate,
      returnTime: extractHhMm(
        r.return_time ??
          r.inbound_time ??
          r.return_datetime ??
          retTrip?.departure_datetime ??
          returnLeg?.dep_time,
      ),
      tripDays,
      baggage: normalizeBaggageString(
        r.baggage,
        r.baggage_weight ?? depTrip?.baggage_weight,
      ),
      mealIncluded,
      seatsAvailable,
      lowSeatWarning: seatsAvailable > 0 && seatsAvailable <= 4,
      saerAdultNetPkr,
      saerChildNetPkr,
      retailAdultPkr,
      retailChildPkr,
      infantFareStatus: infantNetPkr !== null ? "priced" : "on_request",
      infantNetPkr,
      portalMarkupDetectedPkr: portalMarkupPkr,
      familyTotalNetPkr,
      familyTotalRetailPkr,
      familyTotalMarginPkr,
    });
  }

  matches.sort(
    (a, b) => (a.retailAdultPkr ?? Infinity) - (b.retailAdultPkr ?? Infinity),
  );
  nearMisses.sort(
    (a, b) => (a.retailAdultPkr ?? Infinity) - (b.retailAdultPkr ?? Infinity),
  );

  const limit = criteria.limit ?? 30;
  return {
    totalEvaluated: rawRecords.length,
    matchedCount: matches.length,
    matches: limit === 0 ? matches : matches.slice(0, limit),
    nearMisses: nearMisses.slice(0, 10),
  };
}

async function fetchRemainingPaginatedTickets(
  initialRecords: z.infer<typeof RawTicketRecordSchema>[],
): Promise<z.infer<typeof RawTicketRecordSchema>[]> {
  const seen = new Set<string>();
  initialRecords.forEach((rec, idx) => {
    const key = String(rec.id ?? rec._id ?? `idx-${idx}`);
    seen.add(key);
  });

  const all = [...initialRecords];
  for (let page = 1; page < 20; page++) {
    const offset = page * 1000;
    let rawPage: unknown;
    try {
      rawPage = await saerApiJson<unknown>(
        `/api/flights/agency?limit=1000&offset=${offset}&landing=0`,
      );
    } catch {
      break;
    }
    const batch = z
      .array(RawTicketRecordSchema)
      .parse(Array.isArray(rawPage) ? rawPage : []);
    if (batch.length === 0) break;

    let added = 0;
    for (const rec of batch) {
      const key = String(rec.id ?? rec._id ?? "");
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      all.push(rec);
      added++;
    }
    if (added === 0 || batch.length < 1000) break;
  }
  return all;
}

async function fetchAllAgencyTicketRecords(): Promise<
  z.infer<typeof RawTicketRecordSchema>[]
> {
  try {
    const raw = await saerApiJson<unknown>(
      "/api/flights/agency?limit=10000&landing=0",
    );
    const list = Array.isArray(raw) ? raw : [];
    const firstBatch = z.array(RawTicketRecordSchema).parse(list);
    if (firstBatch.length === 1000) {
      return await fetchRemainingPaginatedTickets(firstBatch);
    }
    return firstBatch;
  } catch (err: unknown) {
    const isValidationError =
      err instanceof Error && /HTTP (?:400|422)\b/.test(err.message);
    if (!isValidationError) throw err;

    const raw = await saerApiJson<unknown>(
      "/api/flights/agency?limit=1000&landing=0",
    );
    const list = Array.isArray(raw) ? raw : [];
    const firstBatch = z.array(RawTicketRecordSchema).parse(list);
    if (firstBatch.length < 1000) {
      return firstBatch;
    }
    return await fetchRemainingPaginatedTickets(firstBatch);
  }
}

export async function searchGroupTickets(
  criteria: TicketFilterCriteria,
): Promise<TicketsSearchOutput> {
  const now = Date.now();
  let cacheHit = false;
  let cacheAgeSeconds = 0;
  let fetchedAtPkt = formatPktTimestamp();
  let portalMarkupPkr = 0;
  let records: z.infer<typeof RawTicketRecordSchema>[] = [];

  if (
    !criteria.refresh &&
    ticketsCache &&
    now - ticketsCache.fetchedAtMs < CACHE_TTL_MS
  ) {
    cacheHit = true;
    cacheAgeSeconds = Math.round((now - ticketsCache.fetchedAtMs) / 1000);
    fetchedAtPkt = ticketsCache.fetchedAtPkt;
    portalMarkupPkr = ticketsCache.portalMarkupPkr;
    records = ticketsCache.records;
  } else {
    const [fetchedRecords, markup] = await Promise.all([
      fetchAllAgencyTicketRecords(),
      getActivePortalMarkup().catch(() => ({ umrah: 0, groupTickets: 0, flights: 0 })),
    ]);
    records = fetchedRecords;
    portalMarkupPkr = markup.groupTickets;
    fetchedAtPkt = formatPktTimestamp();

    if (records.length > 0) {
      ticketsCache = {
        fetchedAtMs: now,
        fetchedAtPkt,
        portalMarkupPkr,
        records,
      };
    }
  }

  const ranked = filterAndRankGroupTickets(records, criteria, portalMarkupPkr);
  return {
    fetchedAtPkt,
    cacheHit,
    cacheAgeSeconds,
    portalMarkupDetectedPkr: portalMarkupPkr,
    sourceUrl: SAER_TICKETS_URL,
    ...ranked,
  };
}
