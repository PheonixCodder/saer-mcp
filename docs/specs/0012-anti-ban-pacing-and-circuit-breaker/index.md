# 0012. Anti-Ban Concurrency = 1 Pacing, Bounded Flight Expansion & 60-Minute Circuit Breaker

**Date**: 2026-12-08
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #13
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-04`, `CONST-SEC-06`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/site/pacing.ts`, `src/site/api.ts`, `src/site/session.ts`, `src/site/packages.ts`, `src/site/tickets.ts`, `src/site/export.ts`
- `src/domain/ranking.ts`, `src/core.ts`, `src/index.ts`, `src/playbook.ts`
- `tests/pacing.test.ts`, `tests/domain/alramlah-vendor-sync-v2.test.ts`, `tests/domain/saer-core-sync-v2.test.ts`

---

## Summary

Hardens `saer-mcp` against upstream SAER.PK rate limiting and account bans (`OD-08` / Al Ramlah `Spec 0044` `CONST-SYNC-02` / `OD-13`) by replacing parallel `saerApiJsonBatch` workers, `Promise.all` API bursts, `429` retry loops, and unbounded `maxFlightsToExpand: 0` scans with strict `concurrency = 1` human-jittered pacing (`4–8s` standard API, `8–14s` deep `?flight=`), a `1..15` expansion ceiling (default `5`), a prioritized `flightIds` (`max 15`) batch filter for drip sync, and an immediate persistent 60-minute `cooldown.json` circuit breaker on `429/403/502/503/504` or CAPTCHA/2FA challenges.

---

## Requirements & Acceptance Criteria (EARS)

**User stories**:
- As the **Al Ramlah Travels Owner / Operator**, I want `saer-mcp` to throttle all SAER.PK portal traffic strictly sequentially (`concurrency = 1`) with human jitter and immediately enter a persistent 60-minute cooldown upon any `429/403/5xx` or CAPTCHA/2FA challenge so our B2B agent account is never flagged or banned.

**Acceptance criteria**:
- **AC-1**: When `saerApiJson` or `saerApiJsonBatch` executes any SAER.PK request, the transport layer shall enforce `assertSaerCircuitClosed()`, `concurrency = 1` sequential execution (ignoring caller `concurrency > 1`), randomized human jitter (`4,000–8,000ms` standard, `8,000–14,000ms` deep `?flight=`; `0ms` in `VITEST` unless pacing DI is explicitly enabled), and sequential `await` calls across `packages.ts`, `tickets.ts`, and `session.ts` (`0` `Promise.all` API bursts).
- **AC-2**: When SAER.PK responds with HTTP `429`, `403`, `502`, `503`, `504` (or auto-login encounters CAPTCHA/Turnstile/2FA lockouts), the transport shall execute **0 retries**, immediately trip `tripSaerCircuitBreaker()` persisting `~/.saer-mcp/cooldown.json` for 60 minutes, and throw `SaerCooldownError` before any subsequent browser/network call until `cooldownUntilMs` expires.
- **AC-3**: When `saer_packages_search` or `saer_export_alramlah` validates inputs or expands flights, Zod schemas (`shapes.packagesSearch`, `shapes.exportAlramlah`) shall reject `maxFlightsToExpand: 0` and `> 15`, clamp `fetchDeepExpandedCandidates` to `[1, 15]` (`DEFAULT_FLIGHTS_TO_EXPAND = 5`, `MAX_FLIGHTS_TO_EXPAND_CAP = 15`), and honor optional `flightIds` (`max 15`) in exact caller priority order.
- **AC-4**: When `saer_status` inspects portal health, `StatusResult` shall expose optional/nullable `cooldown: readSaerCooldownState()` and avoid hitting `agent.saer.pk` while cooldown is active.

---

## Feature Design & Value Sourcing

### API / MCP Tool Surface
| Tool / Module | Inputs (Zod) | Outputs | Errors / Guards |
| :--- | :--- | :--- | :--- |
| `src/site/pacing.ts` | `SaerPacerOptions`, `TripSaerCircuitBreakerParams` | `SaerCooldownState \| null`, `SaerCooldownError` | Atomic `~/.saer-mcp/cooldown.json` persistence, `0ms` default in `VITEST` |
| `saer_packages_search` / `saer_export_alramlah` | `maxFlightsToExpand` (`1..15`), `flightIds` (`1..15`) | Prioritized deep flight rows (`concurrency = 1`) | Zod rejection of `0` / `>15`, `SaerCooldownError` |
| `saer_status` | `shapes.status` | `StatusResult` (`cooldown` field) | Skips live session check when cooldown open |

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `StatusResult.cooldown` | Active 60m cooldown state or `null` | `readSaerCooldownState()` reading `~/.saer-mcp/cooldown.json` |
| `SaerCooldownError.cooldownUntilIso` | ISO-8601 expiry timestamp (`now + 60m`) | `tripSaerCircuitBreaker()` on `429/403/502/503/504/challenge` |
| `fetchDeepExpandedCandidates.flightsExpanded` | `<= 15` (default `5`) | `MAX_FLIGHTS_TO_EXPAND_CAP` / `DEFAULT_FLIGHTS_TO_EXPAND` & `flightIds` |

### Security & Redaction Check
- Confirm `CONST-SEC-01` (read-only allowlist intact), `CONST-SEC-02` (never bypasses CAPTCHA/2FA; trips `"challenge"` cooldown instead), `CONST-SEC-04` (`0` `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, clean stdout), and `CONST-SEC-06` (`concurrency = 1` + 60-minute circuit breaker).

---

## Build Plan

- [x] **Milestone 1**: Create `src/site/pacing.ts` (`SaerCooldownError`, `cooldown.json` atomic persistence, `createSaerPacer`, `waitForSaerPacingSlot`, `tripSaerCircuitBreaker`, `assertSaerCircuitClosed`, `readSaerCooldownState`) — satisfies **AC-1**, **AC-2**
- [x] **Milestone 2**: Harden `src/site/api.ts` (remove all `429` retry loops, sequential `concurrency = 1` batch, immediate `SaerCooldownError` throw) and eliminate `Promise.all` API bursts in `src/site/session.ts`, `src/site/packages.ts`, `src/site/tickets.ts`, and `src/site/export.ts` — satisfies **AC-1**, **AC-2**
- [x] **Milestone 3**: Cap `maxFlightsToExpand` (`1..15`, default `5`), add `flightIds` priority filter (`max 15`) and `StatusResult.cooldown` across `src/domain/ranking.ts`, `src/site/packages.ts`, `src/core.ts`, `src/index.ts`, and `src/playbook.ts` — satisfies **AC-3**, **AC-4**
- [x] **Milestone 4**: Add `tests/pacing.test.ts`, update `tests/domain/alramlah-vendor-sync-v2.test.ts` & `tests/domain/saer-core-sync-v2.test.ts`, update CDD/SDD governance docs, and verify `typecheck`, `lint`, `test`, `cdd:check`, and `build` — satisfies **AC-1**–**AC-4**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**, **AC-2** | `CONST-SEC-06` | `tests/pacing.test.ts` | `npm test` + `npm run cdd:check` |
| **AC-3** | `CONST-SEC-04`, `CONST-SEC-06` | `tests/pacing.test.ts`, `tests/domain/alramlah-vendor-sync-v2.test.ts`, `tests/domain/saer-core-sync-v2.test.ts` | `npm test` + `npm run cdd:check` |
| **AC-4** | `CONST-SEC-04`, `CONST-SEC-06` | `tests/pacing.test.ts` | `npm test` + `npm run cdd:check` |
