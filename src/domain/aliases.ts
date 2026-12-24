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
  dgk: "DGK",
  "dera ghazi khan": "DGK",
  "d.g. khan": "DGK",
  ryk: "RYK",
  "rahim yar khan": "RYK",
  bhv: "BHV",
  bahawalpur: "BHV",
  gwd: "GWD",
  gwadar: "GWD",
  tuk: "TUK",
  turbat: "TUK",
  skz: "SKZ",
  sukkur: "SKZ",
  jed: "JED",
  jeddah: "JED",
  jiddah: "JED",
  med: "MED",
  madinah: "MED",
  madina: "MED",
  medina: "MED",
  medinah: "MED",
  ruh: "RUH",
  riyadh: "RUH",
  dmm: "DMM",
  dammam: "DMM",
  elq: "ELQ",
  qassim: "ELQ",
  gassim: "ELQ",
  buraidah: "ELQ",
  has: "HAS",
  hail: "HAS",
  abt: "ABT",
  "al baha": "ABT",
  tuu: "TUU",
  tabuk: "TUU",
  tif: "TIF",
  taif: "TIF",
  ynb: "YNB",
  yanbu: "YNB",
  giz: "GIZ",
  jizan: "GIZ",
  jazan: "GIZ",
  ahb: "AHB",
  abha: "AHB",
  dxb: "DXB",
  dubai: "DXB",
  shj: "SHJ",
  sharjah: "SHJ",
  auh: "AUH",
  "abu dhabi": "AUH",
  aan: "AAN",
  "al ain": "AAN",
  fjr: "FJR",
  fujairah: "FJR",
  rkt: "RKT",
  "ras al khaimah": "RKT",
  mct: "MCT",
  muscat: "MCT",
  ohs: "OHS",
  sohar: "OHS",
  sll: "SLL",
  salalah: "SLL",
  bah: "BAH",
  bahrain: "BAH",
  manama: "BAH",
  doh: "DOH",
  doha: "DOH",
  kwi: "KWI",
  kuwait: "KWI",
  "kuwait city": "KWI",
  lhr: "LHR",
  london: "LHR",
  heathrow: "LHR",
  lgw: "LGW",
  gatwick: "LGW",
  stn: "STN",
  stansted: "STN",
  man: "MAN",
  manchester: "MAN",
  bhx: "BHX",
  birmingham: "BHX",
  edi: "EDI",
  edinburgh: "EDI",
  gla: "GLA",
  glasgow: "GLA",
  lba: "LBA",
  leeds: "LBA",
  ist: "IST",
  istanbul: "IST",
  saw: "SAW",
};

const AIRLINE_ALIASES: Record<string, string> = {
  sv: "SV",
  sva: "SV",
  saudia: "SV",
  "saudi airline": "SV",
  "saudi airlines": "SV",
  "saudi arabian airlines": "SV",
  pk: "PK",
  pia: "PK",
  "pakistan international airlines": "PK",
  "pakistan int'l airlines": "PK",
  pa: "PA",
  abq: "PA",
  airblue: "PA",
  "air blue": "PA",
  "9p": "9P",
  fjl: "9P",
  flyjinnah: "9P",
  "fly jinnah": "9P",
  pf: "PF",
  asl: "PF",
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
  fdb: "FZ",
  flydubai: "FZ",
  ek: "EK",
  uae: "EK",
  emirates: "EK",
  ey: "EY",
  etd: "EY",
  etihad: "EY",
  g9: "G9",
  aby: "G9",
  "air arabia": "G9",
  qr: "QR",
  qtr: "QR",
  qatar: "QR",
  "qatar airways": "QR",
  wy: "WY",
  oma: "WY",
  "oman air": "WY",
  gf: "GF",
  gfa: "GF",
  "gulf air": "GF",
  ku: "KU",
  kac: "KU",
  "kuwait airways": "KU",
  ov: "OV",
  salamair: "OV",
  "salam air": "OV",
  tk: "TK",
  thy: "TK",
  "turkish airlines": "TK",
  ul: "UL",
  alk: "UL",
  "srilankan airlines": "UL",
  ba: "BA",
  baw: "BA",
  "british airways": "BA",
  j9: "J9",
  jzr: "J9",
  jazeera: "J9",
  "jazeera airways": "J9",
  rx: "RX",
  "riyadh air": "RX",
};

export type TimeWindow = "morning" | "afternoon" | "evening" | "night";

export function normalizeCityCode(raw: string | null | undefined): string {
  if (!raw) return "";
  const stripped = raw
    .trim()
    .replace(/^[.,;:!?\s]+|[.,;:!?\s]+$/g, "")
    .replace(/\s+/g, " ");
  if (!stripped) return "";
  const cleaned = stripped.toLowerCase();
  if (CITY_ALIASES[cleaned]) return CITY_ALIASES[cleaned]!;
  const parenCode = stripped.match(/\(([A-Za-z]{3})\)/)?.[1]?.toUpperCase();
  if (parenCode && CITY_ALIASES[parenCode.toLowerCase()]) {
    return CITY_ALIASES[parenCode.toLowerCase()]!;
  }
  const withoutAirportSuffix = cleaned
    .replace(/\s+international\s+airport$/i, "")
    .replace(/\s+airport$/i, "")
    .replace(/[.,;:!?]+$/g, "")
    .trim();
  if (CITY_ALIASES[withoutAirportSuffix]) {
    return CITY_ALIASES[withoutAirportSuffix]!;
  }
  return withoutAirportSuffix.toUpperCase();
}

/**
 * Extracts SAER's canonical portal provenance hash (`portal_<24hex>`) from a
 * flight or ticket ID such as `portal_6a47f347cb7e30814815e0c6_3797` (`SG-01`).
 */
export function extractSaerPortalHash(
  rawId: string | null | undefined,
): string | null {
  if (!rawId) return null;
  const match = rawId.trim().match(/^(portal_[0-9a-f]{24})(?:_|$)/i);
  return match?.[1] ? match[1].toLowerCase() : null;
}

/**
 * Maps proven SAER upstream portal hashes to canonical direct-vendor aliases
 * on `upstreamSource` (`Spec 0074`, `E-111`), while keeping raw `portal_<24hex>`
 * hashes for UpSky (`portal_6a47f347cb7e30814815e0c6`) and SkyPass
 * (`portal_6a47f3cfcb7e30814815e0c8`) for `Spec 0070` parity (`upstreamRefs.portal_hash`
 * always preserves the raw portal hash for every portal).
 */
export const SAER_PORTAL_UPSTREAM_SOURCE_ALIASES: Readonly<
  Record<string, string>
> = Object.freeze({
  portal_6a64a79de34569f29b78f454: "travelnetwork",
});

/**
 * Resolves a SAER `portal_<24hex>` hash into its canonical `upstreamSource` tag
 * (e.g. `portal_6a64a79de34569f29b78f454` -> `"travelnetwork"`), or falls back
 * to the normalized portal hash / default source label.
 */
export function resolveSaerPortalUpstreamSource(
  portalHash: string | null | undefined,
  fallback: string,
): string {
  if (!portalHash) return fallback;
  const normalized = portalHash.trim().toLowerCase();
  return SAER_PORTAL_UPSTREAM_SOURCE_ALIASES[normalized] ?? normalized;
}

/**
 * Extracts the upstream portal's local ticket/flight ID suffix after `portal_<24hex>_`.
 */
export function extractSaerUpstreamTicketId(
  rawId: string | null | undefined,
): string | null {
  if (!rawId) return null;
  const match = rawId.trim().match(/^portal_[0-9a-f]{24}_(.+)$/i);
  const suffix = match?.[1]?.trim();
  return suffix ? suffix : null;
}

/**
 * Canonicalizes a single or multi-leg flight number into a dedup key token
 * (`"739"` + `"SV"` -> `"SV739"`, `"FZ 392 / FZ 0827"` -> `"FZ392+FZ827"`).
 */
export function normalizeCanonicalFlightCodeToken(
  rawFlightNumber: string | null | undefined,
  airlineIata?: string | null,
  airlineName?: string | null,
): string {
  const raw = (rawFlightNumber ?? "").trim();
  if (!raw) return "";
  const carrier =
    (() => {
      const norm = normalizeAirlineCode(airlineIata);
      if (/^[A-Z0-9]{2}$/.test(norm)) return norm;
      const fromName = normalizeAirlineCode(airlineName);
      return /^[A-Z0-9]{2}$/.test(fromName) ? fromName : "";
    })();

  const tokens = raw
    .split(/\s*[/,+]\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const withCarrier = normalizeFlightNumber(part, carrier, airlineName)
        .toUpperCase()
        .replace(/[\s-]+/g, "");
      const m = withCarrier.match(/^([A-Z]{2}|[0-9][A-Z]|[A-Z][0-9])0*(\d+)$/);
      if (m?.[1] && m[2]) {
        return `${m[1]}${m[2]}`;
      }
      return withCarrier;
    })
    .filter(Boolean);

  return tokens.join("+");
}

/**
 * Computes whether an arrival falls on a subsequent calendar day from departure.
 */
export function computeArrivesNextDay(
  departureDatetime: string | null | undefined,
  arrivalDatetime: string | null | undefined,
  departureDate?: string | null,
  arrivalDate?: string | null,
): boolean {
  const depIso = normalizeIsoDate(departureDate ?? departureDatetime);
  const arrIso = normalizeIsoDate(arrivalDate ?? arrivalDatetime);
  if (depIso && arrIso) {
    return arrIso > depIso;
  }
  const depHhMm = extractHhMm(departureDatetime);
  const arrHhMm = extractHhMm(arrivalDatetime);
  if (depHhMm && arrHhMm) {
    return arrHhMm < depHhMm;
  }
  return false;
}

export function normalizeAirlineCode(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return AIRLINE_ALIASES[cleaned] ?? cleaned.toUpperCase();
}

/**
 * Extracts a 2-character IATA carrier code from concatenated or spaced flight numbers
 * (e.g. `PF716` -> `PF`, `9P586` -> `9P`, `SV 735` -> `SV`, `PIA759` -> `PK`).
 */
export function extractAirlineIataFromFlightNumber(
  flightNumber: string | null | undefined,
): string {
  if (!flightNumber) return "";
  const trimmed = flightNumber.trim();
  const iataMatch = trimmed.match(/^([A-Z]{2}|[0-9][A-Z]|[A-Z][0-9])(?=\s*\d)/i);
  if (iataMatch?.[1]) {
    return iataMatch[1].toUpperCase();
  }
  const icaoMatch = trimmed.match(/^([A-Z]{3})(?=\s*\d)/i);
  if (icaoMatch?.[1]) {
    const mapped = normalizeAirlineCode(icaoMatch[1]);
    if (/^[A-Z0-9]{2}$/.test(mapped)) return mapped;
  }
  return "";
}

/**
 * Normalizes flight numbers and prepends carrier IATA when SAER omits it (e.g. `3801` -> `SV 3801`).
 */
export function normalizeFlightNumber(
  rawFlightNumber: string | null | undefined,
  airlineCode: string | null | undefined,
  airlineName?: string | null | undefined,
): string {
  const trimmed = (rawFlightNumber ?? "").trim().replace(/\s+/g, " ");
  if (!trimmed) return "";
  if (/^\d{1,5}$/.test(trimmed)) {
    const codeNorm = normalizeAirlineCode(airlineCode);
    const iata =
      /^[A-Z0-9]{2}$/.test(codeNorm)
        ? codeNorm
        : normalizeAirlineCode(airlineName);
    if (/^[A-Z0-9]{2}$/.test(iata)) {
      return `${iata} ${trimmed}`;
    }
  }
  return trimmed;
}

const MONTH_MAP: Record<string, string> = {
  jan: "01",
  january: "01",
  feb: "02",
  february: "02",
  mar: "03",
  march: "03",
  apr: "04",
  april: "04",
  may: "05",
  jun: "06",
  june: "06",
  jul: "07",
  july: "07",
  aug: "08",
  august: "08",
  sep: "09",
  sept: "09",
  september: "09",
  oct: "10",
  october: "10",
  nov: "11",
  november: "11",
  dec: "12",
  december: "12",
};

function isValidGregorianYmd(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) {
    return false;
  }
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Validates strict `YYYY-MM-DD` strings against the real Gregorian calendar.
 */
export function isValidIsoCalendarDate(raw: string): boolean {
  const m = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m?.[1] || !m[2] || !m[3]) return false;
  return isValidGregorianYmd(Number(m[1]), Number(m[2]), Number(m[3]));
}

/**
 * Parses `YYYY-MM-DD`, `YYYY/MM/DD`, `DD-MM-YYYY`, `DD/MM/YYYY`, and `DD Mon YYYY`
 * into validated Gregorian `YYYY-MM-DD`, or `""` when unparseable/invalid (`E-075`).
 */
export function normalizeIsoDate(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const ymd = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|T|\s)/);
  if (ymd?.[1] && ymd[2] && ymd[3]) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const d = Number(ymd[3]);
    if (isValidGregorianYmd(y, m, d)) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
    return "";
  }

  const dmy = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:$|\s)/);
  if (dmy?.[1] && dmy[2] && dmy[3]) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    const y = Number(dmy[3]);
    if (isValidGregorianYmd(y, m, d)) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
    return "";
  }

  const dMonY = trimmed.match(/^(\d{1,2})[\s-]+([A-Za-z]+)[\s-]+(\d{4})(?:$|\s)/);
  if (dMonY?.[1] && dMonY[2] && dMonY[3]) {
    const d = Number(dMonY[1]);
    const monStr = MONTH_MAP[dMonY[2].toLowerCase()];
    const y = Number(dMonY[3]);
    if (monStr) {
      const m = Number(monStr);
      if (isValidGregorianYmd(y, m, d)) {
        return `${String(y).padStart(4, "0")}-${monStr}-${String(d).padStart(2, "0")}`;
      }
    }
    return "";
  }

  return "";
}

/**
 * Extracts 24-hour `HH:MM` from ISO datetimes, 24h strings, or 12h AM/PM strings (`E-079`).
 */
export function extractHhMm(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const ampm = trimmed.match(/(?:^|[T\s])(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)\b/i);
  if (ampm?.[1] && ampm[2] && ampm[3]) {
    let hour = Number(ampm[1]);
    const min = Number(ampm[2]);
    const meridiem = ampm[3].toUpperCase();
    if (hour < 1 || hour > 12 || min < 0 || min > 59) return null;
    if (meridiem === "AM") {
      if (hour === 12) hour = 0;
    } else if (hour !== 12) {
      hour += 12;
    }
    return `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  }

  const isoMatch = trimmed.match(/[T\s](\d{1,2}):(\d{2})(?::\d{2})?/);
  if (isoMatch?.[1] && isoMatch[2]) {
    const hour = Number(isoMatch[1]);
    const min = Number(isoMatch[2]);
    if (hour < 0 || hour > 23 || min < 0 || min > 59) return null;
    return `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  }

  const bareMatch = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (bareMatch?.[1] && bareMatch[2]) {
    const hour = Number(bareMatch[1]);
    const min = Number(bareMatch[2]);
    if (hour < 0 || hour > 23 || min < 0 || min > 59) return null;
    return `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  }

  return null;
}

/**
 * Rounds and clamps hotel distances to integer `[50, 50_000]` meters (`SAER-EC-15` / `DEDUP-12`).
 * Placeholder zeroes and values `< 50m` (e.g. SAER `SAWAD & AFKAR` `0m`, `WAQAR ROTANA` `0m`)
 * return `null` so unverified distances never masquerade as Haram-front properties.
 */
export function normalizeDistanceMeters(
  raw: number | null | undefined,
): number | null {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return null;
  const rounded = Math.round(raw);
  if (rounded < 50) return null;
  return Math.min(50_000, rounded);
}

/**
 * Detects contracted slash-compound (`A / B`) or `"OR SIMILAR"` hotel names (`SG-13`).
 */
export function detectOrSimilarHotelName(rawName: string): boolean {
  const cleaned = rawName.trim().replace(/\s+/g, " ");
  if (!cleaned) return false;
  const withoutNa = cleaned.replace(/\bn\/a\b/gi, "NA_TOKEN");
  if (withoutNa.includes("/")) return true;
  if (/\bor\s+similar\b/i.test(cleaned)) return true;
  return false;
}

/**
 * Identifies true generic placeholder hotel names (`ANY HOTEL IN MARKAZIA`, `—`, `N/A`,
 * `TBA`, `testing hotel`, `MAKKAH HOTEL ON CASH`) while retaining contracted slash-compound
 * and `OR SIMILAR` hotels (`SG-13` / `SAER-EC-15`).
 */
export function isGenericPlaceholderHotelName(rawName: string): boolean {
  const trimmed = rawName.trim();
  if (!trimmed) return true;
  const cleaned = trimmed.replace(/\s+/g, " ");
  if (/^[-–—_.*\\/|]+$/.test(cleaned)) return true;
  if (
    /^(?:n\/?a|nil|none|null|tba|tbd|tbc|unknown|not\s+specified|same|similar|abc|test|testing(?:\s+hotel)?)$/i.test(
      cleaned,
    )
  ) {
    return true;
  }
  if (/^any\b/i.test(cleaned)) return true;
  if (/\bon\s+cash\b/i.test(cleaned)) return true;
  if (
    /^(?:standard|economy|budget|deluxe|normal|regular|basic|shuttle|shared|private|group|makkah|madinah|mecca|medina)\s+hotel$/i.test(
      cleaned,
    )
  ) {
    return true;
  }
  if (/^hotel\s+in\s+/i.test(cleaned)) return true;
  return /^(?:hotel|accommodation|stay)$/i.test(cleaned);
}

/**
 * Identifies generic placeholders (`ANY HOTEL IN MARKAZIA`, `—`, `N/A`, `TBA`) and slash-compound
 * names (`A / B`) (`E-074`). Retained for legacy callers; v2.1 catalog uses `isGenericPlaceholderHotelName`
 * plus `detectOrSimilarHotelName` (`orSimilar: true`).
 */
export function isPlaceholderOrCompoundHotelName(rawName: string): boolean {
  return (
    isGenericPlaceholderHotelName(rawName) || detectOrSimilarHotelName(rawName)
  );
}

/**
 * Sanitizes hotel Google Maps or video URLs, stripping SAER placeholder links
 * (`v=YOUR_LINK`, `youtube.com/results?`) and non-HTTP(S) schemes (`SAER-EC-15`).
 */
export function sanitizeHotelUrl(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (/YOUR_LINK/i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      (host === "youtube.com" ||
        host === "www.youtube.com" ||
        host === "m.youtube.com") &&
      parsed.pathname.toLowerCase().startsWith("/results")
    ) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * Normalizes upstream baggage typo `IKG` -> `KG` (`SAER-EC-19`) and collapses whitespace.
 */
export function normalizeBaggageText(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const normalized = raw
    .trim()
    .replace(/\s+/g, " ")
    .replace(/(\d)\s*IKG\b/gi, "$1 KG")
    .replace(/\bIKG\b/gi, "KG");
  return normalized.length > 0 ? normalized : null;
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
  const cleaned = normalizeBaggageText(raw);
  if (!cleaned) return { outboundKg: null, returnKg: null, isTwoPiece: false };
  const upper = cleaned.toUpperCase();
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
