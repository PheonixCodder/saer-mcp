# `saer-mcp` — Evergreen Capability Atlas & Traceability Index

**Governance Anchors**: [`CONSTITUTION.md`](CONSTITUTION.md) · [`OWNER_DECISIONS.md`](OWNER_DECISIONS.md) · [`scope.md`](scope/scope.md) · [`_TEMPLATE.md`](specs/_TEMPLATE.md) · [`PROMPT_LEDGER.md`](journal/PROMPT_LEDGER.md) · [`test-preferences.json`](../test-preferences.json) · [`verify-cdd.mjs`](../scripts/verify-cdd.mjs)

> [!NOTE]
> Every relative path in this atlas resolves from `docs/` and maps each of `saer-mcp`'s 5 core capabilities to its governing specs, `CONST-*` invariants, `OD-*` owner decisions, runtime code, and verification suites.

---

## Capability Atlas (`1`–`5`)

### 1. CDD/SDD Governance, 11-Skill Pack & Verbatim Prompt Ledger
- **Scope**: Constitutional invariants, owner decision log (`OD-01`–`OD-08`), 9 `jsmastery-pro/skills` + `saer-portal-dom` + `prompt-ledger`, append-only `PROMPT_LEDGER.md`, and deterministic 8-gate `verify-cdd.mjs`.
- **Authoritative Paths**: [`CONSTITUTION.md`](CONSTITUTION.md) · [`OWNER_DECISIONS.md`](OWNER_DECISIONS.md) · [`journal/PROMPT_LEDGER.md`](journal/PROMPT_LEDGER.md) · [`../scripts/verify-cdd.mjs`](../scripts/verify-cdd.mjs) · [`../.agents/skills.json`](../.agents/skills.json)

### 2. Core MCP Server, Single-Owner Coordinator & 45s Timeout Shield
- **Scope**: Stdio MCP server (`14` `saer_*` tools + `saer://playbook`), `127.0.0.1:8789` owner/client port election (`X-Saer-Token`), `patient()` 45s task handoff, stderr PII-redacted logger, and cross-platform Chrome CDP launcher (`:9335`) with FIFO page mutex.
- **Authoritative Code Paths**: [`../src/index.ts`](../src/index.ts) · [`../src/core.ts`](../src/core.ts) · [`../src/server.ts`](../src/server.ts) · [`../src/remote.ts`](../src/remote.ts) · [`../src/patience.ts`](../src/patience.ts) · [`../src/chrome.ts`](../src/chrome.ts) · [`../src/logger.ts`](../src/logger.ts) · [`../src/platform.ts`](../src/platform.ts) · [`../src/playbook.ts`](../src/playbook.ts)
- **Verification Suites**: [`../tests/coordinator/owner-and-timeout.test.ts`](../tests/coordinator/owner-and-timeout.test.ts) · [`../tests/security/logger-and-readonly.test.ts`](../tests/security/logger-and-readonly.test.ts)
- **Governing Specs & Invariants**: [`0001`](specs/0001-stack-and-mcp-coordinator/index.md) · [`0006`](specs/0006-mcp-wiring-and-certification/index.md) · `CONST-SEC-02`, `CONST-SEC-04`, `CONST-SEC-05` · `OD-05`, `OD-06`

### 3. 2FA-Safe Session Guard, Markup/Ledger Reader & Live SAER.PK Discovery
- **Scope**: Dedicated Chrome manual 2FA login (`npm run login`), `"Verifying session"`-aware `ensureAuthenticated()`, read-only `LEDGER` balance & `Profile > Markup` reader, allowlisted `src/site/api.ts`, centralized `selectors.ts`, and passive XHR/DOM discovery (`npm run discover`).
- **Authoritative Code Paths**: [`../src/auth-vault.ts`](../src/auth-vault.ts) · [`../src/login.ts`](../src/login.ts) · [`../src/discover.ts`](../src/discover.ts) · [`../src/site/api.ts`](../src/site/api.ts) · [`../src/site/pacing.ts`](../src/site/pacing.ts) · [`../src/site/selectors.ts`](../src/site/selectors.ts) · [`../src/site/session.ts`](../src/site/session.ts)
- **Verification Suites**: [`../tests/security/logger-and-readonly.test.ts`](../tests/security/logger-and-readonly.test.ts) · [`../tests/security/auth-vault.test.ts`](../tests/security/auth-vault.test.ts) · [`../tests/pacing.test.ts`](../tests/pacing.test.ts)
- **Governing Specs & Invariants**: [`0002`](specs/0002-session-and-portal-discovery/index.md) · [`0010`](specs/0010-hybrid-env-autologin-and-batch-expansion/index.md) · [`0012`](specs/0012-anti-ban-pacing-and-circuit-breaker/index.md) · `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-05`, `CONST-SEC-06` · `OD-01`, `OD-02`, `OD-08`

### 4. Umrah Packages (`All flights` & `Without flight`), Group Tickets & DIY Land-Cost Evaluator
- **Scope**: `180s`-TTL cached extraction for `/api/public-packages/flight-board` (+ `?flight=<id>` full hotel matrix expansion), `/api/public-packages/search` (`Without flight` Land Packages), and `/api/flights/agency` (Group Air Tickets), portal markup stripping (`CONST-DOM-01`), Haramain family + Ziyarat math (`CONST-DOM-02`), directional sectors, near-miss diagnostics, and `saer_package_vs_ticket`.
- **Authoritative Code Paths**: [`../src/domain/aliases.ts`](../src/domain/aliases.ts) · [`../src/domain/pricing.ts`](../src/domain/pricing.ts) · [`../src/domain/ranking.ts`](../src/domain/ranking.ts) · [`../src/domain/land-cost.ts`](../src/domain/land-cost.ts) · [`../src/site/packages.ts`](../src/site/packages.ts) · [`../src/site/tickets.ts`](../src/site/tickets.ts)
- **Verification Suites**: [`../tests/domain/pricing-and-ranking.test.ts`](../tests/domain/pricing-and-ranking.test.ts) · [`../tests/domain/tickets-and-land-cost.test.ts`](../tests/domain/tickets-and-land-cost.test.ts) · [`../tests/domain/slice6-deep-expansion-and-bands.test.ts`](../tests/domain/slice6-deep-expansion-and-bands.test.ts) · [`../tests/domain/slice7-production-hardening.test.ts`](../tests/domain/slice7-production-hardening.test.ts)
- **Governing Specs & Invariants**: [`0003`](specs/0003-umrah-and-land-packages-search/index.md) · [`0004`](specs/0004-group-tickets-and-land-cost/index.md) · [`0007`](specs/0007-deep-flight-expansion-and-query-intelligence/index.md) · [`0008`](specs/0008-production-hardening-and-query-perfection/index.md) · [`0012`](specs/0012-anti-ban-pacing-and-circuit-breaker/index.md) · `CONST-SEC-01`, `CONST-SEC-06`, `CONST-DOM-01`–`03` · `OD-03`, `OD-04`, `OD-08`

### 5. Native SAER.PK Export, Al Ramlah Formatters, Vendor Sync v2 & CLI
- **Scope**: Non-destructive SAER.PK `Export` modal PDF/Image download (`saer_package_export`), wholesale-redacted WhatsApp quote formatter (`saer_format_quote`, `CONST-SEC-03`), batch `al-ramlah-vendor-sync/v2` export (`saer_export_alramlah` covering `packages[]` + `tickets[]` with `trueNetPkr`) & authenticated push (`saer_push_alramlah` -> `/api/admin/vendor-sync` per `OD-07`), terminal CLI (`npm run cli`), and `.mcp.json` / `.gemini/settings.json` / Antigravity plugin configs.
- **Authoritative Code Paths**: [`../src/site/export.ts`](../src/site/export.ts) · [`../src/formatters/whatsapp-quote.ts`](../src/formatters/whatsapp-quote.ts) · [`../src/formatters/alramlah-studio.ts`](../src/formatters/alramlah-studio.ts) · [`../src/auth-vault.ts`](../src/auth-vault.ts) · [`../src/cli.ts`](../src/cli.ts) · [`../.mcp.json`](../.mcp.json) · [`../.gemini/settings.json`](../.gemini/settings.json)
- **Verification Suites**: [`../tests/security/quote-redaction.test.ts`](../tests/security/quote-redaction.test.ts) · [`../tests/domain/slice8-inventory-and-multiquote.test.ts`](../tests/domain/slice8-inventory-and-multiquote.test.ts) · [`../tests/domain/alramlah-vendor-sync-v2.test.ts`](../tests/domain/alramlah-vendor-sync-v2.test.ts) · [`../tests/domain/saer-core-sync-v2.test.ts`](../tests/domain/saer-core-sync-v2.test.ts)
- **Governing Specs & Invariants**: [`0005`](specs/0005-export-formatters-and-cli/index.md) · [`0006`](specs/0006-mcp-wiring-and-certification/index.md) · [`0009`](specs/0009-operational-polish-and-inventory-catalog/index.md) · [`0011`](specs/0011-alramlah-vendor-sync-v2/index.md) · `CONST-SEC-01`–`03`, `CONST-DOM-01` · `OD-05`, `OD-07`
