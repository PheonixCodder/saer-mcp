# 0010. Hybrid `~/.saer-mcp/.env` Auto-Login Vault & In-Browser Batch Expansion

**Date**: 2026-11-26
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #11
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-04`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/auth-vault.ts`, `src/site/session.ts`, `src/site/api.ts`, `src/site/packages.ts`, `src/core.ts`
- `tests/security/auth-vault.test.ts`

---

## Summary

Adds optional local `~/.saer-mcp/.env` (`SAER_EMAIL` / `SAER_PASSWORD`) single-attempt auto-login strictly outside Git (`CONST-SEC-02`) for hands-free recovery after PC reboots or session expiry (aborting immediately on CAPTCHA, 2FA, or portal errors), alongside `saerApiJsonBatch()` in-browser parallel flight expansion cutting 53-flight 512-row scans (`27,136` packages) from ~6 minutes down to ~8 seconds.

---

## Requirements & Acceptance Criteria (EARS)

- **AC-1**: When `~/.saer-mcp/.env` contains `SAER_EMAIL` and `SAER_PASSWORD`, `loadAutoLoginCredentials()` shall load them strictly from outside Git without ever exposing raw values in `saer_status`, logs, or fixtures (`CONST-SEC-02`).
- **AC-2**: When an authenticated session expires and `~/.saer-mcp/.env` is configured, `inspectSessionOnPage(..., { allowAutoLogin: true })` shall perform at most one sign-in attempt, immediately aborting with `0` retries if CAPTCHA, 2FA, or login errors appear.
- **AC-3**: When `fetchDeepExpandedCandidates()` expands multiple matching flights, `saerApiJsonBatch()` shall run bounded in-browser parallel `GET` requests under a single page lock and `assertReadOnlyApiPath()` allowlist (`CONST-SEC-01`).

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `saer_status.autoLoginConfigured` | `boolean` | `hasAutoLoginCredentials()` (`~/.saer-mcp/.env`) |
| `saerApiJsonBatch()` | Batched read-only JSON responses | `src/site/api.ts` (`CONST-SEC-01` allowlist) |

---

## Build Plan

- [x] **Milestone 1**: Implement `src/auth-vault.ts`, `attemptSingleAutoLogin()` in `src/site/session.ts`, and `saerApiJsonBatch()` in `src/site/api.ts` — satisfies **AC-1**–**AC-3**
- [x] **Milestone 2**: Add `tests/security/auth-vault.test.ts` and certify all 5 gates — satisfies **AC-1**–**AC-3**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**, **AC-2** | `CONST-SEC-02`, `CONST-SEC-04` | `tests/security/auth-vault.test.ts` | `npm test` + `npm run cdd:check` |
| **AC-3** | `CONST-SEC-01` | `tests/security/quote-redaction.test.ts` | `npm test` + `npm run cdd:check` |
