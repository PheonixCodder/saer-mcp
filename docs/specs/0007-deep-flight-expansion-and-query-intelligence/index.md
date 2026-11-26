# 0007. Deep 512-Row Flight Expansion, Progressive Distance Bands & Query Intelligence

**Date**: 2026-11-26
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #8
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-04`, `CONST-DOM-01`, `CONST-DOM-02`, `CONST-DOM-03`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/domain/aliases.ts`, `src/domain/pricing.ts`, `src/domain/ranking.ts`
- `src/site/packages.ts`, `src/site/export.ts`
- `src/core.ts`, `src/remote.ts`, `src/index.ts`, `src/cli.ts`
- `tests/domain/slice6-deep-expansion-and-bands.test.ts`

---

## Summary

Upgrades `saer_packages_search` to automatically expand all ~512 hotel rows per matching flight (solving the 3-row summary truncation trap), adds progressive Haram distance bands (`<=500m`, `501-600m`, `601-800m`), walking-only (`excludeShuttle`), exact 3-leg/4-leg route-pattern matching (`LHE-JED-LHE`), per-room multi-tier budget matching (`matchedRoomTypes`), `groupByFlight` + uncapped output (`limit: 0`), mixed-room family allocations, time-of-day & minimum baggage filters, live read-only price verification (`saer_package_verify_price`), and selective hotel-row export.

---

## Requirements & Acceptance Criteria (EARS)

- **AC-1**: When `saer_packages_search` receives hotel, distance, road, walking-only, or budget filters (or `expandAllRows: true`), the system shall pre-filter matching flights and expand all ~512 rows per matching flight via `GET /api/public-packages/flight-board?flight=<id>` with a `180s` per-flight cache and bounded concurrency.
- **AC-2**: When `distanceBandsMeters` (e.g. `[500, 600, 800]`) is supplied, the system shall bucket matching packages into progressive Haram distance bands (`<=500m`, `501-600m`, `601-800m`) and support `walkingOnly` (`shuttle === false`).
- **AC-3**: When multiple `roomTypes` (e.g. `["double", "sharing"]`) and a budget (`maxRetailPerAdultPkr`) are supplied, the system shall evaluate every requested room tier and report `matchedRoomTypes` listing all tiers that satisfy the budget and margin guard.
- **AC-4**: When `routePattern` (e.g. `LHE-JED-LHE`) is supplied, the system shall validate both outbound (`LHE->JED`) and return (`JED->LHE`) airport codes so open-jaw itineraries (`LHE->JED / MED->LHE`) never match `LHE-JED-LHE`.
- **AC-5**: When `groupByFlight: true` or `limit: 0` is supplied, the system shall group matching packages under their flight header and return all matches without silent 30-row truncation.
- **AC-6**: When `saer_package_verify_price` runs, the system shall execute read-only `POST /api/public-packages/search` (`with_flight: true`) and return verified live pricing without triggering any booking mutation (`CONST-SEC-01`).

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `matchedRoomTypes` | Every requested room passing budget & margin | `src/domain/ranking.ts` |
| `distanceBands` | Progressive Haram distance buckets | `src/domain/ranking.ts` |
| `groupedByFlight` | Flight-grouped hotel matrix | `src/domain/ranking.ts` |
| `commissionModel` | `"net_only"` | SAER.PK commercial model (`OD-04`) |

---

## Build Plan

- [ ] **Milestone 1**: Upgrade `aliases.ts`, `pricing.ts`, `ranking.ts` for route patterns, progressive bands, multi-room budget parity, flight grouping, walking-only, baggage & time windows — satisfies **AC-2**, **AC-3**, **AC-4**, **AC-5**
- [ ] **Milestone 2**: Upgrade `packages.ts` & `export.ts` for automatic 512-row expansion, live price verification, and selective row export; wire 12th MCP tool `saer_package_verify_price` — satisfies **AC-1**, **AC-6**
- [ ] **Milestone 3**: Add Vitest suite `tests/domain/slice6-deep-expansion-and-bands.test.ts` and certify `8/8` `cdd:check` — satisfies **AC-1**–**AC-6**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**–**AC-6** | `CONST-SEC-01`, `CONST-DOM-01`–`03` | `tests/domain/slice6-deep-expansion-and-bands.test.ts` | `npm test` + `npm run cdd:check` |
