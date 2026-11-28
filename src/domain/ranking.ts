import {
  classifyTimeWindow,
  getIsoWeekday,
  matchesAirlineQuery,
  matchesCityQuery,
  matchesRoadQuery,
  matchesRoutePattern,
  normalizeCityCode,
  parseDirectionalBaggage,
  parseHotelStars,
  type TimeWindow,
  type WeekdayShort,
} from "./aliases.js";
import {
  computeFamilyTotals,
  computeMixedRoomTotals,
  normalizeSaerTierPrice,
  type FamilyQuoteBreakdown,
  type MarkupOptions,
  type MixedRoomAllocation,
  type MixedRoomQuoteBreakdown,
  type NormalizedPriceTier,
  type PartyComposition,
  type RoomType,
} from "./pricing.js";

export interface EnrichedHotelLeg {
  name: string;
  city: string;
  nights: number;
  distanceMeters: number | null;
  walkingTimeMinutes: number | null;
  road: string | null;
  address: string | null;
  hotelType: string | null;
  shuttle: boolean | null;
  code: string | null;
  googleMapsUrl: string | null;
  contactNumber: string | null;
}

export interface NormalizedUmrahOption {
  packageId: string;
  flightId: string;
  packageName: string;
  mode: "all_flights" | "without_flight";
  airline: string;
  airlineCode: string;
  flightNumberOut: string;
  flightNumberReturn: string | null;
  flightType: string;
  departureCity: string;
  departureAirportCode: string;
  arrivalCity: string;
  arrivalAirportCode: string;
  returnAirportOriginCode: string | null;
  returnAirportDestCode: string | null;
  routeSummary: string;
  departureDate: string;
  departureDatetime: string;
  arrivalDatetime?: string | null;
  returnDate: string | null;
  returnDatetime: string | null;
  returnArrivalDatetime?: string | null;
  baggageOutbound: string | null;
  baggageReturn: string | null;
  outboundBaggageKg?: number | null;
  returnBaggageKg?: number | null;
  isTwoPieceBaggage?: boolean;
  mealIncluded?: boolean | null;
  includesTransport?: boolean;
  seatsAvailable: number;
  lowSeatWarning: boolean;
  packageDays: number;
  numNights: number;
  makkahNights: number;
  madinahNights: number;
  infantFarePending: boolean;
  hotels: EnrichedHotelLeg[];
  makkahHotelName: string | null;
  makkahHotelType?: string | null;
  makkahStars?: number | null;
  makkahDistanceMeters: number | null;
  makkahShuttle: boolean | null;
  makkahRoad: string | null;
  madinahHotelName: string | null;
  madinahHotelType?: string | null;
  madinahStars?: number | null;
  madinahDistanceMeters: number | null;
  madinahShuttle: boolean | null;
  madinahRoad: string | null;
  tiers: Record<RoomType, NormalizedPriceTier>;
  quintNetPkr?: number | null;
  childWithoutBedNetPkr?: number | null;
  infantNetPkr?: number | null;
  matchedRoomType: RoomType;
  matchedRoomTypes: RoomType[];
  distanceBandLabel: string | null;
  selectedTier: NormalizedPriceTier;
  family: FamilyQuoteBreakdown;
  mixedRoomQuote?: MixedRoomQuoteBreakdown;
}

export interface PackageFilterCriteria {
  origin?: string;
  origins?: string[];
  landingCity?: string;
  routePattern?: string;
  airline?: string;
  airlines?: string[];
  departureDateFrom?: string;
  departureDateTo?: string;
  returnDateTo?: string;
  minDays?: number;
  maxDays?: number;
  minNights?: number;
  maxNights?: number;
  minMakkahNights?: number;
  minMadinahNights?: number;
  firstCity?: "Makkah" | "Madinah";
  roomTypes?: RoomType[];
  mixedRoomAllocation?: MixedRoomAllocation;
  maxMakkahDistanceMeters?: number;
  maxMadinahDistanceMeters?: number;
  distanceBandsMeters?: number[];
  walkingOnly?: boolean;
  madinahWalkingOnly?: boolean;
  minMakkahStars?: number;
  makkahHotelTypes?: string[];
  makkahRoadQuery?: string;
  madinahRoadQuery?: string;
  makkahHotelQuery?: string;
  madinahHotelQuery?: string;
  excludeHotelQuery?: string;
  maxRetailPerAdultPkr?: number;
  minRetailPerAdultPkr?: number;
  maxSaerNetPerAdultPkr?: number;
  directOnly?: boolean;
  minBaggageKg?: number;
  minOutboundBaggageKg?: number;
  minReturnBaggageKg?: number;
  twoPieceBaggageOnly?: boolean;
  departureTimeWindow?: TimeWindow;
  departureWeekdays?: WeekdayShort[];
  excludeLateNightReturn?: boolean;
  infantPricedOnly?: boolean;
  groupByFlight?: boolean;
  sortBy?: "cheapest" | "closest_makkah" | "earliest_departure" | "most_seats";
  limit?: number;
}

export interface NearMissItem {
  packageId: string;
  airline: string;
  departureDate: string;
  departureAirportCode: string;
  makkahHotelName: string | null;
  makkahDistanceMeters: number | null;
  retailPerAdultPkr: number | null;
  seatsAvailable: number;
  reasons: string[];
}

export interface DistanceBandSummary {
  label: string;
  minMeters: number;
  maxMeters: number;
  count: number;
  packageIds: string[];
}

export interface FlightGroupedPackages {
  flightId: string;
  airline: string;
  airlineCode: string;
  routeSummary: string;
  departureDate: string;
  returnDate: string | null;
  packageDays: number;
  numNights: number;
  seatsAvailable: number;
  baggageOutbound: string | null;
  matchedCount: number;
  cheapestRetailPkr: number | null;
  packages: NormalizedUmrahOption[];
}

export interface RankedPackagesOutput {
  totalEvaluated: number;
  matchedCount: number;
  matches: NormalizedUmrahOption[];
  nearMisses: NearMissItem[];
  distanceBands?: DistanceBandSummary[];
  groupedByFlight?: FlightGroupedPackages[];
}

export interface RawPackageCandidate {
  packageId: string;
  flightId: string;
  packageName: string;
  mode: "all_flights" | "without_flight";
  airline: string;
  airlineCode: string;
  flightNumberOut: string;
  flightNumberReturn: string | null;
  flightType: string;
  departureCity: string;
  departureAirportCode: string;
  arrivalCity: string;
  arrivalAirportCode: string;
  returnAirportOriginCode?: string | null;
  returnAirportDestCode?: string | null;
  departureDate: string;
  departureDatetime: string;
  arrivalDatetime?: string | null;
  returnDate: string | null;
  returnDatetime: string | null;
  returnArrivalDatetime?: string | null;
  baggageOutbound: string | null;
  baggageReturn: string | null;
  mealIncluded?: boolean | null;
  includesTransport?: boolean;
  seatsAvailable: number;
  packageDays: number;
  numNights: number;
  infantFarePending: boolean;
  hotels: EnrichedHotelLeg[];
  rawPrices: Partial<Record<RoomType, number | null>>;
  quintNetPkr?: number | null;
  childWithoutBedNetPkr?: number | null;
  infantNetPkr?: number | null;
  rawAlreadyNet: boolean;
}

function summarizeCityHotels(
  hotels: EnrichedHotelLeg[],
  cityMatcher: RegExp,
): {
  name: string | null;
  hotelType: string | null;
  stars: number | null;
  distanceMeters: number | null;
  road: string | null;
  address: string | null;
  shuttle: boolean | null;
  nights: number;
} {
  const legs = hotels.filter((h) => cityMatcher.test(h.city));
  if (legs.length === 0) {
    return {
      name: null,
      hotelType: null,
      stars: null,
      distanceMeters: null,
      road: null,
      address: null,
      shuttle: null,
      nights: 0,
    };
  }
  const nights = legs.reduce((acc, l) => acc + l.nights, 0);
  const first = legs[0]!;
  return {
    name: first.name,
    hotelType: first.hotelType,
    stars: parseHotelStars(first.hotelType),
    distanceMeters: first.distanceMeters,
    road: first.road,
    address: first.address,
    shuttle: first.shuttle,
    nights,
  };
}

function matchesDurationRange(
  packageDays: number,
  numNights: number,
  minDays?: number,
  maxDays?: number,
): boolean {
  // SAER.PK often reports package_days: 21 alongside num_days: 20 (nights)
  const dayMeasures = [packageDays, numNights, numNights + 1];
  if (minDays !== undefined && !dayMeasures.some((d) => d >= minDays)) {
    return false;
  }
  if (maxDays !== undefined && !dayMeasures.some((d) => d <= maxDays)) {
    return false;
  }
  return true;
}

export function rankUmrahPackages(
  candidates: RawPackageCandidate[],
  criteria: PackageFilterCriteria,
  party: PartyComposition,
  markup: MarkupOptions,
  activePortalMarkupPkr: number,
): RankedPackagesOutput {
  const requestedRooms: RoomType[] =
    criteria.roomTypes && criteria.roomTypes.length > 0
      ? criteria.roomTypes
      : ["sharing", "quad", "triple", "double"];

  const sortedBands = criteria.distanceBandsMeters
    ? [...new Set(criteria.distanceBandsMeters.filter((n) => n > 0))].sort((a, b) => a - b)
    : [];

  const effectiveMaxMakkahDistance =
    criteria.maxMakkahDistanceMeters ??
    (sortedBands.length > 0 ? sortedBands[sortedBands.length - 1] : undefined);

  const matches: NormalizedUmrahOption[] = [];
  const nearMisses: NearMissItem[] = [];

  for (const c of candidates) {
    const tiers: Record<RoomType, NormalizedPriceTier> = {
      sharing: normalizeSaerTierPrice("sharing", c.rawPrices.sharing, activePortalMarkupPkr, markup, c.rawAlreadyNet),
      quad: normalizeSaerTierPrice("quad", c.rawPrices.quad, activePortalMarkupPkr, markup, c.rawAlreadyNet),
      triple: normalizeSaerTierPrice("triple", c.rawPrices.triple, activePortalMarkupPkr, markup, c.rawAlreadyNet),
      double: normalizeSaerTierPrice("double", c.rawPrices.double, activePortalMarkupPkr, markup, c.rawAlreadyNet),
    };

    const makkah = summarizeCityHotels(c.hotels, /makkah|mecca/i);
    const madinah = summarizeCityHotels(c.hotels, /madinah|madina|medina/i);

    const outOrig = normalizeCityCode(c.departureAirportCode || c.departureCity);
    const outDest = normalizeCityCode(c.arrivalAirportCode || c.arrivalCity);
    const retOrig = c.returnAirportOriginCode ? normalizeCityCode(c.returnAirportOriginCode) : outDest;
    const retDest = c.returnAirportDestCode ? normalizeCityCode(c.returnAirportDestCode) : outOrig;
    const routeSummary =
      c.mode === "without_flight"
        ? `LAND (${outDest})`
        : retOrig === outDest
          ? `${outOrig}-${outDest}-${retDest}`
          : `${outOrig}-${outDest}/${retOrig}-${retDest}`;

    // Hard structural filters
    if (
      criteria.routePattern &&
      !matchesRoutePattern(outOrig, outDest, retOrig, retDest, criteria.routePattern)
    ) {
      continue;
    }

    const originList = [
      ...(criteria.origin ? [criteria.origin] : []),
      ...(criteria.origins ?? []),
    ];
    if (
      originList.length > 0 &&
      !originList.some(
        (o) => matchesCityQuery(outOrig, o) || matchesCityQuery(c.departureCity, o),
      )
    ) {
      continue;
    }

    if (
      criteria.landingCity &&
      !matchesCityQuery(outDest, criteria.landingCity) &&
      !matchesCityQuery(c.arrivalCity, criteria.landingCity)
    ) {
      continue;
    }

    const airlineList = [
      ...(criteria.airline ? [criteria.airline] : []),
      ...(criteria.airlines ?? []),
    ];
    if (
      airlineList.length > 0 &&
      !airlineList.some((a) => matchesAirlineQuery(c.airlineCode, c.airline, a))
    ) {
      continue;
    }

    if (criteria.departureDateFrom && c.departureDate < criteria.departureDateFrom) {
      continue;
    }
    if (criteria.departureDateTo && c.departureDate > criteria.departureDateTo) {
      continue;
    }
    if (criteria.returnDateTo && c.returnDate && c.returnDate > criteria.returnDateTo) {
      continue;
    }
    if (!matchesDurationRange(c.packageDays, c.numNights, criteria.minDays, criteria.maxDays)) {
      continue;
    }
    if (criteria.minNights !== undefined && c.numNights < criteria.minNights) {
      continue;
    }
    if (criteria.maxNights !== undefined && c.numNights > criteria.maxNights) {
      continue;
    }
    if (criteria.minMakkahNights !== undefined && makkah.nights < criteria.minMakkahNights) {
      continue;
    }
    if (criteria.minMadinahNights !== undefined && madinah.nights < criteria.minMadinahNights) {
      continue;
    }
    if (criteria.firstCity) {
      const firstLegCity = c.hotels[0]?.city ?? "";
      if (!new RegExp(criteria.firstCity, "i").test(firstLegCity)) continue;
    }
    if (criteria.directOnly && !/non[-\s]?stop|direct/i.test(c.flightType)) {
      continue;
    }

    const bagOut = parseDirectionalBaggage(c.baggageOutbound);
    const bagRet = c.baggageReturn ? parseDirectionalBaggage(c.baggageReturn) : bagOut;
    const outboundBaggageKg = bagOut.outboundKg;
    const returnBaggageKg = bagRet.returnKg ?? bagOut.returnKg;
    const isTwoPieceBaggage = bagOut.isTwoPiece || bagRet.isTwoPiece;

    const requiredOutKg = criteria.minOutboundBaggageKg ?? criteria.minBaggageKg;
    if (requiredOutKg !== undefined && (outboundBaggageKg === null || outboundBaggageKg < requiredOutKg)) {
      continue;
    }
    if (
      criteria.minReturnBaggageKg !== undefined &&
      (returnBaggageKg === null || returnBaggageKg < criteria.minReturnBaggageKg)
    ) {
      continue;
    }
    if (criteria.twoPieceBaggageOnly && !isTwoPieceBaggage) {
      continue;
    }
    if (criteria.departureTimeWindow) {
      const win = classifyTimeWindow(c.departureDatetime);
      if (win !== criteria.departureTimeWindow) continue;
    }
    if (criteria.departureWeekdays && criteria.departureWeekdays.length > 0) {
      const wd = getIsoWeekday(c.departureDate);
      if (!wd || !criteria.departureWeekdays.includes(wd)) continue;
    }
    if (criteria.excludeLateNightReturn) {
      const retWin = classifyTimeWindow(c.returnDatetime);
      if (retWin === "night") continue;
    }
    if (criteria.infantPricedOnly && c.infantFarePending) {
      continue;
    }

    // Hotel, star/category & road filters
    if (
      criteria.minMakkahStars !== undefined &&
      (makkah.stars === null || makkah.stars < criteria.minMakkahStars)
    ) {
      continue;
    }
    if (criteria.makkahHotelTypes && criteria.makkahHotelTypes.length > 0) {
      const ht = (makkah.hotelType ?? "").trim().toUpperCase();
      if (!criteria.makkahHotelTypes.some((wanted) => ht === wanted.trim().toUpperCase())) {
        continue;
      }
    }
    if (
      criteria.makkahHotelQuery &&
      !(makkah.name ?? "").toLowerCase().includes(criteria.makkahHotelQuery.toLowerCase())
    ) {
      continue;
    }
    if (
      criteria.madinahHotelQuery &&
      !(madinah.name ?? "").toLowerCase().includes(criteria.madinahHotelQuery.toLowerCase())
    ) {
      continue;
    }
    if (criteria.excludeHotelQuery) {
      const q = criteria.excludeHotelQuery.toLowerCase();
      if (c.hotels.some((h) => h.name.toLowerCase().includes(q))) continue;
    }
    if (
      criteria.makkahRoadQuery &&
      !matchesRoadQuery(makkah.road, makkah.address, criteria.makkahRoadQuery)
    ) {
      continue;
    }
    if (
      criteria.madinahRoadQuery &&
      !matchesRoadQuery(madinah.road, madinah.address, criteria.madinahRoadQuery)
    ) {
      continue;
    }

    // Evaluate EVERY requested room tier against budget & margin (Spec 0007 AC-3)
    const passingRooms: NormalizedPriceTier[] = [];
    for (const rt of requestedRooms) {
      const t = tiers[rt];
      if (t.retailPerAdultPkr === null || t.saerNetPkr === null || t.marginPerAdultPkr === null) {
        continue;
      }
      if (
        criteria.maxRetailPerAdultPkr !== undefined &&
        t.retailPerAdultPkr > criteria.maxRetailPerAdultPkr
      ) {
        continue;
      }
      if (
        criteria.minRetailPerAdultPkr !== undefined &&
        t.retailPerAdultPkr < criteria.minRetailPerAdultPkr
      ) {
        continue;
      }
      if (
        criteria.maxSaerNetPerAdultPkr !== undefined &&
        t.saerNetPkr > criteria.maxSaerNetPerAdultPkr
      ) {
        continue;
      }
      if (markup.minMarginPkr !== undefined && t.marginPerAdultPkr < markup.minMarginPkr) {
        continue;
      }
      passingRooms.push(t);
    }

    passingRooms.sort(
      (a, b) => (a.retailPerAdultPkr ?? Infinity) - (b.retailPerAdultPkr ?? Infinity),
    );

    const cheapestPriced = requestedRooms
      .map((rt) => tiers[rt])
      .filter((t) => t.retailPerAdultPkr !== null)
      .sort((a, b) => (a.retailPerAdultPkr ?? Infinity) - (b.retailPerAdultPkr ?? Infinity))[0];

    const selectedTier = passingRooms[0] ?? cheapestPriced ?? tiers[requestedRooms[0] ?? "sharing"];
    const family = computeFamilyTotals(selectedTier, party, {
      makkahZiyaratPkr: markup.makkahZiyaratPkr,
      madinahZiyaratPkr: markup.madinahZiyaratPkr,
      minMarginPkr: markup.minMarginPkr,
      infantFarePending: c.infantFarePending,
    });

    const failReasons: string[] = [];
    if (passingRooms.length === 0) {
      if (selectedTier.retailPerAdultPkr === null) {
        failReasons.push(`Requested room tier(s) [${requestedRooms.join(", ")}] are On Request`);
      } else if (
        criteria.maxRetailPerAdultPkr !== undefined &&
        selectedTier.retailPerAdultPkr > criteria.maxRetailPerAdultPkr
      ) {
        failReasons.push(
          `Cheapest requested room (${selectedTier.roomType}) PKR ${selectedTier.retailPerAdultPkr.toLocaleString()} > max PKR ${criteria.maxRetailPerAdultPkr.toLocaleString()}`,
        );
      } else if (!family.meetsMinMargin) {
        failReasons.push(`Margin below minMarginPkr (${markup.minMarginPkr})`);
      } else {
        failReasons.push(`No requested room tier matched price constraints`);
      }
    }

    if (c.mode === "all_flights" && c.seatsAvailable < family.billableSeats) {
      failReasons.push(`Only ${c.seatsAvailable} seat(s) left; need ${family.billableSeats}`);
    }
    if (criteria.walkingOnly && makkah.shuttle === true) {
      failReasons.push(`Makkah hotel requires shuttle (${makkah.distanceMeters ?? "?"}m)`);
    }
    if (criteria.madinahWalkingOnly && madinah.shuttle === true) {
      failReasons.push(`Madinah hotel requires shuttle (${madinah.distanceMeters ?? "?"}m)`);
    }
    if (
      effectiveMaxMakkahDistance !== undefined &&
      (makkah.distanceMeters === null || makkah.distanceMeters > effectiveMaxMakkahDistance)
    ) {
      failReasons.push(
        `Makkah distance ${makkah.distanceMeters ?? "unknown"}m > ${effectiveMaxMakkahDistance}m`,
      );
    }
    if (
      criteria.maxMadinahDistanceMeters !== undefined &&
      (madinah.distanceMeters === null || madinah.distanceMeters > criteria.maxMadinahDistanceMeters)
    ) {
      failReasons.push(
        `Madinah distance ${madinah.distanceMeters ?? "unknown"}m > ${criteria.maxMadinahDistanceMeters}m`,
      );
    }

    if (failReasons.length > 0) {
      if (failReasons.length <= 2) {
        nearMisses.push({
          packageId: c.packageId,
          airline: c.airline,
          departureDate: c.departureDate,
          departureAirportCode: outOrig,
          makkahHotelName: makkah.name,
          makkahDistanceMeters: makkah.distanceMeters,
          retailPerAdultPkr: selectedTier.retailPerAdultPkr,
          seatsAvailable: c.seatsAvailable,
          reasons: failReasons,
        });
      }
      continue;
    }

    // Assign progressive distance band label if requested
    let distanceBandLabel: string | null = null;
    if (sortedBands.length > 0 && makkah.distanceMeters !== null) {
      let prev = 0;
      for (const bound of sortedBands) {
        if (makkah.distanceMeters <= bound) {
          distanceBandLabel = prev === 0 ? `<=${bound}m` : `${prev + 1}-${bound}m`;
          break;
        }
        prev = bound;
      }
    }

    const mixedRoomQuote = criteria.mixedRoomAllocation
      ? computeMixedRoomTotals(
          tiers,
          criteria.mixedRoomAllocation,
          family.ziyaratPerTravellerPkr,
        )
      : undefined;

    matches.push({
      packageId: c.packageId,
      flightId: c.flightId,
      packageName: c.packageName,
      mode: c.mode,
      airline: c.airline,
      airlineCode: c.airlineCode,
      flightNumberOut: c.flightNumberOut,
      flightNumberReturn: c.flightNumberReturn,
      flightType: c.flightType,
      departureCity: c.departureCity,
      departureAirportCode: outOrig,
      arrivalCity: c.arrivalCity,
      arrivalAirportCode: outDest,
      returnAirportOriginCode: retOrig,
      returnAirportDestCode: retDest,
      routeSummary,
      departureDate: c.departureDate,
      departureDatetime: c.departureDatetime,
      arrivalDatetime: c.arrivalDatetime ?? null,
      returnDate: c.returnDate,
      returnDatetime: c.returnDatetime,
      returnArrivalDatetime: c.returnArrivalDatetime ?? null,
      baggageOutbound: c.baggageOutbound,
      baggageReturn: c.baggageReturn,
      outboundBaggageKg,
      returnBaggageKg,
      isTwoPieceBaggage,
      mealIncluded: c.mealIncluded ?? null,
      includesTransport: c.includesTransport ?? true,
      seatsAvailable: c.seatsAvailable,
      lowSeatWarning: c.mode === "all_flights" && c.seatsAvailable <= 4,
      packageDays: c.packageDays,
      numNights: c.numNights,
      makkahNights: makkah.nights,
      madinahNights: madinah.nights,
      infantFarePending: c.infantFarePending,
      hotels: c.hotels,
      makkahHotelName: makkah.name,
      makkahHotelType: makkah.hotelType,
      makkahStars: makkah.stars,
      makkahDistanceMeters: makkah.distanceMeters,
      makkahShuttle: makkah.shuttle,
      makkahRoad: makkah.road,
      madinahHotelName: madinah.name,
      madinahHotelType: madinah.hotelType,
      madinahStars: madinah.stars,
      madinahDistanceMeters: madinah.distanceMeters,
      madinahShuttle: madinah.shuttle,
      madinahRoad: madinah.road,
      tiers,
      quintNetPkr: normalizeSaerTierPrice(
        "sharing",
        c.quintNetPkr,
        activePortalMarkupPkr,
        markup,
        c.rawAlreadyNet,
      ).saerNetPkr,
      childWithoutBedNetPkr: c.childWithoutBedNetPkr ?? null,
      infantNetPkr: c.infantNetPkr ?? null,
      matchedRoomType: selectedTier.roomType,
      matchedRoomTypes: passingRooms.map((r) => r.roomType),
      distanceBandLabel,
      selectedTier,
      family,
      ...(mixedRoomQuote ? { mixedRoomQuote } : {}),
    });
  }

  const sortBy = criteria.sortBy ?? "cheapest";
  matches.sort((a, b) => {
    if (sortBy === "closest_makkah") {
      return (a.makkahDistanceMeters ?? 99_999) - (b.makkahDistanceMeters ?? 99_999);
    }
    if (sortBy === "earliest_departure") {
      return a.departureDate.localeCompare(b.departureDate);
    }
    if (sortBy === "most_seats") {
      return b.seatsAvailable - a.seatsAvailable;
    }
    return (
      (a.selectedTier.retailPerAdultPkr ?? Infinity) -
      (b.selectedTier.retailPerAdultPkr ?? Infinity)
    );
  });

  nearMisses.sort(
    (a, b) => (a.retailPerAdultPkr ?? Infinity) - (b.retailPerAdultPkr ?? Infinity),
  );

  // limit: 0 means uncapped ("give all suitable packages")
  const limitedMatches =
    criteria.limit === 0 ? matches : matches.slice(0, criteria.limit ?? 50);

  // Build progressive distance bands summary if requested
  let distanceBands: DistanceBandSummary[] | undefined;
  if (sortedBands.length > 0) {
    distanceBands = [];
    let prev = 0;
    for (const bound of sortedBands) {
      const label = prev === 0 ? `<=${bound}m` : `${prev + 1}-${bound}m`;
      const inBand = matches.filter((m) => m.distanceBandLabel === label);
      distanceBands.push({
        label,
        minMeters: prev === 0 ? 0 : prev + 1,
        maxMeters: bound,
        count: inBand.length,
        packageIds: inBand.map((m) => m.packageId),
      });
      prev = bound;
    }
  }

  // Build flight-grouped summary if requested
  let groupedByFlight: FlightGroupedPackages[] | undefined;
  if (criteria.groupByFlight) {
    const map = new Map<string, FlightGroupedPackages>();
    for (const m of limitedMatches) {
      let group = map.get(m.flightId);
      if (!group) {
        group = {
          flightId: m.flightId,
          airline: m.airline,
          airlineCode: m.airlineCode,
          routeSummary: m.routeSummary,
          departureDate: m.departureDate,
          returnDate: m.returnDate,
          packageDays: m.packageDays,
          numNights: m.numNights,
          seatsAvailable: m.seatsAvailable,
          baggageOutbound: m.baggageOutbound,
          matchedCount: 0,
          cheapestRetailPkr: null,
          packages: [],
        };
        map.set(m.flightId, group);
      }
      group.packages.push(m);
      group.matchedCount++;
      const price = m.selectedTier.retailPerAdultPkr;
      if (price !== null && (group.cheapestRetailPkr === null || price < group.cheapestRetailPkr)) {
        group.cheapestRetailPkr = price;
      }
    }
    groupedByFlight = [...map.values()];
  }

  return {
    totalEvaluated: candidates.length,
    matchedCount: matches.length,
    matches: limitedMatches,
    nearMisses: nearMisses.slice(0, 10),
    ...(distanceBands ? { distanceBands } : {}),
    ...(groupedByFlight ? { groupedByFlight } : {}),
  };
}
