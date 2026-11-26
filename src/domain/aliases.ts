/**
 * Pakistani Travel-Trade Airline & City/Airport Alias Normalizer + Route Patterns (Spec 0003, 0004, 0007).
 */

const CITY_ALIASES: Record<string, string> = {
  lhe: "LHE",
  lahore: "LHE",
  isb: "ISB",
  islamabad: "ISB",
  pindi: "ISB",
  rawalpindi: "ISB",
  rwp: "ISB",
  khi: "KHI",
  karachi: "KHI",
  lyp: "LYP",
  faisalabad: "LYP",
  fsd: "LYP",
  mux: "MUX",
  multan: "MUX",
  skt: "SKT",
  sialkot: "SKT",
  pew: "PEW",
  peshawar: "PEW",
  uet: "UET",
  quetta: "UET",
  jed: "JED",
  jeddah: "JED",
  jiddah: "JED",
  med: "MED",
  madinah: "MED",
  madina: "MED",
  medina: "MED",
  ruh: "RUH",
  riyadh: "RUH",
  dmm: "DMM",
  dammam: "DMM",
  dxb: "DXB",
  dubai: "DXB",
  shj: "SHJ",
  sharjah: "SHJ",
  auh: "AUH",
  "abu dhabi": "AUH",
};

const AIRLINE_ALIASES: Record<string, string> = {
  sv: "SV",
  saudia: "SV",
  "saudi airline": "SV",
  "saudi airlines": "SV",
  "saudi arabian airlines": "SV",
  pk: "PK",
  pia: "PK",
  "pakistan international airlines": "PK",
  "pakistan int'l airlines": "PK",
  pa: "PA",
  airblue: "PA",
  "air blue": "PA",
  "9p": "9P",
  flyjinnah: "9P",
  "fly jinnah": "9P",
  pf: "PF",
  airsial: "PF",
  "air sial": "PF",
  xy: "XY",
  flynas: "XY",
  "fly nas": "XY",
  er: "ER",
  serene: "ER",
  "serene air": "ER",
  sereneair: "ER",
  f3: "F3",
  flyadeal: "F3",
  fz: "FZ",
  flydubai: "FZ",
  ek: "EK",
  emirates: "EK",
  ey: "EY",
  etihad: "EY",
  g9: "G9",
  "air arabia": "G9",
  qr: "QR",
  qatar: "QR",
};

export type TimeWindow = "morning" | "afternoon" | "evening" | "night";

export function normalizeCityCode(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return CITY_ALIASES[cleaned] ?? cleaned.toUpperCase();
}

export function normalizeAirlineCode(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return AIRLINE_ALIASES[cleaned] ?? cleaned.toUpperCase();
}

export function matchesCityQuery(
  candidateCodeOrName: string | null | undefined,
  query: string,
): boolean {
  const target = normalizeCityCode(query);
  if (!target) return true;
  const candidateNorm = normalizeCityCode(candidateCodeOrName);
  if (candidateNorm === target) return true;
  return (candidateCodeOrName ?? "").toLowerCase().includes(query.trim().toLowerCase());
}

export function matchesAirlineQuery(
  airlineCode: string | null | undefined,
  airlineName: string | null | undefined,
  query: string,
): boolean {
  const qNorm = normalizeAirlineCode(query);
  if (!qNorm) return true;
  if (normalizeAirlineCode(airlineCode) === qNorm) return true;
  if (normalizeAirlineCode(airlineName) === qNorm) return true;
  const qLower = query.trim().toLowerCase();
  return (
    (airlineName ?? "").toLowerCase().includes(qLower) ||
    (airlineCode ?? "").toLowerCase() === qLower
  );
}

/**
 * Origin-anchored directional sector matcher (e.g., "LHE-JED" matches LHE->JED, never JED->LHE).
 */
export function matchesDirectionalSector(
  origin: string | null | undefined,
  destination: string | null | undefined,
  sectorQuery: string,
): boolean {
  const parts = sectorQuery
    .split(/[-–—/>,\s]+/)
    .map((p) => normalizeCityCode(p))
    .filter(Boolean);
  if (parts.length === 0) return true;

  const origNorm = normalizeCityCode(origin);
  const destNorm = normalizeCityCode(destination);

  if (parts.length === 1) {
    return origNorm === parts[0] || destNorm === parts[0];
  }
  return origNorm === parts[0] && destNorm === parts[1];
}

/**
 * Full 2-leg, 3-leg (`LHE-JED-LHE`), or 4-leg open-jaw (`LHE-JED-MED-LHE`) route matcher (Spec 0007 AC-4).
 */
export function matchesRoutePattern(
  outOrigin: string | null | undefined,
  outDest: string | null | undefined,
  retOrigin: string | null | undefined,
  retDest: string | null | undefined,
  routePattern: string,
): boolean {
  const parts = routePattern
    .split(/[-–—/>,\s]+/)
    .map((p) => normalizeCityCode(p))
    .filter(Boolean);
  if (parts.length <= 2) {
    return matchesDirectionalSector(outOrigin, outDest, routePattern);
  }

  const o1 = normalizeCityCode(outOrigin);
  const d1 = normalizeCityCode(outDest);
  const o2 = normalizeCityCode(retOrigin || outDest);
  const d2 = normalizeCityCode(retDest || outOrigin);

  if (parts.length === 3) {
    // e.g. LHE-JED-LHE => outbound LHE->JED AND return JED->LHE (rejects open-jaw MED->LHE)
    return o1 === parts[0] && d1 === parts[1] && o2 === parts[1] && d2 === parts[2];
  }

  // 4+ parts e.g. LHE-JED-MED-LHE
  return o1 === parts[0] && d1 === parts[1] && o2 === parts[2] && d2 === parts[3];
}

export interface DirectionalBaggage {
  outboundKg: number | null;
  returnKg: number | null;
  isTwoPiece: boolean;
}

/**
 * Parses directional outbound/return checked baggage KG & 2-piece allowances (Spec 0008 AC-3).
 * Handles: "OB 20/IB 30 KG IN 02 PCS+10 KG HAND CARRY", "OB 23/IB 46+7KG HANDCARRY",
 * "23KG/46KG + 07KG HANDCARRY", "23+23+7", "30+07 KG", "46 KG".
 */
export function parseDirectionalBaggage(
  raw: string | null | undefined,
): DirectionalBaggage {
  if (!raw) return { outboundKg: null, returnKg: null, isTwoPiece: false };
  const upper = raw.toUpperCase();
  const isTwoPiece =
    /\b0?2\s*P(?:C|CS|IECE|IECES)\b/.test(upper) ||
    /\b23\s*\+\s*23\b/.test(upper);

  // Explicit OB / IB split
  const obMatch = upper.match(/\bOB\s*(\d{2})\b/);
  const ibMatch = upper.match(/\bIB\s*(\d{2})\b/);
  if (obMatch?.[1] || ibMatch?.[1]) {
    const ob = obMatch?.[1] ? Number(obMatch[1]) : null;
    const ib = ibMatch?.[1] ? Number(ibMatch[1]) : ob;
    return { outboundKg: ob, returnKg: ib, isTwoPiece };
  }

  // Slash split e.g. "23KG/46KG + 07KG"
  const slashMatch = upper.match(/\b(\d{2})\s*(?:KG)?\s*\/\s*(\d{2})\s*(?:KG)?/);
  if (slashMatch?.[1] && slashMatch[2]) {
    return {
      outboundKg: Number(slashMatch[1]),
      returnKg: Number(slashMatch[2]),
      isTwoPiece: isTwoPiece || Number(slashMatch[2]) >= 40,
    };
  }

  // Two-piece addition e.g. "23+23+7"
  const twoPiece = upper.match(/\b(\d{2})\s*\+\s*(\d{2})\s*(?:\+\s*\d{1,2})?/);
  if (twoPiece?.[1] && twoPiece[2]) {
    const a = Number(twoPiece[1]);
    const b = Number(twoPiece[2]);
    if (a >= 15 && b >= 15) {
      return { outboundKg: a + b, returnKg: a + b, isTwoPiece: true };
    }
  }

  // Single checked bag e.g. "30+07 KG", "23-KG", "46 KG"
  const firstChecked = upper.match(/\b(\d{2})\b/);
  if (firstChecked?.[1]) {
    const kg = Number(firstChecked[1]);
    if (kg >= 15 && kg <= 60) {
      return { outboundKg: kg, returnKg: kg, isTwoPiece };
    }
  }

  return { outboundKg: null, returnKg: null, isTwoPiece };
}

export function parseCheckedBaggageKg(raw: string | null | undefined): number | null {
  return parseDirectionalBaggage(raw).outboundKg;
}

const ROAD_NORMALIZATIONS: readonly [RegExp, string][] = [
  [/\bibrahim\s+al[-\s]?khalil\b/gi, "ibrahim khalil"],
  [/\bking\s+fahd\b/gi, "king fahad"],
  [/\bazizia\b|\baziziah\b/gi, "aziziyah"],
  [/\bmarkaziah\b|\bcentral\s+markazia\b/gi, "markazia"],
  [/\bhijrah\b/gi, "hijra"],
  [/\bghazzah\b|\bghazza\b/gi, "ghaza"],
];

export function normalizeRoadText(raw: string | null | undefined): string {
  if (!raw) return "";
  let out = raw.trim().toLowerCase().replace(/\s+/g, " ");
  for (const [re, rep] of ROAD_NORMALIZATIONS) {
    out = out.replace(re, rep);
  }
  return out;
}

export function matchesRoadQuery(
  candidateRoad: string | null | undefined,
  candidateAddress: string | null | undefined,
  query: string,
): boolean {
  const q = normalizeRoadText(query);
  if (!q) return true;
  return (
    normalizeRoadText(candidateRoad).includes(q) ||
    normalizeRoadText(candidateAddress).includes(q)
  );
}

export function parseHotelStars(hotelType: string | null | undefined): number | null {
  if (!hotelType) return null;
  const upper = hotelType.trim().toUpperCase();
  const starMatch = upper.match(/(\d)\s*STAR/);
  if (starMatch?.[1]) return Number(starMatch[1]);
  if (upper.includes("ECONOMY PLUS")) return 0.5;
  if (upper.includes("ECONOMY")) return 0;
  return null;
}

export type WeekdayShort = "Sun" | "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat";

const WEEKDAYS: readonly WeekdayShort[] = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
];

export function getIsoWeekday(isoDate: string): WeekdayShort | null {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return WEEKDAYS[dt.getUTCDay()] ?? null;
}

export function classifyTimeWindow(isoDatetime: string | null | undefined): TimeWindow | null {
  if (!isoDatetime) return null;
  const m = isoDatetime.match(/T(\d{2}):/);
  if (!m?.[1]) return null;
  const hour = Number(m[1]);
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}
