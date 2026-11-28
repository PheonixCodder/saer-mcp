import { z } from "zod";
import { hasAutoLoginCredentials } from "./auth-vault.js";
import { CDP_PORT, isCdpUp } from "./chrome.js";
import { evaluatePackageVsTicket, type PackageVsTicketAnalysis } from "./domain/land-cost.js";
import {
  MarkupOptionsSchema,
  MixedRoomAllocationSchema,
  PartyCompositionSchema,
  RoomTypeSchema,
  type RoomType,
} from "./domain/pricing.js";
import {
  rankUmrahPackages,
  type NormalizedUmrahOption,
  type RankedPackagesOutput,
} from "./domain/ranking.js";
import {
  buildAlRamlahVendorSyncV2,
  mapBoardHotelsToCalculatorCatalog,
  pushAlRamlahVendorSync,
  type AlRamlahVendorSyncCalculatorCatalogV2,
  type AlRamlahVendorSyncPayloadV2,
  type PushAlRamlahVendorSyncResult,
} from "./formatters/alramlah-studio.js";
import {
  formatMultiUmrahWhatsAppQuote,
  formatTicketWhatsAppQuote,
  formatUmrahWhatsAppQuote,
} from "./formatters/whatsapp-quote.js";
import {
  matchesRoadQuery,
  normalizeAirlineCode,
  normalizeCityCode,
  parseHotelStars,
} from "./domain/aliases.js";
import { formatPktTimestamp } from "./platform.js";
import { SAER_PLAYBOOK } from "./playbook.js";
import {
  exportSaerCustomerSheet,
  type PackageExportResult,
} from "./site/export.js";
import {
  fetchDeepExpandedCandidates,
  fetchFlightBoardCandidates,
  fetchFullRowsForFlight,
  fetchLandPackages,
  getCachedOrLiveBoardHotels,
  verifyLivePackagePrice,
} from "./site/packages.js";
import { checkSaerSession, type SessionStatus } from "./site/session.js";
import {
  searchGroupTickets,
  type NormalizedGroupTicket,
  type TicketsSearchOutput,
} from "./site/tickets.js";

const packagesSearchShape = {
  origin: z.string().optional(),
  origins: z.array(z.string()).optional(),
  landingCity: z.string().optional(),
  routePattern: z.string().optional(),
  airline: z.string().optional(),
  airlines: z.array(z.string()).optional(),
  departureDateFrom: z.string().optional(),
  departureDateTo: z.string().optional(),
  returnDateTo: z.string().optional(),
  minDays: z.number().int().optional(),
  maxDays: z.number().int().optional(),
  minNights: z.number().int().optional(),
  maxNights: z.number().int().optional(),
  minMakkahNights: z.number().int().optional(),
  minMadinahNights: z.number().int().optional(),
  firstCity: z.enum(["Makkah", "Madinah"]).optional(),
  roomTypes: z.array(RoomTypeSchema).optional(),
  mixedRoomAllocation: MixedRoomAllocationSchema.optional(),
  maxMakkahDistanceMeters: z.number().optional(),
  maxMadinahDistanceMeters: z.number().optional(),
  distanceBandsMeters: z.array(z.number().positive()).optional(),
  walkingOnly: z.boolean().optional(),
  madinahWalkingOnly: z.boolean().optional(),
  minMakkahStars: z.number().min(0).max(5).optional(),
  makkahHotelTypes: z.array(z.string()).optional(),
  makkahRoadQuery: z.string().optional(),
  madinahRoadQuery: z.string().optional(),
  makkahHotelQuery: z.string().optional(),
  madinahHotelQuery: z.string().optional(),
  excludeHotelQuery: z.string().optional(),
  maxRetailPerAdultPkr: z.number().optional(),
  minRetailPerAdultPkr: z.number().optional(),
  maxSaerNetPerAdultPkr: z.number().optional(),
  directOnly: z.boolean().optional(),
  minBaggageKg: z.number().optional(),
  minOutboundBaggageKg: z.number().optional(),
  minReturnBaggageKg: z.number().optional(),
  twoPieceBaggageOnly: z.boolean().optional(),
  departureTimeWindow: z.enum(["morning", "afternoon", "evening", "night"]).optional(),
  departureWeekdays: z
    .array(z.enum(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]))
    .optional(),
  excludeLateNightReturn: z.boolean().optional(),
  infantPricedOnly: z.boolean().optional(),
  adults: z.number().int().min(1).optional(),
  childrenWithBed: z.number().int().min(0).optional(),
  childrenWithoutBed: z.number().int().min(0).optional(),
  infants: z.number().int().min(0).optional(),
  markupPkr: z.number().min(0).optional(),
  markupPercent: z.number().min(0).max(100).optional(),
  minMarginPkr: z.number().min(0).optional(),
  makkahZiyaratPkr: z.number().min(0).optional(),
  madinahZiyaratPkr: z.number().min(0).optional(),
  expandAllRows: z.boolean().optional(),
  maxFlightsToExpand: z.number().int().min(0).max(2000).optional(),
  groupByFlight: z.boolean().optional(),
  sortBy: z
    .enum(["cheapest", "closest_makkah", "earliest_departure", "most_seats"])
    .optional(),
  limit: z.number().int().min(0).max(200000).optional(),
  refresh: z.boolean().optional(),
} as const;

const landPackagesSearchShape = {
  landingCity: z.enum(["Jeddah", "Madinah"]),
  returnFromCity: z.enum(["Jeddah", "Madinah"]),
  departureDate: z.string(),
  returnDate: z.string(),
  makkahNights: z.number().int().min(1),
  madinahNights: z.number().int().min(1),
  adults: z.number().int().min(1).default(2),
  childrenWithBed: z.number().int().min(0).default(0),
  childrenWithoutBed: z.number().int().min(0).default(0),
  infants: z.number().int().min(0).default(0),
  isSharing: z.boolean().default(false),
  rooms: z.number().int().min(1).default(1),
  roomTypes: z.array(RoomTypeSchema).optional(),
  maxMakkahDistanceMeters: z.number().optional(),
  distanceBandsMeters: z.array(z.number().positive()).optional(),
  walkingOnly: z.boolean().optional(),
  makkahRoadQuery: z.string().optional(),
  makkahHotelQuery: z.string().optional(),
  excludeHotelQuery: z.string().optional(),
  maxRetailPerAdultPkr: z.number().optional(),
  markupPkr: z.number().min(0).optional(),
  markupPercent: z.number().min(0).max(100).optional(),
  limit: z.number().int().min(0).max(200).optional(),
} as const;

const ticketsSearchShape = {
  sector: z.string().optional(),
  origin: z.string().optional(),
  destination: z.string().optional(),
  airline: z.string().optional(),
  tripType: z.string().optional(),
  departureDateFrom: z.string().optional(),
  departureDateTo: z.string().optional(),
  minTripDays: z.number().int().optional(),
  maxTripDays: z.number().int().optional(),
  maxRetailAdultPkr: z.number().optional(),
  minRetailAdultPkr: z.number().optional(),
  mealOnly: z.boolean().optional(),
  adults: z.number().int().min(1).optional(),
  children: z.number().int().min(0).optional(),
  infants: z.number().int().min(0).optional(),
  markupPkr: z.number().min(0).optional(),
  markupPercent: z.number().min(0).max(100).optional(),
  minMarginPkr: z.number().min(0).optional(),
  limit: z.number().int().min(0).max(10000).optional(),
  refresh: z.boolean().optional(),
} as const;

const vendorSyncShape = {
  optionId: z.string().optional(),
  packageId: z.string().optional(),
  optionIds: z.array(z.string()).max(2000).optional(),
  packageIds: z.array(z.string()).max(2000).optional(),
  mode: z.enum(["all_flights", "without_flight", "both"]).optional(),
  includePackages: z.boolean().optional(),
  includeTickets: z.boolean().optional(),
  groupByFlightMatrix: z.boolean().optional(),
  includeCalculatorCatalog: z.boolean().optional(),
  ...packagesSearchShape,
  limit: z.number().int().min(0).max(200000).optional(),
  packageFilters: z
    .object({
      ...packagesSearchShape,
      limit: z.number().int().min(0).max(200000).optional(),
    })
    .optional(),
  landSearch: z.object(landPackagesSearchShape).optional(),
  returnFromCity: z.enum(["Jeddah", "Madinah"]).optional(),
  departureDate: z.string().optional(),
  returnDate: z.string().optional(),
  makkahNights: z.number().int().min(1).optional(),
  madinahNights: z.number().int().min(1).optional(),
  isSharing: z.boolean().optional(),
  rooms: z.number().int().min(1).optional(),
  ticketFilters: z.object(ticketsSearchShape).optional(),
} as const;

export const shapes = {
  status: {
    includePlaybook: z.boolean().optional(),
    checkLiveSession: z.boolean().optional(),
  },
  inventorySummary: {
    city: z.enum(["Makkah", "Madinah"]).optional(),
    roadQuery: z.string().optional(),
    maxDistanceMeters: z.number().positive().optional(),
    walkingOnly: z.boolean().optional(),
    origin: z.string().optional(),
    refresh: z.boolean().optional(),
  },
  packagesSearch: packagesSearchShape,
  landPackagesSearch: landPackagesSearchShape,
  packagesCompare: {
    packageIds: z.array(z.string()).min(1).max(10),
    roomType: RoomTypeSchema.optional(),
    adults: z.number().int().min(1).optional(),
    childrenWithBed: z.number().int().min(0).optional(),
    childrenWithoutBed: z.number().int().min(0).optional(),
    infants: z.number().int().min(0).optional(),
    markupPkr: z.number().min(0).optional(),
    markupPercent: z.number().min(0).max(100).optional(),
  },
  packageDetails: {
    flightId: z.string(),
    expandAllRows: z.boolean().optional(),
    makkahHotelQuery: z.string().optional(),
    maxMakkahDistanceMeters: z.number().optional(),
    distanceBandsMeters: z.array(z.number().positive()).optional(),
    walkingOnly: z.boolean().optional(),
    roomTypes: z.array(RoomTypeSchema).optional(),
    markupPkr: z.number().min(0).optional(),
    limit: z.number().int().min(0).max(600).optional(),
  },
  packageVerifyPrice: {
    flightId: z.string(),
    departureDate: z.string(),
    departureLocation: z.string(),
    durationDays: z.number().int().min(1),
    adults: z.number().int().min(1).default(2),
    childrenWithBed: z.number().int().min(0).default(0),
    childrenWithoutBed: z.number().int().min(0).default(0),
    infants: z.number().int().min(0).default(0),
    isSharing: z.boolean().default(false),
    rooms: z.number().int().min(1).default(1),
    roomDistribution: z.record(z.string(), z.number().int().min(0)).optional(),
  },
  ticketsSearch: ticketsSearchShape,
  packageVsTicket: {
    fullPackageName: z.string(),
    fullPackageNetPerAdultPkr: z.number().positive(),
    groupTicketNetPerAdultPkr: z.number().positive(),
    landPackageNetPerAdultPkr: z.number().positive().optional(),
    adults: z.number().int().min(1).default(1),
    children: z.number().int().min(0).default(0),
  },
  packageExport: {
    marginValue: z.number().min(0).default(0),
    marginType: z.enum(["pkr", "percent"]).default("pkr"),
    format: z.enum(["pdf", "image"]).default("pdf"),
    hotelNames: z.array(z.string()).optional(),
  },
  formatQuote: {
    kind: z.enum(["umrah", "ticket"]),
    itemId: z.string().optional(),
    itemIds: z.array(z.string()).min(1).max(5).optional(),
    roomType: RoomTypeSchema.optional(),
    adults: z.number().int().min(1).optional(),
    childrenWithBed: z.number().int().min(0).optional(),
    childrenWithoutBed: z.number().int().min(0).optional(),
    infants: z.number().int().min(0).optional(),
    markupPkr: z.number().min(0).optional(),
    markupPercent: z.number().min(0).max(100).optional(),
    customNote: z.string().optional(),
  },
  exportAlramlah: vendorSyncShape,
  pushAlramlah: vendorSyncShape,
} as const;

export type StatusArgs = z.infer<z.ZodObject<typeof shapes.status>>;
export type InventorySummaryArgs = z.infer<z.ZodObject<typeof shapes.inventorySummary>>;
export type PackagesSearchArgs = z.infer<z.ZodObject<typeof shapes.packagesSearch>>;
export type LandPackagesSearchArgs = z.infer<z.ZodObject<typeof shapes.landPackagesSearch>>;
export type PackagesCompareArgs = z.infer<z.ZodObject<typeof shapes.packagesCompare>>;
export type PackageDetailsArgs = z.infer<z.ZodObject<typeof shapes.packageDetails>>;
export type PackageVerifyPriceArgs = z.infer<z.ZodObject<typeof shapes.packageVerifyPrice>>;
export type TicketsSearchArgs = z.infer<z.ZodObject<typeof shapes.ticketsSearch>>;
export type PackageVsTicketArgs = z.infer<z.ZodObject<typeof shapes.packageVsTicket>>;
export type PackageExportArgs = z.infer<z.ZodObject<typeof shapes.packageExport>>;
export type FormatQuoteArgs = z.infer<z.ZodObject<typeof shapes.formatQuote>>;
export type ExportAlramlahArgs = z.infer<z.ZodObject<typeof shapes.exportAlramlah>>;
export type PushAlramlahArgs = z.infer<z.ZodObject<typeof shapes.pushAlramlah>>;

export interface StatusResult {
  name: "saer-mcp";
  version: "0.1.0";
  role: "owner" | "client";
  coordinatorPort: number;
  cdpPort: number;
  cdpReachable: boolean;
  autoLoginConfigured: boolean;
  checkedAtPkt: string;
  session: SessionStatus | null;
  hint: string;
  playbook?: string;
}

export interface PackagesSearchResult extends RankedPackagesOutput {
  fetchedAtPkt: string;
  cacheHit: boolean;
  cacheAgeSeconds: number;
  commissionModel: "net_only";
  portalMarkupDetectedPkr: number;
  deepExpanded: boolean;
  flightsExpanded?: number;
  flightsEligible?: number;
  truncationWarning?: string;
  sourceUrl: string;
}

export interface PackagesCompareResult {
  fetchedAtPkt: string;
  roomType: RoomType;
  comparedCount: number;
  options: NormalizedUmrahOption[];
  missingIds: string[];
}

export interface PackageDetailsResult {
  fetchedAtPkt: string;
  flightId: string;
  expandedAllRows: boolean;
  totalRows: number;
  portalMarkupDetectedPkr: number;
  options: NormalizedUmrahOption[];
}

export interface PackageVerifyPriceResult {
  verifiedAtPkt: string;
  flightId: string;
  resultCount: number;
  results: unknown[];
}

export interface InventoryHotelItem {
  name: string;
  city: string;
  code: string | null;
  distanceMeters: number | null;
  walkingTimeMinutes: number | null;
  road: string | null;
  address: string | null;
  hotelType: string | null;
  stars: number | null;
  shuttle: boolean | null;
}

export interface InventorySummaryResult {
  fetchedAtPkt: string;
  cacheHit: boolean;
  totalFlights: number;
  gateways: string[];
  airlines: string[];
  departureDates: string[];
  makkahRoads: string[];
  madinahRoads: string[];
  hotelCount: number;
  hotels: InventoryHotelItem[];
}

export interface FormatQuoteResult {
  kind: "umrah" | "ticket";
  itemId: string;
  itemIds?: string[];
  message: string;
}

export interface ExportAlramlahResult {
  exportedAtPkt: string;
  packageCount: number;
  totalHotelOptionsCount: number;
  ticketCount: number;
  payload: AlRamlahVendorSyncPayloadV2;
}

export interface PushAlramlahResult extends PushAlRamlahVendorSyncResult {
  exportedAtPkt: string;
}

export interface Core {
  status(args?: StatusArgs): Promise<StatusResult>;
  inventorySummary(args?: InventorySummaryArgs): Promise<InventorySummaryResult>;
  packagesSearch(args?: PackagesSearchArgs): Promise<PackagesSearchResult>;
  landPackagesSearch(args: LandPackagesSearchArgs): Promise<PackagesSearchResult>;
  packagesCompare(args: PackagesCompareArgs): Promise<PackagesCompareResult>;
  packageDetails(args: PackageDetailsArgs): Promise<PackageDetailsResult>;
  packageVerifyPrice(args: PackageVerifyPriceArgs): Promise<PackageVerifyPriceResult>;
  ticketsSearch(args?: TicketsSearchArgs): Promise<TicketsSearchOutput>;
  packageVsTicket(args: PackageVsTicketArgs): Promise<PackageVsTicketAnalysis>;
  packageExport(args: PackageExportArgs): Promise<PackageExportResult>;
  formatQuote(args: FormatQuoteArgs): Promise<FormatQuoteResult>;
  exportAlramlah(args?: ExportAlramlahArgs): Promise<ExportAlramlahResult>;
  pushAlramlah(args?: PushAlramlahArgs): Promise<PushAlramlahResult>;
}

function shouldDeepExpand(args?: PackagesSearchArgs): boolean {
  if (args?.expandAllRows === false) return false;
  if (args?.expandAllRows === true) return true;
  // Auto-expand all 512 rows per matching flight whenever hotel/distance/road/walking filters are active
  return Boolean(
    args?.maxMakkahDistanceMeters !== undefined ||
      args?.maxMadinahDistanceMeters !== undefined ||
      (args?.distanceBandsMeters && args.distanceBandsMeters.length > 0) ||
      args?.walkingOnly ||
      args?.madinahWalkingOnly ||
      args?.minMakkahStars !== undefined ||
      (args?.makkahHotelTypes && args.makkahHotelTypes.length > 0) ||
      args?.makkahRoadQuery ||
      args?.madinahRoadQuery ||
      args?.makkahHotelQuery ||
      args?.madinahHotelQuery ||
      args?.excludeHotelQuery,
  );
}

export class LocalCore implements Core {
  constructor(private readonly coordinatorPort: number) {}

  async status(args?: StatusArgs): Promise<StatusResult> {
    let cdpReachable = await isCdpUp();
    const autoLoginConfigured = hasAutoLoginCredentials();
    let session: SessionStatus | null = null;

    if ((cdpReachable || autoLoginConfigured) && args?.checkLiveSession !== false) {
      session = await checkSaerSession();
      cdpReachable = await isCdpUp();
    }
    let hint = autoLoginConfigured
      ? "Dedicated Chrome (:9335) is not running yet. Calling any search tool will launch Chrome and auto-login via ~/.saer-mcp/.env."
      : "Dedicated Chrome (:9335) is not running. Run `npm run login` (or configure ~/.saer-mcp/.env) to sign into https://agent.saer.pk/.";
    if (cdpReachable && session?.signedIn) {
      hint = `Connected to agent.saer.pk as ${session.agencyName ?? "authenticated agency"}. Ready for read-only search.`;
    } else if (cdpReachable && session?.requires2fa) {
      hint =
        "Chrome reached SAER.PK 2FA verification. Enter your Google Authenticator code in the dedicated Chrome window.";
    } else if (cdpReachable && session && !session.signedIn) {
      hint = autoLoginConfigured
        ? "Chrome is running, but auto-login did not complete. Check credentials in ~/.saer-mcp/.env or sign in manually via `npm run login`."
        : "Chrome is running, but SAER.PK session is not active. Complete manual login via `npm run login` or add SAER_EMAIL & SAER_PASSWORD to ~/.saer-mcp/.env.";
    }

    return {
      name: "saer-mcp",
      version: "0.1.0",
      role: "owner",
      coordinatorPort: this.coordinatorPort,
      cdpPort: CDP_PORT,
      cdpReachable,
      autoLoginConfigured,
      checkedAtPkt: formatPktTimestamp(),
      session,
      hint,
      ...(args?.includePlaybook ? { playbook: SAER_PLAYBOOK } : {}),
    };
  }

  async inventorySummary(
    args?: InventorySummaryArgs,
  ): Promise<InventorySummaryResult> {
    const data = await fetchFlightBoardCandidates({ refresh: args?.refresh });
    const originNorm = args?.origin ? normalizeCityCode(args.origin) : "";

    const flights = originNorm
      ? data.board.flights.filter(
          (fl) =>
            normalizeCityCode(fl.flight_details.departure_city || fl.departure_city) ===
            originNorm,
        )
      : data.board.flights;

    const gateways = [
      ...new Set(
        flights
          .map((fl) => normalizeCityCode(fl.flight_details.departure_city || fl.departure_city))
          .filter(Boolean),
      ),
    ].sort();

    const airlines = [
      ...new Set(
        flights
          .map((fl) => normalizeAirlineCode(fl.airline_code || fl.airline))
          .filter(Boolean),
      ),
    ].sort();

    const departureDates = [...new Set(flights.map((fl) => fl.departure_date))].sort();

    const makkahRoads = new Set<string>();
    const madinahRoads = new Set<string>();
    const hotels: InventoryHotelItem[] = [];

    for (const h of Object.values(data.board.hotels)) {
      if (/makkah/i.test(h.city) && h.road) makkahRoads.add(h.road);
      if (/madinah/i.test(h.city) && h.road) madinahRoads.add(h.road);

      if (args?.city && !new RegExp(args.city, "i").test(h.city)) continue;
      if (args?.roadQuery && !matchesRoadQuery(h.road, h.address, args.roadQuery)) continue;
      if (
        args?.maxDistanceMeters !== undefined &&
        (h.distance_meters === null ||
          h.distance_meters === undefined ||
          h.distance_meters > args.maxDistanceMeters)
      ) {
        continue;
      }
      if (args?.walkingOnly && h.shuttle === true) continue;

      hotels.push({
        name: h.name,
        city: h.city,
        code: h.code ?? null,
        distanceMeters: h.distance_meters ?? null,
        walkingTimeMinutes: h.walking_time_minutes ?? null,
        road: h.road ?? null,
        address: h.address ?? null,
        hotelType: h.hotel_type ?? null,
        stars: parseHotelStars(h.hotel_type),
        shuttle: h.shuttle ?? null,
      });
    }

    hotels.sort((a, b) => (a.distanceMeters ?? 99_999) - (b.distanceMeters ?? 99_999));

    return {
      fetchedAtPkt: data.fetchedAtPkt,
      cacheHit: data.cacheHit,
      totalFlights: flights.length,
      gateways,
      airlines,
      departureDates,
      makkahRoads: [...makkahRoads].sort(),
      madinahRoads: [...madinahRoads].sort(),
      hotelCount: hotels.length,
      hotels,
    };
  }

  async packagesSearch(args?: PackagesSearchArgs): Promise<PackagesSearchResult> {
    const party = PartyCompositionSchema.parse({
      adults: args?.adults ?? 1,
      childrenWithBed: args?.childrenWithBed ?? 0,
      childrenWithoutBed: args?.childrenWithoutBed ?? 0,
      infants: args?.infants ?? 0,
    });
    const markup = MarkupOptionsSchema.parse({
      markupPkr: args?.markupPkr ?? 0,
      markupPercent: args?.markupPercent ?? 0,
      minMarginPkr: args?.minMarginPkr,
      makkahZiyaratPkr: args?.makkahZiyaratPkr ?? 0,
      madinahZiyaratPkr: args?.madinahZiyaratPkr ?? 0,
    });

    const billableSeats =
      party.adults + party.childrenWithBed + party.childrenWithoutBed;
    const deep = shouldDeepExpand(args);

    if (deep) {
      const expanded = await fetchDeepExpandedCandidates(args ?? {}, {
        billableSeats,
        maxFlightsToExpand: args?.maxFlightsToExpand ?? 25,
        refresh: args?.refresh,
      });
      const ranked = rankUmrahPackages(
        expanded.candidates,
        args ?? {},
        party,
        markup,
        expanded.portalMarkupUmrahPkr,
      );
      const truncationWarning =
        expanded.flightsEligible > expanded.flightsExpanded
          ? `Expanded ${expanded.flightsExpanded} of ${expanded.flightsEligible} eligible flights. Narrow dates or raise maxFlightsToExpand to scan the remaining flights.`
          : undefined;
      return {
        fetchedAtPkt: expanded.fetchedAtPkt,
        cacheHit: expanded.cacheHit,
        cacheAgeSeconds: expanded.cacheAgeSeconds,
        commissionModel: "net_only",
        portalMarkupDetectedPkr: expanded.portalMarkupUmrahPkr,
        deepExpanded: true,
        flightsExpanded: expanded.flightsExpanded,
        flightsEligible: expanded.flightsEligible,
        ...(truncationWarning ? { truncationWarning } : {}),
        sourceUrl: expanded.sourceUrl,
        ...ranked,
      };
    }

    const data = await fetchFlightBoardCandidates({ refresh: args?.refresh });
    const ranked = rankUmrahPackages(
      data.candidates,
      args ?? {},
      party,
      markup,
      data.portalMarkupUmrahPkr,
    );

    return {
      fetchedAtPkt: data.fetchedAtPkt,
      cacheHit: data.cacheHit,
      cacheAgeSeconds: data.cacheAgeSeconds,
      commissionModel: "net_only",
      portalMarkupDetectedPkr: data.portalMarkupUmrahPkr,
      deepExpanded: false,
      sourceUrl: data.sourceUrl,
      ...ranked,
    };
  }

  async landPackagesSearch(
    args: LandPackagesSearchArgs,
  ): Promise<PackagesSearchResult> {
    const data = await fetchLandPackages({
      landingCity: args.landingCity,
      returnFromCity: args.returnFromCity,
      departureDate: args.departureDate,
      returnDate: args.returnDate,
      makkahNights: args.makkahNights,
      madinahNights: args.madinahNights,
      adults: args.adults,
      childrenWithBed: args.childrenWithBed,
      childrenWithoutBed: args.childrenWithoutBed,
      infants: args.infants,
      isSharing: args.isSharing,
      rooms: args.rooms,
    });

    const party = PartyCompositionSchema.parse({
      adults: args.adults,
      childrenWithBed: args.childrenWithBed,
      childrenWithoutBed: args.childrenWithoutBed,
      infants: args.infants,
    });
    const markup = MarkupOptionsSchema.parse({
      markupPkr: args.markupPkr ?? 0,
      markupPercent: args.markupPercent ?? 0,
    });

    const ranked = rankUmrahPackages(
      data.candidates,
      {
        roomTypes: args.roomTypes,
        maxMakkahDistanceMeters: args.maxMakkahDistanceMeters,
        distanceBandsMeters: args.distanceBandsMeters,
        walkingOnly: args.walkingOnly,
        makkahRoadQuery: args.makkahRoadQuery,
        makkahHotelQuery: args.makkahHotelQuery,
        excludeHotelQuery: args.excludeHotelQuery,
        maxRetailPerAdultPkr: args.maxRetailPerAdultPkr,
        limit: args.limit,
      },
      party,
      markup,
      data.portalMarkupUmrahPkr,
    );

    return {
      fetchedAtPkt: data.fetchedAtPkt,
      cacheHit: false,
      cacheAgeSeconds: 0,
      commissionModel: "net_only",
      portalMarkupDetectedPkr: data.portalMarkupUmrahPkr,
      deepExpanded: false,
      sourceUrl: data.sourceUrl,
      ...ranked,
    };
  }

  private async resolveCandidatesByIds(packageIds: string[]) {
    const summary = await fetchFlightBoardCandidates();
    const byId = new Map(summary.candidates.map((c) => [c.packageId, c]));
    const missingFlightIds = new Set<string>();
    for (const pid of packageIds) {
      if (!byId.has(pid) && pid.includes("#")) {
        const fid = pid.split("#")[0];
        if (fid) missingFlightIds.add(fid);
      }
    }
    for (const fid of missingFlightIds) {
      const full = await fetchFullRowsForFlight(fid).catch(() => null);
      if (full) {
        for (const c of full.candidates) {
          byId.set(c.packageId, c);
        }
      }
    }
    return {
      fetchedAtPkt: summary.fetchedAtPkt,
      portalMarkupUmrahPkr: summary.portalMarkupUmrahPkr,
      candidates: packageIds
        .map((id) => byId.get(id))
        .filter((c): c is NonNullable<typeof c> => Boolean(c)),
    };
  }

  async packagesCompare(args: PackagesCompareArgs): Promise<PackagesCompareResult> {
    const resolved = await this.resolveCandidatesByIds(args.packageIds);
    const roomType: RoomType = args.roomType ?? "sharing";
    const party = PartyCompositionSchema.parse({
      adults: args.adults ?? 1,
      childrenWithBed: args.childrenWithBed ?? 0,
      childrenWithoutBed: args.childrenWithoutBed ?? 0,
      infants: args.infants ?? 0,
    });
    const markup = MarkupOptionsSchema.parse({
      markupPkr: args.markupPkr ?? 0,
      markupPercent: args.markupPercent ?? 0,
    });

    const ranked = rankUmrahPackages(
      resolved.candidates,
      { roomTypes: [roomType], limit: args.packageIds.length },
      party,
      markup,
      resolved.portalMarkupUmrahPkr,
    );

    const foundIds = new Set(ranked.matches.map((m) => m.packageId));
    const missingIds = args.packageIds.filter((id) => !foundIds.has(id));

    return {
      fetchedAtPkt: resolved.fetchedAtPkt,
      roomType,
      comparedCount: ranked.matches.length,
      options: ranked.matches,
      missingIds,
    };
  }

  async packageDetails(args: PackageDetailsArgs): Promise<PackageDetailsResult> {
    const expandAll = args.expandAllRows !== false;
    const raw = expandAll
      ? await fetchFullRowsForFlight(args.flightId)
      : await fetchFlightBoardCandidates().then((d) => ({
          candidates: d.candidates.filter((c) => c.flightId === args.flightId),
          portalMarkupUmrahPkr: d.portalMarkupUmrahPkr,
          fetchedAtPkt: d.fetchedAtPkt,
        }));

    const ranked = rankUmrahPackages(
      raw.candidates,
      {
        makkahHotelQuery: args.makkahHotelQuery,
        maxMakkahDistanceMeters: args.maxMakkahDistanceMeters,
        distanceBandsMeters: args.distanceBandsMeters,
        walkingOnly: args.walkingOnly,
        roomTypes: args.roomTypes,
        limit: args.limit ?? 50,
      },
      PartyCompositionSchema.parse({}),
      MarkupOptionsSchema.parse({ markupPkr: args.markupPkr ?? 0 }),
      raw.portalMarkupUmrahPkr,
    );

    return {
      fetchedAtPkt: raw.fetchedAtPkt,
      flightId: args.flightId,
      expandedAllRows: expandAll,
      totalRows: raw.candidates.length,
      portalMarkupDetectedPkr: raw.portalMarkupUmrahPkr,
      options: ranked.matches,
    };
  }

  async packageVerifyPrice(
    args: PackageVerifyPriceArgs,
  ): Promise<PackageVerifyPriceResult> {
    return verifyLivePackagePrice(args);
  }

  async ticketsSearch(args?: TicketsSearchArgs): Promise<TicketsSearchOutput> {
    return searchGroupTickets(args ?? {});
  }

  async packageVsTicket(
    args: PackageVsTicketArgs,
  ): Promise<PackageVsTicketAnalysis> {
    return evaluatePackageVsTicket(args);
  }

  async packageExport(args: PackageExportArgs): Promise<PackageExportResult> {
    return exportSaerCustomerSheet(args);
  }

  async formatQuote(args: FormatQuoteArgs): Promise<FormatQuoteResult> {
    const ids =
      args.itemIds && args.itemIds.length > 0
        ? args.itemIds
        : args.itemId
          ? [args.itemId]
          : [];
    if (ids.length === 0) {
      throw new Error("Provide either `itemId` or `itemIds` to saer_format_quote.");
    }

    if (args.kind === "ticket") {
      const targetId = ids[0]!;
      const tickets = await searchGroupTickets({
        adults: args.adults,
        children: args.childrenWithBed,
        infants: args.infants,
        markupPkr: args.markupPkr,
        markupPercent: args.markupPercent,
        limit: 200,
      });
      const match = tickets.matches.find((t) => t.ticketId === targetId);
      if (!match) {
        throw new Error(`Group ticket "${targetId}" not found in current inventory.`);
      }
      return {
        kind: "ticket",
        itemId: targetId,
        message: formatTicketWhatsAppQuote(match, { customNote: args.customNote }),
      };
    }

    const resolved = await this.resolveCandidatesByIds(ids);
    const party = PartyCompositionSchema.parse({
      adults: args.adults ?? 1,
      childrenWithBed: args.childrenWithBed ?? 0,
      childrenWithoutBed: args.childrenWithoutBed ?? 0,
      infants: args.infants ?? 0,
    });
    const markup = MarkupOptionsSchema.parse({
      markupPkr: args.markupPkr ?? 0,
      markupPercent: args.markupPercent ?? 0,
    });
    const ranked = rankUmrahPackages(
      resolved.candidates,
      { roomTypes: args.roomType ? [args.roomType] : undefined, limit: ids.length },
      party,
      markup,
      resolved.portalMarkupUmrahPkr,
    );
    if (ranked.matches.length === 0) {
      throw new Error(
        `Umrah package(s) [${ids.join(", ")}] not found in current board or flight expansion.`,
      );
    }

    const message =
      ranked.matches.length > 1
        ? formatMultiUmrahWhatsAppQuote(ranked.matches, { customNote: args.customNote })
        : formatUmrahWhatsAppQuote(ranked.matches[0]!, { customNote: args.customNote });

    return {
      kind: "umrah",
      itemId: ids[0]!,
      ...(ids.length > 1 ? { itemIds: ids } : {}),
      message,
    };
  }

  async exportAlramlah(args?: ExportAlramlahArgs): Promise<ExportAlramlahResult> {
    const explicitIds = [
      ...new Set([
        ...(args?.optionIds ?? []),
        ...(args?.packageIds ?? []),
        ...(args?.optionId ? [args.optionId] : []),
        ...(args?.packageId ? [args.packageId] : []),
      ]),
    ];

    const packages: NormalizedUmrahOption[] = [];
    const tickets: NormalizedGroupTicket[] = [];
    let portalMarkupStrippedPkr: number | undefined;

    if (explicitIds.length > 0) {
      const resolved = await this.resolveCandidatesByIds(explicitIds);
      const ranked = rankUmrahPackages(
        resolved.candidates,
        { limit: 0 },
        PartyCompositionSchema.parse({}),
        MarkupOptionsSchema.parse({
          markupPkr: args?.markupPkr ?? 0,
          markupPercent: args?.markupPercent ?? 0,
        }),
        resolved.portalMarkupUmrahPkr,
      );
      if (ranked.matches.length === 0) {
        throw new Error(
          `Umrah package(s) [${explicitIds.join(", ")}] not found in current board or flight expansion.`,
        );
      }
      for (const m of ranked.matches) packages.push(m);
      portalMarkupStrippedPkr = resolved.portalMarkupUmrahPkr;
    } else if (args?.includePackages !== false) {
      const mode =
        args?.mode ?? (args?.landSearch ? "without_flight" : "all_flights");

      if (mode === "all_flights" || mode === "both") {
        const effectiveExpandAllRows =
          args?.packageFilters?.expandAllRows ?? args?.expandAllRows;
        const effectiveMaxFlightsToExpand =
          args?.packageFilters?.maxFlightsToExpand ??
          args?.maxFlightsToExpand ??
          (effectiveExpandAllRows === true ? 0 : undefined);
        const searchArgs: PackagesSearchArgs = {
          ...(args ?? {}),
          ...(args?.packageFilters ?? {}),
          ...(effectiveExpandAllRows !== undefined
            ? { expandAllRows: effectiveExpandAllRows }
            : {}),
          ...(effectiveMaxFlightsToExpand !== undefined
            ? { maxFlightsToExpand: effectiveMaxFlightsToExpand }
            : {}),
          limit: args?.packageFilters?.limit ?? args?.limit ?? 0,
        };
        const res = await this.packagesSearch(searchArgs);
        for (const m of res.matches) packages.push(m);
        portalMarkupStrippedPkr = res.portalMarkupDetectedPkr;
      }

      if (mode === "without_flight" || mode === "both") {
        const flatLandInput: LandPackagesSearchArgs | null =
          args?.departureDate &&
          args?.returnDate &&
          args?.makkahNights !== undefined &&
          args?.madinahNights !== undefined
            ? {
                landingCity:
                  args.landingCity && /madinah|med/i.test(args.landingCity)
                    ? "Madinah"
                    : "Jeddah",
                returnFromCity: args.returnFromCity ?? "Jeddah",
                departureDate: args.departureDate,
                returnDate: args.returnDate,
                makkahNights: args.makkahNights,
                madinahNights: args.madinahNights,
                adults: args.adults ?? 2,
                childrenWithBed: args.childrenWithBed ?? 0,
                childrenWithoutBed: args.childrenWithoutBed ?? 0,
                infants: args.infants ?? 0,
                isSharing: args.isSharing ?? false,
                rooms: args.rooms ?? 1,
                roomTypes: args.roomTypes,
                maxMakkahDistanceMeters: args.maxMakkahDistanceMeters,
                distanceBandsMeters: args.distanceBandsMeters,
                walkingOnly: args.walkingOnly,
                makkahRoadQuery: args.makkahRoadQuery,
                makkahHotelQuery: args.makkahHotelQuery,
                excludeHotelQuery: args.excludeHotelQuery,
                maxRetailPerAdultPkr: args.maxRetailPerAdultPkr,
                markupPkr: args.markupPkr,
                markupPercent: args.markupPercent,
                limit: args.limit ?? 0,
              }
            : null;

        const landArgs = args?.landSearch ?? flatLandInput;
        if (mode === "without_flight" && !landArgs) {
          throw new Error(
            "When mode is 'without_flight', provide landSearch (landingCity, returnFromCity, departureDate, returnDate, makkahNights, madinahNights).",
          );
        }
        if (landArgs) {
          const landRes = await this.landPackagesSearch({
            ...landArgs,
            limit: landArgs.limit ?? args?.limit ?? 0,
          });
          for (const m of landRes.matches) packages.push(m);
          if (portalMarkupStrippedPkr === undefined) {
            portalMarkupStrippedPkr = landRes.portalMarkupDetectedPkr;
          }
        }
      }
    }

    if (args?.includeTickets === true || args?.ticketFilters !== undefined) {
      const tixRes = await searchGroupTickets({
        ...(args?.ticketFilters ?? {}),
        limit: args?.ticketFilters?.limit ?? 0,
        refresh: args?.ticketFilters?.refresh ?? args?.refresh,
      });
      for (const t of tixRes.matches) tickets.push(t);
      if (portalMarkupStrippedPkr === undefined) {
        portalMarkupStrippedPkr = tixRes.portalMarkupDetectedPkr;
      }
    }

    let calculatorCatalog: AlRamlahVendorSyncCalculatorCatalogV2 | undefined;
    if (args?.includeCalculatorCatalog === true) {
      const hotelsMap = await getCachedOrLiveBoardHotels({ refresh: args.refresh });
      calculatorCatalog = {
        hotels: mapBoardHotelsToCalculatorCatalog(hotelsMap),
      };
    }

    const payload = buildAlRamlahVendorSyncV2({
      packages,
      tickets,
      portalMarkupStrippedPkr,
      groupByFlightMatrix: args?.groupByFlightMatrix === true,
      ...(calculatorCatalog ? { calculatorCatalog } : {}),
    });

    const totalHotelOptionsCount = payload.packages.reduce(
      (sum, pkg) => sum + (pkg.hotelOptions?.length ?? 1),
      0,
    );

    return {
      exportedAtPkt: formatPktTimestamp(),
      packageCount: payload.packages.length,
      totalHotelOptionsCount,
      ticketCount: payload.tickets.length,
      payload,
    };
  }

  async pushAlramlah(args?: PushAlramlahArgs): Promise<PushAlramlahResult> {
    const exported = await this.exportAlramlah(args);
    const pushed = await pushAlRamlahVendorSync(exported.payload);
    return {
      ...pushed,
      exportedAtPkt: exported.exportedAtPkt,
    };
  }
}
