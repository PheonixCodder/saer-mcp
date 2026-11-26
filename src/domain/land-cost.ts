export interface PackageVsTicketInput {
  fullPackageName: string;
  fullPackageNetPerAdultPkr: number;
  groupTicketNetPerAdultPkr: number;
  landPackageNetPerAdultPkr?: number | null;
  adults: number;
  children?: number;
}

export interface PackageVsTicketAnalysis {
  fullPackageName: string;
  fullPackageNetPerAdultPkr: number;
  groupTicketNetPerAdultPkr: number;
  impliedLandCostPerAdultPkr: number;
  landPackageNetPerAdultPkr: number | null;
  diyCombinedPerAdultPkr: number | null;
  savingsPerAdultWithFullPackagePkr: number | null;
  billableTravellers: number;
  totalSavingsWithFullPackagePkr: number | null;
  recommendation: "full_package_cheaper" | "diy_land_plus_ticket_cheaper" | "implied_land_only";
  summary: string;
}

/**
 * Evaluates Full Umrah Package vs Group Ticket (+ optional Land Package) arbitrage (Spec 0004 AC-3).
 */
export function evaluatePackageVsTicket(
  input: PackageVsTicketInput,
): PackageVsTicketAnalysis {
  const billableTravellers = input.adults + (input.children ?? 0);
  const fullNet = Math.round(input.fullPackageNetPerAdultPkr);
  const ticketNet = Math.round(input.groupTicketNetPerAdultPkr);
  const impliedLandCostPerAdultPkr = fullNet - ticketNet;

  if (
    input.landPackageNetPerAdultPkr === undefined ||
    input.landPackageNetPerAdultPkr === null
  ) {
    return {
      fullPackageName: input.fullPackageName,
      fullPackageNetPerAdultPkr: fullNet,
      groupTicketNetPerAdultPkr: ticketNet,
      impliedLandCostPerAdultPkr,
      landPackageNetPerAdultPkr: null,
      diyCombinedPerAdultPkr: null,
      savingsPerAdultWithFullPackagePkr: null,
      billableTravellers,
      totalSavingsWithFullPackagePkr: null,
      recommendation: "implied_land_only",
      summary: `Implied land cost (hotels + visa + transport) inside "${input.fullPackageName}" is PKR ${impliedLandCostPerAdultPkr.toLocaleString()} per adult (Full PKR ${fullNet.toLocaleString()} − Ticket PKR ${ticketNet.toLocaleString()}).`,
    };
  }

  const landNet = Math.round(input.landPackageNetPerAdultPkr);
  const diyCombinedPerAdultPkr = ticketNet + landNet;
  const savingsPerAdultWithFullPackagePkr = diyCombinedPerAdultPkr - fullNet;
  const totalSavingsWithFullPackagePkr =
    savingsPerAdultWithFullPackagePkr * billableTravellers;

  const recommendation =
    savingsPerAdultWithFullPackagePkr >= 0
      ? "full_package_cheaper"
      : "diy_land_plus_ticket_cheaper";

  const summary =
    recommendation === "full_package_cheaper"
      ? `Full Umrah Package saves PKR ${savingsPerAdultWithFullPackagePkr.toLocaleString()}/adult (PKR ${totalSavingsWithFullPackagePkr.toLocaleString()} total for ${billableTravellers} pax) vs buying Land Package + Group Ticket separately.`
      : `DIY (Land Package + Group Ticket) saves PKR ${Math.abs(savingsPerAdultWithFullPackagePkr).toLocaleString()}/adult (PKR ${Math.abs(totalSavingsWithFullPackagePkr).toLocaleString()} total for ${billableTravellers} pax) vs the Full Umrah Package.`;

  return {
    fullPackageName: input.fullPackageName,
    fullPackageNetPerAdultPkr: fullNet,
    groupTicketNetPerAdultPkr: ticketNet,
    impliedLandCostPerAdultPkr,
    landPackageNetPerAdultPkr: landNet,
    diyCombinedPerAdultPkr,
    savingsPerAdultWithFullPackagePkr,
    billableTravellers,
    totalSavingsWithFullPackagePkr,
    recommendation,
    summary,
  };
}
