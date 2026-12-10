import { z } from "zod";
import { SAER_TICKETS_URL } from "../chrome.js";
import {
  extractAirlineIataFromFlightNumber,
  extractHhMm,
  matchesAirlineQuery,
  matchesDirectionalSector,
  normalizeAirlineCode,
  normalizeCityCode,
  normalizeFlightNumber,
  normalizeIsoDate,
} from "../domain/aliases.js";
import { isSaerRawAlreadyNet } from "../domain/pricing.js";
import { logger } from "../logger.js";
import { formatPktTimestamp } from "../platform.js";
import { saerApiJson } from "./api.js";
import { readPortalMarkupSafely } from "./packages.js";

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
  retailInfantPkr?: number | null;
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
  includeZeroSeats?: boolean;
  adults?: number;
  children?: number;
  infants?: number;
  markupPkr?: number;
  markupPercent?: number;
  minMarginPkr?: number;
  limit?: number;
  refresh?: boolean;
  refreshMarkup?: boolean;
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
  ticketsComplete: boolean;
  sourceUrl: string;
  totalEvaluated: number;
  matchedCount: number;
  matches: NormalizedGroupTicket[];
  nearMisses: TicketNearMiss[];
}

const CACHE_TTL_MS = 180_000;
const TICKET_PAGE_SIZE = 1000;
const MAX_TICKET_PAGES = 20;

let ticketsCache: {
  fetchedAtMs: number;
  fetchedAtPkt: string;
  portalMarkupPkr: number;
  ticketsComplete: boolean;
  records: z.infer<typeof RawTicketRecordSchema>[];
} | null = null;

export function clearTicketsCacheForTests(): void {
  ticketsCache = null;
}

function firstPositiveNumber(...values: (number | null | undefined)[]): number | null {
  for (const v of values) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      return Math.round(v);
    }
  }
  return null;
}

function computeTicketInfantRetailPkr(
  infantNetPkr: number | null,
  markupPkr: number,
  markupPercent: number,
): number | null {
  if (infantNetPkr === null || infantNetPkr <= 0) return null;
  if (markupPercent > 0) {
    const bump = Math.max(2_500, Math.round((infantNetPkr * markupPercent) / 100));
    return Math.round(infantNetPkr + bump);
  }
  const bump = Math.max(2_500, Math.round(markupPkr * 0.25));
  return Math.round(infantNetPkr + bump);
}

function combineTripLegBaggage(
  leg: z.infer<typeof RawTicketTripLegSchema> | null | undefined,
): string | null {
  if (!leg) return null;
  if (leg.baggage_weight && leg.baggage_weight.trim()) {
    return leg.baggage_weight.trim();
  }
  const checked = leg.baggage_checked?.trim() ?? "";
  const hand = leg.baggage_hand?.trim() ?? "";
  if (checked && hand) return `${checked} + ${hand} Hand Carry`;
  return checked || hand || null;
}

function normalizeBaggageString(
  baggage: string | string[] | null | undefined,
  fallbackOutbound: string | null | undefined,
  fallbackReturn?: string | null | undefined,
): string | null {
  let outBag: string | null = null;
  if (Array.isArray(baggage)) {
    const cleaned = [...new Set(baggage.map((b) => b.trim()).filter(Boolean))];
    if (cleaned.length > 0) outBag = cleaned.join(" / ");
  } else if (typeof baggage === "string" && baggage.trim().length > 0) {
    outBag = baggage.trim();
  }
  if (!outBag && fallbackOutbound && fallbackOutbound.trim().length > 0) {
    outBag = fallbackOutbound.trim();
  }
  const retBag = fallbackReturn?.trim() ?? "";
  if (outBag && retBag && outBag.toLowerCase() !== retBag.toLowerCase() && !outBag.includes(retBag)) {
    return `Out: ${outBag} · Ret: ${retBag}`;
  }
  return outBag || (retBag || null);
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
  const rawAlreadyNet = isSaerRawAlreadyNet();
  const effectivePortalStrip = rawAlreadyNet
    ? 0
    : Math.max(0, Math.round(portalMarkupPkr));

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

    const cleanedSectorName = (r.sector_name ?? "").replace(/\([^)]*\)/g, " ").trim();
    const cleanedSector = (r.sector ?? "").replace(/\([^)]*\)/g, " ").trim();

    const sectorNameParts = cleanedSectorName
      .split(/[-–/\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const sectorParts = cleanedSector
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
      (cleanedSectorName && cleanedSectorName.trim()) ||
      cleanedSector ||
      (originCode && destinationCode ? `${originCode}-${destinationCode}` : "UNKNOWN");

    const airline =
      r.airline_name ??
      r.airline ??
      depTrip?.airline ??
      "Unknown Airline";
    const rawFlightOut =
      r.flight_number ??
      depTrip?.flight_number ??
      legs[0]?.flight_number ??
      r.all_flights?.[0] ??
      "";
    const inferredIata = extractAirlineIataFromFlightNumber(rawFlightOut);
    const normCode = normalizeAirlineCode(r.airline_code);
    const airlineCode =
      (/^[A-Z0-9]{2,3}$/.test(normCode) ? normCode : "") ||
      inferredIata ||
      (() => {
        const fromName = normalizeAirlineCode(airline);
        return /^[A-Z0-9]{2,3}$/.test(fromName) ? fromName : "";
      })();
    const flightOut = normalizeFlightNumber(rawFlightOut, airlineCode, airline);

    const departureDate = normalizeIsoDate(
      r.departure_date ??
        r.departure_datetime ??
        depTrip?.departure_datetime ??
        legs[0]?.date,
    );

    const returnLeg =
      !isExplicitOneWay && legs.length >= 2 ? legs[legs.length - 1] : null;
    const rawReturnDate = isExplicitOneWay
      ? ""
      : normalizeIsoDate(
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

    const rawFlightReturn = isExplicitOneWay
      ? null
      : (r.return_flight_number ??
        retTrip?.flight_number ??
        returnLeg?.flight_number ??
        (returnDate && r.all_flights && r.all_flights.length >= 2
          ? r.all_flights[r.all_flights.length - 1]
          : null) ??
        null);
    const flightReturn = rawFlightReturn
      ? normalizeFlightNumber(rawFlightReturn, airlineCode, airline)
      : null;

    const tripDays =
      r.trip_days ??
      (r.days && r.days > 0 ? r.days : null) ??
      computeTripDays(departureDate, returnDate);
    const seatsAvailable = Math.max(0, Math.round(r.available_seats ?? r.seats ?? 0));

    // E-070: Use firstPositiveNumber so 0 never blocks a valid fallback selling/price field;
    // keep missing/0 child_fare strictly null ("On Request") instead of copying adult_fare!
    const rawAdult = firstPositiveNumber(
      r.adult_fare,
      r.adult_selling,
      r.adult_price,
      r.price,
    );
    const saerAdultNetPkr =
      rawAdult !== null
        ? Math.max(1, rawAdult - effectivePortalStrip)
        : null;

    const rawChild = firstPositiveNumber(
      r.child_fare,
      r.child_selling,
      r.child_price,
    );
    const saerChildNetPkr =
      rawChild !== null
        ? Math.max(1, rawChild - effectivePortalStrip)
        : null;

    const infantNetPkr = firstPositiveNumber(
      r.infant_fare,
      r.infant_selling,
      r.infant_price,
    );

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

    const retailInfantPkr = computeTicketInfantRetailPkr(
      infantNetPkr,
      markupPkr,
      markupPercent,
    );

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
    if (criteria.departureDateFrom) {
      if (!departureDate || departureDate < criteria.departureDateFrom) {
        continue;
      }
    }
    if (criteria.departureDateTo) {
      if (!departureDate || departureDate > criteria.departureDateTo) {
        continue;
      }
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
    if (!criteria.includeZeroSeats && seatsAvailable < billableSeats) {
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
      saerAdultNetPkr !== null && (children === 0 || saerChildNetPkr !== null)
        ? adults * saerAdultNetPkr + children * (saerChildNetPkr ?? 0)
        : null;
    const familyTotalRetailPkr =
      retailAdultPkr !== null && (children === 0 || retailChildPkr !== null)
        ? adults * retailAdultPkr + children * (retailChildPkr ?? 0)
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
        r.baggage_weight ?? combineTripLegBaggage(depTrip) ?? legs[0]?.baggage,
        isExplicitOneWay ? null : (combineTripLegBaggage(retTrip) ?? returnLeg?.baggage),
      ),
      mealIncluded,
      seatsAvailable,
      lowSeatWarning: seatsAvailable > 0 && seatsAvailable <= 4,
      saerAdultNetPkr,
      saerChildNetPkr,
      retailAdultPkr,
      retailChildPkr,
      retailInfantPkr,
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

function parseTicketArrayEnvelope(
  raw: unknown,
  apiPath: string,
): z.infer<typeof RawTicketRecordSchema>[] {
  if (!Array.isArray(raw)) {
    throw new Error(
      `SAER.PK ${apiPath} returned unexpected non-array envelope (type=${typeof raw}).`,
    );
  }
  const parsedRows: z.infer<typeof RawTicketRecordSchema>[] = [];
  for (let i = 0; i < raw.length; i++) {
    const res = RawTicketRecordSchema.safeParse(raw[i]);
    if (res.success) {
      parsedRows.push(res.data);
    } else {
      logger.warn("Skipped malformed SAER ticket record", {
        apiPath,
        index: i,
        issue: res.error.issues[0]?.message ?? "invalid ticket record",
      });
    }
  }
  return parsedRows;
}

/**
 * Fetches all agency group tickets cleanly via `limit=1000&offset=0` pagination (`E-068`).
 * Never probes `limit=10000`, rejects non-array envelopes, and ALWAYS rethrows page-2+ errors
 * so partial pages can never trigger downstream ticket reconciliation closures.
 */
async function fetchAllAgencyTicketRecords(): Promise<{
  records: z.infer<typeof RawTicketRecordSchema>[];
  ticketsComplete: boolean;
}> {
  const firstPath = `/api/flights/agency?limit=${TICKET_PAGE_SIZE}&offset=0&landing=0`;
  const firstRaw = await saerApiJson<unknown>(firstPath);
  const firstBatch = parseTicketArrayEnvelope(firstRaw, firstPath);

  if (firstBatch.length < TICKET_PAGE_SIZE) {
    return { records: firstBatch, ticketsComplete: true };
  }

  const seen = new Set<string>();
  firstBatch.forEach((rec, idx) => {
    const key = String(rec.id ?? rec._id ?? `idx-${idx}`);
    seen.add(key);
  });

  const all = [...firstBatch];
  let ticketsComplete = false;

  for (let page = 1; page < MAX_TICKET_PAGES; page++) {
    const offset = page * TICKET_PAGE_SIZE;
    const pagePath = `/api/flights/agency?limit=${TICKET_PAGE_SIZE}&offset=${offset}&landing=0`;
    // Intentionally NO try/catch: page 2+ failures MUST propagate (E-068)
    const rawPage = await saerApiJson<unknown>(pagePath);
    const batch = parseTicketArrayEnvelope(rawPage, pagePath);

    if (batch.length === 0) {
      ticketsComplete = true;
      break;
    }

    let added = 0;
    for (const rec of batch) {
      const key = String(rec.id ?? rec._id ?? "");
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      all.push(rec);
      added++;
    }

    if (added === 0 || batch.length < TICKET_PAGE_SIZE) {
      ticketsComplete = true;
      break;
    }
  }

  return { records: all, ticketsComplete };
}

export async function searchGroupTickets(
  criteria: TicketFilterCriteria,
): Promise<TicketsSearchOutput> {
  const now = Date.now();
  let cacheHit = false;
  let cacheAgeSeconds = 0;
  let fetchedAtPkt = formatPktTimestamp();
  let portalMarkupPkr = 0;
  let ticketsComplete = true;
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
    ticketsComplete = ticketsCache.ticketsComplete;
    records = ticketsCache.records;
  } else {
    const markup = await readPortalMarkupSafely({
      refresh: criteria.refreshMarkup ?? criteria.refresh,
    });
    const fetched = await fetchAllAgencyTicketRecords();
    records = fetched.records;
    ticketsComplete = fetched.ticketsComplete;
    portalMarkupPkr = markup.groupTickets;
    fetchedAtPkt = formatPktTimestamp();

    if (records.length > 0 && ticketsComplete) {
      ticketsCache = {
        fetchedAtMs: now,
        fetchedAtPkt,
        portalMarkupPkr,
        ticketsComplete,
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
    ticketsComplete,
    sourceUrl: SAER_TICKETS_URL,
    ...ranked,
  };
}
