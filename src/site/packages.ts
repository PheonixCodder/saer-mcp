import { z } from "zod";
import { SAER_UMRAH_URL } from "../chrome.js";
import {
  matchesAirlineQuery,
  matchesCityQuery,
  matchesRoutePattern,
  normalizeCityCode,
} from "../domain/aliases.js";
import type { RoomType } from "../domain/pricing.js";
import type {
  EnrichedHotelLeg,
  PackageFilterCriteria,
  RawPackageCandidate,
} from "../domain/ranking.js";
import { formatPktTimestamp } from "../platform.js";
import { saerApiJson, saerApiJsonBatch } from "./api.js";

export const FlightBoardHotelMetaSchema = z.object({
  name: z.string(),
  city: z.string(),
  distance_meters: z.number().nullable().optional(),
  walking_time_minutes: z.number().nullable().optional(),
  address: z.string().nullable().optional(),
  google_location_link: z.string().nullable().optional(),
  hotel_type: z.string().nullable().optional(),
  contact_number: z.string().nullable().optional(),
  code: z.string().nullable().optional(),
  road: z.string().nullable().optional(),
  shuttle: z.boolean().nullable().optional(),
});

export type FlightBoardHotelMeta = z.infer<typeof FlightBoardHotelMetaSchema>;

const FlightBoardRowSchema = z.object({
  hotels: z.array(
    z.object({
      name: z.string(),
      city: z.string(),
      nights: z.number(),
      distance_meters: z.number().nullable().optional(),
    }),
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
    })
    .default({}),
  from_price: z.number().nullable().optional(),
});

const FlightBoardFlightSchema = z.object({
  flight_id: z.string(),
  airline: z.string(),
  airline_code: z.string().optional().default(""),
  seats: z.number().default(0),
  flight_details: z.object({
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
    return_trip: z
      .object({
        flight_number: z.string().optional().default(""),
        departure_city: z.string().optional().default(""),
        arrival_city: z.string().optional().default(""),
        departure_datetime: z.string().optional().default(""),
        arrival_datetime: z.string().optional().default(""),
        baggage_weight: z.string().nullable().optional(),
      })
      .nullable()
      .optional(),
  }),
  package_days: z.number().default(14),
  infant_fare_pending: z.boolean().optional().default(true),
  rows: z.array(FlightBoardRowSchema).default([]),
  departure_date: z.string(),
  departure_city: z.string().optional().default(""),
  row_count: z.number().optional().default(0),
});

export const FlightBoardResponseSchema = z.object({
  flights: z.array(FlightBoardFlightSchema).default([]),
  hotels: z.record(z.string(), FlightBoardHotelMetaSchema).default({}),
  generated_at: z.string().optional(),
});

export type FlightBoardResponse = z.infer<typeof FlightBoardResponseSchema>;

export const AgencyMarkupResponseSchema = z.object({
  group_tickets: z.number().optional().default(0),
  umrah: z.number().optional().default(0),
  flights: z.number().optional().default(0),
});

const CACHE_TTL_MS = 180_000;

interface CachedBoard {
  fetchedAtMs: number;
  fetchedAtPkt: string;
  portalMarkupUmrahPkr: number;
  portalMarkupGroupTicketsPkr: number;
  board: FlightBoardResponse;
  candidates: RawPackageCandidate[];
}

let boardCache: CachedBoard | null = null;
const perFlightCache = new Map<
  string,
  { fetchedAtMs: number; candidates: RawPackageCandidate[] }
>();

function lookupHotelMeta(
  hotelsMap: FlightBoardResponse["hotels"],
  name: string,
  city: string,
) {
  const key = `${name.trim().toLowerCase()}|${city.trim().toLowerCase()}`;
  return hotelsMap[key] ?? null;
}

export function buildCandidatesFromBoard(
  board: FlightBoardResponse,
): RawPackageCandidate[] {
  const out: RawPackageCandidate[] = [];

  for (const fl of board.flights) {
    const fd = fl.flight_details;
    const returnDt = fd.return_trip?.departure_datetime ?? null;
    const returnDate = returnDt ? returnDt.slice(0, 10) : null;
    const outOrig = normalizeCityCode(fd.departure_city || fl.departure_city);
    const outDest = normalizeCityCode(fd.arrival_city);
    const retOrig = normalizeCityCode(fd.return_trip?.departure_city || fd.arrival_city);
    const retDest = normalizeCityCode(fd.return_trip?.arrival_city || fd.departure_city || fl.departure_city);

    fl.rows.forEach((row, idx) => {
      const enrichedHotels: EnrichedHotelLeg[] = row.hotels.map((h) => {
        const meta = lookupHotelMeta(board.hotels, h.name, h.city);
        return {
          name: h.name,
          city: h.city,
          nights: h.nights,
          distanceMeters: h.distance_meters ?? meta?.distance_meters ?? null,
          walkingTimeMinutes: meta?.walking_time_minutes ?? null,
          road: meta?.road || null,
          address: meta?.address || null,
          hotelType: meta?.hotel_type || null,
          shuttle: meta?.shuttle ?? null,
          code: meta?.code || null,
          googleMapsUrl: meta?.google_location_link || null,
          contactNumber: meta?.contact_number || null,
        };
      });

      const rawPrices: Partial<Record<RoomType, number | null>> = {
        sharing: row.prices.sharing ?? null,
        quad: row.prices.quad ?? null,
        triple: row.prices.triple ?? null,
        double: row.prices.double ?? null,
      };

      const mealIncluded =
        typeof fd.meal_included === "boolean"
          ? fd.meal_included
          : typeof fd.meal === "boolean"
            ? fd.meal
            : typeof fd.meal === "string"
              ? /yes|included|true/i.test(fd.meal)
              : null;

      out.push({
        packageId: `${fl.flight_id}#${idx}`,
        flightId: fl.flight_id,
        packageName: row.package_name,
        mode: "all_flights",
        airline: fl.airline,
        airlineCode: fl.airline_code,
        flightNumberOut: fd.flight_number,
        flightNumberReturn: fd.return_trip?.flight_number ?? null,
        flightType: fd.flight_type,
        departureCity: fl.departure_city || fd.departure_city_name || fd.departure_city,
        departureAirportCode: outOrig,
        arrivalCity: fd.arrival_city_name || fd.arrival_city,
        arrivalAirportCode: outDest,
        returnAirportOriginCode: retOrig,
        returnAirportDestCode: retDest,
        departureDate: fl.departure_date,
        departureDatetime: fd.departure_datetime,
        arrivalDatetime: fd.arrival_datetime || null,
        returnDate,
        returnDatetime: returnDt,
        returnArrivalDatetime: fd.return_trip?.arrival_datetime || null,
        baggageOutbound: fd.baggage_weight ?? null,
        baggageReturn: fd.return_trip?.baggage_weight ?? null,
        mealIncluded,
        includesTransport: true,
        seatsAvailable: fl.seats,
        packageDays: fl.package_days,
        numNights: row.num_days,
        infantFarePending: fl.infant_fare_pending,
        hotels: enrichedHotels,
        rawPrices,
        quintNetPkr:
          row.prices.quint !== undefined && row.prices.quint !== null && row.prices.quint > 0
            ? Math.round(row.prices.quint)
            : null,
        rawAlreadyNet: true,
      });
    });
  }

  return out;
}

export async function getActivePortalMarkup(): Promise<{
  umrah: number;
  groupTickets: number;
  flights: number;
}> {
  const raw = await saerApiJson<unknown>("/api/agencies/me/markup");
  const parsed = AgencyMarkupResponseSchema.parse(raw);
  return {
    umrah: parsed.umrah,
    groupTickets: parsed.group_tickets,
    flights: parsed.flights,
  };
}

export async function fetchFlightBoardCandidates(options?: {
  refresh?: boolean;
}): Promise<{
  candidates: RawPackageCandidate[];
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
    now - boardCache.fetchedAtMs < CACHE_TTL_MS &&
    boardCache.candidates.length > 0
  ) {
    return {
      candidates: boardCache.candidates,
      board: boardCache.board,
      fetchedAtPkt: boardCache.fetchedAtPkt,
      cacheHit: true,
      cacheAgeSeconds: Math.round((now - boardCache.fetchedAtMs) / 1000),
      portalMarkupUmrahPkr: boardCache.portalMarkupUmrahPkr,
      sourceUrl: SAER_UMRAH_URL,
    };
  }

  const [rawBoard, markup] = await Promise.all([
    options?.refresh
      ? saerApiJson<unknown>("/api/public-packages/flight-board?refresh=true").catch(
          () => saerApiJson<unknown>("/api/public-packages/flight-board"),
        )
      : saerApiJson<unknown>("/api/public-packages/flight-board"),
    getActivePortalMarkup().catch(() => ({ umrah: 0, groupTickets: 0, flights: 0 })),
  ]);

  const board = FlightBoardResponseSchema.parse(rawBoard);
  const candidates = buildCandidatesFromBoard(board);
  const fetchedAtPkt = formatPktTimestamp();

  if (candidates.length > 0) {
    boardCache = {
      fetchedAtMs: now,
      fetchedAtPkt,
      portalMarkupUmrahPkr: markup.umrah,
      portalMarkupGroupTicketsPkr: markup.groupTickets,
      board,
      candidates,
    };
  }

  return {
    candidates,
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
}): Promise<Record<string, FlightBoardHotelMeta>> {
  const now = Date.now();
  if (
    !options?.refresh &&
    boardCache &&
    now - boardCache.fetchedAtMs < CACHE_TTL_MS &&
    Object.keys(boardCache.board.hotels).length > 0
  ) {
    return boardCache.board.hotels;
  }
  const summary = await fetchFlightBoardCandidates({ refresh: options?.refresh });
  return summary.board.hotels;
}

export async function fetchFullRowsForFlight(
  flightId: string,
  options?: { refresh?: boolean },
): Promise<{
  candidates: RawPackageCandidate[];
  portalMarkupUmrahPkr: number;
  fetchedAtPkt: string;
}> {
  const now = Date.now();
  const cached = perFlightCache.get(flightId);
  if (!options?.refresh && cached && now - cached.fetchedAtMs < CACHE_TTL_MS) {
    return {
      candidates: cached.candidates,
      portalMarkupUmrahPkr: boardCache?.portalMarkupUmrahPkr ?? 0,
      fetchedAtPkt: formatPktTimestamp(),
    };
  }

  const [raw, markup] = await Promise.all([
    saerApiJson<unknown>(
      `/api/public-packages/flight-board?flight=${encodeURIComponent(flightId)}`,
    ),
    getActivePortalMarkup().catch(() => ({ umrah: 0, groupTickets: 0, flights: 0 })),
  ]);

  const obj = raw as { flight?: unknown; hotels?: Record<string, unknown> };
  const board = FlightBoardResponseSchema.parse({
    flights: obj.flight ? [obj.flight] : [],
    hotels: obj.hotels ?? boardCache?.board.hotels ?? {},
  });

  const candidates = buildCandidatesFromBoard(board);
  if (candidates.length > 0) {
    perFlightCache.set(flightId, { fetchedAtMs: now, candidates });
  }

  return {
    candidates,
    portalMarkupUmrahPkr: markup.umrah,
    fetchedAtPkt: formatPktTimestamp(),
  };
}

/**
 * Automatically expands all ~512 hotel rows for every flight matching flight-level filters (Spec 0007 AC-1).
 * Solves the 3-row summary truncation trap in `/api/public-packages/flight-board`.
 */
export async function fetchDeepExpandedCandidates(
  criteria: PackageFilterCriteria,
  options?: {
    billableSeats?: number;
    maxFlightsToExpand?: number;
    refresh?: boolean;
  },
): Promise<{
  candidates: RawPackageCandidate[];
  flightsExpanded: number;
  flightsEligible: number;
  fetchedAtPkt: string;
  cacheHit: boolean;
  cacheAgeSeconds: number;
  portalMarkupUmrahPkr: number;
  sourceUrl: string;
}> {
  const summary = await fetchFlightBoardCandidates({ refresh: options?.refresh });
  const billableSeats = options?.billableSeats ?? 1;
  const requestedMaxFlights = options?.maxFlightsToExpand;

  const originList = [
    ...(criteria.origin ? [criteria.origin] : []),
    ...(criteria.origins ?? []),
  ];
  const airlineList = [
    ...(criteria.airline ? [criteria.airline] : []),
    ...(criteria.airlines ?? []),
  ];

  const matchingFlights = summary.board.flights.filter((fl) => {
    const fd = fl.flight_details;
    const outOrig = normalizeCityCode(fd.departure_city || fl.departure_city);
    const outDest = normalizeCityCode(fd.arrival_city);
    const retOrig = normalizeCityCode(fd.return_trip?.departure_city || fd.arrival_city);
    const retDest = normalizeCityCode(
      fd.return_trip?.arrival_city || fd.departure_city || fl.departure_city,
    );

    if (
      criteria.routePattern &&
      !matchesRoutePattern(outOrig, outDest, retOrig, retDest, criteria.routePattern)
    ) {
      return false;
    }
    if (
      originList.length > 0 &&
      !originList.some((o) => matchesCityQuery(outOrig, o) || matchesCityQuery(fl.departure_city, o))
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
      !airlineList.some((a) => matchesAirlineQuery(fl.airline_code, fl.airline, a))
    ) {
      return false;
    }
    if (criteria.departureDateFrom && fl.departure_date < criteria.departureDateFrom) {
      return false;
    }
    if (criteria.departureDateTo && fl.departure_date > criteria.departureDateTo) {
      return false;
    }
    const retDate = fd.return_trip?.departure_datetime?.slice(0, 10) ?? null;
    if (criteria.returnDateTo && retDate && retDate > criteria.returnDateTo) {
      return false;
    }
    const numNights = fl.rows[0]?.num_days ?? fl.package_days - 1;
    const dayMeasures = [fl.package_days, numNights, numNights + 1];
    if (criteria.minDays !== undefined && !dayMeasures.some((d) => d >= criteria.minDays!)) {
      return false;
    }
    if (criteria.maxDays !== undefined && !dayMeasures.some((d) => d <= criteria.maxDays!)) {
      return false;
    }
    if (criteria.directOnly && !/non[-\s]?stop|direct/i.test(fd.flight_type)) {
      return false;
    }
    if (fl.seats < billableSeats) {
      return false;
    }
    return true;
  });

  const maxFlights =
    requestedMaxFlights === 0
      ? matchingFlights.length
      : (requestedMaxFlights ?? 25);
  const toExpand = matchingFlights.slice(0, maxFlights);
  const allExpanded: RawPackageCandidate[] = [];
  const now = Date.now();
  const uncachedFlights: typeof toExpand = [];

  for (const fl of toExpand) {
    const cached = perFlightCache.get(fl.flight_id);
    if (!options?.refresh && cached && now - cached.fetchedAtMs < CACHE_TTL_MS) {
      allExpanded.push(...cached.candidates);
    } else {
      uncachedFlights.push(fl);
    }
  }

  if (uncachedFlights.length > 0) {
    const paths = uncachedFlights.map(
      (fl) => `/api/public-packages/flight-board?flight=${encodeURIComponent(fl.flight_id)}`,
    );
    const concurrency = uncachedFlights.length > 50 ? 4 : 6;
    const batchResults = await saerApiJsonBatch<{
      flight?: unknown;
      hotels?: Record<string, unknown>;
    }>(paths, concurrency);

    batchResults.forEach((raw, idx) => {
      const fl = uncachedFlights[idx];
      if (!fl) return;
      if (!raw?.flight) {
        const fallbackRows = buildCandidatesFromBoard({
          flights: [fl],
          hotels: summary.board.hotels,
        });
        if (fallbackRows.length > 0) {
          allExpanded.push(...fallbackRows);
        }
        return;
      }
      const parsed = FlightBoardResponseSchema.parse({
        flights: [raw.flight],
        hotels: raw.hotels ?? summary.board.hotels,
      });
      const rows = buildCandidatesFromBoard(parsed);
      if (rows.length > 0) {
        perFlightCache.set(fl.flight_id, { fetchedAtMs: now, candidates: rows });
        allExpanded.push(...rows);
      }
    });
  }

  return {
    candidates: allExpanded,
    flightsExpanded: toExpand.length,
    flightsEligible: matchingFlights.length,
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

/**
 * Runs SAER.PK's read-only live price check (`POST /api/public-packages/search` with `with_flight: true`)
 * to confirm exact live checkout pricing & mixed-room totals (Spec 0007 AC-6).
 */
export async function verifyLivePackagePrice(input: LivePriceVerifyInput): Promise<{
  verifiedAtPkt: string;
  flightId: string;
  resultCount: number;
  results: unknown[];
}> {
  const payload = {
    adults: input.adults,
    children: input.childrenWithBed,
    children_without_bed: input.childrenWithoutBed,
    infants: input.infants,
    departure_date: input.departureDate,
    departure_location: input.departureLocation,
    rooms: input.isSharing ? 0 : Math.max(1, input.rooms),
    is_sharing: input.isSharing,
    occupancy_type: input.isSharing ? "Sharing" : "Double",
    room_distribution: input.isSharing ? {} : (input.roomDistribution ?? {}),
    with_flight: true,
    flight_id: input.flightId,
    duration: `${input.durationDays} Days`,
  };

  const raw = await saerApiJson<{ results?: unknown[] }>("/api/public-packages/search", {
    method: "POST",
    body: payload,
  });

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
}

const LandSearchResultItemSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  package_name: z.string().optional().default("Land Umrah Package"),
  num_days: z.number().optional(),
  makkahDistance: z.number().nullable().optional(),
  madinahDistance: z.number().nullable().optional(),
  transport: z.string().optional().default(""),
  primary_room_type: z.string().optional().default("quad"),
  primary_price: z.number().optional().default(0),
  group_total: z.number().optional().default(0),
  hotels: z
    .array(
      z.object({
        name: z.string(),
        city: z.string(),
        nights: z.number().optional().default(0),
        distance_meters: z.number().nullable().optional(),
      }),
    )
    .optional()
    .default([]),
  prices: z
    .record(
      z.string(),
      z.union([
        z.number(),
        z.object({ adult: z.number().nullable().optional() }).passthrough(),
      ]),
    )
    .optional()
    .default({}),
});

export async function fetchLandPackages(input: LandPackageSearchInput): Promise<{
  candidates: RawPackageCandidate[];
  fetchedAtPkt: string;
  portalMarkupUmrahPkr: number;
  sourceUrl: string;
}> {
  const totalNights = input.makkahNights + input.madinahNights;
  const payload = {
    adults: input.adults,
    children: input.childrenWithBed,
    children_without_bed: input.childrenWithoutBed,
    infants: input.infants,
    departure_date: input.departureDate,
    return_date: input.returnDate,
    landing_city: input.landingCity,
    return_city: input.returnFromCity,
    makkah_nights: input.makkahNights,
    madinah_nights: input.madinahNights,
    rooms: input.isSharing ? 0 : Math.max(1, input.rooms),
    is_sharing: input.isSharing,
    occupancy_type: input.isSharing ? "Sharing" : "Double",
    with_flight: false,
    duration: `${totalNights + 1} Days`,
  };

  const [raw, markup] = await Promise.all([
    saerApiJson<{ results?: unknown[] }>("/api/public-packages/search", {
      method: "POST",
      body: payload,
    }),
    getActivePortalMarkup().catch(() => ({ umrah: 0, groupTickets: 0, flights: 0 })),
  ]);

  const items = z.array(LandSearchResultItemSchema).parse(raw.results ?? []);
  const hotelsMap = boardCache?.board.hotels ?? {};

  const candidates: RawPackageCandidate[] = items.map((item, idx) => {
    const extractTier = (key: RoomType): number | null => {
      const val = item.prices[key];
      if (typeof val === "number") return val > 0 ? val : null;
      if (val && typeof val === "object" && typeof val.adult === "number") {
        return val.adult > 0 ? val.adult : null;
      }
      if (item.primary_room_type.toLowerCase() === key && item.primary_price > 0) {
        return item.primary_price;
      }
      return null;
    };

    const enrichedHotels: EnrichedHotelLeg[] = item.hotels.map((h) => {
      const meta = lookupHotelMeta(hotelsMap, h.name, h.city);
      return {
        name: h.name,
        city: h.city,
        nights: h.nights,
        distanceMeters: h.distance_meters ?? meta?.distance_meters ?? null,
        walkingTimeMinutes: meta?.walking_time_minutes ?? null,
        road: meta?.road || null,
        address: meta?.address || null,
        hotelType: meta?.hotel_type || null,
        shuttle: meta?.shuttle ?? null,
        code: meta?.code || null,
        googleMapsUrl: meta?.google_location_link || null,
        contactNumber: meta?.contact_number || null,
      };
    });

    return {
      packageId: `land-${item.id ?? idx}`,
      flightId: "without_flight",
      packageName: item.package_name,
      mode: "without_flight",
      airline: "Own Flight (Land Only)",
      airlineCode: "LAND",
      flightNumberOut: "OWN",
      flightNumberReturn: null,
      flightType: "Land Only",
      departureCity: "Own Flight",
      departureAirportCode: "OWN",
      arrivalCity: input.landingCity,
      arrivalAirportCode: normalizeCityCode(input.landingCity),
      returnAirportOriginCode: normalizeCityCode(input.returnFromCity),
      returnAirportDestCode: "OWN",
      departureDate: input.departureDate,
      departureDatetime: `${input.departureDate}T00:00:00`,
      arrivalDatetime: null,
      returnDate: input.returnDate,
      returnDatetime: `${input.returnDate}T00:00:00`,
      returnArrivalDatetime: null,
      baggageOutbound: null,
      baggageReturn: null,
      mealIncluded: null,
      includesTransport: !/\b(?:no\s*transport|none|without\s*transport)\b/i.test(
        item.transport,
      ),
      seatsAvailable: 99,
      packageDays: item.num_days ? item.num_days + 1 : totalNights + 1,
      numNights: item.num_days ?? totalNights,
      infantFarePending: true,
      hotels: enrichedHotels,
      rawPrices: {
        sharing: extractTier("sharing"),
        quad: extractTier("quad"),
        triple: extractTier("triple"),
        double: extractTier("double"),
      },
      quintNetPkr:
        typeof item.prices["quint"] === "number" && item.prices["quint"] > 0
          ? item.prices["quint"]
          : null,
      rawAlreadyNet: true,
    };
  });

  return {
    candidates,
    fetchedAtPkt: formatPktTimestamp(),
    portalMarkupUmrahPkr: markup.umrah,
    sourceUrl: `${SAER_UMRAH_URL}?mode=without`,
  };
}
