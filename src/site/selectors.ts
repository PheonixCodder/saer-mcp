/**
 * Centralized SAER.PK Agent Portal Selectors & Constants (Spec 0002).
 * Refined empirically after `npm run discover` against live https://agent.saer.pk/.
 */

export const SAER_SELECTORS = {
  verifyingSessionText: /verifying\s+session/i,
  loginFormIndicators: [
    'input[type="password"]',
    'button:has-text("Sign in")',
    'button:has-text("Login")',
    'text=/google authenticator|two-step|2fa|verification code/i',
  ],
  authenticatedShellIndicators: [
    'a[href*="/umrah-packages"]',
    'a[href*="/group-tickets"]',
    'header >> text=/LEDGER/i',
    'a[href*="/bookings"], a[href*="/booking-history"]',
  ],
  umrahTabs: {
    allFlights: 'button:has-text("All flights"), [role="tab"]:has-text("All flights")',
    withFlight: 'button:has-text("With flight"), [role="tab"]:has-text("With flight")',
    withoutFlight:
      'button:has-text("Without flight"), [role="tab"]:has-text("Without flight")',
  },
} as const;
