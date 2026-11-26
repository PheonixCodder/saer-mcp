# 0008. Production Hardening, Deep-Row Lookup Parity & Complete Query Perfection

**Date**: 2026-11-26
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #9
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-03`, `CONST-SEC-04`, `CONST-DOM-01`–`03`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/chrome.ts`, `src/domain/aliases.ts`, `src/domain/ranking.ts`, `src/site/packages.ts`, `src/core.ts`
- `tests/domain/slice7-production-hardening.test.ts`

---

## Summary

Closes all 10 pre-production red-team findings before live Al Ramlah Travels operations: Chrome CDP 0-tab auto-recovery, deep-row (`#3–#511`) resolution in `saer_format_quote`/`saer_export_alramlah`/`saer_packages_compare`, directional outbound/inbound baggage parsing, Makkah/Madinah road & airline alias normalization, hotel star/category filters, exact nights + `firstCity` + `departureWeekdays` + `infantPricedOnly` + `madinahWalkingOnly` + `truncationWarning`, and exact `Without flight` POST payload alignment.

---

## Requirements & Acceptance Criteria (EARS)

- **AC-1**: When dedicated Chrome on `:9335` has `0` open page targets, `getBrowser()` shall auto-create a target via `PUT /json/new` before calling `connectOverCDP` with an explicit timeout.
- **AC-2**: When `saer_format_quote`, `saer_export_alramlah`, or `saer_packages_compare` receives a deep-expanded `packageId` (`<flightId>#<rowIdx>` where `rowIdx >= 3`), the system shall resolve it via `fetchFullRowsForFlight(flightId)` instead of failing on the 3-row summary.
- **AC-3**: When parsing directional baggage strings (`OB 20/IB 30 KG IN 02 PCS+10 KG HAND CARRY`, `OB 23/IB 46+7KG`), the system shall separate `outboundKg` (`20`/`23`) from `returnKg` (`30`/`46`) and detect `2 PC` piece-concept allowances.
- **AC-4**: When matching roads (`Ibrahim Al Khalil`, `King Fahd`, `Azizia`, `Markaziah`) and airlines (`SAUDI AIRLINE` singular), the normalizer shall match live SAER.PK spellings accurately.
- **AC-5**: When filtering by `minMakkahStars`, `makkahHotelTypes`, `minNights`/`maxNights`, `firstCity`, `departureWeekdays`, `infantPricedOnly`, or `madinahWalkingOnly`, `rankUmrahPackages` shall filter deterministically and emit `truncationWarning` whenever `flightsEligible > flightsExpanded`.

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `parseDirectionalBaggage()` | `{ outboundKg, returnKg, isTwoPiece }` | Live 268-flight `baggage_weight` corpus |
| `normalizeRoadQuery()` | Canonical SAER.PK road string | Live 72-hotel `road` corpus |
| `truncationWarning` | Explicit advisory string when `flightsEligible > flightsExpanded` | `src/core.ts` |

---

## Build Plan

- [ ] **Milestone 1**: Fix `chrome.ts` 0-tab CDP recovery, `aliases.ts` directional baggage & road/airline aliases, `ranking.ts` star/nights/weekday/firstCity/infant/madinah-walking filters — satisfies **AC-1**, **AC-3**, **AC-4**, **AC-5**
- [ ] **Milestone 2**: Fix `core.ts` deep-row lookup (`#3–#511`) for quote/export/compare + `truncationWarning`, and align `packages.ts` `Without flight` payload — satisfies **AC-2**, **AC-5**
- [ ] **Milestone 3**: Add `tests/domain/slice7-production-hardening.test.ts` and certify all 5 gates — satisfies **AC-1**–**AC-5**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**–**AC-5** | `CONST-SEC-01`, `CONST-DOM-01`–`03` | `tests/domain/slice7-production-hardening.test.ts` | `npm test` + `npm run cdd:check` |
