import type { NormalizedUmrahOption } from "../domain/ranking.js";
import type { NormalizedGroupTicket } from "../site/tickets.js";

const AGENCY_FOOTER = [
  "━━━━━━━━━━━━━━━━━━",
  "*Al Ramlah Travels (سفريات الرملة)*",
  "Office 38, Sector C, Askari 10, Airport Road, Lahore Cantt",
  "WhatsApp / Call: +92 327 4029701 · +92 319 0462638",
  "Web: https://alramlahtravels.com",
].join("\n");

function fmtPkr(amount: number | null): string {
  return amount === null ? "On Request" : `PKR ${Math.round(amount).toLocaleString("en-US")}`;
}

function formatDistanceWithAccess(
  distanceMeters: number | null,
  shuttle: boolean | null,
): string {
  if (distanceMeters === null) return "";
  if (shuttle === true) return ` (${distanceMeters}m · Shuttle)`;
  if (shuttle === false || distanceMeters <= 900) return ` (${distanceMeters}m walk)`;
  return ` (${distanceMeters}m)`;
}

function resolveRetailInfantPkr(ticket: NormalizedGroupTicket): number | null {
  if (ticket.retailInfantPkr !== undefined && ticket.retailInfantPkr !== null) {
    return ticket.retailInfantPkr;
  }
  if (ticket.infantNetPkr !== null && ticket.infantNetPkr > 0) {
    return Math.round(ticket.infantNetPkr);
  }
  return null;
}

/**
 * Generates a strictly client-safe WhatsApp quote for an Umrah Package (CONST-SEC-03).
 * Emits ONLY retail PKR figures — zero wholesale net rates, zero portal markup, zero SAER.PK branding.
 */
export function formatUmrahWhatsAppQuote(
  pkg: NormalizedUmrahOption,
  options?: { customNote?: string },
): string {
  const lines: string[] = [
    `*Assalam-o-Alaikum!*`,
    `*${pkg.packageDays} Days Umrah Package* (${pkg.mode === "without_flight" ? "Land Package — Hotels, Visa & Transport" : `${pkg.airline} · ${pkg.departureAirportCode} → ${pkg.arrivalAirportCode}`})`,
    ``,
    `*Travel Dates:* ${pkg.departureDate}${pkg.returnDate ? ` to ${pkg.returnDate}` : ""}`,
  ];

  if (pkg.mode === "all_flights") {
    lines.push(
      `*Flight:* ${pkg.airline} (${pkg.flightNumberOut}${pkg.flightNumberReturn ? ` / ${pkg.flightNumberReturn}` : ""}) · ${pkg.flightType}`,
    );
    if (pkg.baggageOutbound) {
      lines.push(`*Baggage:* ${pkg.baggageOutbound}`);
    }
  }

  lines.push(
    ``,
    `*Accommodation:*`,
    `• *Makkah (${pkg.makkahNights} Nights):* ${pkg.makkahHotelName ?? "Selected Hotel"}${pkg.makkahDistanceMeters !== null ? ` (${pkg.makkahDistanceMeters}m from Haram)` : ""}${pkg.makkahRoad ? ` · ${pkg.makkahRoad}` : ""}`,
    `• *Madinah (${pkg.madinahNights} Nights):* ${pkg.madinahHotelName ?? "Selected Hotel"}${pkg.madinahDistanceMeters !== null ? ` (${pkg.madinahDistanceMeters}m from Haram)` : ""}${pkg.madinahRoad ? ` · ${pkg.madinahRoad}` : ""}`,
    ``,
    `*Package Rates (Per Adult):*`,
    `• Sharing: ${fmtPkr(pkg.tiers.sharing.retailPerAdultPkr)}`,
    ...(pkg.tiers.quint?.retailPerAdultPkr !== undefined &&
    pkg.tiers.quint.retailPerAdultPkr !== null
      ? [`• Quint: ${fmtPkr(pkg.tiers.quint.retailPerAdultPkr)}`]
      : []),
    `• Quad: ${fmtPkr(pkg.tiers.quad.retailPerAdultPkr)}`,
    `• Triple: ${fmtPkr(pkg.tiers.triple.retailPerAdultPkr)}`,
    `• Double: ${fmtPkr(pkg.tiers.double.retailPerAdultPkr)}`,
  );

  if (pkg.family.billableSeats > 1 || pkg.family.infants > 0) {
    lines.push(
      ``,
      `*Selected Total (${pkg.family.adults} Adult${pkg.family.adults > 1 ? "s" : ""}${pkg.family.childrenWithBed > 0 ? ` + ${pkg.family.childrenWithBed} Child w/ Bed` : ""}${pkg.family.childrenWithoutBed > 0 ? ` + ${pkg.family.childrenWithoutBed} Child no Bed` : ""}${pkg.family.infants > 0 ? ` + ${pkg.family.infants} Infant` : ""}, ${pkg.matchedRoomType.toUpperCase()}):* ${fmtPkr(pkg.family.totalRetailPkr)}`,
    );
    if (pkg.family.childWithoutBedNote) {
      lines.push(`_Note: ${pkg.family.childWithoutBedNote}_`);
    }
    if (pkg.family.infants > 0) {
      lines.push(
        pkg.family.infantFareStatus === "priced" &&
          pkg.family.infantRetailPkr !== undefined &&
          pkg.family.infantRetailPkr !== null
          ? `_Infant fare: ${fmtPkr(pkg.family.infantRetailPkr)} each (0 seats/0 beds)._`
          : `_Note: Infant fare is quoted separately upon confirmation._`,
      );
    }
  }

  lines.push(
    ``,
    `*Included:* Umrah Visa · Makkah & Madinah Hotels · Ground Transport${pkg.mode === "all_flights" ? " · Return Air Ticket" : ""}`,
  );

  if (options?.customNote) {
    lines.push(``, options.customNote);
  }

  lines.push(``, AGENCY_FOOTER);
  return lines.join("\n");
}

/**
 * Generates a strictly client-safe WhatsApp quote for a Group Air Ticket (CONST-SEC-03).
 */
export function formatTicketWhatsAppQuote(
  ticket: NormalizedGroupTicket,
  options?: { customNote?: string },
): string {
  const lines: string[] = [
    `*Assalam-o-Alaikum!*`,
    `*Group Air Ticket — ${ticket.airline} (${ticket.sector})*`,
    ``,
    `*Trip Type:* ${ticket.tripType}`,
    `*Departure:* ${ticket.departureDate}${ticket.flightNumberOut ? ` (${ticket.flightNumberOut})` : ""}`,
  ];

  if (ticket.returnDate) {
    lines.push(
      `*Return:* ${ticket.returnDate}${ticket.flightNumberReturn ? ` (${ticket.flightNumberReturn})` : ""}${ticket.tripDays ? ` · ${ticket.tripDays} Days` : ""}`,
    );
  }
  if (ticket.baggage) {
    lines.push(`*Baggage:* ${ticket.baggage}`);
  }
  if (ticket.mealIncluded !== null) {
    lines.push(`*Meal:* ${ticket.mealIncluded ? "Included" : "Not included"}`);
  }

  const retailInfantPkr = resolveRetailInfantPkr(ticket);
  lines.push(
    ``,
    `*Fare:*`,
    `• Adult: ${fmtPkr(ticket.retailAdultPkr)}`,
    `• Child (2–11 yrs): ${fmtPkr(ticket.retailChildPkr)}`,
    `• Infant (<2 yrs): ${ticket.infantFareStatus === "priced" && retailInfantPkr !== null ? fmtPkr(retailInfantPkr) : "Fare on Request"}`,
  );

  if (options?.customNote) {
    lines.push(``, options.customNote);
  }

  lines.push(``, AGENCY_FOOTER);
  return lines.join("\n");
}

/**
 * Formats 2–5 tiered Umrah options into a single client-safe WhatsApp comparison message (Spec 0009 AC-3).
 * Strictly strips 100% of wholesale net rates, portal markup, and SAER.PK branding (CONST-SEC-03).
 */
export function formatMultiUmrahWhatsAppQuote(
  packages: NormalizedUmrahOption[],
  options?: { customNote?: string },
): string {
  const lines: string[] = [
    `*Assalam-o-Alaikum!*`,
    `Here are *${packages.length} curated Umrah Package options* for your review:`,
  ];

  packages.forEach((pkg, idx) => {
    const tierParts = [
      `Sharing ${fmtPkr(pkg.tiers.sharing.retailPerAdultPkr)}`,
      ...(pkg.tiers.quint?.retailPerAdultPkr !== undefined &&
      pkg.tiers.quint.retailPerAdultPkr !== null
        ? [`Quint ${fmtPkr(pkg.tiers.quint.retailPerAdultPkr)}`]
        : []),
      `Quad ${fmtPkr(pkg.tiers.quad.retailPerAdultPkr)}`,
      `Triple ${fmtPkr(pkg.tiers.triple.retailPerAdultPkr)}`,
      `Double ${fmtPkr(pkg.tiers.double.retailPerAdultPkr)}`,
    ];
    lines.push(
      ``,
      `*Option ${idx + 1}: ${pkg.packageDays} Days · ${pkg.airline} (${pkg.routeSummary})*`,
      `• *Dates:* ${pkg.departureDate}${pkg.returnDate ? ` to ${pkg.returnDate}` : ""}`,
      `• *Makkah (${pkg.makkahNights}N):* ${pkg.makkahHotelName ?? "Selected Hotel"}${formatDistanceWithAccess(pkg.makkahDistanceMeters, pkg.makkahShuttle)}${pkg.makkahRoad ? ` · ${pkg.makkahRoad}` : ""}`,
      `• *Madinah (${pkg.madinahNights}N):* ${pkg.madinahHotelName ?? "Selected Hotel"}${formatDistanceWithAccess(pkg.madinahDistanceMeters, pkg.madinahShuttle)}`,
      `• *Per Adult:* ${tierParts.join(" | ")}`,
    );
  });

  const allWithFlight = packages.every((p) => p.mode === "all_flights");
  const allWithoutFlight = packages.every((p) => p.mode === "without_flight");
  const includedLine = allWithFlight
    ? `*Included:* Return Air Ticket · Umrah Visa · Makkah & Madinah Hotels · Ground Transport`
    : allWithoutFlight
      ? `*Included:* Umrah Visa · Makkah & Madinah Hotels · Ground Transport`
      : `*Included:* Umrah Visa · Makkah & Madinah Hotels · Ground Transport · Return Air Ticket (where included)`;

  lines.push(``, includedLine);

  if (options?.customNote) {
    lines.push(``, options.customNote);
  }

  lines.push(``, AGENCY_FOOTER);
  return lines.join("\n");
}
