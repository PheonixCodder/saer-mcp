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

const RawTicketRecordSchema = z
  .object({
    id: z.union([z.string(), z.number()]).optional(),
    _id: z.string().optional(),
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
    return_date: z.string().optional(),
    return_datetime: z.string().optional(),
    flight_number: z.string().optional(),
    return_flight_number: z.string().optional(),
    baggage: z.string().optional(),
    baggage_weight: z.string().nullable().optional(),
    meal: z.union([z.boolean(), z.string()]).optional(),
    seats: z.number().optional(),
    available_seats: z.number().optional(),
    total_seats: z.number().optional(),
    adult_fare: z.number().nullable().optional(),
    adult_price: z.number().nullable().optional(),
    price: z.number().nullable().optional(),
    child_fare: z.number().nullable().optional(),
    child_price: z.number().nullable().optional(),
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
  returnDate: string | null;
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
    const originCode = normalizeCityCode(r.origin ?? r.departure_city ?? r.sector?.split(/[-–/]/)[0]);
    const destinationCode = normalizeCityCode(
      r.destination ?? r.arrival_city ?? r.sector?.split(/[-–/]/)[1],
    );
    const sector =
      r.sector ?? (originCode && destinationCode ? `${originCode}-${destinationCode}` : "UNKNOWN");
    const airline = r.airline_name ?? r.airline ?? "Unknown Airline";
    const airlineCode = r.airline_code ?? "";
    const departureDate = (r.departure_date ?? r.departure_datetime ?? "").slice(0, 10);
    const returnDate = (r.return_date ?? r.return_datetime ?? "").slice(0, 10) || null;
    const tripDays = r.trip_days ?? r.days ?? computeTripDays(departureDate, returnDate);
    const seatsAvailable = r.available_seats ?? r.seats ?? 0;

    const rawAdult = r.adult_fare ?? r.adult_price ?? r.price ?? null;
    const saerAdultNetPkr =
      rawAdult !== null && rawAdult > 0 ? Math.round(rawAdult) : null;

    const rawChild = r.child_fare ?? r.child_price ?? null;
    const saerChildNetPkr =
      rawChild !== null && rawChild > 0 ? Math.round(rawChild) : saerAdultNetPkr;

    const rawInfant = r.infant_fare ?? r.infant_price ?? null;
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
      tripType: r.trip_type ?? (returnDate ? "ROUND-TRIP" : "ONE-WAY"),
      category: r.category ?? "Group Ticket",
      originCode,
      destinationCode,
      sector,
      flightNumberOut: r.flight_number ?? "",
      flightNumberReturn: r.return_flight_number ?? null,
      departureDate,
      returnDate,
      tripDays,
      baggage: r.baggage_weight ?? r.baggage ?? null,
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
    matches: matches.slice(0, limit),
    nearMisses: nearMisses.slice(0, 10),
  };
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
    const [raw, markup] = await Promise.all([
      saerApiJson<unknown>("/api/flights/agency?limit=1000&landing=0"),
      getActivePortalMarkup().catch(() => ({ umrah: 0, groupTickets: 0, flights: 0 })),
    ]);
    const list = Array.isArray(raw) ? raw : [];
    records = z.array(RawTicketRecordSchema).parse(list);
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
