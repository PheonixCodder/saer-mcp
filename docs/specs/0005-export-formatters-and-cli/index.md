# 0005. Native SAER.PK Export, Al Ramlah Formatters & CLI

**Date**: 2026-11-26
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #6
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-03`, `CONST-SEC-04`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/site/export.ts`, `src/formatters/whatsapp-quote.ts`, `src/formatters/alramlah-studio.ts`, `src/cli.ts`
- `tests/security/quote-redaction.test.ts`

---

## Summary

Delivers non-destructive SAER.PK native `Export` (`Send to your customer` PDF/Image ZIP download with custom margin), wholesale-redacted Al Ramlah Travels WhatsApp quote formatting (`CONST-SEC-03`), `al-ramlah-travels` Studio v1 JSON export, and the local terminal CLI (`npm run cli -- status | packages | land | tickets | vs-ticket`).

---

## Requirements & Acceptance Criteria (EARS)

- **AC-1**: When `saer_format_quote` generates a pilgrim-facing WhatsApp message, the output shall contain `0` occurrences of `saerNetPkr`, wholesale net figures, portal markup values, or `saer.pk` / `Saer Karo` supplier branding (`CONST-SEC-03`), and include Al Ramlah Travels branding (`+92 327 4029701`).
- **AC-2**: When `saer_export_alramlah` exports a package, the output shall match `al-ramlah-travels` Studio v1 JSON structure with Makkah/Madinah hotels, nights, room tiers, and retail PKR rates.
- **AC-3**: When `saer_package_export` runs, the system shall use only non-destructive `Export` modal actions (`CONST-SEC-01`) and save downloaded files under `~/.saer-mcp/exports/`.

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `saer_format_quote.message` | Client-safe WhatsApp text | `src/formatters/whatsapp-quote.ts` (`CONST-SEC-03`) |
| `saer_export_alramlah.studioPayload` | Studio v1 JSON | `src/formatters/alramlah-studio.ts` |

---

## Build Plan

- [ ] **Milestone 1**: Implement `src/site/export.ts`, `src/formatters/whatsapp-quote.ts`, `src/formatters/alramlah-studio.ts`, `src/cli.ts` — satisfies **AC-1**–**AC-3**
- [ ] **Milestone 2**: Add Vitest `CONST-SEC-03` wholesale/supplier leak test suite — satisfies **AC-1**, **AC-2**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**, **AC-2** | `CONST-SEC-03`, `CONST-SEC-04` | `tests/security/quote-redaction.test.ts` | `npm test` + `npm run cdd:check` |
