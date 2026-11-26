# 0001. Stack, Single-Owner Coordinator & 45s MCP Timeout Shield

**Date**: 2026-11-26
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #2
**Constitutional Invariants**: `CONST-SEC-02`, `CONST-SEC-04`, `CONST-SEC-05`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/platform.ts`, `src/logger.ts`, `src/chrome.ts`, `src/patience.ts`, `src/server.ts`, `src/remote.ts`, `src/playbook.ts`, `src/core.ts`, `src/index.ts`
- `tests/coordinator/owner-and-timeout.test.ts`, `tests/security/logger-and-readonly.test.ts`

---

## Summary

Establishes the TypeScript ESM MCP server runtime for `saer-mcp` on non-colliding localhost ports (`127.0.0.1:8789` coordinator, `127.0.0.1:9335` Chrome CDP), a FIFO browser page mutex, PII-redacting stderr logger, 45-second `patient()` timeout shield with `saer_wait`, and `saer://playbook`.

---

## Requirements & Acceptance Criteria (EARS)

- **AC-1**: When the first `saer-mcp` process starts, the system shall bind `127.0.0.1:8789`, persist a `0600` random hex token in `~/.saer-mcp/token`, and enforce `Host` header allowlisting plus constant-time `X-Saer-Token` verification.
- **AC-2**: When a second `saer-mcp` process starts while an owner is running on `127.0.0.1:8789`, the system shall elect `client` role and proxy tool calls over localhost HTTP via `RemoteCore`.
- **AC-3**: When a slow tool call exceeds `45,000 ms`, `patient()` shall return `{ still_working: true, task_id }` cleanly before MCP client timeouts and allow `saer_wait` to poll until completion.
- **AC-4**: When any log record contains passwords, cookies, bearer tokens, emails, or `X-Saer-Token` values, `src/logger.ts` shall redact them and write exclusively to `process.stderr`.

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `saer_status.role` | `"owner" \| "client"` | `src/server.ts` localhost port election (`127.0.0.1:8789`) |
| `saer_status.cdpPort` | `9335` (default) | `SAER_MCP_CDP_PORT` / `CONST-SEC-05` |
| `saer_wait.finished` | `boolean` | `src/patience.ts` in-memory task registry |

---

## Build Plan

- [ ] **Milestone 1**: Implement `platform.ts`, `logger.ts`, `chrome.ts`, `patience.ts`, `server.ts`, `remote.ts`, `playbook.ts`, `core.ts`, `index.ts` — satisfies **AC-1**, **AC-2**, **AC-3**, **AC-4**
- [ ] **Milestone 2**: Add Vitest coordinator & security/redaction suites — satisfies **AC-1**–**AC-4**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**, **AC-2**, **AC-3** | `CONST-SEC-05`, `CONST-SEC-04` | `tests/coordinator/owner-and-timeout.test.ts` | `npm test` + `npm run cdd:check` |
| **AC-4** | `CONST-SEC-02`, `CONST-SEC-04` | `tests/security/logger-and-readonly.test.ts` | `npm test` + `npm run cdd:check` |
