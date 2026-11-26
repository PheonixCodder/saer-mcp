# 0002. 2FA-Safe Session Guard & Live SAER.PK Portal Discovery

**Date**: 2026-11-26
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #3
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-05`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/login.ts`, `src/discover.ts`, `src/site/selectors.ts`, `src/site/session.ts`
- `tests/security/logger-and-readonly.test.ts`

---

## Summary

Implements manual 2FA-safe Chrome login (`npm run login`), `"Verifying session"`-aware session verification (`ensureAuthenticated()`), read-only `LEDGER` balance & `Profile > Markup` detection, centralized selectors, and read-only empirical DOM + passive XHR/JSON discovery (`npm run discover`) across `agent.saer.pk/umrah-packages` and `agent.saer.pk/group-tickets`.

---

## Requirements & Acceptance Criteria (EARS)

- **AC-1**: When the operator runs `npm run login`, the system shall launch dedicated Chrome on `127.0.0.1:9335` with profile `~/.saer-mcp/chrome-profile` opened to `https://agent.saer.pk/` without touching passwords or 2FA codes.
- **AC-2**: When `ensureAuthenticated()` inspects `agent.saer.pk`, the system shall wait for `"Verifying session"` to settle, detect whether the agency shell is active, and return `{ signedIn: false, requiresLogin: true }` with an actionable hint if redirected to login/2FA.
- **AC-3**: When `npm run discover` runs against an authenticated Chrome session, the system shall navigate read-only across `/umrah-packages` and `/group-tickets`, passively record JSON/XHR responses and DOM structure, scrub PII/tokens/cookies (`CONST-SEC-02`), and never click any mutating/booking CTA (`CONST-SEC-01`).

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `SessionStatus.signedIn` | `boolean` | Live `agent.saer.pk` URL & sidebar/header presence (`src/site/session.ts`) |
| `SessionStatus.ledgerBalancePkr` | `number \| null` | Top-bar `LEDGER` balance pill (read-only) |
| `SessionStatus.portalMarkup` | `{ flightTicketsPkr, groupTicketsPkr, umrahPackagesPkr }` | Read-only `Profile > Markup` or live browse badge |

---

## Build Plan

- [ ] **Milestone 1**: Implement `src/site/selectors.ts`, `src/site/session.ts`, `src/login.ts`, `src/discover.ts` — satisfies **AC-1**, **AC-2**, **AC-3**
- [ ] **Milestone 2**: Verify static `CONST-SEC-01` read-only guard tests + live `npm run login` & `npm run discover` — satisfies **AC-1**–**AC-3**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**, **AC-2**, **AC-3** | `CONST-SEC-01`, `CONST-SEC-02` | `tests/security/logger-and-readonly.test.ts` | `npm test` + `npm run cdd:check` |
