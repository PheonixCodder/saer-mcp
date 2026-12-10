# Scope: saer-mcp

A local TypeScript MCP server and CLI for Al Ramlah Travels that drives the SAER.PK B2B Agent Portal (`https://agent.saer.pk`) in an isolated Chrome CDP session (`:9335`) to search, compare, price, export, and format Full Umrah Packages (`All flights`), Land Packages (`Without flight`), and Group Air Tickets with full CDD + SDD traceability.

**Build approach:** Tracer Bullet (vertical slices built end to end through Playwright CDP / empirical DOM+XHR fixtures, Zod domain pricing, MCP tools, and Vitest verification).
**Workflow:** Beta (`/architect` -> `/develop` -> `/check verify` -> `/test` -> `/sync`, gated by `npm run cdd:check`).

## At a glance

| # | Feature | Phase | Status |
| --- | --- | --- | --- |
| 1 | CDD/SDD governance, 11 skills & verbatim prompt ledger | Foundation | done |
| 2 | Stack, single-owner coordinator & MCP timeout shield | Foundation | done |
| 3 | 2FA-safe session guard & live SAER.PK portal discovery | Slice 1 | done |
| 4 | Umrah Packages (All flights & Without flight) search, markup guard & ranking | Slice 2 | done |
| 5 | Group Air Tickets search & DIY land-cost comparison | Slice 3 | done |
| 6 | Native SAER.PK export, Al Ramlah formatters & CLI | Slice 4 | done |
| 7 | Multi-harness MCP wiring, live verification & certification | Slice 5 | done |
| 8 | Deep 512-row expansion, progressive Haram distance bands, multi-room budget parity, exact sector routing, flight grouping & live price verification | Slice 6 | done |
| 9 | Production hardening, deep-row lookup parity, directional baggage, road/airline aliases & hotel star filters | Slice 7 | done |
| 10 | Operational polish: API-backed status, inventory catalog tool, multi-option quotes, CLI parity & baseline commit | Slice 8 | done |
| 11 | Hybrid `~/.saer-mcp/.env` auto-login vault & in-browser batch flight expansion | Slice 9 | done |
| 12 | Al Ramlah Vendor Sync v2 (`packages[]` + `tickets[]`) & authenticated push (`saer_push_alramlah`) | Slice 10 | done |
| 13 | Anti-ban `concurrency = 1` pacing, bounded `maxFlightsToExpand <= 15` (`flightIds`) & 60-minute circuit breaker | Slice 11 | done |

## Foundations

### 1. CDD/SDD governance, 11 skills & verbatim prompt ledger · done

Bootstrap `AGENTS.md`, `CLAUDE.md`, `PRODUCT.md`, `CONSTITUTION.md`, `OWNER_DECISIONS.md`, `INDEX.md`, `PROMPT_LEDGER.md`, the 9 `jsmastery-pro/skills` + 2 domain skills (`saer-portal-dom`, `prompt-ledger`), multi-harness MCP configs, and the 8-gate `scripts/verify-cdd.mjs` verifier.

### 2. Stack, single-owner coordinator & MCP timeout shield · done

Stand up the TypeScript ESM package, cross-platform Chrome CDP launcher (`:9335`) with FIFO page mutex, single-owner localhost coordinator (`127.0.0.1:8789` + `X-Saer-Token`), `RemoteCore` sibling proxy, PII-redacting stderr logger, and 45s `patient()` timeout shield (`saer_status`, `saer_wait`, `saer://playbook`).
spec [0001](docs/specs/0001-stack-and-mcp-coordinator/index.md) · code in `src/index.ts`, `src/server.ts`, `src/chrome.ts`, `src/patience.ts`

## Slice 1: 2FA-safe session guard & live SAER.PK portal discovery

### 3. 2FA-safe session guard & live SAER.PK portal discovery · done

Implement `npm run login` (manual 2FA login on `https://agent.saer.pk/`), `"Verifying session"`-aware `ensureAuthenticated()`, read-only `LEDGER` balance & `Profile > Markup` reader, allowlisted `src/site/api.ts`, and `npm run discover` capturing live scrubbed DOM & JSON/XHR payloads.
spec [0002](docs/specs/0002-session-and-portal-discovery/index.md) · code in `src/login.ts`, `src/discover.ts`, `src/site/session.ts`, `src/site/api.ts`

## Slice 2: Umrah Packages (All flights & Without flight) search, markup guard & ranking

### 4. Umrah Packages (All flights & Without flight) search, markup guard & ranking · done

Extract and cache `/api/public-packages/flight-board` (+ `?flight=<id>` full hotel matrix expansion) and `/api/public-packages/search` (`Without flight` Land Package), strip active `Profile > Markup` to compute `saerNetPkr`, apply Haramain family + Ziyarat math, and expose `saer_packages_search`, `saer_land_packages_search`, `saer_packages_compare`, and `saer_package_details`.
spec [0003](docs/specs/0003-umrah-and-land-packages-search/index.md) · code in `src/domain/aliases.ts`, `src/domain/pricing.ts`, `src/domain/ranking.ts`, `src/site/packages.ts`

## Slice 3: Group Air Tickets search & DIY land-cost comparison

### 5. Group Air Tickets search & DIY land-cost comparison · done

Extract and filter `/api/flights/agency` across all types, sectors, airlines, and dates with Adult/Child/Infant-on-request pricing and origin-anchored directional routing (`saer_tickets_search`), plus `saer_package_vs_ticket` comparing Full Umrah Packages against `Without flight` Land Packages + Group Tickets.
spec [0004](docs/specs/0004-group-tickets-and-land-cost/index.md) · code in `src/site/tickets.ts`, `src/domain/land-cost.ts`

## Slice 4: Native SAER.PK export, Al Ramlah formatters & CLI

### 6. Native SAER.PK export, Al Ramlah formatters & CLI · done

Add `saer_package_export` (non-destructive SAER.PK `Export` modal PDF/Image ZIP download with `YOUR MARGIN`), `saer_format_quote` (wholesale-redacted Al Ramlah Travels WhatsApp quote per `CONST-SEC-03`), `saer_export_alramlah` (Studio v1 JSON), and terminal CLI (`npm run cli`).
spec [0005](docs/specs/0005-export-formatters-and-cli/index.md) · code in `src/site/export.ts`, `src/formatters/whatsapp-quote.ts`, `src/formatters/alramlah-studio.ts`, `src/cli.ts`

## Slice 5: Multi-harness MCP wiring, live verification & certification

### 7. Multi-harness MCP wiring, live verification & certification · done

Verify portable MCP configuration across Antigravity / Claude / Gemini, wire all 11 tools + `saer://playbook`, validate against live captured 268-flight SAER.PK payload, pass all 8 `cdd:check` gates + Vitest suite, and author `walkthrough.md`.
spec [0006](docs/specs/0006-mcp-wiring-and-certification/index.md) · code in `src/core.ts`, `src/remote.ts`, `src/index.ts`, `.mcp.json`

## Slice 6: Deep 512-row expansion, progressive Haram distance bands, multi-room budget parity, exact sector routing, flight grouping & live price verification

### 8. Deep 512-row expansion, progressive Haram distance bands, multi-room budget parity, exact sector routing, flight grouping & live price verification · done

Eliminate the 3-row flight-board truncation trap by automatically expanding all ~512 hotel rows per matching flight via `GET /api/public-packages/flight-board?flight=<id>` (with `180s` per-flight cache and bounded concurrency), add progressive Haram distance bands (`<=500m`, `501-600m`, `601-800m`), walking-only (`excludeShuttle`), per-room budget evaluation (`matchedRoomTypes`), exact 3-leg/4-leg sector routing (`LHE-JED-LHE` excluding open-jaw), `groupByFlight` + uncapped (`limit: 0`) output, mixed-room family allocations, time-of-day/baggage filters, read-only `saer_package_verify_price`, and selective hotel-row export.
**Done when:** a single `saer_packages_search` call for `LHE-JED-LHE`, `21 days`, `double/sharing <= 300,000`, `distanceBandsMeters: [500, 600, 800]` expands all matching flights' 512-row matrices, returns exact tiered matches + flight grouping without truncation, and passes Vitest + `8/8` `npm run cdd:check`.
spec [0007](docs/specs/0007-deep-flight-expansion-and-query-intelligence/index.md) · code in `src/domain/aliases.ts`, `src/domain/pricing.ts`, `src/domain/ranking.ts`, `src/site/packages.ts`, `src/site/export.ts`, `src/core.ts`

## Slice 7: Production hardening, deep-row lookup parity, directional baggage, road/airline aliases & hotel star filters

### 9. Production hardening, deep-row lookup parity, directional baggage, road/airline aliases & hotel star filters · done

Resolve all 10 pre-production red-team findings: fix Chrome CDP 0-tab `connectOverCDP` hang via `/json/new` auto-recovery, resolve rows `#3–#511` cleanly in `saer_format_quote` / `saer_export_alramlah` / `saer_packages_compare`, parse directional outbound vs return checked baggage (`OB 20/IB 30 KG` + `2 PC`), normalize Makkah/Madinah road & airline aliases (`Ibrahim Al Khalil`, `King Fahd`, `Azizia`, `Markaziah`, `SAUDI AIRLINE`), add hotel star/category (`ECONOMY PLUS`, `3 STAR`+), exact nights, `firstCity`, `departureWeekdays`, `infantPricedOnly`, `madinahWalkingOnly`, and `truncationWarning`, and align `Without flight` Land Package POST payload with SAER.PK's exact schema.
**Done when:** all 10 red-team findings are fixed, covered by `tests/domain/slice7-production-hardening.test.ts`, and `cdd:check` (`8/8`), `typecheck`, `lint`, `vitest`, and `build` all pass cleanly.
spec [0008](docs/specs/0008-production-hardening-and-query-perfection/index.md) · code in `src/chrome.ts`, `src/domain/aliases.ts`, `src/domain/ranking.ts`, `src/site/packages.ts`, `src/core.ts`

## Slice 8: Operational polish: API-backed status, inventory catalog tool, multi-option quotes, CLI parity & baseline commit

### 10. Operational polish: API-backed status, inventory catalog tool, multi-option quotes, CLI parity & baseline commit · done

Wire `saer_status` directly to SAER.PK's read-only `/api/finance/reports/agency-balance` and `/api/agencies/me/markup` endpoints for exact balance/markup reporting, add 13th MCP tool `saer_inventory_summary` (1-call catalog of live departure dates, airlines, gateways, roads, and all 72 hotels), add multi-option `itemIds[]` support to `saer_format_quote` (`CONST-SEC-03`), add `land` subcommand + Slice 6–7 flags to `src/cli.ts`, update `SAER_PLAYBOOK`, and create the clean initial Git commit.
**Done when:** all 13 MCP tools + CLI pass Vitest, `8/8` `cdd:check`, `typecheck`, `lint`, `build`, and the repository has a clean initial commit.
spec [0009](docs/specs/0009-operational-polish-and-inventory-catalog/index.md) · code in `src/site/session.ts`, `src/formatters/whatsapp-quote.ts`, `src/playbook.ts`, `src/cli.ts`, `src/core.ts`, `src/index.ts`

## Slice 9: Hybrid `~/.saer-mcp/.env` auto-login vault & in-browser batch flight expansion

### 11. Hybrid `~/.saer-mcp/.env` auto-login vault & in-browser batch flight expansion · done

Add `src/auth-vault.ts` reading optional `SAER_EMAIL` and `SAER_PASSWORD` from `~/.saer-mcp/.env` (strictly outside Git per `CONST-SEC-02`) for single-attempt auto-login on session expiry/PC reboot (aborting on CAPTCHA/2FA/errors), plus `saerApiJsonBatch()` in-browser parallel batch expansion cutting 53-flight 512-row scans (`27,136` packages) to ~8 seconds.
spec [0010](docs/specs/0010-hybrid-env-autologin-and-batch-expansion/index.md) · code in `src/auth-vault.ts`, `src/site/session.ts`, `src/site/api.ts`, `src/site/packages.ts`

## Slice 10: Al Ramlah Vendor Sync v2 (`packages[]` + `tickets[]`) & authenticated push (`saer_push_alramlah`)

### 12. Al Ramlah Vendor Sync v2 (`packages[]` + `tickets[]`) & authenticated push (`saer_push_alramlah`) · done

Upgrade `saer_export_alramlah` to Zod-validated batch `al-ramlah-vendor-sync/v2` (`packages[]` across `all_flights` 512-row matrices & `without_flight` land packages with `flightGroupKey` grouping, plus `tickets[]` from `/api/flights/agency`, with normalized `trueNetPkr` and `<= 0` `"On Request"` `null` integrity), add `saer_push_alramlah` + `loadAlRamlahSyncConfig()` + URL allowlist (`CONST-SEC-01`), scrub `ALRAMLAH_SYNC_TOKEN` / `Bearer` headers in `src/logger.ts`, and ratify `OD-07`.
**Done when:** `buildAlRamlahVendorSyncV2`, `pushAlRamlahVendorSync`, `saer_export_alramlah` (v2), and `saer_push_alramlah` pass Vitest, `typecheck`, `lint`, `build`, and `8/8` `npm run cdd:check`.
spec [0011](docs/specs/0011-alramlah-vendor-sync-v2/index.md) · code in `src/formatters/alramlah-studio.ts`, `src/auth-vault.ts`, `src/logger.ts`, `src/core.ts`, `src/remote.ts`, `src/index.ts`

## Slice 11: Anti-ban `concurrency = 1` pacing, bounded flight expansion & 60-minute circuit breaker

### 13. Anti-ban `concurrency = 1` pacing, bounded `maxFlightsToExpand <= 15` (`flightIds`) & 60-minute circuit breaker · done

Enforce `concurrency = 1` sequential SAER.PK requests with randomized human jitter (`4–8s` standard, `8–14s` deep `?flight=`; `0ms` default in Vitest unless pacing DI is explicitly enabled), eliminate all `429` retry loops and `Promise.all` API bursts across `api.ts`, `packages.ts`, `tickets.ts`, and `session.ts`, cap `maxFlightsToExpand` at `1..15` (`default 5`, `0` banned by Zod), add `flightIds` (`max 15`) priority batch filtering, persist a 60-minute `~/.saer-mcp/cooldown.json` anti-ban circuit breaker (`SaerCooldownError`) on `429/403/502/503/504`/CAPTCHA/2FA, and surface `cooldown` on `saer_status` (`OD-08` / Al Ramlah `Spec 0044` `CONST-SYNC-02`).
**Done when:** `tests/pacing.test.ts` and updated sync suites verify `0` retries, `concurrency = 1` pacing, `1..15` flight caps, `flightIds` ordering, and `cooldown.json` locking alongside `typecheck`, `lint`, `test`, `cdd:check` (`8/8`), and `build`.
spec [0012](docs/specs/0012-anti-ban-pacing-and-circuit-breaker/index.md) · code in `src/site/pacing.ts`, `src/site/api.ts`, `src/site/session.ts`, `src/site/packages.ts`, `src/site/tickets.ts`, `src/domain/ranking.ts`, `src/core.ts`, `src/index.ts`
