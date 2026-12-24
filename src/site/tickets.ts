import { z } from "zod";
import { SAER_TICKETS_URL } from "../chrome.js";
import {
  computeArrivesNextDay,
  extractAirlineIataFromFlightNumber,
  extractHhMm,
  extractSaerPortalHash,
  extractSaerUpstreamTicketId,
  matchesAirlineQuery,
  matchesDirectionalSector,
  normalizeAirlineCode,
  normalizeBaggageText,
  normalizeCityCode,
  normalizeFlightNumber,
  normalizeIsoDate,
  parseDirectionalBaggage,
  resolveSaerPortalUpstreamSource,
} from "../domain/aliases.js";
import {
  computeInfantRetailPricePkr,
  isSaerRawAlreadyNet,
} from "../domain/pricing.js";
import type { FlightSegmentDraft } from "../domain/ranking.js";
import { logger } from "../logger.js";
import { formatPktTimestamp, getTodayPktIsoDate } from "../platform.js";
import { saerApiJson } from "./api.js";
import { readPortalMarkupSafely } from "./packages.js";

const RawTicketTripLegSchema = z
  .object({
    flight_type: z.string().nullable().optional(),
    airline: z.string().nullable().optional(),
    airline_code: z.string().nullable().optional(),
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
    flight_no: z.string().nullable().optional(),
    from: z.string().nullable().optional(),
    origin: z.string().nullable().optional(),
    to: z.string().nullable().optional(),
    destination: z.string().nullable().optional(),
    date: z.string().nullable().optional(),
    dep_date: z.string().nullable().optional(),
    arr_date: z.string().nullable().optional(),
    dep_time: z.string().nullable().optional(),
    arr_time: z.string().nullable().optional(),
    baggage: z.string().nullable().optional(),
    equipment: z.string().nullable().optional(),
  })
  .passthrough();

const RawBaggageSplitItemSchema = z.union([
  z.string(),
  z
    .object({
      checked: z.string().nullable().optional(),
      checked_kg: z.number().nullable().optional(),
      hand: z.string().nullable().optional(),
      hand_kg: z.number().nullable().optional(),
      outbound_checked: z.string().nullable().optional(),
      inbound_checked: z.string().nullable().optional(),
      raw: z.string().nullable().optional(),
      parsed: z.boolean().nullable().optional(),
    })
    .passthrough(),
]);

type RawBaggageSplitItem = z.infer<typeof RawBaggageSplitItemSchema>;

export const RawTicketRecordSchema = z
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
    legs: z.array(RawTicketLegItemSchema).nullable().optional(),
    all_flights: z.array(z.string()).nullable().optional(),
    times: z.array(z.string()).nullable().optional(),
    baggage_split: z.array(RawBaggageSplitItemSchema).nullable().optional(),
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
    seats_plus: z.boolean().optional(),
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
    tour_id: z.union([z.string(), z.number()]).nullable().optional(),
    group_id: z.union([z.string(), z.number()]).nullable().optional(),
    group_price_detail_id: z.union([z.string(), z.number()]).nullable().optional(),
    fare_offer: z.number().nullable().optional(),
  })
  .passthrough();

export type RawTicketRecord = z.infer<typeof RawTicketRecordSchema>;

export interface QuarantinedSaerItem {
  vendorExternalRef: string;
  entityType: "package" | "ticket" | "hotel";
  reason: string;
  detail?: string;
}

export interface NormalizedGroupTicket {
  ticketId: string;
  upstreamSource: string;
  upstreamRefs: Record<string, string>;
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
  isDirect: boolean;
  stops: number;
  viaAirportCode: string | null;
  outboundSegments: FlightSegmentDraft[];
  returnSegments: FlightSegmentDraft[];
  outboundArrivesNextDay: boolean;
  returnArrivesNextDay: boolean;
  baggage: string | null;
  outboundBaggageKg: number | null;
  returnBaggageKg: number | null;
  mealIncluded: boolean | null;
  seatsAvailable: number;
  seatsPlus: boolean;
  seatsEstimated: boolean;
  lowSeatWarning: boolean;
  adultOnly: boolean;
  allowsChildren: boolean;
  allowsInfants: boolean;
  infantPolicy: "priced" | "on_call" | "not_allowed";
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
  excludeExpired?: boolean;
  todayPkt?: string;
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
  warnings: string[];
  quarantinedItems: QuarantinedSaerItem[];
  sourceUrl: string;
  totalEvaluated: number;
  matchedCount: number;
  matches: NormalizedGroupTicket[];
  nearMisses: TicketNearMiss[];
}

export const TICKETS_CACHE_TTL_MS = 25 * 60_000;
export const TICKET_SINGLE_FETCH_LIMIT = 1000;

let ticketsCache: {
  fetchedAtMs: number;
  fetchedAtPkt: string;
  portalMarkupPkr: number;
  ticketsComplete: boolean;
  warnings: string[];
  records: RawTicketRecord[];
} | null = null;

export function clearTicketsCacheForTests(): void {
  ticketsCache = null;
}

export function getCachedRawTicketRecords(
  nowMs: number = Date.now(),
): RawTicketRecord[] | null {
  if (
    ticketsCache &&
    nowMs - ticketsCache.fetchedAtMs < TICKETS_CACHE_TTL_MS &&
    ticketsCache.records.length > 0
  ) {
    return ticketsCache.records;
  }
  return null;
}

function firstPositiveNumber(
  ...values: (number | null | undefined)[]
): number | null {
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
  return computeInfantRetailPricePkr(infantNetPkr, {
    markupPkr,
    markupPercent,
  });
}

function combineTripLegBaggage(
  leg: z.infer<typeof RawTicketTripLegSchema> | null | undefined,
): string | null {
  if (!leg) return null;
  if (leg.baggage_weight && leg.baggage_weight.trim()) {
    return normalizeBaggageText(leg.baggage_weight);
  }
  const checked = normalizeBaggageText(leg.baggage_checked) ?? "";
  const hand = normalizeBaggageText(leg.baggage_hand) ?? "";
  if (checked && hand) return `${checked} + ${hand} Hand Carry`;
  return checked || hand || null;
}

function formatBaggageSplitItem(
  item: RawBaggageSplitItem | null | undefined,
): string | null {
  if (!item) return null;
  if (typeof item === "string") return normalizeBaggageText(item);
  if (item.raw && item.raw.trim()) return normalizeBaggageText(item.raw);
  const checked =
    normalizeBaggageText(item.checked) ??
    (typeof item.checked_kg === "number" && item.checked_kg > 0
      ? `${Math.round(item.checked_kg)} KG`
      : null);
  const hand =
    normalizeBaggageText(item.hand) ??
    (typeof item.hand_kg === "number" && item.hand_kg > 0
      ? `${Math.round(item.hand_kg)} KG`
      : null);
  if (checked && hand) return `${checked} + ${hand} Hand Carry`;
  return checked ?? hand ?? null;
}

function extractBaggageSplitKg(
  item: RawBaggageSplitItem | null | undefined,
): number | null {
  if (!item) return null;
  if (typeof item === "object" && typeof item.checked_kg === "number" && item.checked_kg > 0) {
    return Math.round(item.checked_kg);
  }
  const text = formatBaggageSplitItem(item);
  return parseDirectionalBaggage(text).outboundKg;
}

function normalizeBaggageString(
  baggage: string | string[] | null | undefined,
  baggageSplit: RawBaggageSplitItem[] | null | undefined,
  fallbackOutbound: string | null | undefined,
  fallbackReturn?: string | null | undefined,
): string | null {
  let outBag: string | null = null;
  if (Array.isArray(baggage)) {
    const cleaned = [
      ...new Set(
        baggage
          .map((b) => normalizeBaggageText(b))
          .filter((b): b is string => Boolean(b)),
      ),
    ];
    if (cleaned.length > 0) outBag = cleaned.join(" / ");
  } else if (typeof baggage === "string" && baggage.trim().length > 0) {
    outBag = normalizeBaggageText(baggage);
  }
  if (!outBag && Array.isArray(baggageSplit) && baggageSplit.length > 0) {
    const cleaned = [
      ...new Set(
        baggageSplit
          .map((b) => formatBaggageSplitItem(b))
          .filter((b): b is string => Boolean(b)),
      ),
    ];
    if (cleaned.length > 0) outBag = cleaned.join(" / ");
  }
  if (!outBag && fallbackOutbound && fallbackOutbound.trim().length > 0) {
    outBag = normalizeBaggageText(fallbackOutbound);
  }
  const retBag = normalizeBaggageText(fallbackReturn) ?? "";
  if (
    outBag &&
    retBag &&
    outBag.toLowerCase() !== retBag.toLowerCase() &&
    !outBag.toLowerCase().includes(retBag.toLowerCase())
  ) {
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

interface NormalizedRawLeg {
  flightNo: string;
  originCode: string;
  destinationCode: string;
  depDate: string;
  arrDate: string | null;
  depTime: string | null;
  arrTime: string | null;
  baggage: string | null;
  equipment: string | null;
}

function normalizeRawLeg(
  leg: z.infer<typeof RawTicketLegItemSchema>,
  airlineCode: string,
  airlineName: string,
): NormalizedRawLeg {
  const rawFn = (leg.flight_no ?? leg.flight_number ?? "").trim();
  const originCode = normalizeCityCode(leg.origin ?? leg.from);
  const destinationCode = normalizeCityCode(leg.destination ?? leg.to);
  const depDate = normalizeIsoDate(leg.dep_date ?? leg.date);
  const arrDateRaw = normalizeIsoDate(leg.arr_date);
  return {
    flightNo: rawFn ? normalizeFlightNumber(rawFn, airlineCode, airlineName) : "",
    originCode,
    destinationCode,
    depDate,
    arrDate: arrDateRaw || null,
    depTime: extractHhMm(leg.dep_time),
    arrTime: extractHhMm(leg.arr_time),
    baggage: normalizeBaggageText(leg.baggage),
    equipment: leg.equipment?.trim() || null,
  };
}

/**
 * Splits SAER `legs[]` accurately into outbound and return legs, bypassing SAER's
 * broken `departure_trip.flight_type: "1-Stop"` field on direct round-trips (`SAER-EC-08`).
 */
function splitTicketLegs(
  legs: NormalizedRawLeg[],
  isExplicitOneWay: boolean,
  hasExplicitReturnHint: boolean,
): {
  outboundLegs: NormalizedRawLeg[];
  returnLegs: NormalizedRawLeg[];
} {
  if (legs.length === 0) {
    return { outboundLegs: [], returnLegs: [] };
  }
  if (isExplicitOneWay) {
    return { outboundLegs: legs, returnLegs: [] };
  }
  if (legs.length === 1) {
    return { outboundLegs: [legs[0]!], returnLegs: [] };
  }
  if (legs.length === 2) {
    const first = legs[0]!;
    const second = legs[1]!;
    const daySpan =
      first.depDate && second.depDate
        ? computeTripDays(first.depDate, second.depDate)
        : null;
    const returnsToOrigin =
      Boolean(first.originCode && second.destinationCode) &&
      first.originCode === second.destinationCode;
    const connectsForward =
      Boolean(first.destinationCode && second.originCode) &&
      first.destinationCode === second.originCode &&
      !returnsToOrigin;

    if (
      connectsForward &&
      !hasExplicitReturnHint &&
      (daySpan === null || daySpan <= 1)
    ) {
      // 1-stop one-way (e.g. MUX -> SHJ -> ELQ)
      return { outboundLegs: [first, second], returnLegs: [] };
    }
    return { outboundLegs: [first], returnLegs: [second] };
  }
  if (legs.length === 3) {
    const first = legs[0]!;
    const second = legs[1]!;
    const third = legs[2]!;
    const firstToSecondSpan =
      first.depDate && second.depDate
        ? computeTripDays(first.depDate, second.depDate)
        : null;
    if (
      first.destinationCode === second.originCode &&
      (firstToSecondSpan === null || firstToSecondSpan <= 1) &&
      third.destinationCode === first.originCode
    ) {
      return { outboundLegs: [first, second], returnLegs: [third] };
    }
    if (
      second.destinationCode === third.originCode &&
      third.destinationCode === first.originCode
    ) {
      return { outboundLegs: [first], returnLegs: [second, third] };
    }
    return { outboundLegs: [first, second], returnLegs: [third] };
  }
  // 4+ legs: split evenly (e.g. 2 outbound + 2 return for 1-stop RT via DXB/SHJ)
  const mid = Math.ceil(legs.length / 2);
  return {
    outboundLegs: legs.slice(0, mid),
    returnLegs: legs.slice(mid),
  };
}

function toFlightSegments(
  legs: NormalizedRawLeg[],
  airlineCode: string,
  fallbackDate: string,
): FlightSegmentDraft[] {
  const out: FlightSegmentDraft[] = [];
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i]!;
    const depDate = l.depDate || fallbackDate;
    if (!depDate || !l.originCode || !l.destinationCode) continue;
    const fn = l.flightNo || (airlineCode ? `${airlineCode} TBA` : "TBA");
    const carrierIata =
      extractAirlineIataFromFlightNumber(fn) ||
      (/^[A-Z0-9]{2,3}$/.test(airlineCode) ? airlineCode : null);
    const arrivesNextDay = computeArrivesNextDay(
      l.depTime,
      l.arrTime,
      depDate,
      l.arrDate,
    );
    out.push({
      leg: i + 1,
      carrierIata,
      flightNumber: fn.slice(0, 64),
      originCode: l.originCode,
      destinationCode: l.destinationCode,
      departureDate: depDate,
      departureTime: l.depTime,
      arrivalDate: l.arrDate,
      arrivalTime: l.arrTime,
      ...(arrivesNextDay ? { arrivesNextDay: true } : {}),
      ...(l.equipment ? { equipment: l.equipment } : {}),
    });
  }
  return out;
}

function parseTimePairFromSlot(
  slot: string | null | undefined,
): { depTime: string | null; arrTime: string | null } {
  if (!slot) return { depTime: null, arrTime: null };
  const parts = slot.split(/[-–—]/).map((p) => p.trim());
  if (parts.length >= 2) {
    return {
      depTime: extractHhMm(parts[0]),
      arrTime: extractHhMm(parts[1]),
    };
  }
  return { depTime: extractHhMm(slot), arrTime: null };
}

function buildUpstreamRefs(
  r: RawTicketRecord,
  ticketId: string,
  portalHash: string | null,
): Record<string, string> {
  const refs: Record<string, string> = { raw_id: ticketId };
  if (portalHash) {
    refs.portal_hash = portalHash;
  }
  const upstreamTicketId = extractSaerUpstreamTicketId(ticketId);
  if (upstreamTicketId) {
    refs.upstream_ticket_id = upstreamTicketId;
  }
  if (r.tour_id !== undefined && r.tour_id !== null && String(r.tour_id).trim()) {
    refs.tour_id = String(r.tour_id).trim();
  }
  if (r.group_id !== undefined && r.group_id !== null && String(r.group_id).trim()) {
    refs.group_id = String(r.group_id).trim();
  }
  if (
    r.group_price_detail_id !== undefined &&
    r.group_price_detail_id !== null &&
    String(r.group_price_detail_id).trim()
  ) {
    refs.group_price_detail_id = String(r.group_price_detail_id).trim();
  }
  return refs;
}

export function filterAndRankGroupTickets(
  rawRecords: RawTicketRecord[],
  criteria: TicketFilterCriteria,
  portalMarkupPkr: number,
): {
  totalEvaluated: number;
  matchedCount: number;
  matches: NormalizedGroupTicket[];
  nearMisses: TicketNearMiss[];
  quarantinedItems: QuarantinedSaerItem[];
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
  const todayPkt = criteria.todayPkt ?? getTodayPktIsoDate();

  const matches: NormalizedGroupTicket[] = [];
  const nearMisses: TicketNearMiss[] = [];
  const quarantinedItems: QuarantinedSaerItem[] = [];

  for (let i = 0; i < rawRecords.length; i++) {
    const r = rawRecords[i]!;
    if (r.is_active === false) continue;

    const ticketId = String(r.id ?? r._id ?? `gt-${i}`);
    const portalHash = extractSaerPortalHash(ticketId);
    const upstreamSource = resolveSaerPortalUpstreamSource(
      portalHash,
      "saer-agency",
    );
    const upstreamRefs = buildUpstreamRefs(r, ticketId, portalHash);

    const depTrip = r.departure_trip ?? null;
    const retTrip = r.return_trip ?? null;
    const isExplicitOneWay = /one[\s-]*way/i.test(
      `${r.group_cat ?? ""} ${r.trip_type ?? ""}`,
    );

    const airline =
      r.airline_name ?? r.airline ?? depTrip?.airline ?? "Unknown Airline";
    const initialRawFlightOut =
      r.flight_number ??
      depTrip?.flight_number ??
      r.legs?.[0]?.flight_no ??
      r.legs?.[0]?.flight_number ??
      r.all_flights?.[0] ??
      "";
    const inferredIata = extractAirlineIataFromFlightNumber(initialRawFlightOut);
    const normCode = normalizeAirlineCode(
      r.airline_code ?? depTrip?.airline_code,
    );
    const airlineCode =
      (/^[A-Z0-9]{2,3}$/.test(normCode) ? normCode : "") ||
      inferredIata ||
      (() => {
        const fromName = normalizeAirlineCode(airline);
        return /^[A-Z0-9]{2,3}$/.test(fromName) ? fromName : "";
      })();

    const normalizedLegs = (r.legs ?? []).map((l) =>
      normalizeRawLeg(l, airlineCode, airline),
    );
    const hasExplicitReturnHint = Boolean(
      !isExplicitOneWay &&
        (r.return_date ||
          r.return_datetime ||
          retTrip?.departure_datetime ||
          r.ret_raw ||
          r.return_flight_number),
    );
    const { outboundLegs, returnLegs } = splitTicketLegs(
      normalizedLegs,
      isExplicitOneWay,
      hasExplicitReturnHint,
    );

    const cleanedSectorName = (r.sector_name ?? "")
      .replace(/\([^)]*\)/g, " ")
      .replace(/[.,;:!?]+$/g, "")
      .trim();
    const cleanedSector = (r.sector ?? "")
      .replace(/\([^)]*\)/g, " ")
      .replace(/[.,;:!?]+$/g, "")
      .trim();

    const sectorNameParts = cleanedSectorName
      .split(/[-–—/\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const sectorParts = cleanedSector
      .split(/[-–—/\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    // Prefer final outbound destination from legs[] so 1-stop flights (e.g. MUX->SHJ->ELQ,
    // LHE->DXB->MED) never report intermediate hub SHJ/DXB as destination (`SAER-EC-08`)
    const firstOutLeg = outboundLegs[0];
    const lastOutLeg = outboundLegs[outboundLegs.length - 1];

    const rawOrigin =
      firstOutLeg?.originCode ||
      r.origin ||
      r.departure_city ||
      (isExplicitOneWay && sectorNameParts.length >= 2
        ? sectorNameParts[0]
        : depTrip?.departure_city) ||
      sectorParts[0];
    const rawDest =
      lastOutLeg?.destinationCode ||
      r.destination ||
      r.arrival_city ||
      (isExplicitOneWay && sectorNameParts.length >= 2
        ? sectorNameParts[sectorNameParts.length - 1]
        : depTrip?.arrival_city) ||
      sectorParts[sectorParts.length - 1];

    const originCode = normalizeCityCode(rawOrigin);
    const destinationCode = normalizeCityCode(rawDest);

    const sector =
      (cleanedSectorName && cleanedSectorName.trim()) ||
      cleanedSector ||
      (originCode && destinationCode
        ? `${originCode}-${destinationCode}`
        : "UNKNOWN");

    const flightOut =
      outboundLegs.length > 0 && outboundLegs.every((l) => Boolean(l.flightNo))
        ? outboundLegs.map((l) => l.flightNo).join(" / ")
        : normalizeFlightNumber(initialRawFlightOut, airlineCode, airline);

    const departureDate = normalizeIsoDate(
      firstOutLeg?.depDate ||
        r.departure_date ||
        r.departure_datetime ||
        depTrip?.departure_datetime,
    );

    const firstRetLeg = returnLegs[0];
    const rawReturnDate = isExplicitOneWay
      ? ""
      : normalizeIsoDate(
          r.return_date ??
            r.return_datetime ??
            retTrip?.departure_datetime ??
            r.ret_raw ??
            firstRetLeg?.depDate,
        );

    // Quarantine expired departures when requested (`SAER-EC-12`)
    if (criteria.excludeExpired && departureDate && departureDate < todayPkt) {
      quarantinedItems.push({
        vendorExternalRef: `saer-tix:${ticketId}`,
        entityType: "ticket",
        reason: "expired_departure",
        detail: `departureDate ${departureDate} < todayPkt ${todayPkt}`,
      });
      continue;
    }

    // Quarantine inverted return dates (e.g. UpSky fixid=3797 dep 2027-01-15 / ret 2027-01-04) (`SAER-EC-06`)
    if (rawReturnDate && departureDate && rawReturnDate < departureDate) {
      quarantinedItems.push({
        vendorExternalRef: `saer-tix:${ticketId}`,
        entityType: "ticket",
        reason: "inverted_return_date",
        detail: `returnDate ${rawReturnDate} < departureDate ${departureDate}`,
      });
      continue;
    }

    const returnDate = rawReturnDate || null;

    const flightReturn = isExplicitOneWay
      ? null
      : returnLegs.length > 0 && returnLegs.every((l) => Boolean(l.flightNo))
        ? returnLegs.map((l) => l.flightNo).join(" / ")
        : (() => {
            const rawRetFn =
              r.return_flight_number ??
              retTrip?.flight_number ??
              (returnDate && r.all_flights && r.all_flights.length >= 2
                ? r.all_flights[r.all_flights.length - 1]
                : null) ??
              null;
            return rawRetFn
              ? normalizeFlightNumber(rawRetFn, airlineCode, airline)
              : null;
          })();

    // Compute stops strictly from legs[] (`SAER-EC-08`), falling back to flight_type only when legs[] absent
    let stops = 0;
    let viaAirportCode: string | null = null;
    if (outboundLegs.length > 0) {
      stops = Math.max(0, outboundLegs.length - 1);
      if (outboundLegs.length >= 2) {
        const via = outboundLegs[0]!.destinationCode;
        viaAirportCode = /^[A-Z]{3}$/.test(via) ? via : null;
      }
    } else if (depTrip?.flight_type) {
      if (/2[-\s]?stop/i.test(depTrip.flight_type)) {
        stops = 2;
      } else if (/1[-\s]?stop|via/i.test(depTrip.flight_type) && !returnDate) {
        stops = 1;
      } else {
        stops = 0;
      }
    }
    const isDirect = stops === 0;

    const outboundSegments = toFlightSegments(
      outboundLegs,
      airlineCode,
      departureDate,
    );
    const returnSegments = returnDate
      ? toFlightSegments(returnLegs, airlineCode, returnDate)
      : [];

    const outSlot = parseTimePairFromSlot(r.times?.[0]);
    const retSlot = parseTimePairFromSlot(
      r.times && r.times.length >= 2 ? r.times[r.times.length - 1] : null,
    );

    const outboundTime = extractHhMm(
      r.departure_time ??
        r.outbound_time ??
        r.departure_datetime ??
        depTrip?.departure_datetime ??
        firstOutLeg?.depTime ??
        outSlot.depTime,
    );
    const outboundArrTime = extractHhMm(
      depTrip?.arrival_datetime ??
        lastOutLeg?.arrTime ??
        outSlot.arrTime,
    );
    const returnTime = returnDate
      ? extractHhMm(
          r.return_time ??
            r.inbound_time ??
            r.return_datetime ??
            retTrip?.departure_datetime ??
            firstRetLeg?.depTime ??
            retSlot.depTime,
        )
      : null;
    const returnArrTime = returnDate
      ? extractHhMm(
          retTrip?.arrival_datetime ??
            returnLegs[returnLegs.length - 1]?.arrTime ??
            retSlot.arrTime,
        )
      : null;

    const outboundArrivesNextDay =
      outboundSegments.some((s) => s.arrivesNextDay === true) ||
      computeArrivesNextDay(
        depTrip?.departure_datetime ?? outboundTime,
        depTrip?.arrival_datetime ?? outboundArrTime,
        departureDate,
        lastOutLeg?.arrDate,
      );
    const returnArrivesNextDay = returnDate
      ? returnSegments.some((s) => s.arrivesNextDay === true) ||
        computeArrivesNextDay(
          retTrip?.departure_datetime ?? returnTime,
          retTrip?.arrival_datetime ?? returnArrTime,
          returnDate,
          returnLegs[returnLegs.length - 1]?.arrDate,
        )
      : false;

    const tripDays =
      r.trip_days ??
      (r.days && r.days > 0 ? r.days : null) ??
      computeTripDays(departureDate, returnDate);
    const seatsAvailable = Math.max(
      0,
      Math.round(r.available_seats ?? r.seats ?? 0),
    );
    const seatsPlus = r.seats_plus === true;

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

    // Tri-state mealIncluded: strictly null when absent/unknown (`v2.1`)
    const mealIncluded =
      typeof r.meal === "boolean"
        ? r.meal
        : typeof r.meal === "string"
          ? /\b(?:yes|included|true|meal)\b/i.test(r.meal)
            ? true
            : /\b(?:no|none|false|excluded)\b/i.test(r.meal)
              ? false
              : null
          : null;

    const baggageText = normalizeBaggageString(
      r.baggage,
      r.baggage_split,
      r.baggage_weight ?? combineTripLegBaggage(depTrip) ?? firstOutLeg?.baggage,
      isExplicitOneWay
        ? null
        : (combineTripLegBaggage(retTrip) ?? firstRetLeg?.baggage),
    );
    const parsedOutBag = parseDirectionalBaggage(
      formatBaggageSplitItem(r.baggage_split?.[0]) ??
        firstOutLeg?.baggage ??
        baggageText,
    );
    const splitOutKg = extractBaggageSplitKg(r.baggage_split?.[0]);
    const lastSplitItem =
      r.baggage_split && r.baggage_split.length >= 2
        ? r.baggage_split[r.baggage_split.length - 1]
        : null;
    const splitRetKg = extractBaggageSplitKg(lastSplitItem);
    const parsedRetBag = parseDirectionalBaggage(
      formatBaggageSplitItem(lastSplitItem) ??
        firstRetLeg?.baggage ??
        baggageText,
    );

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
    if (
      criteria.airline &&
      !matchesAirlineQuery(airlineCode, airline, criteria.airline)
    ) {
      continue;
    }
    if (
      criteria.tripType &&
      !(r.trip_type ?? r.category ?? r.group_cat ?? "")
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
      reasons.push(
        `Only ${seatsAvailable} seat(s) left; need ${billableSeats}`,
      );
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
      reasons.push(
        `Margin PKR ${marginAdult} < minMarginPkr ${criteria.minMarginPkr}`,
      );
    }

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
      upstreamSource,
      upstreamRefs,
      airline,
      airlineCode,
      tripType: isExplicitOneWay
        ? "ONE-WAY"
        : (r.trip_type ?? (returnDate ? "ROUND-TRIP" : "ONE-WAY")),
      category: r.umrah_seat
        ? "Umrah Group Ticket"
        : (r.category ?? r.group_cat?.trim() ?? "Group Ticket"),
      originCode,
      destinationCode,
      sector,
      flightNumberOut: flightOut,
      flightNumberReturn: flightReturn,
      departureDate,
      outboundTime,
      returnDate,
      returnTime,
      tripDays,
      isDirect,
      stops,
      viaAirportCode,
      outboundSegments,
      returnSegments,
      outboundArrivesNextDay,
      returnArrivesNextDay,
      baggage: baggageText,
      outboundBaggageKg: splitOutKg ?? parsedOutBag.outboundKg,
      returnBaggageKg: returnDate
        ? (splitRetKg ?? parsedRetBag.returnKg ?? parsedOutBag.returnKg)
        : null,
      mealIncluded,
      seatsAvailable,
      seatsPlus,
      seatsEstimated: false,
      lowSeatWarning: seatsAvailable > 0 && seatsAvailable <= 4,
      adultOnly: false,
      allowsChildren: true,
      allowsInfants: true,
      infantPolicy: infantNetPkr !== null ? "priced" : "on_call",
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
    quarantinedItems,
  };
}

function parseTicketArrayEnvelope(
  raw: unknown,
  apiPath: string,
): RawTicketRecord[] {
  if (!Array.isArray(raw)) {
    throw new Error(
      `SAER.PK ${apiPath} returned unexpected non-array envelope (type=${typeof raw}).`,
    );
  }
  const parsedRows: RawTicketRecord[] = [];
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
 * Fetches SAER.PK agency group tickets in a SINGLE request (`limit=1000&landing=0`).
 * Live audit proved `GET /api/flights/agency` completely ignores `offset=` (`SAER-EC-05` / `SG-04`),
 * so offset pagination loops are strictly forbidden to avoid wasted quota and infinite repeats.
 */
export async function fetchRawAgencyTicketRecords(options?: {
  refresh?: boolean;
  refreshMarkup?: boolean;
  signal?: AbortSignal;
}): Promise<{
  records: RawTicketRecord[];
  ticketsComplete: boolean;
  warnings: string[];
  fetchedAtPkt: string;
  cacheHit: boolean;
  cacheAgeSeconds: number;
  portalMarkupPkr: number;
}> {
  const now = Date.now();
  if (
    !options?.refresh &&
    ticketsCache &&
    now - ticketsCache.fetchedAtMs < TICKETS_CACHE_TTL_MS
  ) {
    return {
      records: ticketsCache.records,
      ticketsComplete: ticketsCache.ticketsComplete,
      warnings: ticketsCache.warnings,
      fetchedAtPkt: ticketsCache.fetchedAtPkt,
      cacheHit: true,
      cacheAgeSeconds: Math.round((now - ticketsCache.fetchedAtMs) / 1000),
      portalMarkupPkr: ticketsCache.portalMarkupPkr,
    };
  }

  const markup = await readPortalMarkupSafely({
    refresh: options?.refreshMarkup ?? options?.refresh,
    signal: options?.signal,
  });

  const apiPath = `/api/flights/agency?limit=${TICKET_SINGLE_FETCH_LIMIT}&landing=0`;
  const raw = await saerApiJson<unknown>(apiPath, { signal: options?.signal });
  const records = parseTicketArrayEnvelope(raw, apiPath);
  const warnings: string[] = [];
  let ticketsComplete = true;

  if (records.length >= TICKET_SINGLE_FETCH_LIMIT) {
    ticketsComplete = false;
    warnings.push(
      `SAER GET ${apiPath} returned ${records.length} rows (>= limit ${TICKET_SINGLE_FETCH_LIMIT}); SAER ignores offset= pagination so catalog may be truncated.`,
    );
    logger.warn("SAER /api/flights/agency hit single-page limit cap", {
      count: records.length,
      limit: TICKET_SINGLE_FETCH_LIMIT,
    });
  }

  const fetchedAtPkt = formatPktTimestamp();
  if (records.length > 0) {
    ticketsCache = {
      fetchedAtMs: now,
      fetchedAtPkt,
      portalMarkupPkr: markup.groupTickets,
      ticketsComplete,
      warnings,
      records,
    };
  }

  return {
    records,
    ticketsComplete,
    warnings,
    fetchedAtPkt,
    cacheHit: false,
    cacheAgeSeconds: 0,
    portalMarkupPkr: markup.groupTickets,
  };
}

export async function searchGroupTickets(
  criteria: TicketFilterCriteria,
  options?: { signal?: AbortSignal },
): Promise<TicketsSearchOutput> {
  const fetched = await fetchRawAgencyTicketRecords({
    refresh: criteria.refresh,
    refreshMarkup: criteria.refreshMarkup,
    signal: options?.signal,
  });

  const ranked = filterAndRankGroupTickets(
    fetched.records,
    criteria,
    fetched.portalMarkupPkr,
  );
  return {
    fetchedAtPkt: fetched.fetchedAtPkt,
    cacheHit: fetched.cacheHit,
    cacheAgeSeconds: fetched.cacheAgeSeconds,
    portalMarkupDetectedPkr: fetched.portalMarkupPkr,
    ticketsComplete: fetched.ticketsComplete,
    warnings: fetched.warnings,
    quarantinedItems: ranked.quarantinedItems,
    sourceUrl: SAER_TICKETS_URL,
    totalEvaluated: ranked.totalEvaluated,
    matchedCount: ranked.matchedCount,
    matches: ranked.matches,
    nearMisses: ranked.nearMisses,
  };
}
