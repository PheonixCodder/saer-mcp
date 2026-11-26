---
name: prompt-ledger
description: "Maintains the append-only verbatim Prompt & Task Ledger (docs/journal/PROMPT_LEDGER.md and docs/journal/sessions/YYYY-MM-DD-session-NN.md) per CONST-CDD-01. Load on every user prompt and before running /sync or npm run cdd:check so zero prompts, decisions, or task outcomes are ever lost."
---

# Verbatim Prompt & Task Ledger Skill (`CONST-CDD-01`)

## Purpose

Ensures `100%` of user prompts, architectural/product decisions (`OD-*`), specs (`NNNN`), and completed tasks across every session are permanently recorded inside Git-tracked markdown files in `docs/journal/`.

## Files Owned

1. **`docs/journal/PROMPT_LEDGER.md`**: Master chronological index table (`P-001`, `P-002`, ...) linking each prompt to its verbatim session anchor, triggered `OD-*` / `Spec NNNN`, touched files/tasks, and status (`done` | `in-progress`).
2. **`docs/journal/sessions/YYYY-MM-DD-session-NN.md`**: Per-session detailed log containing:
   - `### P-NNN` heading (matched case-insensitively as `#p-nnn` anchor by `scripts/verify-cdd.mjs` Gate 8).
   - Timestamp (`ISO-8601` / PKT context).
   - **Verbatim User Prompt** inside a fenced block (with any accidental secrets/passwords/2FA codes redacted per `CONST-SEC-02`).
   - **Decisions & Specs**: Linked `OD-*` IDs and `docs/specs/NNNN-*` paths.
   - **Tasks Executed & Verification**: Concrete files created/modified and gate outputs.

## Mandatory Protocol

1. **On New User Prompt**: Assign the next sequential `P-NNN` ID (`P-001`, `P-002`, ... without gaps), append the `### P-NNN` entry to the active session file in `docs/journal/sessions/`, and add its row to `docs/journal/PROMPT_LEDGER.md`.
2. **On Task / Slice Completion**: Update the `P-NNN` entry's **Tasks Executed & Verification** bullet list and set the `PROMPT_LEDGER.md` row status to `done`.
3. **Gate Enforcement**: Run `npm run cdd:check` (`node scripts/verify-cdd.mjs`)—Gate 8 fails if `PROMPT_LEDGER.md` is missing, has non-sequential `P-NNN` IDs, has broken session file links, or lacks matching `### P-NNN` headings in the target session log.
