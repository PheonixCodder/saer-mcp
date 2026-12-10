# saer-mcp (`Al Ramlah Travels · SAER.PK B2B Agent Portal MCP`)

## Workspace Topology

- **Root (`c:\dev\saer-mcp`)**: Primary TypeScript ESM repository root (`src/`, `tests/`, `scripts/`, `docs/`, `.agents/skills/`).
- **`services/` & `how-to-use/`**: Gitignored local reference clones (`services/flow-mcp/`) and SAER.PK walkthrough videos (`how-to-use/`).
- **`.agents/` & `.mcp.json`**: Workspace skill mount ([.agents/skills.json](.agents/skills.json) -> `.agents/skills/` with 11 skills) and multi-harness MCP configs (`.mcp.json`, `.gemini/settings.json`, `.agents/plugins/saer-workspace/`).
- **`~/.saer-mcp/` (Outside Git)**: Isolated Chrome user profile (`chrome-profile/`), optional local auto-login credentials (`.env` with `SAER_EMAIL` / `SAER_PASSWORD`), per-run owner coordinator token (`token`, `0600`), persistent 60-minute anti-ban circuit breaker lock (`cooldown.json`), and native export downloads (`exports/`).

## Stack

- **Language / Runtime**: TypeScript 5 (`strict: true`, `NodeNext` ESM), Node.js 22+ LTS
- **MCP Protocol**: `@modelcontextprotocol/sdk` (`McpServer` over `StdioServerTransport` + 45s `patient()` timeout shield)
- **Browser Automation**: `playwright-core` connected via Chrome DevTools Protocol (`127.0.0.1:9335`) to a dedicated local Google Chrome window with FIFO page mutex
- **Single-Owner Coordinator**: Node `node:http` server on `127.0.0.1:8789` (`Host` allowlist + `X-Saer-Token`) electing first process as `"owner"` and sibling processes as `RemoteCore` `"client"` proxies
- **Validation & Testing**: `zod` (100% entrypoint, coordinator, and portal-record validation), `vitest` (hermetic HTML/JSON fixture tests), `eslint` (`typescript-eslint`)
- **Package manager**: `npm`

## Build approach

**Tracer Bullet** (vertical slices built end to end from Playwright CDP / empirical DOM+XHR capture through Zod domain math, MCP tools, and Vitest verification).
**Workflow tier**: **Beta** (`/architect` -> `/develop` -> `/check verify` -> `/test` -> `/sync`).

## Context-Driven & Spec-Driven Orchestration (CDD + SDD)

1. **Ground Truth First**:
   - Check [docs/CONSTITUTION.md](docs/CONSTITUTION.md) (`CONST-*` non-negotiables), [docs/OWNER_DECISIONS.md](docs/OWNER_DECISIONS.md) (`OD-01`–`OD-08`), [docs/INDEX.md](docs/INDEX.md) (Capability Atlas), [PRODUCT.md](PRODUCT.md), and [docs/journal/PROMPT_LEDGER.md](docs/journal/PROMPT_LEDGER.md).
2. **Lifecycle & Deterministic Gates**:
   - **Prompt Recording (`CONST-CDD-01`)**: Record every user prompt and task outcome in [docs/journal/PROMPT_LEDGER.md](docs/journal/PROMPT_LEDGER.md) via [prompt-ledger](.agents/skills/prompt-ledger/).
   - `/scope` -> Tracks ordered vertical slices in [docs/scope/scope.md](docs/scope/scope.md).
   - `/architect` -> Authors directory specs in `docs/specs/NNNN-slug/{index.md,rationale.md,verify.md}` from [docs/specs/_TEMPLATE.md](docs/specs/_TEMPLATE.md) with EARS `AC-N` criteria, `Owned Paths`, and `Value Sourcing`.
   - `/develop` -> Executes the spec's `## Build Plan` (`satisfies AC-N`).
   - `/check verify` -> Proves runtime behavior against live `agent.saer.pk` over CDP (`:9335`).
   - `/test` -> Locks `AC-N` criteria into Vitest suites (`covers: AC-N`) using [test-preferences.json](test-preferences.json).
   - `/sync` & `npm run cdd:check` -> Reconciles `AGENTS.md`, `scope.md`, spec statuses, and prompt ledger, verified by [scripts/verify-cdd.mjs](scripts/verify-cdd.mjs).

## Commands

```bash
npm install           # Install dependencies
npm run cdd:check     # Deterministic 8-gate CDD, SDD, Skills, Link, Spec & Prompt Ledger verifier
npm run typecheck     # Strict TypeScript check (tsc --noEmit)
npm run lint          # ESLint check (0 errors, 0 any/@ts-ignore)
npm test              # Hermetic Vitest suite against scrubbed SAER.PK fixtures
npm run build         # Compile TypeScript ESM to dist/
npm run login         # Open dedicated Chrome (:9335) on https://agent.saer.pk/ for manual 2FA sign-in
npm run discover      # Read-only empirical DOM/XHR capture of logged-in SAER.PK portal pages
npm run cli -- status # Terminal CLI: status | packages | land | tickets | vs-ticket
npm start             # Start saer-mcp stdio server (MCP tools + saer://playbook)
```

## MCP Tool Surface (`src/index.ts` -> `src/core.ts`)

- `saer_status`, `saer_wait`, `saer_inventory_summary`, `saer_packages_search`, `saer_land_packages_search`, `saer_packages_compare`, `saer_package_details`, `saer_package_verify_price`, `saer_tickets_search`, `saer_package_vs_ticket`, `saer_package_export`, `saer_format_quote`, `saer_export_alramlah` (v2), `saer_push_alramlah`, and resource `saer://playbook`.

## Specs, Journal & Governance Artifacts

- **Constitution & Invariants (`CONST-*`)**: [docs/CONSTITUTION.md](docs/CONSTITUTION.md)
- **Ratified Owner Decisions (`OD-01`–`OD-08`)**: [docs/OWNER_DECISIONS.md](docs/OWNER_DECISIONS.md)
- **Capability-to-Code-to-Test Atlas**: [docs/INDEX.md](docs/INDEX.md)
- **Product Truth**: [PRODUCT.md](PRODUCT.md)
- **Living Scope & Spec Template**: [docs/scope/scope.md](docs/scope/scope.md) & [docs/specs/_TEMPLATE.md](docs/specs/_TEMPLATE.md)
- **Verbatim Prompt & Task Ledger**: [docs/journal/PROMPT_LEDGER.md](docs/journal/PROMPT_LEDGER.md)

## Core Rules (Summary — Full Registry in `docs/CONSTITUTION.md`)

- **Zero Booking / Financial Mutation (`CONST-SEC-01`)**: Never click or submit `Book`, `Book Now`, `Place order`, `Send to desk`, `Cancel booking`, `Add deposit`, `Add bank account`, or `Profile` save buttons on `agent.saer.pk`.
- **Zero Credential / 2FA / Cookie Leakage (`CONST-SEC-02`)**: Never store passwords, 2FA codes, cookies, or session tokens in Git, specs, fixtures, or chat; scrub PII/tokens from stderr logs and discovery captures.
- **Client Wholesale Redaction vs. Agency B2B Sync (`CONST-SEC-03`, `OD-07`)**: Strip `saerNetPkr`, portal markup internals, and `saer.pk` / `Saer Karo` supplier branding from all client-facing WhatsApp quotes (`saer_format_quote`); agency-internal `saer_export_alramlah` v2 & `saer_push_alramlah` emit `al-ramlah-vendor-sync/v2` `trueNetPkr` exclusively to Al Ramlah Travels' allowlisted `/api/admin/vendor-sync`.
- **100% Zod & Strict TypeScript (`CONST-SEC-04`)**: Validate every MCP input, HTTP payload, and scraped record with `zod`; `0` `any`, `@ts-ignore`, `@ts-expect-error`, or `eslint-disable`. Clean `stdout` (stderr logging only).
- **Portal Markup Stripping & Family Math (`CONST-DOM-01`..`02`)**: Detect and strip active `Profile > Markup` to compute true `saerNetPkr`, preserve `"On Request"` / `"Fare on request"` on missing tiers & infants, and count `Adults + Children (with/without bed)` for flight seats (`Infants = 0` seats/beds).
- **Anti-Ban Pacing & 60-Minute Circuit Breaker (`CONST-SEC-06`, `OD-08` / Al Ramlah `CONST-SYNC-02` / `OD-13`)**: Strictly enforce `concurrency = 1` sequential portal calls (`0` parallel workers, `0` `Promise.all` API bursts), randomized human jitter (`4–8s` standard API, `8–14s` deep `?flight=` expansion; `0ms` default under `VITEST` unless explicitly testing pacing), hard cap `maxFlightsToExpand <= 15` (`default 5`, `0` banned by Zod), prioritized `flightIds` batch filter (`max 15`), and **0 automatic retries** on HTTP `429/403/502/503/504` or CAPTCHA/2FA challenges — immediately tripping persistent `~/.saer-mcp/cooldown.json` for 60 minutes (`SaerCooldownError`, surfaced on `saer_status.cooldown`).

## Agent skills (`.agents/skills/`)

- **SDD & CDD Workflow (`jsmastery-pro/skills`)**: [scope](.agents/skills/scope/), [architect](.agents/skills/architect/), [audit](.agents/skills/audit/), [develop](.agents/skills/develop/), [check](.agents/skills/check/), [test](.agents/skills/test/), [debug](.agents/skills/debug/), [document](.agents/skills/document/), [sync](.agents/skills/sync/)
- **SAER.PK Domain & Governance**: [saer-portal-dom](.agents/skills/saer-portal-dom/), [prompt-ledger](.agents/skills/prompt-ledger/)

_Synchronized through Slice 11 (`Spec 0012` / Al Ramlah `Spec 0044`, Session 03)._
