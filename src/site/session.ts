import type { Page } from "playwright-core";
import { z } from "zod";
import {
  getSaerPage,
  SAER_UMRAH_URL,
  withBrowserPageLock,
} from "../chrome.js";
import { logger } from "../logger.js";
import { SAER_SELECTORS } from "./selectors.js";

export const PortalMarkupSchema = z.object({
  flightTicketsPkr: z.number().nonnegative().nullable(),
  groupTicketsPkr: z.number().nonnegative().nullable(),
  umrahPackagesPkr: z.number().nonnegative().nullable(),
  detectedFrom: z.enum(["api", "profile", "browse-badge", "unknown"]),
});

export type PortalMarkup = z.infer<typeof PortalMarkupSchema>;

export const SessionStatusSchema = z.object({
  signedIn: z.boolean(),
  requiresLogin: z.boolean(),
  verifyingSessionTimedOut: z.boolean(),
  currentUrl: z.string(),
  agencyName: z.string().nullable(),
  ledgerBalancePkr: z.number().nullable(),
  portalMarkup: PortalMarkupSchema,
});

export type SessionStatus = z.infer<typeof SessionStatusSchema>;

/**
 * Waits for SAER.PK's transient "Verifying session" splash/banner to finish resolving.
 */
export async function waitForSessionVerification(
  page: Page,
  timeoutMs: number = 12_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const bodyText = await page
      .evaluate(() => document.body?.innerText?.slice(0, 600) ?? "")
      .catch(() => "");
    if (!SAER_SELECTORS.verifyingSessionText.test(bodyText)) {
      return true;
    }
    await page.waitForTimeout(350);
  }
  return false;
}

function parsePkrAmount(text: string): number | null {
  const m = text.match(/PKR\s*([\d,]+(?:\.\d+)?)/i);
  if (!m?.[1]) return null;
  const num = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(num) ? num : null;
}

export async function inspectSessionOnPage(page: Page): Promise<SessionStatus> {
  const settled = await waitForSessionVerification(page, 12_000);
  const currentUrl = page.url();

  let hasShell = false;
  for (const sel of SAER_SELECTORS.authenticatedShellIndicators) {
    const count = await page.locator(sel).count().catch(() => 0);
    if (count > 0) {
      hasShell = true;
      break;
    }
  }

  let hasLoginForm = false;
  if (!hasShell) {
    for (const sel of SAER_SELECTORS.loginFormIndicators) {
      const count = await page.locator(sel).count().catch(() => 0);
      if (count > 0) {
        hasLoginForm = true;
        break;
      }
    }
  }

  const signedIn = hasShell && !hasLoginForm;
  if (!signedIn) {
    return SessionStatusSchema.parse({
      signedIn: false,
      requiresLogin: true,
      verifyingSessionTimedOut: !settled,
      currentUrl,
      agencyName: null,
      ledgerBalancePkr: null,
      portalMarkup: {
        flightTicketsPkr: null,
        groupTicketsPkr: null,
        umrahPackagesPkr: null,
        detectedFrom: "unknown",
      },
    });
  }

  const headerInfo = await page
    .evaluate(() => {
      const header =
        document.querySelector("header") ??
        document.querySelector("nav") ??
        document.body;
      const text = header?.innerText ?? "";
      return text.slice(0, 1500);
    })
    .catch(() => "");

  const ledgerMatch = headerInfo.match(/LEDGER[\s\r\n]*PKR\s*[\d,]+(?:\.\d+)?/i);
  let ledgerBalancePkr = ledgerMatch ? parsePkrAmount(ledgerMatch[0]) : null;

  const agencyMatch = headerInfo.match(/([A-Z0-9][A-Z0-9 &.'-]{2,40})\s*[\r\n]+\s*Agency Portal/i);
  const agencyName = agencyMatch?.[1]?.trim() ?? null;

  // Prefer authoritative read-only API endpoints for exact balance & markup (Spec 0009 AC-1)
  const apiMeta = await page
    .evaluate(async () => {
      const token = localStorage.getItem("access_token") ?? "";
      if (!token) return null;
      const headers = { Authorization: `Bearer ${token}` };
      const [balRes, mkRes] = await Promise.all([
        fetch("https://api.saer.pk/api/finance/reports/agency-balance", { headers }).catch(() => null),
        fetch("https://api.saer.pk/api/agencies/me/markup", { headers }).catch(() => null),
      ]);
      const bal = balRes?.ok ? ((await balRes.json().catch(() => null)) as { balance?: number } | null) : null;
      const mk = mkRes?.ok
        ? ((await mkRes.json().catch(() => null)) as {
            group_tickets?: number;
            umrah?: number;
            flights?: number;
          } | null)
        : null;
      return { bal, mk };
    })
    .catch(() => null);

  if (typeof apiMeta?.bal?.balance === "number" && Number.isFinite(apiMeta.bal.balance)) {
    ledgerBalancePkr = apiMeta.bal.balance;
  }

  if (apiMeta?.mk) {
    return SessionStatusSchema.parse({
      signedIn: true,
      requiresLogin: false,
      verifyingSessionTimedOut: !settled,
      currentUrl,
      agencyName,
      ledgerBalancePkr,
      portalMarkup: {
        flightTicketsPkr: typeof apiMeta.mk.flights === "number" ? apiMeta.mk.flights : 0,
        groupTicketsPkr:
          typeof apiMeta.mk.group_tickets === "number" ? apiMeta.mk.group_tickets : 0,
        umrahPackagesPkr: typeof apiMeta.mk.umrah === "number" ? apiMeta.mk.umrah : 0,
        detectedFrom: "api",
      },
    });
  }

  const markupBadgeMatch = await page
    .evaluate(() => {
      const body = document.body?.innerText ?? "";
      const m = body.match(/\+\s*PKR\s*([\d,]+)\s*your\s+markup/i);
      return m?.[1] ?? null;
    })
    .catch(() => null);

  const badgeMarkup = markupBadgeMatch
    ? Number(markupBadgeMatch.replace(/,/g, ""))
    : null;

  const onTickets = /\/group-tickets/i.test(currentUrl);
  const onUmrah = /\/umrah-packages/i.test(currentUrl);

  return SessionStatusSchema.parse({
    signedIn: true,
    requiresLogin: false,
    verifyingSessionTimedOut: !settled,
    currentUrl,
    agencyName,
    ledgerBalancePkr,
    portalMarkup: {
      flightTicketsPkr: null,
      groupTicketsPkr: onTickets && badgeMarkup !== null ? badgeMarkup : null,
      umrahPackagesPkr: onUmrah && badgeMarkup !== null ? badgeMarkup : null,
      detectedFrom: badgeMarkup !== null ? "browse-badge" : "unknown",
    },
  });
}

export async function checkSaerSession(): Promise<SessionStatus> {
  return withBrowserPageLock(async () => {
    const page = await getSaerPage(SAER_UMRAH_URL);
    try {
      const status = await inspectSessionOnPage(page);
      logger.info("SAER.PK session checked", {
        signedIn: status.signedIn,
        currentUrl: status.currentUrl,
        hasLedger: status.ledgerBalancePkr !== null,
      });
      return status;
    } catch (err: unknown) {
      logger.warn("SAER.PK session check failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      return SessionStatusSchema.parse({
        signedIn: false,
        requiresLogin: true,
        verifyingSessionTimedOut: false,
        currentUrl: page.url(),
        agencyName: null,
        ledgerBalancePkr: null,
        portalMarkup: {
          flightTicketsPkr: null,
          groupTicketsPkr: null,
          umrahPackagesPkr: null,
          detectedFrom: "unknown",
        },
      });
    }
  });
}
