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
    `• Quad: ${fmtPkr(pkg.tiers.quad.retailPerAdultPkr)}`,
    `• Triple: ${fmtPkr(pkg.tiers.triple.retailPerAdultPkr)}`,
    `• Double: ${fmtPkr(pkg.tiers.double.retailPerAdultPkr)}`,
  );

  if (pkg.family.billableSeats > 1 || pkg.family.infants > 0) {
    lines.push(
      ``,
      `*Selected Total (${pkg.family.adults} Adult${pkg.family.adults > 1 ? "s" : ""}${pkg.family.childrenWithBed > 0 ? ` + ${pkg.family.childrenWithBed} Child w/ Bed` : ""}${pkg.family.childrenWithoutBed > 0 ? ` + ${pkg.family.childrenWithoutBed} Child no Bed` : ""}${pkg.family.infants > 0 ? ` + ${pkg.family.infants} Infant` : ""}, ${pkg.matchedRoomType.toUpperCase()}):* ${fmtPkr(pkg.family.totalRetailPkr)}`,
    );
    if (pkg.family.infants > 0) {
      lines.push(`_Note: Infant fare is quoted separately upon confirmation._`);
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

  lines.push(
    ``,
    `*Fare:*`,
    `• Adult: ${fmtPkr(ticket.retailAdultPkr)}`,
    `• Child (2–11 yrs): ${fmtPkr(ticket.retailChildPkr)}`,
    `• Infant (<2 yrs): ${ticket.infantFareStatus === "priced" ? fmtPkr(ticket.infantNetPkr) : "Fare on Request"}`,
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
    lines.push(
      ``,
      `*Option ${idx + 1}: ${pkg.packageDays} Days · ${pkg.airline} (${pkg.routeSummary})*`,
      `• *Dates:* ${pkg.departureDate}${pkg.returnDate ? ` to ${pkg.returnDate}` : ""}`,
      `• *Makkah (${pkg.makkahNights}N):* ${pkg.makkahHotelName ?? "Selected Hotel"}${pkg.makkahDistanceMeters !== null ? ` (${pkg.makkahDistanceMeters}m${pkg.makkahShuttle ? " · Shuttle" : " walk"})` : ""}${pkg.makkahRoad ? ` · ${pkg.makkahRoad}` : ""}`,
      `• *Madinah (${pkg.madinahNights}N):* ${pkg.madinahHotelName ?? "Selected Hotel"}${pkg.madinahDistanceMeters !== null ? ` (${pkg.madinahDistanceMeters}m${pkg.madinahShuttle ? " · Shuttle" : " walk"})` : ""}`,
      `• *Per Adult:* Sharing ${fmtPkr(pkg.tiers.sharing.retailPerAdultPkr)} | Quad ${fmtPkr(pkg.tiers.quad.retailPerAdultPkr)} | Triple ${fmtPkr(pkg.tiers.triple.retailPerAdultPkr)} | Double ${fmtPkr(pkg.tiers.double.retailPerAdultPkr)}`,
    );
  });

  lines.push(
    ``,
    `*Included:* Return Air Ticket · Umrah Visa · Makkah & Madinah Hotels · Ground Transport`,
  );

  if (options?.customNote) {
    lines.push(``, options.customNote);
  }

  lines.push(``, AGENCY_FOOTER);
  return lines.join("\n");
}
