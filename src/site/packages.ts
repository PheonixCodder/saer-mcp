import { createHash } from "node:crypto";
import { z } from "zod";
import { SAER_UMRAH_URL } from "../chrome.js";
import {
  extractAirlineIataFromFlightNumber,
  matchesAirlineQuery,
  matchesCityQuery,
  matchesRoutePattern,
  normalizeAirlineCode,
  normalizeCityCode,
  normalizeDistanceMeters,
  normalizeFlightNumber,
  normalizeIsoDate,
} from "../domain/aliases.js";
import { isSaerRawAlreadyNet, type RoomType } from "../domain/pricing.js";
import {
  matchesDurationRange,
  type EnrichedHotelLeg,
  type PackageFilterCriteria,
  type RawPackageCandidate,
} from "../domain/ranking.js";
import { logger } from "../logger.js";
import { formatPktTimestamp } from "../platform.js";
import { saerApiJson, saerApiJsonBatch } from "./api.js";
import { SaerCooldownError } from "./pacing.js";

export const MAX_FLIGHTS_TO_EXPAND_CAP = 15;
export const DEFAULT_FLIGHTS_TO_EXPAND = 5;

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
  enabled: z.boolean().optional(),
  building: z.boolean().optional(),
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
let markupCache: {
  fetchedAtMs: number;
  value: { umrah: number; groupTickets: number; flights: number };
} | null = null;
const perFlightCache = new Map<
  string,
  { fetchedAtMs: number; candidates: RawPackageCandidate[] }
>();

export function clearPackageCachesForTests(): void {
  boardCache = null;
  markupCache = null;
  perFlightCache.clear();
}

export function isBoardCacheFresh(nowMs: number = Date.now()): boolean {
  return Boolean(
    boardCache &&
      nowMs - boardCache.fetchedAtMs < CACHE_TTL_MS &&
      boardCache.candidates.length > 0,
  );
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
  const hash12 = createHash("sha256").update(normalizedKey).digest("hex").slice(0, 12);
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

  const flights: z.infer<typeof FlightBoardFlightSchema>[] = [];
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

function computeFlightPhysicalKey(
  fl: z.infer<typeof FlightBoardFlightSchema>,
): string {
  const fd = fl.flight_details;
  const inferredOutIata = extractAirlineIataFromFlightNumber(fd.flight_number);
  const airlineCode =
    normalizeAirlineCode(fl.airline_code) ||
    inferredOutIata ||
    normalizeAirlineCode(fl.airline);
  const flightOut = normalizeFlightNumber(fd.flight_number, airlineCode, fl.airline);
  const flightRet = fd.return_trip?.flight_number
    ? normalizeFlightNumber(fd.return_trip.flight_number, airlineCode, fl.airline)
    : "";
  const depDate = normalizeIsoDate(fl.departure_date) || fl.departure_date.slice(0, 10);
  const retDate = normalizeIsoDate(fd.return_trip?.departure_datetime) || "";
  const outOrig = normalizeCityCode(fd.departure_city || fl.departure_city);
  const outDest = normalizeCityCode(fd.arrival_city);
  return [
    airlineCode,
    flightOut.toUpperCase().replace(/\s+/g, ""),
    depDate,
    outOrig,
    outDest,
    retDate,
    flightRet.toUpperCase().replace(/\s+/g, ""),
  ].join("|");
}

export function buildCandidatesFromBoard(
  board: FlightBoardResponse,
): RawPackageCandidate[] {
  const out: RawPackageCandidate[] = [];
  const rawAlreadyNet = isSaerRawAlreadyNet();

  // Map duplicate physical flights sharing identical carrier, flight no, dates & route (E-078)
  const flightIdsByPhysicalKey = new Map<string, string[]>();
  for (const fl of board.flights) {
    const pKey = computeFlightPhysicalKey(fl);
    const list = flightIdsByPhysicalKey.get(pKey) ?? [];
    list.push(fl.flight_id);
    flightIdsByPhysicalKey.set(pKey, list);
  }

  for (const fl of board.flights) {
    const fd = fl.flight_details;
    const departureDate = normalizeIsoDate(fl.departure_date || fd.departure_datetime);
    if (!departureDate) {
      logger.warn("Skipped SAER flight with unparseable departure date", {
        flightId: fl.flight_id,
        rawDate: fl.departure_date,
      });
      continue;
    }

    const returnDt = fd.return_trip?.departure_datetime ?? null;
    const rawReturnDate = returnDt ? normalizeIsoDate(returnDt) : "";
    const returnDate =
      rawReturnDate && rawReturnDate >= departureDate ? rawReturnDate : null;
    const outOrig = normalizeCityCode(fd.departure_city || fl.departure_city);
    const outDest = normalizeCityCode(fd.arrival_city);
    const retOrig = normalizeCityCode(fd.return_trip?.departure_city || fd.arrival_city);
    const retDest = normalizeCityCode(
      fd.return_trip?.arrival_city || fd.departure_city || fl.departure_city,
    );

    const inferredOutIata = extractAirlineIataFromFlightNumber(fd.flight_number);
    const airlineCode =
      normalizeAirlineCode(fl.airline_code) ||
      inferredOutIata ||
      normalizeAirlineCode(fl.airline);
    const flightNumberOut = normalizeFlightNumber(
      fd.flight_number,
      airlineCode,
      fl.airline,
    );
    const flightNumberReturn = fd.return_trip?.flight_number
      ? normalizeFlightNumber(fd.return_trip.flight_number, airlineCode, fl.airline)
      : null;

    const physicalFlightKey = computeFlightPhysicalKey(fl);
    const duplicatePhysicalFlightIds = (
      flightIdsByPhysicalKey.get(physicalFlightKey) ?? []
    ).filter((id) => id !== fl.flight_id);

    const seenPackageIds = new Set<string>();
    for (const row of fl.rows) {
      const enrichedHotels: EnrichedHotelLeg[] = row.hotels.map((h) => {
        const meta = lookupHotelMeta(board.hotels, h.name, h.city);
        return {
          name: h.name,
          city: h.city,
          nights: h.nights,
          distanceMeters: normalizeDistanceMeters(
            h.distance_meters ?? meta?.distance_meters ?? null,
          ),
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
        quint: row.prices.quint ?? null,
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

      const packageId = buildContentHashedPackageId(
        fl.flight_id,
        row,
        seenPackageIds,
      );

      out.push({
        packageId,
        flightId: fl.flight_id,
        packageName: row.package_name,
        mode: "all_flights",
        airline: fl.airline,
        airlineCode,
        flightNumberOut,
        flightNumberReturn,
        flightType: fd.flight_type,
        departureCity: fl.departure_city || fd.departure_city_name || fd.departure_city,
        departureAirportCode: outOrig,
        arrivalCity: fd.arrival_city_name || fd.arrival_city,
        arrivalAirportCode: outDest,
        returnAirportOriginCode: retOrig,
        returnAirportDestCode: retDest,
        departureDate,
        departureDatetime: fd.departure_datetime,
        arrivalDatetime: fd.arrival_datetime || null,
        returnDate,
        returnDatetime: returnDt,
        returnArrivalDatetime: fd.return_trip?.arrival_datetime || null,
        baggageOutbound: fd.baggage_weight ?? null,
        baggageReturn: fd.return_trip?.baggage_weight ?? null,
        mealIncluded,
        includesTransport: true,
        seatsAvailable: Math.max(0, Math.round(fl.seats)),
        packageDays: fl.package_days,
        numNights: row.num_days,
        infantFarePending: fl.infant_fare_pending,
        hotels: enrichedHotels,
        rawPrices,
        quintNetPkr:
          row.prices.quint !== undefined && row.prices.quint !== null && row.prices.quint > 0
            ? Math.round(row.prices.quint)
            : null,
        rawAlreadyNet,
        physicalFlightKey,
        ...(duplicatePhysicalFlightIds.length > 0
          ? { duplicatePhysicalFlightIds }
          : {}),
      });
    }
  }

  return out;
}

export async function getActivePortalMarkup(options?: {
  refresh?: boolean;
}): Promise<{
  umrah: number;
  groupTickets: number;
  flights: number;
}> {
  const now = Date.now();
  if (
    !options?.refresh &&
    markupCache &&
    now - markupCache.fetchedAtMs < CACHE_TTL_MS
  ) {
    return markupCache.value;
  }
  const raw = await saerApiJson<unknown>("/api/agencies/me/markup");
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
}): Promise<{ umrah: number; groupTickets: number; flights: number }> {
  try {
    return await getActivePortalMarkup(options);
  } catch (err: unknown) {
    if (err instanceof SaerCooldownError) throw err;
    return markupCache?.value ?? { umrah: 0, groupTickets: 0, flights: 0 };
  }
}

export async function fetchFlightBoardCandidates(options?: {
  refresh?: boolean;
  refreshMarkup?: boolean;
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

  const markup = await readPortalMarkupSafely({
    refresh: options?.refreshMarkup ?? options?.refresh,
  });
  const rawBoard = options?.refresh
    ? await saerApiJson<unknown>("/api/public-packages/flight-board?refresh=true").catch(
        (err: unknown) => {
          if (err instanceof SaerCooldownError) throw err;
          const isBadRefreshParam =
            err instanceof Error && /\bHTTP (?:400|422)\b/.test(err.message);
          if (!isBadRefreshParam) throw err;
          return saerApiJson<unknown>("/api/public-packages/flight-board");
        },
      )
    : await saerApiJson<unknown>("/api/public-packages/flight-board");

  const board = parseFlightBoardSafely(rawBoard);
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
  refreshMarkup?: boolean;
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
  const summary = await fetchFlightBoardCandidates({
    refresh: options?.refresh,
    refreshMarkup: options?.refreshMarkup,
  });
  return summary.board.hotels;
}

export async function fetchFullRowsForFlight(
  flightId: string,
  options?: { refresh?: boolean; refreshMarkup?: boolean },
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
      portalMarkupUmrahPkr:
        boardCache?.portalMarkupUmrahPkr ?? markupCache?.value.umrah ?? 0,
      fetchedAtPkt: formatPktTimestamp(),
    };
  }

  const markup = await readPortalMarkupSafely({
    refresh: options?.refreshMarkup ?? options?.refresh,
  });
  const raw = await saerApiJson<unknown>(
    `/api/public-packages/flight-board?flight=${encodeURIComponent(flightId)}`,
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
 * Never silently substitutes the 3-row summary board on missing/failed deep rows (`E-067`).
 */
export async function fetchDeepExpandedCandidates(
  criteria: PackageFilterCriteria,
  options?: {
    billableSeats?: number;
    includeZeroSeats?: boolean;
    maxFlightsToExpand?: number;
    flightIds?: string[];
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
  failedFlightIds: string[];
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
        !(options?.flightIds && options.flightIds.length > 0 && isBoardCacheFresh());

  const summary = await fetchFlightBoardCandidates({
    refresh: shouldRefreshBoard,
    refreshMarkup: options?.refreshMarkup ?? shouldRefreshBoard,
  });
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
    const depDateIso = normalizeIsoDate(fl.departure_date || fd.departure_datetime);
    if (!depDateIso) return false;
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
    if (!matchesDurationRange(fl.package_days, numNights, criteria.minDays, criteria.maxDays)) {
      return false;
    }
    if (criteria.directOnly && !/non[-\s]?stop|direct/i.test(fd.flight_type)) {
      return false;
    }
    if (!options?.includeZeroSeats && fl.seats < billableSeats) {
      return false;
    }
    return true;
  });

  const requestedFlightIds = [
    ...new Set(
      (options?.flightIds ?? criteria.flightIds ?? [])
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ].slice(0, MAX_FLIGHTS_TO_EXPAND_CAP);

  let orderedMatchingFlights = matchingFlights;
  if (requestedFlightIds.length > 0) {
    const byFlightId = new Map(matchingFlights.map((fl) => [fl.flight_id, fl]));
    orderedMatchingFlights = requestedFlightIds
      .map((id) => byFlightId.get(id))
      .filter((fl): fl is NonNullable<typeof fl> => Boolean(fl));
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
  const failedFlightIds: string[] = [];
  const now = Date.now();
  const uncachedFlights: typeof toExpand = [];
  const refreshFlights = options?.refreshPerFlight ?? options?.refresh;

  for (const fl of toExpand) {
    const cached = perFlightCache.get(fl.flight_id);
    if (!refreshFlights && cached && now - cached.fetchedAtMs < CACHE_TTL_MS) {
      allExpanded.push(...cached.candidates);
      expandedFlightIds.push(fl.flight_id);
    } else {
      uncachedFlights.push(fl);
    }
  }

  if (uncachedFlights.length > 0) {
    const paths = uncachedFlights.map(
      (fl) => `/api/public-packages/flight-board?flight=${encodeURIComponent(fl.flight_id)}`,
    );
    const batchResults = await saerApiJsonBatch<{
      flight?: unknown;
      hotels?: Record<string, unknown>;
      enabled?: boolean;
      building?: boolean;
    }>(paths, 1, { signal: options?.signal });

    batchResults.forEach((raw, idx) => {
      const fl = uncachedFlights[idx];
      if (!fl) return;
      if (!raw?.flight || raw.building === true || raw.enabled === false) {
        logger.warn("SAER deep flight expansion returned empty or building response", {
          flightId: fl.flight_id,
          building: raw?.building,
          enabled: raw?.enabled,
        });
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
        const rows = buildCandidatesFromBoard(parsed);
        if (rows.length > 0) {
          perFlightCache.set(fl.flight_id, { fetchedAtMs: now, candidates: rows });
          allExpanded.push(...rows);
          expandedFlightIds.push(fl.flight_id);
        } else {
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
    failedFlightIds,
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
  roomTypes?: RoomType[];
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
        z.null(),
        z.object({ adult: z.number().nullable().optional() }).passthrough(),
      ]),
    )
    .optional()
    .default({}),
});

export async function fetchLandPackages(
  input: LandPackageSearchInput,
  options?: { refreshMarkup?: boolean },
): Promise<{
  candidates: RawPackageCandidate[];
  fetchedAtPkt: string;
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
    occupancy_type: occupancyType,
    with_flight: false,
    duration: `${totalNights + 1} Days`,
  };

  const markup = await readPortalMarkupSafely({
    refresh: options?.refreshMarkup ?? false,
  });
  let raw: { results?: unknown[] };
  try {
    raw = await saerApiJson<{ results?: unknown[] }>("/api/public-packages/search", {
      method: "POST",
      body: payload,
    });
  } catch (err: unknown) {
    if (err instanceof SaerCooldownError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (!/\bHTTP\s+(?:400|422)\b/i.test(msg)) {
      throw err;
    }
    raw = await saerApiJson<{ results?: unknown[] }>("/api/public-packages/search", {
      method: "POST",
      body: {
        adults: input.adults,
        children: input.childrenWithBed,
        infants: input.infants,
        departure_date: input.departureDate,
        return_date: input.returnDate,
        landing_city: input.landingCity,
        return_city: input.returnFromCity,
        makkah_nights: input.makkahNights,
        madinah_nights: input.madinahNights,
        rooms: input.isSharing ? 0 : Math.max(1, input.rooms),
        is_sharing: input.isSharing,
        with_flight: false,
      },
    });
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
      if (item.primary_room_type.trim().toLowerCase() === key && item.primary_price > 0) {
        return Math.round(item.primary_price);
      }
      return null;
    };

    const enrichedHotels: EnrichedHotelLeg[] = item.hotels.map((h) => {
      const meta = lookupHotelMeta(hotelsMap, h.name, h.city);
      return {
        name: h.name,
        city: h.city,
        nights: h.nights,
        distanceMeters: normalizeDistanceMeters(
          h.distance_meters ?? meta?.distance_meters ?? null,
        ),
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

    const quintVal = extractTier("quint");
    const fallbackHash = createHash("sha256")
      .update(
        [
          item.package_name.trim(),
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
      departureDate: depIso,
      departureDatetime: `${depIso}T00:00:00`,
      arrivalDatetime: null,
      returnDate: retIso,
      returnDatetime: `${retIso}T00:00:00`,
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
        quint: quintVal,
        quad: extractTier("quad"),
        triple: extractTier("triple"),
        double: extractTier("double"),
      },
      quintNetPkr: quintVal,
      rawAlreadyNet,
    });
  });

  return {
    candidates,
    fetchedAtPkt: formatPktTimestamp(),
    portalMarkupUmrahPkr: markup.umrah,
    sourceUrl: `${SAER_UMRAH_URL}?mode=without`,
  };
}
