# 0006. Multi-Harness MCP Wiring, Live Verification & Certification

**Date**: 2026-11-26
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #7
**Constitutional Invariants**: `CONST-SEC-01`–`CONST-SEC-05`, `CONST-DOM-01`–`CONST-DOM-03`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/core.ts`, `src/remote.ts`, `src/index.ts`, `.mcp.json`, `.gemini/settings.json`, `.agents/plugins/saer-workspace/*`
- `docs/INDEX.md`, `docs/scope/scope.md`, `AGENTS.md`

---

## Summary

Wires all 11 `saer_*` MCP tools and `saer://playbook` across `LocalCore`, `RemoteCore`, `index.ts`, and `cli.ts`, verifies portable multi-harness MCP config parity, validates live fixture/portal parsing, and certifies `8/8` `npm run cdd:check`, `typecheck`, `lint`, `vitest`, and `build`.

---

## Requirements & Acceptance Criteria (EARS)

- **AC-1**: When `saer-mcp` starts, all 11 MCP tools (`saer_status`, `saer_wait`, `saer_packages_search`, `saer_land_packages_search`, `saer_packages_compare`, `saer_package_details`, `saer_tickets_search`, `saer_package_vs_ticket`, `saer_package_export`, `saer_format_quote`, `saer_export_alramlah`) and `saer://playbook` shall be registered with strict Zod input schemas.
- **AC-2**: When `npm run cdd:check`, `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` execute, all gates shall pass with `0` errors.

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| All 11 `saer_*` tools | Validated JSON payloads | `src/core.ts` -> `src/index.ts` -> `src/remote.ts` |

---

## Build Plan

- [ ] **Milestone 1**: Wire all 11 tools into `core.ts`, `remote.ts`, `index.ts`, `cli.ts` — satisfies **AC-1**
- [ ] **Milestone 2**: Run full Vitest + `8/8` `cdd:check` + live fixture verification — satisfies **AC-1**, **AC-2**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**, **AC-2** | `CONST-SEC-04`, `CONST-CDD-01` | All `tests/**/*.test.ts` | `npm test` + `npm run cdd:check` |
