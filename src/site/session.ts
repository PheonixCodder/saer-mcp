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
import {
  assertSaerCircuitClosed,
  detectChallengeResponse,
  isCircuitBreakerStatus,
  markSaerRequestCompleted,
  SaerCooldownError,
  tripSaerCircuitBreaker,
  waitForSaerPacingSlot,
} from "./pacing.js";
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

/**
 * Decodes a 3-segment JWT payload and checks whether `exp` is expired (with 30s clock skew buffer).
 * Returns `false` if expired; non-JWT opaque tokens return `true` when non-empty.
 */
export function isAccessTokenUnexpired(
  token: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!token) return false;
  const trimmed = token.trim();
  if (!trimmed) return false;
  const parts = trimmed.split(".");
  if (parts.length !== 3 || !parts[1]) {
    return true;
  }
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const decoded = JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as {
      exp?: unknown;
    } | null;
    if (decoded && typeof decoded.exp === "number" && Number.isFinite(decoded.exp)) {
      return decoded.exp * 1000 > nowMs + 30_000;
    }
    return true;
  } catch {
    return false;
  }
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
    await waitForSaerPacingSlot("standard");
    try {
      await page
        .goto(SAER_LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 25_000 })
        .catch(() => undefined);
    } finally {
      markSaerRequestCompleted();
    }
  }
  await waitForSessionVerification(page, 8_000);

  // Abort immediately if CAPTCHA, Cloudflare, or 2FA prompt is already visible
  const bodyText = await page
    .evaluate(() => document.body?.innerText ?? "")
    .catch(() => "");
  const challengeHit = detectChallengeResponse(bodyText);
  if (challengeHit) {
    logger.warn("Auto-login aborted: Cloudflare/HTML challenge detected on agent.saer.pk");
    tripSaerCircuitBreaker({
      status: "challenge",
      apiPath: SAER_LOGIN_URL,
      reason: `Cloudflare/anti-bot challenge detected during auto-login: ${challengeHit}`,
    });
    return { attempted: true, requires2fa: false };
  }
  if (/captcha|verify you are human|turnstile|recaptcha/i.test(bodyText)) {
    logger.warn("Auto-login aborted: CAPTCHA detected on agent.saer.pk");
    tripSaerCircuitBreaker({
      status: "challenge",
      apiPath: SAER_LOGIN_URL,
      reason: "CAPTCHA/Turnstile challenge detected on agent.saer.pk during auto-login.",
    });
    return { attempted: true, requires2fa: false };
  }
  if (/google authenticator|two-step|verification code|authenticator code/i.test(bodyText)) {
    logger.info("Auto-login paused: 2FA verification screen detected");
    tripSaerCircuitBreaker({
      status: "challenge",
      apiPath: SAER_LOGIN_URL,
      reason: "2FA verification prompt detected on agent.saer.pk during auto-login.",
    });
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

  if ((await passInput.count()) === 0) {
    // If sitting on an expired SPA shell without a login form, clear stale token and reload login URL
    await page
      .evaluate(() => {
        localStorage.removeItem("access_token");
      })
      .catch(() => undefined);
    await waitForSaerPacingSlot("standard");
    try {
      await page
        .goto(SAER_LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 25_000 })
        .catch(() => undefined);
    } finally {
      markSaerRequestCompleted();
    }
    await waitForSessionVerification(page, 8_000);
    await passInput.waitFor({ state: "visible", timeout: 8_000 }).catch(() => undefined);
  }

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
      .evaluate(() => {
        const tok = localStorage.getItem("access_token");
        if (!tok) return false;
        const parts = tok.trim().split(".");
        if (parts.length !== 3 || !parts[1]) return true;
        try {
          const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
          const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
          const payload = JSON.parse(atob(padded)) as { exp?: unknown } | null;
          if (payload && typeof payload.exp === "number") {
            return payload.exp * 1000 > Date.now() + 30_000;
          }
          return true;
        } catch {
          return false;
        }
      })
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
    const postChallenge = detectChallengeResponse(postText);
    if (postChallenge) {
      logger.warn("SAER.PK auto-login aborted due to Cloudflare/HTML challenge");
      tripSaerCircuitBreaker({
        status: "challenge",
        apiPath: SAER_LOGIN_URL,
        reason: `Challenge encountered after auto-login submit: ${postChallenge}`,
      });
      return { attempted: true, requires2fa: false };
    }
    if (/google authenticator|two-step|verification code|authenticator code|6-digit/i.test(postText)) {
      logger.info("SAER.PK auto-login reached 2FA screen; waiting for manual code");
      tripSaerCircuitBreaker({
        status: "challenge",
        apiPath: SAER_LOGIN_URL,
        reason: "2FA verification prompt encountered after auto-login submit.",
      });
      return { attempted: true, requires2fa: true };
    }
    if (
      /invalid\s+(?:email|password|credentials|login)|incorrect\s+(?:email|password|credentials)|wrong\s+password|login\s+failed|authentication\s+failed|too\s+many\s+(?:attempts|requests)/i.test(
        postText,
      )
    ) {
      logger.warn("SAER.PK auto-login aborted due to portal login error");
      tripSaerCircuitBreaker({
        status: /too\s+many/i.test(postText) ? 429 : 403,
        apiPath: SAER_LOGIN_URL,
        reason: "Portal login error / rate limit encountered during auto-login.",
      });
      return { attempted: true, requires2fa: false };
    }
  }

  return { attempted: true, requires2fa: false };
}

export async function inspectSessionOnPage(
  page: Page,
  options?: { allowAutoLogin?: boolean; fetchApiMeta?: boolean },
): Promise<SessionStatus> {
  const autoLoginConfigured = hasAutoLoginCredentials();
  const settled = await waitForSessionVerification(page, 12_000);
  let currentUrl = page.url();

  const detectSignedIn = async (): Promise<{ hasShell: boolean; hasLoginForm: boolean }> => {
    const pageHtmlSample = await page
      .evaluate(() => (document.documentElement?.outerHTML ?? "").slice(0, 8_000))
      .catch(() => "");
    const pageChallenge = detectChallengeResponse(pageHtmlSample);
    if (pageChallenge) {
      throw tripSaerCircuitBreaker({
        status: "challenge",
        apiPath: currentUrl,
        reason: `Challenge page detected on agent.saer.pk: ${pageChallenge}`,
      });
    }

    let hasLoginForm = false;
    for (const sel of SAER_SELECTORS.loginFormIndicators) {
      const count = await page.locator(sel).count().catch(() => 0);
      if (count > 0) {
        hasLoginForm = true;
        break;
      }
    }
    const rawAccessToken = await page
      .evaluate(() => localStorage.getItem("access_token"))
      .catch(() => null);
    const hasValidAccessToken = isAccessTokenUnexpired(rawAccessToken);
    const hasExpiredAccessToken = Boolean(rawAccessToken && !hasValidAccessToken);
    let hasShell = hasValidAccessToken;
    if (!hasShell && !hasLoginForm && !hasExpiredAccessToken) {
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

  // Prefer authoritative read-only API endpoints sequentially for exact balance & markup (Spec 0009 AC-1, CONST-SYNC-02)
  let apiMeta: {
    bal: { balance?: number } | null;
    mk: { group_tickets?: number; umrah?: number; flights?: number } | null;
  } | null = null;

  if (options?.fetchApiMeta !== false) {
    assertSaerCircuitClosed();
    await waitForSaerPacingSlot("standard");
    let balOut: {
      status: number;
      text: string;
      cfMitigated?: string;
      data: { balance?: number } | null;
    } = {
      status: 0,
      text: "",
      data: null,
    };
    try {
      balOut = await page.evaluate(async () => {
        const token = localStorage.getItem("access_token") ?? "";
        if (!token) return { status: 0, text: "", data: null };
        const res = await fetch("https://api.saer.pk/api/finance/reports/agency-balance", {
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => null);
        if (!res) return { status: 0, text: "", data: null };
        const cfMitigated = res.headers?.get?.("cf-mitigated") ?? undefined;
        const text = await res.text().catch(() => "");
        let data: { balance?: number } | null = null;
        if (res.ok && text) {
          try {
            data = JSON.parse(text) as { balance?: number };
          } catch {
            data = null;
          }
        }
        return {
          status: res.status,
          text,
          ...(cfMitigated ? { cfMitigated } : {}),
          data,
        };
      });
    } finally {
      markSaerRequestCompleted();
    }
    if (isCircuitBreakerStatus(balOut.status)) {
      throw tripSaerCircuitBreaker({
        status: balOut.status,
        apiPath: "/api/finance/reports/agency-balance",
        reason: `SAER.PK API GET /api/finance/reports/agency-balance failed with HTTP ${balOut.status}.`,
      });
    }
    const balChallenge = detectChallengeResponse(balOut.text, balOut.cfMitigated);
    if (balChallenge) {
      throw tripSaerCircuitBreaker({
        status: "challenge",
        apiPath: "/api/finance/reports/agency-balance",
        reason: `SAER.PK balance endpoint intercepted by challenge: ${balChallenge}`,
      });
    }

    assertSaerCircuitClosed();
    await waitForSaerPacingSlot("standard");
    let mkOut: {
      status: number;
      text: string;
      cfMitigated?: string;
      data: { group_tickets?: number; umrah?: number; flights?: number } | null;
    } = { status: 0, text: "", data: null };
    try {
      mkOut = await page.evaluate(async () => {
        const token = localStorage.getItem("access_token") ?? "";
        if (!token) return { status: 0, text: "", data: null };
        const res = await fetch("https://api.saer.pk/api/agencies/me/markup", {
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => null);
        if (!res) return { status: 0, text: "", data: null };
        const cfMitigated = res.headers?.get?.("cf-mitigated") ?? undefined;
        const text = await res.text().catch(() => "");
        let data: { group_tickets?: number; umrah?: number; flights?: number } | null = null;
        if (res.ok && text) {
          try {
            data = JSON.parse(text) as {
              group_tickets?: number;
              umrah?: number;
              flights?: number;
            };
          } catch {
            data = null;
          }
        }
        return {
          status: res.status,
          text,
          ...(cfMitigated ? { cfMitigated } : {}),
          data,
        };
      });
    } finally {
      markSaerRequestCompleted();
    }
    if (isCircuitBreakerStatus(mkOut.status)) {
      throw tripSaerCircuitBreaker({
        status: mkOut.status,
        apiPath: "/api/agencies/me/markup",
        reason: `SAER.PK API GET /api/agencies/me/markup failed with HTTP ${mkOut.status}.`,
      });
    }
    const mkChallenge = detectChallengeResponse(mkOut.text, mkOut.cfMitigated);
    if (mkChallenge) {
      throw tripSaerCircuitBreaker({
        status: "challenge",
        apiPath: "/api/agencies/me/markup",
        reason: `SAER.PK markup endpoint intercepted by challenge: ${mkChallenge}`,
      });
    }

    apiMeta = { bal: balOut.data, mk: mkOut.data };
  }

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
  assertSaerCircuitClosed();
  return withBrowserPageLock(async () => {
    assertSaerCircuitClosed();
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
      if (err instanceof SaerCooldownError) {
        throw err;
      }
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
