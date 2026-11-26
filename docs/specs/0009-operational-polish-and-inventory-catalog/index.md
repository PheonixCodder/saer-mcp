# 0009. Operational Polish, Inventory Catalog Tool, Multi-Option Quotes & CLI Parity

**Date**: 2026-11-26
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #10
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-03`, `CONST-SEC-04`, `CONST-DOM-01`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/site/session.ts`, `src/formatters/whatsapp-quote.ts`, `src/playbook.ts`, `src/cli.ts`, `src/core.ts`, `src/remote.ts`, `src/index.ts`
- `tests/domain/slice8-inventory-and-multiquote.test.ts`

---

## Summary

Delivers final Day-1 operational ergonomics before production launch: API-backed `saer_status` balance & markup detection, the 13th MCP tool `saer_inventory_summary` for instant date/airline/road/hotel catalog lookups, multi-option `itemIds[]` WhatsApp quote formatting (`CONST-SEC-03`), full CLI parity (`land` + Slice 6–7 flags), updated `SAER_PLAYBOOK`, and a clean initial Git commit.

---

## Requirements & Acceptance Criteria (EARS)

- **AC-1**: When `saer_status` checks a signed-in session, the system shall query read-only `/api/finance/reports/agency-balance` and `/api/agencies/me/markup` directly inside the authenticated page (falling back to DOM text if unavailable) and set `portalMarkup.detectedFrom = "api"`.
- **AC-2**: When `saer_inventory_summary` runs (with optional `city`, `roadQuery`, `maxDistanceMeters`), the system shall return live departure dates, gateway cities, airlines, Makkah/Madinah roads, and the filtered hotel catalog in a single call.
- **AC-3**: When `saer_format_quote` receives `itemIds` (2–5 Umrah packages), the system shall emit a single tiered Al Ramlah Travels WhatsApp comparison message with `0%` wholesale net or SAER.PK supplier leakage (`CONST-SEC-03`).
- **AC-4**: When `npm run cli` runs `land` or `packages` with Slice 6–7 flags (`--route`, `--bands`, `--rooms`, `--days`, `--walking-only`, `--group-by-flight`), the CLI shall pass them cleanly to `LocalCore`.

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `saer_status.session.portalMarkup` | Exact `{ umrah, groupTickets }` PKR | `GET /api/agencies/me/markup` |
| `saer_inventory_summary.hotels` | Filtered 72-hotel catalog | `flight-board.hotels` |
| `saer_format_quote.message` | Single or multi-option client-safe quote | `src/formatters/whatsapp-quote.ts` (`CONST-SEC-03`) |

---

## Build Plan

- [ ] **Milestone 1**: Upgrade `session.ts`, `whatsapp-quote.ts`, `playbook.ts`, `cli.ts`, `core.ts`, `remote.ts`, `index.ts` — satisfies **AC-1**–**AC-4**
- [ ] **Milestone 2**: Add `tests/domain/slice8-inventory-and-multiquote.test.ts`, certify all 5 gates, and create initial Git commit — satisfies **AC-1**–**AC-4**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**–**AC-4** | `CONST-SEC-01`, `CONST-SEC-03`, `CONST-SEC-04` | `tests/domain/slice8-inventory-and-multiquote.test.ts` | `npm test` + `npm run cdd:check` |
