import { z } from "zod";

export const RoomTypeSchema = z.enum([
  "sharing",
  "quint",
  "quad",
  "triple",
  "double",
]);
export type RoomType = z.infer<typeof RoomTypeSchema>;

export const MixedRoomAllocationSchema = z.object({
  sharing: z.number().int().min(0).optional(),
  quint: z.number().int().min(0).optional(),
  quad: z.number().int().min(0).optional(),
  triple: z.number().int().min(0).optional(),
  double: z.number().int().min(0).optional(),
});
export type MixedRoomAllocation = z.infer<typeof MixedRoomAllocationSchema>;

/**
 * Confirmed Decision 4 (`E-069`): SAER.PK API prices default to net (`true`);
 * set `SAER_RAW_ALREADY_NET=false` or `0` to strip active portal markup cleanly.
 */
export function isSaerRawAlreadyNet(): boolean {
  const raw = process.env.SAER_RAW_ALREADY_NET?.trim().toLowerCase();
  if (raw === "false" || raw === "0") return false;
  return true;
}

export const PartyCompositionSchema = z.object({
  adults: z.number().int().min(1).default(1),
  childrenWithBed: z.number().int().min(0).default(0),
  childrenWithoutBed: z.number().int().min(0).default(0),
  infants: z.number().int().min(0).default(0),
});
export type PartyComposition = z.infer<typeof PartyCompositionSchema>;

export const MarkupOptionsSchema = z.object({
  markupPkr: z.number().min(0).default(0),
  markupPercent: z.number().min(0).max(100).default(0),
  minMarginPkr: z.number().min(0).optional(),
  makkahZiyaratPkr: z.number().min(0).default(0),
  madinahZiyaratPkr: z.number().min(0).default(0),
});
export type MarkupOptions = z.infer<typeof MarkupOptionsSchema>;

export interface NormalizedPriceTier {
  roomType: RoomType;
  portalDisplayPkr: number | null;
  portalMarkupStrippedPkr: number;
  saerNetPkr: number | null;
  retailPerAdultPkr: number | null;
  marginPerAdultPkr: number | null;
  status: "priced" | "on_request";
}

export interface FamilyQuoteBreakdown {
  billableSeats: number;
  bedOccupants: number;
  adults: number;
  childrenWithBed: number;
  childrenWithoutBed: number;
  childWithoutBedFareStatus?: "not_applicable" | "priced" | "tbc";
  childWithoutBedNote?: string | null;
  infants: number;
  infantNetPkr?: number | null;
  infantRetailPkr?: number | null;
  infantFareStatus?: "not_applicable" | "priced" | "tbc";
  infantNote: string | null;
  ziyaratPerTravellerPkr: number;
  totalSaerNetPkr: number | null;
  totalRetailPkr: number | null;
  totalMarginPkr: number | null;
  meetsMinMargin: boolean;
}

export interface MixedRoomQuoteBreakdown {
  allocation: Partial<Record<RoomType, number>>;
  totalGuests: number;
  totalSaerNetPkr: number | null;
  totalRetailPkr: number | null;
  totalMarginPkr: number | null;
  missingTiers: RoomType[];
}

const ROOM_BEDS: Record<RoomType, number> = {
  sharing: 1,
  quint: 5,
  quad: 4,
  triple: 3,
  double: 2,
};

/**
 * Strips any active SAER.PK `Profile > Markup` (CONST-DOM-01) so Al Ramlah retail pricing
 * is always computed cleanly on true `saerNetPkr` with zero double-markup.
 * Missing or `<= 0` prices remain `null` ("On Request").
 */
export function normalizeSaerTierPrice(
  roomType: RoomType,
  rawPortalPricePkr: number | null | undefined,
  activePortalMarkupPkr: number,
  markup: Pick<MarkupOptions, "markupPkr" | "markupPercent">,
  rawAlreadyNet: boolean = isSaerRawAlreadyNet(),
): NormalizedPriceTier {
  if (
    rawPortalPricePkr === null ||
    rawPortalPricePkr === undefined ||
    !Number.isFinite(rawPortalPricePkr) ||
    rawPortalPricePkr <= 0
  ) {
    return {
      roomType,
      portalDisplayPkr: null,
      portalMarkupStrippedPkr: 0,
      saerNetPkr: null,
      retailPerAdultPkr: null,
      marginPerAdultPkr: null,
      status: "on_request",
    };
  }

  const portalMarkup = Math.max(0, Math.round(activePortalMarkupPkr));
  const saerNetPkr = rawAlreadyNet
    ? Math.round(rawPortalPricePkr)
    : Math.max(0, Math.round(rawPortalPricePkr - portalMarkup));
  const portalDisplayPkr = rawAlreadyNet
    ? Math.round(rawPortalPricePkr + portalMarkup)
    : Math.round(rawPortalPricePkr);

  const percentAddon =
    markup.markupPercent > 0
      ? Math.round((saerNetPkr * markup.markupPercent) / 100)
      : 0;
  const marginPerAdultPkr = Math.round(markup.markupPkr) + percentAddon;
  const retailPerAdultPkr = saerNetPkr + marginPerAdultPkr;

  return {
    roomType,
    portalDisplayPkr,
    portalMarkupStrippedPkr: rawAlreadyNet ? 0 : portalMarkup,
    saerNetPkr,
    retailPerAdultPkr,
    marginPerAdultPkr,
    status: "priced",
  };
}

/**
 * Unified infant retail markup helper aligned with `web/lib/domain/vendor-sync.ts` (`Spec 0064` AC-5).
 * - Returns `null` when `infantNetPkr` is null, non-finite, or `<= 0` ("TBC" / unpriced).
 * - Returns `Math.round(infantNetPkr)` when both `markupPkr` and `markupPercent` are `0` / unset.
 * - When positive markup is applied:
 *   - `markupPercent > 0`: `net + Math.max(2500, Math.round(net * pct / 100))`
 *   - `markupPkr > 0`: `net + Math.max(2500, Math.round(flat * 0.25))`
 */
export function computeInfantRetailPricePkr(
  infantNetPkr: number | null | undefined,
  markup: Pick<MarkupOptions, "markupPkr" | "markupPercent">,
): number | null {
  if (
    infantNetPkr === null ||
    infantNetPkr === undefined ||
    !Number.isFinite(infantNetPkr) ||
    infantNetPkr <= 0
  ) {
    return null;
  }
  const net = Math.round(infantNetPkr);
  const pct = Number.isFinite(markup.markupPercent)
    ? Math.max(0, markup.markupPercent)
    : 0;
  const flat = Number.isFinite(markup.markupPkr)
    ? Math.max(0, markup.markupPkr)
    : 0;

  if (pct === 0 && flat === 0) {
    return net;
  }
  if (pct > 0) {
    return net + Math.max(2_500, Math.round((net * pct) / 100));
  }
  return net + Math.max(2_500, Math.round(flat * 0.25));
}

/**
 * Computes Haramain family totals per CONST-DOM-02.
 * Never bills missing/unpriced `childWithoutBed` at 100% full adult rate (`MCP-14`).
 */
export function computeFamilyTotals(
  tier: NormalizedPriceTier,
  party: PartyComposition,
  options?: {
    childWithoutBedNetPkr?: number | null;
    infantNetPkr?: number | null;
    markupPkr?: number;
    markupPercent?: number;
    makkahZiyaratPkr?: number;
    madinahZiyaratPkr?: number;
    minMarginPkr?: number;
    infantFarePending?: boolean;
  },
): FamilyQuoteBreakdown {
  const billableSeats =
    party.adults + party.childrenWithBed + party.childrenWithoutBed;
  const bedOccupants = party.adults + party.childrenWithBed;
  const ziyaratPerTravellerPkr =
    Math.round(options?.makkahZiyaratPkr ?? 0) +
    Math.round(options?.madinahZiyaratPkr ?? 0);

  const hasValidInfantNet =
    options?.infantNetPkr !== undefined &&
    options.infantNetPkr !== null &&
    Number.isFinite(options.infantNetPkr) &&
    options.infantNetPkr > 0;
  const infantNetPkr = hasValidInfantNet ? Math.round(options.infantNetPkr!) : null;
  const infantRetailPkr = computeInfantRetailPricePkr(infantNetPkr, {
    markupPkr: options?.markupPkr ?? 0,
    markupPercent: options?.markupPercent ?? 0,
  });
  const infantFareStatus: "not_applicable" | "priced" | "tbc" =
    party.infants <= 0
      ? "not_applicable"
      : infantRetailPkr !== null
        ? "priced"
        : "tbc";

  const infantNote =
    party.infants > 0
      ? infantRetailPkr !== null
        ? `${party.infants} infant(s): 0 seats/0 beds — Infant fare PKR ${infantRetailPkr.toLocaleString("en-US")} each`
        : options?.infantFarePending !== false
          ? `${party.infants} infant(s): 0 seats/0 beds — Infant fare TBC (quoted by SAER.PK desk on confirmation)`
          : `${party.infants} infant(s): 0 seats/0 beds — Infant fare quoted separately at net`
      : null;

  const hasValidCwbNet =
    options?.childWithoutBedNetPkr !== undefined &&
    options.childWithoutBedNetPkr !== null &&
    Number.isFinite(options.childWithoutBedNetPkr) &&
    options.childWithoutBedNetPkr > 0;
  const childNoBedNet = hasValidCwbNet
    ? Math.round(options.childWithoutBedNetPkr!)
    : null;
  const childWithoutBedFareStatus: "not_applicable" | "priced" | "tbc" =
    party.childrenWithoutBed <= 0
      ? "not_applicable"
      : childNoBedNet !== null
        ? "priced"
        : "tbc";
  const childWithoutBedNote =
    childWithoutBedFareStatus === "tbc"
      ? `${party.childrenWithoutBed} child(ren) without bed: CWB fare TBC (not charged at full adult rate)`
      : null;

  if (
    tier.saerNetPkr === null ||
    tier.retailPerAdultPkr === null ||
    tier.marginPerAdultPkr === null
  ) {
    return {
      billableSeats,
      bedOccupants,
      ...party,
      childWithoutBedFareStatus,
      childWithoutBedNote,
      infantNetPkr,
      infantRetailPkr,
      infantFareStatus,
      infantNote,
      ziyaratPerTravellerPkr,
      totalSaerNetPkr: null,
      totalRetailPkr: null,
      totalMarginPkr: null,
      meetsMinMargin: false,
    };
  }

  const meetsMinMargin =
    options?.minMarginPkr === undefined
      ? true
      : tier.marginPerAdultPkr >= options.minMarginPkr;

  // Never silently charge missing/null childWithoutBed at 100% full adult rate
  if (party.childrenWithoutBed > 0 && childNoBedNet === null) {
    return {
      billableSeats,
      bedOccupants,
      ...party,
      childWithoutBedFareStatus,
      childWithoutBedNote,
      infantNetPkr,
      infantRetailPkr,
      infantFareStatus,
      infantNote,
      ziyaratPerTravellerPkr,
      totalSaerNetPkr: null,
      totalRetailPkr: null,
      totalMarginPkr: null,
      meetsMinMargin,
    };
  }

  const infantTotalNetPkr =
    party.infants > 0 && infantNetPkr !== null ? party.infants * infantNetPkr : 0;
  const infantTotalRetailPkr =
    party.infants > 0 && infantRetailPkr !== null
      ? party.infants * infantRetailPkr
      : 0;
  const infantTotalMarginPkr = infantTotalRetailPkr - infantTotalNetPkr;

  const totalSaerNetPkr =
    bedOccupants * tier.saerNetPkr +
    party.childrenWithoutBed * (childNoBedNet ?? 0) +
    billableSeats * ziyaratPerTravellerPkr +
    infantTotalNetPkr;

  const totalMarginPkr =
    billableSeats * tier.marginPerAdultPkr + infantTotalMarginPkr;
  const totalRetailPkr = totalSaerNetPkr + totalMarginPkr;

  return {
    billableSeats,
    bedOccupants,
    ...party,
    childWithoutBedFareStatus,
    childWithoutBedNote,
    infantNetPkr,
    infantRetailPkr,
    infantFareStatus,
    infantNote,
    ziyaratPerTravellerPkr,
    totalSaerNetPkr,
    totalRetailPkr,
    totalMarginPkr,
    meetsMinMargin,
  };
}

/**
 * Computes exact totals for mixed-room family allocations (e.g., 1 Triple + 1 Double = 5 guests).
 */
export function computeMixedRoomTotals(
  tiers: Partial<Record<RoomType, NormalizedPriceTier>>,
  allocation: MixedRoomAllocation,
  ziyaratPerTravellerPkr: number = 0,
): MixedRoomQuoteBreakdown {
  const missingTiers: RoomType[] = [];
  let totalGuests = 0;
  let totalSaerNetPkr = 0;
  let totalRetailPkr = 0;
  let totalMarginPkr = 0;

  for (const rt of ["sharing", "quint", "quad", "triple", "double"] as const) {
    const count = allocation[rt] ?? 0;
    if (count <= 0) continue;
    const guests = count * ROOM_BEDS[rt];
    totalGuests += guests;
    const tier = tiers[rt];
    if (
      !tier ||
      tier.saerNetPkr === null ||
      tier.retailPerAdultPkr === null ||
      tier.marginPerAdultPkr === null
    ) {
      missingTiers.push(rt);
      continue;
    }
    totalSaerNetPkr += guests * (tier.saerNetPkr + ziyaratPerTravellerPkr);
    totalMarginPkr += guests * tier.marginPerAdultPkr;
    totalRetailPkr += guests * (tier.retailPerAdultPkr + ziyaratPerTravellerPkr);
  }

  return {
    allocation,
    totalGuests,
    totalSaerNetPkr: missingTiers.length === 0 ? totalSaerNetPkr : null,
    totalRetailPkr: missingTiers.length === 0 ? totalRetailPkr : null,
    totalMarginPkr: missingTiers.length === 0 ? totalMarginPkr : null,
    missingTiers,
  };
}
