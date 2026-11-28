# 0011. Al Ramlah Vendor Sync v2 Batch Export (`packages[]` + `tickets[]`) & Authenticated Push

**Date**: 2026-11-27
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #12
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-03`, `CONST-SEC-04`, `CONST-DOM-01`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/auth-vault.ts`, `src/logger.ts`, `src/formatters/alramlah-studio.ts`
- `src/site/packages.ts`, `src/site/tickets.ts`, `src/domain/ranking.ts`
- `src/core.ts`, `src/remote.ts`, `src/index.ts`, `src/playbook.ts`
- `tests/domain/alramlah-vendor-sync-v2.test.ts`, `tests/domain/saer-core-sync-v2.test.ts`, `tests/security/auth-vault.test.ts`, `tests/coordinator/owner-and-timeout.test.ts`

---

## Summary

Upgrades `saer_export_alramlah` from single-package `al-ramlah-studio/v1` export to Zod-validated batch `al-ramlah-vendor-sync/v2` (`packages[]` across both `all_flights` 512-row matrices and `without_flight` land packages with `flightGroupKey` grouping, plus `tickets[]` from `/api/flights/agency`, all normalized to `trueNetPkr` with `<= 0`/missing preserved as `null` `"On Request"`), adds `saer_push_alramlah` to push authenticated payloads to Al Ramlah Travels' `/api/admin/vendor-sync`, and ratifies `OD-07` distinguishing agency-internal B2B sync from client-redacted `saer_format_quote`.

---

## Requirements & Acceptance Criteria (EARS)

**User stories**:
- As an **Al Ramlah Travels Operations Consultant / Admin**, I want to batch-export and push SAER.PK Umrah packages (`all_flights` + `without_flight`) and Group Air Tickets (`al-ramlah-vendor-sync/v2`) directly to Al Ramlah Travels' admin catalog with true wholesale `trueNetPkr` while keeping client-facing WhatsApp quotes 100% wholesale-redacted.

**Acceptance criteria**:
- **AC-1**: When `buildAlRamlahVendorSyncV2()` formats `with_flight` (`all_flights`) and `land_only` (`without_flight`) packages, it shall validate against `AlRamlahVendorSyncPayloadV2Schema`, assign deterministic `vendorExternalRef` (`saer:${packageId}`) and `flightGroupKey` (`saer:flight:${flightId}` or `saer:land:${durationDays}:${makkahNights}-${madinahNights}`), normalize `trueNetPkr` (`<= 0` or missing tiers strictly `null` per `CONST-DOM-01`, `quint: null`), and emit exact outbound/return flight times and Makkah/Madinah hotel metadata.
- **AC-2**: When `buildAlRamlahVendorSyncV2()` formats Group Air Tickets, it shall classify `category` (`umrah`, `ksa_one_way`, `uae_one_way`, `gulf_other`, `uk_other`), preserve `rawAlreadyNet` true net PKR (`trueNetPkr.adult`, `child`, `infant`), skip unpriced (`<= 0`) tickets, and capture `outboundTime` / `returnTime` and `mealIncluded`.
- **AC-3**: When `saer_export_alramlah` runs, it shall support single `optionId` / `packageId` (1-element `packages[]`), batch `optionIds` / `packageIds`, or filter criteria across `all_flights` / `without_flight` / `both` plus optional `includeTickets` / `ticketFilters`, returning `AlRamlahVendorSyncPayloadV2`.
- **AC-4**: When `pushAlRamlahVendorSync()` / `saer_push_alramlah` pushes to Al Ramlah Travels, it shall load `ALRAMLAH_SYNC_URL` (default `http://localhost:3000/api/admin/vendor-sync`) and `ALRAMLAH_SYNC_TOKEN` from `process.env` or `~/.saer-mcp/.env`, enforce the URL allowlist (`localhost`, `127.0.0.1`, `https://alramlahtravels.com/...`, or configured `ALRAMLAH_SYNC_URL`, hard-blocking `saer.pk` per `CONST-SEC-01`), send `Authorization: Bearer <token>`, and scrub tokens/headers in `src/logger.ts` (`CONST-SEC-02`).
- **AC-5**: Client-facing `saer_format_quote` shall remain 100% redacted (`CONST-SEC-03`, `OD-07`).

---

## Feature Design & Value Sourcing

### API / MCP Tool Surface
| Tool / Module | Inputs (Zod) | Outputs | Errors / Guards |
| :--- | :--- | :--- | :--- |
| `saer_export_alramlah` | `shapes.exportAlramlah` (`vendorSyncShape`) | `{ exportedAtPkt, packageCount, ticketCount, payload }` | `CONST-DOM-01`, `CONST-SEC-04` |
| `saer_push_alramlah` | `shapes.pushAlramlah` (`vendorSyncShape`) | `{ ok, status, syncUrl, pushedAtIso, packageCount, ticketCount, response, exportedAtPkt }` | `CONST-SEC-01` URL allowlist, `ALRAMLAH_SYNC_TOKEN` check |

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `packages[].trueNetPkr` | Normalized net PKR (`<= 0` -> `null`) | `NormalizedUmrahOption.tiers.*.saerNetPkr` (`CONST-DOM-01`) |
| `packages[].flightGroupKey` | `saer:flight:<id>` or `saer:land:<days>:<m>-<d>` | `NormalizedUmrahOption.flightId` / night split |
| `tickets[].category` | `umrah` / `ksa_one_way` / `uae_one_way` / `gulf_other` / `uk_other` | `classifySaerTicketCategory(destinationCode, isRoundTrip)` |
| `tickets[].trueNetPkr` | `adult`, `child`, `infant` net PKR | `/api/flights/agency` (`rawAlreadyNet: true`) |
| `portalMeta.portalMarkupStrippedPkr` | Active `Profile > Markup` detected | `/api/agencies/me/markup` |

### Security & Redaction Check
- Confirm `CONST-SEC-01` (URL allowlist hard-blocks `saer.pk` on vendor-sync POSTs; read-only SAER.PK extraction unchanged), `CONST-SEC-02` (`ALRAMLAH_SYNC_TOKEN` & `Bearer` headers scrubbed in `src/logger.ts` and stored outside Git in `process.env` / `~/.saer-mcp/.env`), `CONST-SEC-03` (`saer_format_quote` remains 100% client-redacted per `OD-07`), and `CONST-SEC-04` (100% Zod validation + strict TypeScript, zero `any`/`@ts-ignore`/stdout writes).

---

## Build Plan

- [x] **Milestone 1**: Add `loadAlRamlahSyncConfig()` in `src/auth-vault.ts`, update `src/logger.ts` Bearer/token scrubbing, enrich flight times/meal/quint passthrough in `src/site/packages.ts`, `src/site/tickets.ts`, and `src/domain/ranking.ts` — satisfies **AC-1**, **AC-2**, **AC-4**
- [x] **Milestone 2**: Implement `AlRamlahVendorSyncPayloadV2Schema`, `buildAlRamlahVendorSyncV2()`, `assertAllowedAlRamlahSyncUrl()`, and `pushAlRamlahVendorSync()` in `src/formatters/alramlah-studio.ts` — satisfies **AC-1**, **AC-2**, **AC-4**
- [x] **Milestone 3**: Upgrade `saer_export_alramlah`, wire `saer_push_alramlah` across `src/core.ts`, `src/remote.ts`, `src/index.ts`, and `src/playbook.ts` — satisfies **AC-3**, **AC-4**, **AC-5**
- [x] **Milestone 4**: Ratify `OD-07`, add Vitest coverage in `tests/domain/alramlah-vendor-sync-v2.test.ts`, `tests/security/auth-vault.test.ts`, and `tests/coordinator/owner-and-timeout.test.ts`, and certify all 5 gates — satisfies **AC-1**–**AC-5**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**, **AC-2**, **AC-3** | `CONST-DOM-01`, `CONST-SEC-04` | `tests/domain/alramlah-vendor-sync-v2.test.ts`, `tests/domain/saer-core-sync-v2.test.ts` | `npm test` + `npm run cdd:check` |
| **AC-4** | `CONST-SEC-01`, `CONST-SEC-02` | `tests/domain/alramlah-vendor-sync-v2.test.ts`, `tests/security/auth-vault.test.ts`, `tests/coordinator/owner-and-timeout.test.ts` | `npm test` + `npm run cdd:check` |
| **AC-5** | `CONST-SEC-03` | `tests/security/quote-redaction.test.ts` | `npm test` + `npm run cdd:check` |
