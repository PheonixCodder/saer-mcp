# 0004. Group Air Tickets Search & DIY Land-Cost Evaluator

**Date**: 2026-11-26
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #5
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-04`, `CONST-DOM-01`, `CONST-DOM-02`, `CONST-DOM-03`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/site/tickets.ts`, `src/domain/land-cost.ts`
- `tests/domain/tickets-and-land-cost.test.ts`

---

## Summary

Extracts and caches SAER.PK Group Air Tickets (`GET /api/flights/agency?limit=1000&landing=0`), strips active `Profile > Markup` (`group_tickets`), filters by origin-anchored directional sector, airline aliases, dates, trip duration, baggage, meal, seats, and Adult/Child fares (`Infant: Fare on request`), and evaluates Full Umrah Packages vs DIY Land Package + Group Ticket arbitrage via `saer_package_vs_ticket`.

---

## Requirements & Acceptance Criteria (EARS)

- **AC-1**: When `saer_tickets_search` filters by directional sector (e.g. `LHE-JED`), the system shall anchor origin to outbound departure and destination to outbound arrival so inbound `JED-LHE` never matches `LHE-JED`.
- **AC-2**: When computing group ticket totals, the system shall apply `Adult` and `Child` fares separately (`billableSeats = adults + children`), treat `Infants` as `0` seats with `"Fare on request"`, and strip active `group_tickets` portal markup.
- **AC-3**: When `saer_package_vs_ticket` compares a Full Umrah Package against a Group Ticket (and optional Land Package), the system shall compute implied land cost (`fullPackageNet - groupTicketNet`) and explicit DIY savings (`fullPackageNet - (groupTicketNet + landPackageNet)`).

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `saerAdultNetPkr` / `saerChildNetPkr` | Wholesale net PKR fares | `GET /api/flights/agency` normalized against `/api/agencies/me/markup.group_tickets` |
| `impliedLandCostPkr` | `fullPackageNetPkr - groupTicketAdultNetPkr` | `src/domain/land-cost.ts` |

---

## Build Plan

- [ ] **Milestone 1**: Implement `src/site/tickets.ts` and `src/domain/land-cost.ts` — satisfies **AC-1**, **AC-2**, **AC-3**
- [ ] **Milestone 2**: Add Vitest group tickets & land-cost arbitrage tests — satisfies **AC-1**–**AC-3**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**–**AC-3** | `CONST-DOM-01`, `CONST-DOM-02`, `CONST-SEC-01` | `tests/domain/tickets-and-land-cost.test.ts` | `npm test` + `npm run cdd:check` |
