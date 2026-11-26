# 0003. Umrah Packages (All Flights & Without Flight Land Packages) Search, Markup Guard & Ranking

**Date**: 2026-11-26
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #4
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-04`, `CONST-DOM-01`, `CONST-DOM-02`, `CONST-DOM-03`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/site/api.ts`, `src/site/packages.ts`
- `src/domain/aliases.ts`, `src/domain/pricing.ts`, `src/domain/ranking.ts`
- `tests/domain/pricing-and-ranking.test.ts`

---

## Summary

Extracts and caches SAER.PK `All flights` Full Umrah Packages (`GET /api/public-packages/flight-board` + per-flight `?flight=<id>` expansion) and `Without flight` Land Packages (`POST /api/public-packages/search`), strips any active `Profile > Markup` (`GET /api/agencies/me/markup`) to expose true `saerNetPkr`, computes Haramain family + Ziyarat totals, and ranks matches with near-miss diagnostics across `saer_packages_search`, `saer_land_packages_search`, `saer_packages_compare`, and `saer_package_details`.

---

## Requirements & Acceptance Criteria (EARS)

- **AC-1**: When `saer_packages_search` runs, the system shall fetch or read cached `flight-board` data, enrich every hotel with `distance_meters`, `walking_time_minutes`, `road`, `address`, `hotel_type`, and `shuttle`, and strip active `Profile > Markup` (`umrah`) to compute `saerNetPkr`.
- **AC-2**: When `saer_packages_search` filters by origin/airline aliases (`Saudia`/`SV`, `Pindi`/`ISB`, `Air Sial`/`PF`, `Fly Jinnah`/`9P`), multi-room OR (`roomTypes`), Haram distance, Makkah road/side, hotel include/exclude, or budget/margin guard, the system shall return ranked matches plus near-miss diagnostics and low-seat warnings.
- **AC-3**: When computing family totals, the system shall count `billableSeats = adults + childrenWithBed + childrenWithoutBed`, treat `infants` as `0` seats with `"Infant fare TBC"` / `"On Request"` preserved, and never add markup onto `0` or `null` room tiers (`CONST-DOM-01`, `CONST-DOM-02`).
- **AC-4**: When `saer_land_packages_search` runs for custom dates and Makkah/Madinah night splits, the system shall query `POST /api/public-packages/search` (`with_flight: false`) via the read-only allowlisted API client.

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `saerNetPkr` | True wholesale net PKR | `flight-board` / `search` price minus `/api/agencies/me/markup.umrah` (`CONST-DOM-01`) |
| `hotels[].road` / `distanceMeters` | Hotel road, Haram distance, shuttle | `flight-board.hotels["name|city"]` dictionary |
| `billableSeats` | `adults + childrenWithBed + childrenWithoutBed` | `CONST-DOM-02` |

---

## Build Plan

- [ ] **Milestone 1**: Implement `src/site/api.ts`, `src/domain/aliases.ts`, `src/domain/pricing.ts`, `src/domain/ranking.ts`, `src/site/packages.ts` — satisfies **AC-1**–**AC-4**
- [ ] **Milestone 2**: Add Vitest pricing, markup-stripping, alias, and ranking tests — satisfies **AC-1**–**AC-4**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**–**AC-4** | `CONST-DOM-01`, `CONST-DOM-02`, `CONST-SEC-01` | `tests/domain/pricing-and-ranking.test.ts` | `npm test` + `npm run cdd:check` |
