import type { Page } from "playwright-core";
import { z } from "zod";
import {
  hasAutoLoginCredentials,
  loadAutoLoginCredentials,
} from "../auth-vault.js";
import {
  getSaerPage,
  SAER_LOGIN_URL,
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
  requires2fa: z.boolean().optional().default(false),
  autoLoginConfigured: z.boolean().optional().default(false),
  autoLoginAttempted: z.boolean().optional().default(false),
  verifyingSessionTimedOut: z.boolean(),
  currentUrl: z.string(),
  agencyName: z.string().nullable(),
  ledgerBalancePkr: z.number().nullable(),
  portalMarkup: PortalMarkupSchema,
});

export type SessionStatus = z.infer<typeof SessionStatusSchema>;

/**
 * Waits for SAER.PK's React SPA to hydrate and its transient "Verifying session" banner to settle.
 */
export async function waitForSessionVerification(
  page: Page,
  timeoutMs: number = 12_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const bodyText = await page
      .evaluate(() => (document.body?.innerText ?? "").trim().slice(0, 600))
      .catch(() => "");
    if (bodyText.length > 0 && !SAER_SELECTORS.verifyingSessionText.test(bodyText)) {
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

/**
 * Single-attempt auto-login using external ~/.saer-mcp/.env credentials (CONST-SEC-02).
 * Immediately aborts with 0 retries if CAPTCHA, 2FA, or invalid-credential error appears.
 */
async function attemptSingleAutoLogin(page: Page): Promise<{
  attempted: boolean;
  requires2fa: boolean;
}> {
  const creds = loadAutoLoginCredentials();
  if (!creds) return { attempted: false, requires2fa: false };

  if (!/agent\.saer\.pk/i.test(page.url())) {
    await page
      .goto(SAER_LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 25_000 })
      .catch(() => undefined);
  }
  await waitForSessionVerification(page, 8_000);

  // Abort immediately if CAPTCHA or 2FA prompt is already visible
  const bodyText = await page
    .evaluate(() => document.body?.innerText ?? "")
    .catch(() => "");
  if (/captcha|verify you are human|turnstile|recaptcha/i.test(bodyText)) {
    logger.warn("Auto-login aborted: CAPTCHA detected on agent.saer.pk");
    return { attempted: true, requires2fa: false };
  }
  if (/google authenticator|two-step|verification code|authenticator code/i.test(bodyText)) {
    logger.info("Auto-login paused: 2FA verification screen detected");
    return { attempted: true, requires2fa: true };
  }

  const emailInput = page
    .locator(
      'input[type="email"], input[name="email"], input[placeholder*="agency.com" i], input[placeholder*="email" i], input[type="text"]',
    )
    .first();
  const passInput = page.locator('input[type="password"]').first();
  const submitBtn = page
    .locator('button[type="submit"], button:has-text("Sign in"), button:has-text("Login")')
    .first();

  await passInput.waitFor({ state: "visible", timeout: 8_000 }).catch(() => undefined);

  if (
    (await emailInput.count()) === 0 ||
    (await passInput.count()) === 0 ||
    (await submitBtn.count()) === 0
  ) {
    return { attempted: false, requires2fa: false };
  }

  logger.info("Attempting single-shot SAER.PK auto-login from ~/.saer-mcp/.env");
  await emailInput.fill(creds.email);
  await passInput.fill(creds.password);
  await submitBtn.click();

  // Wait up to 15s for authenticated token/shell or 2FA/error screen
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(400);
    const hasToken = await page
      .evaluate(() => Boolean(localStorage.getItem("access_token")))
      .catch(() => false);
    const passStillVisible = (await passInput.count().catch(() => 0)) > 0;
    if (hasToken && !passStillVisible) {
      logger.info("SAER.PK single-shot auto-login succeeded (access_token acquired)");
      return { attempted: true, requires2fa: false };
    }
    for (const sel of SAER_SELECTORS.authenticatedShellIndicators) {
      if (!passStillVisible && (await page.locator(sel).count().catch(() => 0)) > 0) {
        logger.info("SAER.PK single-shot auto-login succeeded");
        return { attempted: true, requires2fa: false };
      }
    }
    const postText = await page
      .evaluate(() => document.body?.innerText ?? "")
      .catch(() => "");
    if (/google authenticator|two-step|verification code|authenticator code|6-digit/i.test(postText)) {
      logger.info("SAER.PK auto-login reached 2FA screen; waiting for manual code");
      return { attempted: true, requires2fa: true };
    }
    if (/invalid|incorrect|wrong password|failed|too many/i.test(postText)) {
      logger.warn("SAER.PK auto-login aborted due to portal login error");
      return { attempted: true, requires2fa: false };
    }
  }

  return { attempted: true, requires2fa: false };
}

export async function inspectSessionOnPage(
  page: Page,
  options?: { allowAutoLogin?: boolean },
): Promise<SessionStatus> {
  const autoLoginConfigured = hasAutoLoginCredentials();
  const settled = await waitForSessionVerification(page, 12_000);
  let currentUrl = page.url();

  const detectSignedIn = async (): Promise<{ hasShell: boolean; hasLoginForm: boolean }> => {
    let hasLoginForm = false;
    for (const sel of SAER_SELECTORS.loginFormIndicators) {
      const count = await page.locator(sel).count().catch(() => 0);
      if (count > 0) {
        hasLoginForm = true;
        break;
      }
    }
    const hasAccessToken = await page
      .evaluate(() => Boolean(localStorage.getItem("access_token")))
      .catch(() => false);
    let hasShell = hasAccessToken;
    if (!hasShell && !hasLoginForm) {
      for (const sel of SAER_SELECTORS.authenticatedShellIndicators) {
        const count = await page.locator(sel).count().catch(() => 0);
        if (count > 0) {
          hasShell = true;
          break;
        }
      }
    }
    return { hasShell, hasLoginForm };
  };

  let { hasShell, hasLoginForm } = await detectSignedIn();
  let autoLoginAttempted = false;
  let requires2fa = false;

  if ((!hasShell || hasLoginForm) && options?.allowAutoLogin && autoLoginConfigured) {
    const attempt = await attemptSingleAutoLogin(page);
    autoLoginAttempted = attempt.attempted;
    requires2fa = attempt.requires2fa;
    currentUrl = page.url();
    ({ hasShell, hasLoginForm } = await detectSignedIn());
  }

  const signedIn = hasShell && !hasLoginForm;
  if (!signedIn) {
    return SessionStatusSchema.parse({
      signedIn: false,
      requiresLogin: true,
      requires2fa,
      autoLoginConfigured,
      autoLoginAttempted,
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
      requires2fa: false,
      autoLoginConfigured,
      autoLoginAttempted,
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
    requires2fa: false,
    autoLoginConfigured,
    autoLoginAttempted,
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
      const status = await inspectSessionOnPage(page, { allowAutoLogin: true });
      logger.info("SAER.PK session checked", {
        signedIn: status.signedIn,
        currentUrl: status.currentUrl,
        hasLedger: status.ledgerBalancePkr !== null,
        autoLoginConfigured: status.autoLoginConfigured,
      });
      return status;
    } catch (err: unknown) {
      logger.warn("SAER.PK session check failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      return SessionStatusSchema.parse({
        signedIn: false,
        requiresLogin: true,
        requires2fa: false,
        autoLoginConfigured: hasAutoLoginCredentials(),
        autoLoginAttempted: false,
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
