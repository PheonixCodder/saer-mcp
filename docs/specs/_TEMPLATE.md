# NNNN. <Concise Noun-Phrase Title>

**Date**: YYYY-MM-DD
**Status**: Proposed
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #N
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-04`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/...`
- `tests/...`

---

## Summary

<Plain language overview in 2 to 4 short sentences explaining what changes, why it matters, and what done looks like.>

---

## Requirements & Acceptance Criteria (EARS)

**User stories**:
- As an **Al Ramlah Travels Consultant / Agent**, I want <capability> so that <outcome>.

**Acceptance criteria**:
- **AC-1**: When <trigger>, the system shall <deterministic observable behavior>.
- **AC-2**: If <failure or edge condition>, the system shall <safe rejection or fallback>.

---

## Feature Design & Value Sourcing

### API / MCP Tool Surface
| Tool / Module | Inputs (Zod) | Outputs | Errors / Guards |
| :--- | :--- | :--- | :--- |
| `saer_example` | `exampleSchema` | `{ ... }` | `CONST-SEC-01` |

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `<tool.field>` | `<returned value>` | `<DOM selector / XHR field / domain formula / CONSTITUTION rule>` |

### Security & Redaction Check
- Confirm `CONST-SEC-01` (zero booking/hold/deposit/profile mutations), `CONST-SEC-02` (secret/2FA/cookie scrubbing), `CONST-SEC-03` (wholesale redaction on client outputs), and `CONST-SEC-04` (Zod + strict TS, stderr-only logs).

---

## Build Plan

- [ ] **Milestone 1**: <concrete implementation task> — satisfies **AC-1**
- [ ] **Milestone 2**: <tests & verification> — satisfies **AC-1**, **AC-2**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1** | `CONST-...` | `tests/.../*.test.ts` | `npm test` + `npm run cdd:check` |
