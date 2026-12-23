import { z } from "zod";
import {
  hasAlRamlahSyncToken,
  hasAutoLoginCredentials,
} from "./auth-vault.js";
import {
  matchesRoadQuery,
  normalizeAirlineCode,
  normalizeCityCode,
  parseHotelStars,
} from "./domain/aliases.js";
import {
  evaluatePackageVsTicket,
  type PackageVsTicketAnalysis,
} from "./domain/land-cost.js";
import {
  isSaerRawAlreadyNet,
  MarkupOptionsSchema,
  MixedRoomAllocationSchema,
  PartyCompositionSchema,
  RoomTypeSchema,
  type RoomType,
} from "./domain/pricing.js";
import {
  isWalkingAccessible,
  rankUmrahPackages,
  type NormalizedUmrahOption,
  type RankedPackagesOutput,
} from "./domain/ranking.js";
import {
  buildAlRamlahVendorSyncV2_1,
  mapBoardHotelsToCalculatorCatalog,
  pushAlRamlahVendorSync,
  type AlRamlahVendorSyncAuthHealthV2_1,
  type AlRamlahVendorSyncCalculatorCatalogV2,
  type AlRamlahVendorSyncPayloadV2_1,
  type AlRamlahVendorSyncReconciliationV2,
  type PushAlRamlahVendorSyncResult,
} from "./formatters/alramlah-studio.js";
import {
  formatMultiUmrahWhatsAppQuote,
  formatTicketWhatsAppQuote,
  formatUmrahWhatsAppQuote,
} from "./formatters/whatsapp-quote.js";
import {
  addCalendarDaysIso,
  formatPktTimestamp,
  getTodayPktIsoDate,
} from "./platform.js";
import { SAER_PLAYBOOK } from "./playbook.js";
import {
  configureDefaultSaerClient,
  getDefaultSaerClient,
  saerApiJson,
  type SaerClientOptions,
} from "./site/api.js";
import {
  exportSaerCustomerSheet,
  type PackageExportResult,
} from "./site/export.js";
import {
  isInSaerReloadWindow,
  readSaerCooldownState,
  readSaerQuotaStatus,
  SaerAuthExpiredError,
  SaerCooldownError,
  SaerTransientReloadError,
  type SaerCooldownState,
  type SaerQuotaStatus,
} from "./site/pacing.js";
import {
  DEFAULT_FLIGHTS_TO_EXPAND,
  MAX_FLIGHTS_TO_EXPAND_CAP,
  MAX_UNCACHED_FLIGHTS_PER_RPC,
  fetchDeepExpandedCandidates,
  fetchDiscountCanary,
  fetchFlightBoardCandidates,
  fetchFullRowsForFlight,
  fetchHotelStaysTariffs,
  fetchLandPackages,
  getActivePortalMarkup,
  getCachedDiscountCanary,
  getCachedHotelStaysTariffs,
  getCachedOrLiveBoardHotels,
  isBoardCacheFresh,
  joinTicketContextToCandidates,
  verifyLivePackagePrice,
  type DiscountCanarySnapshot,
  type HotelStaysTariffSnapshot,
} from "./site/packages.js";
import { SessionStatusSchema, type SessionStatus } from "./site/session.js";
import {
  fetchRawAgencyTicketRecords,
  filterAndRankGroupTickets,
  getCachedRawTicketRecords,
  searchGroupTickets,
  type NormalizedGroupTicket,
  type QuarantinedSaerItem,
  type RawTicketRecord,
  type TicketsSearchOutput,
} from "./site/tickets.js";

export const SAER_MCP_VERSION = "2.1.0";

export const ExportScopeSchema = z.enum([
  "summary",
  "deep_flights",
  "tickets",
  "land_only",
  "hotel_stays",
  "full",
]);
export type ExportScope = z.infer<typeof ExportScopeSchema>;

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
  departureTimeWindow: z
    .enum(["morning", "afternoon", "evening", "night"])
    .optional(),
  departureWeekdays: z
    .array(z.enum(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]))
    .optional(),
  excludeLateNightReturn: z.boolean().optional(),
  infantPricedOnly: z.boolean().optional(),
  includeZeroSeats: z.boolean().optional(),
  deduplicatePhysicalFlights: z.boolean().optional(),
  minLeadDays: z.number().int().min(0).max(30).optional(),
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
  maxFlightsToExpand: z
    .number()
    .int()
    .min(1)
    .max(MAX_FLIGHTS_TO_EXPAND_CAP)
    .optional(),
  flightIds: z
    .array(z.string().min(1))
    .min(1)
    .max(MAX_FLIGHTS_TO_EXPAND_CAP)
    .optional(),
  groupByFlight: z.boolean().optional(),
  sortBy: z
    .enum(["cheapest", "closest_makkah", "earliest_departure", "most_seats"])
    .optional(),
  limit: z.number().int().min(0).max(200000).optional(),
  refresh: z.boolean().optional(),
  refreshPerFlight: z.boolean().optional(),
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
  includeZeroSeats: z.boolean().optional(),
  excludeExpired: z.boolean().optional(),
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
  scope: ExportScopeSchema.optional(),
  optionId: z.string().optional(),
  packageId: z.string().optional(),
  optionIds: z.array(z.string()).max(2000).optional(),
  packageIds: z.array(z.string()).max(2000).optional(),
  mode: z.enum(["all_flights", "without_flight", "both"]).optional(),
  includePackages: z.boolean().optional(),
  includeTickets: z.boolean().optional(),
  includeLandOnly: z.boolean().optional(),
  includeHotelStays: z.boolean().optional(),
  includeDiscountCanary: z.boolean().optional(),
  verifyQuoteCanary: z.boolean().optional(),
  groupByFlightMatrix: z.boolean().optional(),
  includeCalculatorCatalog: z.boolean().optional(),
  todayPkt: z.string().optional(),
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
  exportSummary: vendorSyncShape,
  exportDeepFlights: vendorSyncShape,
  exportTickets: vendorSyncShape,
  exportLandPackages: vendorSyncShape,
  exportHotelStays: vendorSyncShape,
  pushAlramlah: vendorSyncShape,
} as const;

export type StatusArgs = z.infer<z.ZodObject<typeof shapes.status>>;
export type InventorySummaryArgs = z.infer<
  z.ZodObject<typeof shapes.inventorySummary>
>;
export type PackagesSearchArgs = z.infer<
  z.ZodObject<typeof shapes.packagesSearch>
>;
export type LandPackagesSearchArgs = z.infer<
  z.ZodObject<typeof shapes.landPackagesSearch>
>;
export type PackagesCompareArgs = z.infer<
  z.ZodObject<typeof shapes.packagesCompare>
>;
export type PackageDetailsArgs = z.infer<
  z.ZodObject<typeof shapes.packageDetails>
>;
export type PackageVerifyPriceArgs = z.infer<
  z.ZodObject<typeof shapes.packageVerifyPrice>
>;
export type TicketsSearchArgs = z.infer<
  z.ZodObject<typeof shapes.ticketsSearch>
>;
export type PackageVsTicketArgs = z.infer<
  z.ZodObject<typeof shapes.packageVsTicket>
>;
export type PackageExportArgs = z.infer<
  z.ZodObject<typeof shapes.packageExport>
>;
export type FormatQuoteArgs = z.infer<z.ZodObject<typeof shapes.formatQuote>>;
export type ExportAlramlahArgs = z.infer<
  z.ZodObject<typeof shapes.exportAlramlah>
>;
export type PushAlramlahArgs = z.infer<z.ZodObject<typeof shapes.pushAlramlah>>;

export interface StatusResult {
  name: "saer-mcp";
  version: string;
  transport: "direct_http";
  role: "owner" | "client";
  coordinatorPort: number;
  autoLoginConfigured: boolean;
  syncConfigured: boolean;
  checkedAtPkt: string;
  inReloadWindow: boolean;
  quota: SaerQuotaStatus;
  authHealth: AlRamlahVendorSyncAuthHealthV2_1;
  session: SessionStatus | null;
  cooldown?: SaerCooldownState | null;
  hint: string;
  playbook?: string;
}

export interface RpcCallContext {
  signal?: AbortSignal;
  refreshBoard?: boolean;
  refreshMarkup?: boolean;
  todayPkt?: string;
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
  expandedFlightIds?: string[];
  deferredFlightIds?: string[];
  churnedFlightIds?: string[];
  failedFlightIds?: string[];
  quarantinedItems?: QuarantinedSaerItem[];
  deduplicatedFlightCount?: number;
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
  scope: ExportScope;
  packageCount: number;
  totalHotelOptionsCount: number;
  ticketCount: number;
  expandedFlightIds?: string[];
  deferredFlightIds?: string[];
  churnedExternalIds?: string[];
  failedFlightIds?: string[];
  quarantinedCount: number;
  quarantinedItems?: QuarantinedSaerItem[];
  hotelTariffHash?: string;
  ticketsComplete: boolean;
  warnings?: string[];
  payload: AlRamlahVendorSyncPayloadV2_1;
}

export interface PushAlramlahResult extends PushAlRamlahVendorSyncResult {
  exportedAtPkt: string;
}

export interface Core {
  status(args?: StatusArgs, context?: RpcCallContext): Promise<StatusResult>;
  inventorySummary(
    args?: InventorySummaryArgs,
    context?: RpcCallContext,
  ): Promise<InventorySummaryResult>;
  packagesSearch(
    args?: PackagesSearchArgs,
    context?: RpcCallContext,
  ): Promise<PackagesSearchResult>;
  landPackagesSearch(
    args: LandPackagesSearchArgs,
    context?: RpcCallContext,
  ): Promise<PackagesSearchResult>;
  packagesCompare(
    args: PackagesCompareArgs,
    context?: RpcCallContext,
  ): Promise<PackagesCompareResult>;
  packageDetails(
    args: PackageDetailsArgs,
    context?: RpcCallContext,
  ): Promise<PackageDetailsResult>;
  packageVerifyPrice(
    args: PackageVerifyPriceArgs,
    context?: RpcCallContext,
  ): Promise<PackageVerifyPriceResult>;
  ticketsSearch(
    args?: TicketsSearchArgs,
    context?: RpcCallContext,
  ): Promise<TicketsSearchOutput>;
  packageVsTicket(
    args: PackageVsTicketArgs,
    context?: RpcCallContext,
  ): Promise<PackageVsTicketAnalysis>;
  packageExport(
    args: PackageExportArgs,
    context?: RpcCallContext,
  ): Promise<PackageExportResult>;
  formatQuote(
    args: FormatQuoteArgs,
    context?: RpcCallContext,
  ): Promise<FormatQuoteResult>;
  exportAlramlah(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult>;
  exportSummary(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult>;
  exportDeepFlights(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult>;
  exportTickets(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult>;
  exportLandPackages(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult>;
  exportHotelStays(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult>;
  pushAlramlah(
    args?: PushAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<PushAlramlahResult>;
}

function shouldDeepExpand(args?: PackagesSearchArgs): boolean {
  if (args?.expandAllRows === false) return false;
  if (args?.expandAllRows === true) return true;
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
  constructor(
    private readonly coordinatorPort: number = 8789,
    clientOptions?: SaerClientOptions,
  ) {
    if (clientOptions) {
      configureDefaultSaerClient(clientOptions);
    }
  }

  private buildAuthHealthSnapshot(
    cooldown: SaerCooldownState | null,
    override?: Partial<AlRamlahVendorSyncAuthHealthV2_1>,
  ): AlRamlahVendorSyncAuthHealthV2_1 {
    const client = getDefaultSaerClient();
    const health = client.getHealthSnapshot();
    return {
      authenticated: override?.authenticated ?? health.authenticated,
      authMode: "bearer_jwt",
      sessionExpiresAtIso:
        override?.sessionExpiresAtIso ?? health.sessionExpiresAtIso,
      requiresOperatorLogin:
        override?.requiresOperatorLogin ?? health.requiresOperatorLogin,
      cooldownActive: override?.cooldownActive ?? Boolean(cooldown),
      cooldownUntilIso:
        override?.cooldownUntilIso ?? cooldown?.cooldownUntilIso ?? null,
      reason: override?.reason ?? cooldown?.reason ?? null,
    };
  }

  async status(
    args?: StatusArgs,
    context?: RpcCallContext,
  ): Promise<StatusResult> {
    let cooldown = readSaerCooldownState();
    const autoLoginConfigured = hasAutoLoginCredentials();
    const syncConfigured = hasAlRamlahSyncToken();
    const client = getDefaultSaerClient();
    const initialHealth = client.getHealthSnapshot();
    let session: SessionStatus | null = null;
    let statusReason: string | null = cooldown?.reason ?? null;
    let requiresOperatorLogin = initialHealth.requiresOperatorLogin;

    if (
      !cooldown &&
      args?.checkLiveSession !== false &&
      (autoLoginConfigured || initialHealth.authenticated)
    ) {
      try {
        const me = await saerApiJson<{
          agency_name?: string | null;
          name?: string | null;
        }>("/api/agencies/me", { signal: context?.signal });

        const balanceRaw = await saerApiJson<{ balance?: number | null }>(
          "/api/finance/reports/agency-balance",
          { signal: context?.signal },
        ).catch((err: unknown) => {
          if (
            err instanceof SaerCooldownError ||
            err instanceof SaerTransientReloadError ||
            err instanceof SaerAuthExpiredError
          ) {
            throw err;
          }
          return { balance: null };
        });

        const mk = await getActivePortalMarkup({
          refresh: false,
          signal: context?.signal,
        }).catch((err: unknown) => {
          if (
            err instanceof SaerCooldownError ||
            err instanceof SaerTransientReloadError ||
            err instanceof SaerAuthExpiredError
          ) {
            throw err;
          }
          return { umrah: 0, groupTickets: 0, flights: 0 };
        });

        session = SessionStatusSchema.parse({
          signedIn: true,
          requiresLogin: false,
          requires2fa: false,
          autoLoginConfigured,
          autoLoginAttempted: !initialHealth.authenticated,
          verifyingSessionTimedOut: false,
          currentUrl: "https://api.saer.pk/api/agencies/me",
          agencyName:
            me.agency_name?.trim() ||
            me.name?.trim() ||
            client.getHealthSnapshot().agencyName,
          ledgerBalancePkr:
            typeof balanceRaw.balance === "number" &&
            Number.isFinite(balanceRaw.balance)
              ? balanceRaw.balance
              : null,
          portalMarkup: {
            flightTicketsPkr: mk.flights,
            groupTicketsPkr: mk.groupTickets,
            umrahPackagesPkr: mk.umrah,
            detectedFrom: "api",
          },
        });
      } catch (err: unknown) {
        if (err instanceof SaerCooldownError) {
          statusReason = err.reason;
          if (err.failureKind === "totp_required") {
            requiresOperatorLogin = true;
          }
        } else if (err instanceof SaerTransientReloadError) {
          statusReason = err.reason;
        } else if (err instanceof SaerAuthExpiredError) {
          statusReason = err.message;
          requiresOperatorLogin = true;
          session = SessionStatusSchema.parse({
            signedIn: false,
            requiresLogin: true,
            requires2fa: false,
            autoLoginConfigured,
            autoLoginAttempted: true,
            verifyingSessionTimedOut: false,
            currentUrl: "https://api.saer.pk/api/agencies/me",
            agencyName: null,
            ledgerBalancePkr: null,
            portalMarkup: {
              flightTicketsPkr: null,
              groupTicketsPkr: null,
              umrahPackagesPkr: null,
              detectedFrom: "unknown",
            },
          });
        } else {
          throw err;
        }
      }
      cooldown = readSaerCooldownState();
    }

    const postHealth = client.getHealthSnapshot();
    const quota = readSaerQuotaStatus();
    const inReloadWindow = isInSaerReloadWindow();
    const authHealth = this.buildAuthHealthSnapshot(cooldown, {
      authenticated: session?.signedIn ?? postHealth.authenticated,
      requiresOperatorLogin:
        requiresOperatorLogin || postHealth.requiresOperatorLogin,
      reason: statusReason,
    });

    let hint = autoLoginConfigured
      ? "Direct HTTP client ready (pure Node 22 fetch, zero Chrome CDP). Credentials detected in env / ~/.saer-mcp/.env."
      : "Configure SAER_EMAIL & SAER_PASSWORD (or SAER_ACCESS_TOKEN) in env or ~/.saer-mcp/.env to authenticate via direct HTTP.";
    if (cooldown) {
      hint = `SAER.PK anti-ban cooldown active until ${cooldown.cooldownUntilIso} (status=${String(cooldown.status)}): ${cooldown.reason}`;
    } else if (session?.signedIn) {
      hint = `Connected to api.saer.pk via direct HTTP Bearer JWT as ${session.agencyName ?? "authenticated agency"} (${quota.usedLastHour}/${quota.limitPerHour} req/hr used).`;
    } else if (requiresOperatorLogin) {
      hint =
        statusReason ??
        "SAER.PK requires operator login or 2FA resolution; halting with zero retries.";
    }

    return {
      name: "saer-mcp",
      version: SAER_MCP_VERSION,
      transport: "direct_http",
      role: "owner",
      coordinatorPort: this.coordinatorPort,
      autoLoginConfigured,
      syncConfigured,
      checkedAtPkt: formatPktTimestamp(),
      inReloadWindow,
      quota,
      authHealth,
      session,
      cooldown,
      hint,
      ...(args?.includePlaybook ? { playbook: SAER_PLAYBOOK } : {}),
    };
  }

  async inventorySummary(
    args?: InventorySummaryArgs,
    context?: RpcCallContext,
  ): Promise<InventorySummaryResult> {
    const data = await fetchFlightBoardCandidates({
      refresh: args?.refresh,
      signal: context?.signal,
    });
    const originNorm = args?.origin ? normalizeCityCode(args.origin) : "";

    const flights = originNorm
      ? data.board.flights.filter(
          (fl) =>
            normalizeCityCode(
              fl.flight_details.departure_city || fl.departure_city,
            ) === originNorm,
        )
      : data.board.flights;

    const gateways = [
      ...new Set(
        flights
          .map((fl) =>
            normalizeCityCode(
              fl.flight_details.departure_city || fl.departure_city,
            ),
          )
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

    const departureDates = [
      ...new Set(flights.map((fl) => fl.departure_date)),
    ].sort();

    const makkahRoads = new Set<string>();
    const madinahRoads = new Set<string>();
    const hotels: InventoryHotelItem[] = [];

    for (const h of Object.values(data.board.hotels)) {
      if (/makkah/i.test(h.city) && h.road) makkahRoads.add(h.road);
      if (/madinah/i.test(h.city) && h.road) madinahRoads.add(h.road);

      if (args?.city) {
        const targetCity = args.city.trim().toLowerCase();
        const hCityNorm = h.city.trim().toLowerCase();
        const matchesCity =
          targetCity === "makkah"
            ? /^(?:makkah|mecca|makka)$/.test(hCityNorm) ||
              hCityNorm.includes("makkah") ||
              hCityNorm.includes("mecca")
            : targetCity === "madinah"
              ? /^(?:madinah|madina|medina)$/.test(hCityNorm) ||
                hCityNorm.includes("madinah") ||
                hCityNorm.includes("madina") ||
                hCityNorm.includes("medina")
              : hCityNorm.includes(targetCity);
        if (!matchesCity) continue;
      }
      if (args?.roadQuery && !matchesRoadQuery(h.road, h.address, args.roadQuery))
        continue;
      if (
        args?.maxDistanceMeters !== undefined &&
        (h.distance_meters === null ||
          h.distance_meters === undefined ||
          h.distance_meters > args.maxDistanceMeters)
      ) {
        continue;
      }
      if (
        args?.walkingOnly &&
        !isWalkingAccessible(h.shuttle ?? null, h.distance_meters ?? null)
      ) {
        continue;
      }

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

    hotels.sort(
      (a, b) => (a.distanceMeters ?? 99_999) - (b.distanceMeters ?? 99_999),
    );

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

  async packagesSearch(
    args?: PackagesSearchArgs,
    context?: RpcCallContext,
  ): Promise<PackagesSearchResult> {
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
    const cachedTickets = getCachedRawTicketRecords();

    if (deep) {
      const defaultMaxFlights =
        args?.flightIds && args.flightIds.length > 0
          ? Math.min(MAX_FLIGHTS_TO_EXPAND_CAP, args.flightIds.length)
          : DEFAULT_FLIGHTS_TO_EXPAND;
      const expanded = await fetchDeepExpandedCandidates(args ?? {}, {
        billableSeats,
        includeZeroSeats: args?.includeZeroSeats,
        maxFlightsToExpand: args?.maxFlightsToExpand ?? defaultMaxFlights,
        flightIds: args?.flightIds,
        minLeadDays: args?.minLeadDays,
        todayPkt: context?.todayPkt,
        deduplicatePhysicalFlights: args?.deduplicatePhysicalFlights,
        refresh: context?.refreshBoard ?? args?.refresh,
        refreshPerFlight: args?.refreshPerFlight ?? args?.refresh,
        refreshMarkup: context?.refreshMarkup,
        signal: context?.signal,
      });
      const enrichedCandidates = cachedTickets
        ? joinTicketContextToCandidates(expanded.candidates, cachedTickets)
        : expanded.candidates;
      const ranked = rankUmrahPackages(
        enrichedCandidates,
        args ?? {},
        party,
        markup,
        expanded.portalMarkupUmrahPkr,
      );
      const truncationWarning =
        expanded.flightsEligible > expanded.flightsExpanded
          ? `Expanded ${expanded.flightsExpanded} of ${expanded.flightsEligible} eligible flights (uncached RPC cap=${MAX_UNCACHED_FLIGHTS_PER_RPC}; deferred=${expanded.deferredFlightIds.length}).`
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
        expandedFlightIds: expanded.expandedFlightIds,
        deferredFlightIds: expanded.deferredFlightIds,
        churnedFlightIds: expanded.churnedFlightIds,
        failedFlightIds: expanded.failedFlightIds,
        quarantinedItems: expanded.quarantinedItems,
        deduplicatedFlightCount: expanded.deduplicatedFlightCount,
        ...(truncationWarning ? { truncationWarning } : {}),
        sourceUrl: expanded.sourceUrl,
        ...ranked,
      };
    }

    const data = await fetchFlightBoardCandidates({
      refresh: context?.refreshBoard ?? args?.refresh,
      refreshMarkup: context?.refreshMarkup,
      signal: context?.signal,
    });
    const enrichedCandidates = cachedTickets
      ? joinTicketContextToCandidates(data.candidates, cachedTickets)
      : data.candidates;
    const ranked = rankUmrahPackages(
      enrichedCandidates,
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
      quarantinedItems: data.quarantinedItems,
      sourceUrl: data.sourceUrl,
      ...ranked,
    };
  }

  async landPackagesSearch(
    args: LandPackagesSearchArgs,
    context?: RpcCallContext,
  ): Promise<PackagesSearchResult> {
    const data = await fetchLandPackages(
      {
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
        roomTypes: args.roomTypes,
      },
      {
        refreshMarkup: context?.refreshMarkup,
        signal: context?.signal,
      },
    );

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
      cacheHit: data.cacheHit,
      cacheAgeSeconds: 0,
      commissionModel: "net_only",
      portalMarkupDetectedPkr: data.portalMarkupUmrahPkr,
      deepExpanded: false,
      sourceUrl: data.sourceUrl,
      ...ranked,
    };
  }

  private async resolveCandidatesByIds(
    packageIds: string[],
    signal?: AbortSignal,
  ) {
    const summary = await fetchFlightBoardCandidates({ signal });
    const byId = new Map(summary.candidates.map((c) => [c.packageId, c]));
    const normalizedIds = packageIds.map((pid) =>
      pid.startsWith("saer:") ? pid.slice(5) : pid,
    );
    const flightsToHydrate = new Set<string>();
    for (const pid of normalizedIds) {
      if (!pid.includes("#")) continue;
      const fid = pid.split("#")[0];
      if (!fid || fid === "without_flight") continue;
      if (!byId.has(pid) || /#\d+$/.test(pid)) {
        flightsToHydrate.add(fid);
      }
    }
    for (const fid of flightsToHydrate) {
      const full = await fetchFullRowsForFlight(fid, {
        refreshMarkup: false,
        signal,
      }).catch((err: unknown) => {
        if (
          err instanceof SaerCooldownError ||
          err instanceof SaerTransientReloadError ||
          err instanceof SaerAuthExpiredError
        ) {
          throw err;
        }
        return null;
      });
      if (full && full.candidates.length > 0) {
        for (const c of full.candidates) {
          byId.set(c.packageId, c);
        }
      }
    }
    const cachedTickets = getCachedRawTicketRecords();
    const resolvedCandidates = normalizedIds
      .map((id) => byId.get(id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
    return {
      fetchedAtPkt: summary.fetchedAtPkt,
      portalMarkupUmrahPkr: summary.portalMarkupUmrahPkr,
      candidates: cachedTickets
        ? joinTicketContextToCandidates(resolvedCandidates, cachedTickets)
        : resolvedCandidates,
    };
  }

  async packagesCompare(
    args: PackagesCompareArgs,
    context?: RpcCallContext,
  ): Promise<PackagesCompareResult> {
    const resolved = await this.resolveCandidatesByIds(
      args.packageIds,
      context?.signal,
    );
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

  async packageDetails(
    args: PackageDetailsArgs,
    context?: RpcCallContext,
  ): Promise<PackageDetailsResult> {
    const expandAll = args.expandAllRows !== false;
    const raw = expandAll
      ? await fetchFullRowsForFlight(args.flightId, { signal: context?.signal })
      : await fetchFlightBoardCandidates({ signal: context?.signal }).then(
          (d) => ({
            candidates: d.candidates.filter((c) => c.flightId === args.flightId),
            portalMarkupUmrahPkr: d.portalMarkupUmrahPkr,
            fetchedAtPkt: d.fetchedAtPkt,
          }),
        );

    const cachedTickets = getCachedRawTicketRecords();
    const enriched = cachedTickets
      ? joinTicketContextToCandidates(raw.candidates, cachedTickets)
      : raw.candidates;

    const ranked = rankUmrahPackages(
      enriched,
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
    context?: RpcCallContext,
  ): Promise<PackageVerifyPriceResult> {
    return verifyLivePackagePrice(args, { signal: context?.signal });
  }

  async ticketsSearch(
    args?: TicketsSearchArgs,
    context?: RpcCallContext,
  ): Promise<TicketsSearchOutput> {
    return searchGroupTickets(args ?? {}, { signal: context?.signal });
  }

  async packageVsTicket(
    args: PackageVsTicketArgs,
  ): Promise<PackageVsTicketAnalysis> {
    return evaluatePackageVsTicket(args);
  }

  async packageExport(args: PackageExportArgs): Promise<PackageExportResult> {
    return exportSaerCustomerSheet(args);
  }

  async formatQuote(
    args: FormatQuoteArgs,
    context?: RpcCallContext,
  ): Promise<FormatQuoteResult> {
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
      const tickets = await searchGroupTickets(
        {
          adults: args.adults,
          children: args.childrenWithBed,
          infants: args.infants,
          markupPkr: args.markupPkr,
          markupPercent: args.markupPercent,
          limit: 200,
        },
        { signal: context?.signal },
      );
      const match = tickets.matches.find((t) => t.ticketId === targetId);
      if (!match) {
        throw new Error(
          `Group ticket "${targetId}" not found in current inventory.`,
        );
      }
      return {
        kind: "ticket",
        itemId: targetId,
        message: formatTicketWhatsAppQuote(match, {
          customNote: args.customNote,
        }),
      };
    }

    const resolved = await this.resolveCandidatesByIds(ids, context?.signal);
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
      {
        roomTypes: args.roomType ? [args.roomType] : undefined,
        limit: ids.length,
      },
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
        ? formatMultiUmrahWhatsAppQuote(ranked.matches, {
            customNote: args.customNote,
          })
        : formatUmrahWhatsAppQuote(ranked.matches[0]!, {
            customNote: args.customNote,
          });

    return {
      kind: "umrah",
      itemId: ids[0]!,
      ...(ids.length > 1 ? { itemIds: ids } : {}),
      message,
    };
  }

  async exportAlramlah(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult> {
    const scope: ExportScope = args?.scope ?? "full";
    const todayPkt = args?.todayPkt ?? getTodayPktIsoDate();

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
    const quarantinedItems: QuarantinedSaerItem[] = [];
    const warnings: string[] = [];
    let portalMarkupDetectedPkr: number | undefined;
    let boardFetchedInCall = false;
    let markupFetchedInCall = false;
    let expandedFlightIds: string[] | undefined;
    let deferredFlightIds: string[] | undefined;
    let churnedFlightIds: string[] | undefined;
    let failedFlightIds: string[] | undefined;
    let ticketsComplete = true;
    let rawTicketsForJoin: RawTicketRecord[] | null = getCachedRawTicketRecords();
    let hotelStaysSnapshot: HotelStaysTariffSnapshot | null =
      getCachedHotelStaysTariffs();
    let discountCanary: DiscountCanarySnapshot | null =
      getCachedDiscountCanary();
    let landProbeSid: string | null = null;
    let landProbeExpectedTotal: number | undefined;

    const includeZeroSeats =
      args?.includeZeroSeats ?? args?.packageFilters?.includeZeroSeats ?? true;

    // Resolve scope-specific defaults cleanly without breaking legacy callers
    const wantsTickets =
      scope === "tickets" ||
      scope === "summary" ||
      args?.includeTickets === true ||
      args?.ticketFilters !== undefined;

    const wantsWithFlight =
      explicitIds.length === 0 &&
      scope !== "tickets" &&
      scope !== "land_only" &&
      scope !== "hotel_stays" &&
      args?.includePackages !== false &&
      (scope === "summary" ||
        scope === "deep_flights" ||
        (args?.mode ?? (args?.landSearch ? "without_flight" : "all_flights")) !==
          "without_flight");

    const wantsLandOnly =
      explicitIds.length === 0 &&
      (scope === "land_only" ||
        args?.includeLandOnly === true ||
        args?.mode === "without_flight" ||
        args?.mode === "both");

    const wantsHotelStays =
      scope === "hotel_stays" || args?.includeHotelStays === true;

    const wantsCalculatorCatalog =
      scope === "hotel_stays" ||
      scope === "summary" ||
      args?.includeCalculatorCatalog === true;

    const wantsDiscountCanary =
      args?.includeDiscountCanary === true ||
      (scope === "summary" && args?.includeDiscountCanary !== false);

    // 1. Fetch group tickets FIRST when requested so Phase 1 With-Flight join gets CWB/meal/upstreamRefs for 0 extra calls!
    if (wantsTickets) {
      const wantsTicketRefresh = Boolean(
        args?.ticketFilters?.refresh ?? args?.refresh,
      );
      const rawFetched = await fetchRawAgencyTicketRecords({
        refresh: wantsTicketRefresh,
        refreshMarkup: !markupFetchedInCall && wantsTicketRefresh,
        signal: context?.signal,
      });
      markupFetchedInCall = true;
      rawTicketsForJoin = rawFetched.records;
      ticketsComplete = rawFetched.ticketsComplete;
      warnings.push(...rawFetched.warnings);

      const rankedTix = filterAndRankGroupTickets(
        rawFetched.records,
        {
          ...(args?.ticketFilters ?? {}),
          includeZeroSeats:
            args?.ticketFilters?.includeZeroSeats ?? includeZeroSeats,
          excludeExpired: args?.ticketFilters?.excludeExpired ?? true,
          todayPkt,
          limit: args?.ticketFilters?.limit ?? 0,
        },
        rawFetched.portalMarkupPkr,
      );
      for (const t of rankedTix.matches) tickets.push(t);
      quarantinedItems.push(...rankedTix.quarantinedItems);
      if (portalMarkupDetectedPkr === undefined) {
        portalMarkupDetectedPkr = rawFetched.portalMarkupPkr;
      }
    }

    // 2. Explicit package IDs export
    if (explicitIds.length > 0) {
      const resolved = await this.resolveCandidatesByIds(
        explicitIds,
        context?.signal,
      );
      boardFetchedInCall = true;
      markupFetchedInCall = true;
      const joined = rawTicketsForJoin
        ? joinTicketContextToCandidates(resolved.candidates, rawTicketsForJoin)
        : resolved.candidates;
      const ranked = rankUmrahPackages(
        joined,
        { limit: 0, includeZeroSeats },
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
      portalMarkupDetectedPkr = resolved.portalMarkupUmrahPkr;
    }

    // 3. With-Flight Umrah packages (Summary or Deep Bounded Expansion)
    if (wantsWithFlight) {
      const effectiveExpandAllRows =
        scope === "summary"
          ? false
          : scope === "deep_flights"
            ? true
            : (args?.packageFilters?.expandAllRows ?? args?.expandAllRows);
      const effectiveFlightIds =
        args?.packageFilters?.flightIds ?? args?.flightIds;
      const effectiveMaxFlightsToExpand =
        args?.packageFilters?.maxFlightsToExpand ??
        args?.maxFlightsToExpand ??
        (effectiveExpandAllRows === true ? MAX_FLIGHTS_TO_EXPAND_CAP : undefined);
      const effectiveDedup =
        args?.deduplicatePhysicalFlights ??
        args?.packageFilters?.deduplicatePhysicalFlights ??
        (scope === "deep_flights" || scope === "summary" ? true : false);
      const hasExplicitFlightIds = Boolean(
        effectiveFlightIds && effectiveFlightIds.length > 0,
      );
      const effectiveMinLeadDays =
        args?.minLeadDays ??
        args?.packageFilters?.minLeadDays ??
        (scope === "deep_flights" && !hasExplicitFlightIds ? 2 : 0);

      const isTargetedPhase2 =
        hasExplicitFlightIds && isBoardCacheFresh();

      const searchArgs: PackagesSearchArgs = {
        ...(args ?? {}),
        ...(args?.packageFilters ?? {}),
        includeZeroSeats,
        deduplicatePhysicalFlights: effectiveDedup,
        minLeadDays: effectiveMinLeadDays,
        ...(effectiveExpandAllRows !== undefined
          ? { expandAllRows: effectiveExpandAllRows }
          : {}),
        ...(effectiveFlightIds !== undefined
          ? { flightIds: effectiveFlightIds }
          : {}),
        ...(effectiveMaxFlightsToExpand !== undefined
          ? { maxFlightsToExpand: effectiveMaxFlightsToExpand }
          : {}),
        ...(isTargetedPhase2
          ? {
              refresh: false,
              refreshPerFlight: args?.refreshPerFlight ?? args?.refresh ?? true,
            }
          : {}),
        limit: args?.packageFilters?.limit ?? args?.limit ?? 0,
      };

      const res = await this.packagesSearch(searchArgs, {
        signal: context?.signal,
        refreshBoard: isTargetedPhase2 ? false : args?.refresh,
        refreshMarkup:
          !markupFetchedInCall && (isTargetedPhase2 ? false : Boolean(args?.refresh)),
        todayPkt,
      });
      boardFetchedInCall = true;
      markupFetchedInCall = true;

      if (res.quarantinedItems && res.quarantinedItems.length > 0) {
        quarantinedItems.push(...res.quarantinedItems);
      }
      if (res.deepExpanded) {
        expandedFlightIds = res.expandedFlightIds ?? [];
        deferredFlightIds = res.deferredFlightIds ?? [];
        churnedFlightIds = res.churnedFlightIds ?? [];
        failedFlightIds = res.failedFlightIds ?? [];
        if (deferredFlightIds.length > 0) {
          warnings.push(
            `Deferred ${deferredFlightIds.length} uncached flight(s) beyond single-RPC cap (${MAX_UNCACHED_FLIGHTS_PER_RPC}) to stay well beneath 300s timeout.`,
          );
        }
      }
      for (const m of res.matches) packages.push(m);
      portalMarkupDetectedPkr = res.portalMarkupDetectedPkr;
    }

    // 4. Land-Only Umrah packages (grouped into compact Flight-Matrix cards)
    if (wantsLandOnly) {
      const defaultDepDate = addCalendarDaysIso(todayPkt, 21);
      const defaultRetDate = addCalendarDaysIso(defaultDepDate, 14);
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
          : scope === "land_only" || args?.includeLandOnly === true
            ? {
                landingCity: "Jeddah",
                returnFromCity: "Jeddah",
                departureDate: defaultDepDate,
                returnDate: defaultRetDate,
                makkahNights: 7,
                madinahNights: 7,
                adults: 2,
                childrenWithBed: 0,
                childrenWithoutBed: 0,
                infants: 0,
                isSharing: false,
                rooms: 1,
                limit: 0,
              }
            : null;

      const landArgs = args?.landSearch ?? flatLandInput;
      if (args?.mode === "without_flight" && !landArgs) {
        throw new Error(
          "When mode is 'without_flight', provide landSearch (landingCity, returnFromCity, departureDate, returnDate, makkahNights, madinahNights).",
        );
      }
      if (landArgs) {
        const fetchedLand = await fetchLandPackages(
          {
            landingCity: landArgs.landingCity,
            returnFromCity: landArgs.returnFromCity,
            departureDate: landArgs.departureDate,
            returnDate: landArgs.returnDate,
            makkahNights: landArgs.makkahNights,
            madinahNights: landArgs.madinahNights,
            adults: landArgs.adults,
            childrenWithBed: landArgs.childrenWithBed,
            childrenWithoutBed: landArgs.childrenWithoutBed,
            infants: landArgs.infants,
            isSharing: landArgs.isSharing,
            rooms: landArgs.rooms,
            roomTypes: landArgs.roomTypes,
          },
          {
            refreshMarkup: !markupFetchedInCall && Boolean(args?.refresh),
            useCache: scope === "land_only",
            refresh: Boolean(args?.refresh),
            signal: context?.signal,
          },
        );
        markupFetchedInCall = true;
        const rankedLand = rankUmrahPackages(
          fetchedLand.candidates,
          {
            roomTypes: landArgs.roomTypes,
            maxMakkahDistanceMeters: landArgs.maxMakkahDistanceMeters,
            distanceBandsMeters: landArgs.distanceBandsMeters,
            walkingOnly: landArgs.walkingOnly,
            makkahRoadQuery: landArgs.makkahRoadQuery,
            makkahHotelQuery: landArgs.makkahHotelQuery,
            excludeHotelQuery: landArgs.excludeHotelQuery,
            maxRetailPerAdultPkr: landArgs.maxRetailPerAdultPkr,
            limit: landArgs.limit ?? args?.limit ?? 0,
          },
          PartyCompositionSchema.parse({
            adults: landArgs.adults,
            childrenWithBed: landArgs.childrenWithBed,
            childrenWithoutBed: landArgs.childrenWithoutBed,
            infants: landArgs.infants,
          }),
          MarkupOptionsSchema.parse({
            markupPkr: landArgs.markupPkr ?? 0,
            markupPercent: landArgs.markupPercent ?? 0,
          }),
          fetchedLand.portalMarkupUmrahPkr,
        );
        for (const m of rankedLand.matches) {
          packages.push(m);
          if (!landProbeSid && m.sid) {
            landProbeSid = m.sid;
            landProbeExpectedTotal = m.family.totalSaerNetPkr ?? undefined;
          }
        }
        if (portalMarkupDetectedPkr === undefined) {
          portalMarkupDetectedPkr = fetchedLand.portalMarkupUmrahPkr;
        }
      }
    }

    // 5. 12-hour Contracted Hotel Stays SAR Tariffs (`SG-05`, `SG-12`, `SG-13`)
    if (wantsHotelStays) {
      hotelStaysSnapshot = await fetchHotelStaysTariffs({
        refresh: Boolean(args?.refresh),
        todayPkt,
        signal: context?.signal,
      });
      warnings.push(...hotelStaysSnapshot.warnings);
    }

    // 6. 12-hour Discount & optional Quote Drift Canary (`SG-09`)
    if (wantsDiscountCanary || args?.verifyQuoteCanary === true) {
      discountCanary = await fetchDiscountCanary({
        refresh: Boolean(args?.refresh),
        ...(args?.verifyQuoteCanary && landProbeSid
          ? {
              quoteProbe: {
                sid: landProbeSid,
                expectedBaseTotalPkr: landProbeExpectedTotal,
              },
            }
          : {}),
        signal: context?.signal,
      });
      warnings.push(...discountCanary.warnings);
    }

    // 7. Calculator Catalog Hotels (board metadata + 12h SAR tariffs)
    let calculatorCatalog: AlRamlahVendorSyncCalculatorCatalogV2 | undefined;
    if (wantsCalculatorCatalog) {
      const hotelsMap =
        scope === "hotel_stays" && !isBoardCacheFresh()
          ? {}
          : await getCachedOrLiveBoardHotels({
              refresh: !boardFetchedInCall && Boolean(args?.refresh),
              refreshMarkup: !markupFetchedInCall && Boolean(args?.refresh),
              signal: context?.signal,
            });
      calculatorCatalog = {
        hotels: mapBoardHotelsToCalculatorCatalog(
          hotelsMap,
          hotelStaysSnapshot?.hotels,
        ),
      };
    }

    // 8. Build v2.1 reconciliation & churn metadata
    const churnedExternalIds = (churnedFlightIds ?? []).map(
      (fid) => `saer:flight:${fid}`,
    );
    const failedIds = (failedFlightIds ?? []).map(
      (fid) => `saer:flight:${fid}`,
    );

    const groupByMatrix =
      scope === "summary" || scope === "deep_flights" || scope === "land_only"
        ? (args?.groupByFlightMatrix ?? true)
        : args?.groupByFlightMatrix === true;

    const cooldown = readSaerCooldownState();
    const authHealth = this.buildAuthHealthSnapshot(cooldown, {
      authenticated: true,
    });

    const initialPayload = buildAlRamlahVendorSyncV2_1({
      packages,
      tickets,
      portalMarkupDetectedPkr,
      rawAlreadyNet: isSaerRawAlreadyNet(),
      todayPkt,
      groupByFlightMatrix: groupByMatrix,
      deduplicatePhysicalFlights:
        args?.deduplicatePhysicalFlights ??
        (scope === "summary" || scope === "deep_flights"),
      authHealth,
      discountCanary,
      hotelStaysSnapshot,
      churnedExternalIds,
      failedIds,
      quarantinedItems,
      warnings,
      ...(calculatorCatalog ? { calculatorCatalog } : {}),
    });

    // Attach scope-accurate reconciliation flags (`SG-04`, `SG-10`)
    let reconciliation: AlRamlahVendorSyncReconciliationV2 | undefined;
    if (scope === "summary") {
      reconciliation = {
        activePackageRefs: initialPayload.packages.map(
          (p) => p.vendorExternalRef,
        ),
        activeTicketRefs: initialPayload.tickets.map((t) => t.vendorExternalRef),
        scopeComplete: ticketsComplete,
        reconcileWithFlight: true,
        reconcileLandOnly: false,
        reconcileTickets: ticketsComplete,
        pagination: {
          page: 1,
          pageSize: 1000,
          totalPages: 1,
          paginationReliable: false,
          total: initialPayload.tickets.length,
        },
      };
    } else if (scope === "tickets") {
      reconciliation = {
        activeTicketRefs: initialPayload.tickets.map((t) => t.vendorExternalRef),
        scopeComplete: ticketsComplete,
        reconcileWithFlight: false,
        reconcileLandOnly: false,
        reconcileTickets: ticketsComplete,
        pagination: {
          page: 1,
          pageSize: 1000,
          totalPages: 1,
          paginationReliable: false,
          total: initialPayload.tickets.length,
        },
      };
    } else if (scope === "land_only") {
      reconciliation = {
        activePackageRefs: initialPayload.packages.map(
          (p) => p.vendorExternalRef,
        ),
        scopeComplete: true,
        reconcileWithFlight: false,
        reconcileLandOnly: true,
        reconcileTickets: false,
      };
    } else if (scope === "deep_flights") {
      reconciliation = {
        scopeComplete: false,
        reconcileWithFlight: false,
        reconcileLandOnly: false,
        reconcileTickets: false,
      };
    }

    const payload: AlRamlahVendorSyncPayloadV2_1 = reconciliation
      ? { ...initialPayload, reconciliation }
      : initialPayload;

    const totalHotelOptionsCount = payload.packages.reduce(
      (sum, pkg) => sum + (pkg.hotelOptions?.length ?? 1),
      0,
    );

    const uniqueWarnings = [...new Set(warnings)];

    return {
      exportedAtPkt: formatPktTimestamp(),
      scope,
      packageCount: payload.packages.length,
      totalHotelOptionsCount,
      ticketCount: payload.tickets.length,
      ...(expandedFlightIds !== undefined ? { expandedFlightIds } : {}),
      ...(deferredFlightIds !== undefined ? { deferredFlightIds } : {}),
      ...(churnedExternalIds.length > 0 ? { churnedExternalIds } : {}),
      ...(failedFlightIds !== undefined ? { failedFlightIds } : {}),
      quarantinedCount: payload.quarantinedItems?.length ?? 0,
      ...(quarantinedItems.length > 0 ? { quarantinedItems } : {}),
      ...(hotelStaysSnapshot?.hotelTariffHash
        ? { hotelTariffHash: hotelStaysSnapshot.hotelTariffHash }
        : {}),
      ticketsComplete,
      ...(uniqueWarnings.length > 0 ? { warnings: uniqueWarnings } : {}),
      payload,
    };
  }

  async exportSummary(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult> {
    return this.exportAlramlah({ ...(args ?? {}), scope: "summary" }, context);
  }

  async exportDeepFlights(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult> {
    return this.exportAlramlah(
      { ...(args ?? {}), scope: "deep_flights" },
      context,
    );
  }

  async exportTickets(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult> {
    return this.exportAlramlah({ ...(args ?? {}), scope: "tickets" }, context);
  }

  async exportLandPackages(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult> {
    return this.exportAlramlah({ ...(args ?? {}), scope: "land_only" }, context);
  }

  async exportHotelStays(
    args?: ExportAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<ExportAlramlahResult> {
    return this.exportAlramlah(
      { ...(args ?? {}), scope: "hotel_stays" },
      context,
    );
  }

  async pushAlramlah(
    args?: PushAlramlahArgs,
    context?: RpcCallContext,
  ): Promise<PushAlramlahResult> {
    const exported = await this.exportAlramlah(args, context);
    const pushed = await pushAlRamlahVendorSync(exported.payload);
    return {
      ...pushed,
      exportedAtPkt: exported.exportedAtPkt,
    };
  }
}
