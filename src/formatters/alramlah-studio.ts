import type { NormalizedUmrahOption } from "../domain/ranking.js";

export interface AlRamlahStudioPackageV1 {
  schemaVersion: "al-ramlah-studio/v1";
  sourceSupplier: "saer";
  title: string;
  durationDays: number;
  departureDate: string;
  returnDate: string | null;
  gatewayAirport: string;
  arrivalAirport: string;
  airline: string;
  flightNumbers: string[];
  baggage: string | null;
  hotels: {
    city: string;
    name: string;
    nights: number;
    distanceMeters: number | null;
    road: string | null;
    hotelType: string | null;
    shuttle: boolean | null;
  }[];
  retailRatesPkr: {
    sharing: number | null;
    quad: number | null;
    triple: number | null;
    double: number | null;
  };
  inclusions: string[];
}

export function exportAlRamlahStudioJson(
  pkg: NormalizedUmrahOption,
): AlRamlahStudioPackageV1 {
  const flightNumbers = [pkg.flightNumberOut, pkg.flightNumberReturn].filter(
    (x): x is string => Boolean(x && x !== "OWN"),
  );

  return {
    schemaVersion: "al-ramlah-studio/v1",
    sourceSupplier: "saer",
    title: `${pkg.packageDays} Days Umrah Package`,
    durationDays: pkg.packageDays,
    departureDate: pkg.departureDate,
    returnDate: pkg.returnDate,
    gatewayAirport: pkg.departureAirportCode,
    arrivalAirport: pkg.arrivalAirportCode,
    airline: pkg.airline,
    flightNumbers,
    baggage: pkg.baggageOutbound,
    hotels: pkg.hotels.map((h) => ({
      city: h.city,
      name: h.name,
      nights: h.nights,
      distanceMeters: h.distanceMeters,
      road: h.road,
      hotelType: h.hotelType,
      shuttle: h.shuttle,
    })),
    retailRatesPkr: {
      sharing: pkg.tiers.sharing.retailPerAdultPkr,
      quad: pkg.tiers.quad.retailPerAdultPkr,
      triple: pkg.tiers.triple.retailPerAdultPkr,
      double: pkg.tiers.double.retailPerAdultPkr,
    },
    inclusions:
      pkg.mode === "all_flights"
        ? ["Return Air Ticket", "Umrah Visa", "Makkah & Madinah Hotels", "Ground Transport"]
        : ["Umrah Visa", "Makkah & Madinah Hotels", "Ground Transport"],
  };
}
