# `saer-mcp` — Constitutional Invariants & Non-Negotiable Ground Truth

**Version**: `1.2.0`
**Owner Decisions Baseline**: [`OWNER_DECISIONS.md`](OWNER_DECISIONS.md) (`OD-01`–`OD-08`)
**Enforcement Gate**: `node scripts/verify-cdd.mjs` (`npm run cdd:check`)

> [!IMPORTANT]
> **Constitutional Supremacy**: No specification (`0001+`), `/develop` build task, `/check` verification, or refactor may violate any invariant in this registry unless explicitly amended by a ratified Owner Decision (`OD-*`) and reconciled across code, tests, and `npm run cdd:check`. Every spec MUST cite its applicable `CONST-*` IDs in its header and trace them into `AC-N` acceptance criteria and automated tests.

---

## 1. Security, Safety & Isolation Invariants (`CONST-SEC-01`..`CONST-SEC-06`)

| ID | Rule | Enforced Invariants & Authoritative Anchors |
| :--- | :--- | :--- |
| **`CONST-SEC-01`** | **Zero Booking & Zero Financial Mutation Hard-Ban (`OD-02`)** | Runtime code in `src/` MUST NEVER click, submit, or invoke `Book`, `Book Now`, `Place order`, `Send to desk`, `Cancel booking`, `Add deposit`, `Add bank account`, or `Profile` save endpoints on `agent.saer.pk`. Permitted portal interactions are strictly read-only session checks, manual login on `agent.saer.pk`, tab/filter/detail/markup/ledger reads, and non-destructive `Export` (`Send to your customer`) downloads. Enforced by static source assertions in `tests/security/readonly-guard.test.ts`. |
| **`CONST-SEC-02`** | **Zero Credential, 2FA, Cookie, or Token Leakage (`OD-01`)** | Passwords, Google Authenticator 2FA codes, cookies, session tokens, and `~/.saer-mcp/token` MUST live strictly outside Git (`~/.saer-mcp/`). `src/logger.ts` and `src/discover.ts` scrub credentials, cookies, emails, phone numbers, and authorization/session tokens before writing stderr logs or saving test fixtures. Never automate or bypass 2FA. |
| **`CONST-SEC-03`** | **Client-Facing Wholesale Redaction vs. Agency-Internal B2B Sync (`OD-05`, `OD-07`)** | Client-facing quote formatters (`saer_format_quote`) MUST strip `100%` of SAER.PK wholesale net rates (`saerNetPkr`), portal markup internals, and `saer.pk` / `Saer Karo` supplier identifiers, emitting only retail PKR figures and Al Ramlah Travels branding (`+92 327 4029701`). Conversely, authenticated agency-internal B2B sync tools (`saer_export_alramlah` v2 & `saer_push_alramlah`) emit `al-ramlah-vendor-sync/v2` `trueNetPkr` (`packages[]` + `tickets[]`) strictly to Al Ramlah Travels' admin-gated `/api/admin/vendor-sync` endpoint (`ALRAMLAH_SYNC_URL` allowlisted to `localhost`, `127.0.0.1`, or `https://alramlahtravels.com/...`, never `saer.pk`). |
| **`CONST-SEC-04`** | **100% Entrypoint & Parser Zod Validation + Strict TS (`OD-06`)** | Every MCP tool input, HTTP coordinator request, and parsed portal/XHR record validates via `zod` schemas. Source and test files MUST contain `0` `any`, `@ts-ignore`, `@ts-expect-error`, or `eslint-disable`, and runtime modules MUST never write non-JSON-RPC text to `process.stdout`. |
| **`CONST-SEC-05`** | **Non-Colliding Localhost Single-Owner Lock (`OD-05`)** | Coordinator binds strictly to `127.0.0.1:8789` (`SAER_MCP_PORT`) enforcing `Host` header allowlisting (`127.0.0.1:8789`, `localhost:8789`) and constant-time `X-Saer-Token` validation (`~/.saer-mcp/token`, `0600`). Dedicated Chrome uses `~/.saer-mcp/chrome-profile` on CDP `127.0.0.1:9335` (`SAER_MCP_CDP_PORT`), preventing collisions with `flow-mcp` (`:8787`/`:9333`) and `upsky-mcp` (`:8788`/`:9334`). |
| **`CONST-SEC-06`** | **Strict `concurrency = 1` Pacing & 60-Minute Circuit Breaker (`OD-08`, Al Ramlah `CONST-SYNC-02`)** | Runtime code MUST execute all SAER.PK requests sequentially (`concurrency = 1`, `0` parallel batch workers, `0` `Promise.all` API bursts), space requests with randomized human jitter (`4,000–8,000ms` standard API calls, `8,000–14,000ms` deep `?flight=` expansions; `0ms` in Vitest unless pacing DI is explicitly enabled), enforce `maxFlightsToExpand` within `1..15` (default `5`, `0` banned) with optional prioritized `flightIds` (`max 15`), and execute **0 retries** on HTTP `429`, `403`, `502`, `503`, `504`, or CAPTCHA/2FA challenges — immediately tripping a persistent 60-minute `~/.saer-mcp/cooldown.json` lock (`SaerCooldownError`). Enforced in `src/site/pacing.ts`, `src/site/api.ts`, and `tests/pacing.test.ts`. |

---

## 2. Domain & Commercial Invariants (`CONST-DOM-01`..`CONST-DOM-03`)

| ID | Rule | Enforced Invariants & Authoritative Anchors |
| :--- | :--- | :--- |
| **`CONST-DOM-01`** | **Portal Markup Normalization & `"On Request"` Integrity (`OD-04`)** | Detect active SAER.PK `Profile > Markup` (`umrahPackages`, `groupTickets`), compute `saerNetPkr = portalDisplayPkr - activePortalMarkupPkr` (adults/children only; infants stay at net), and apply requested Al Ramlah `markupPkr` / `markupPercent` cleanly on top of `saerNetPkr`. Any `0`, `null`, missing room tier, or `"Fare on request"` / `"Infant fare TBC"` rate MUST remain `null` (`"On Request"`), NEVER `0 + markupPkr`. |
| **`CONST-DOM-02`** | **SAER.PK Family, Bed, Seat & Ziyarat Math (`OD-04`)** | `billableSeats = Adults (12+) + ChildrenWithBed (2–11) + ChildrenWithoutBed (2–11)`. `Infants (<2)` consume `0` flight seats and `0` beds (`max 1 per adult`, fare TBC/on request). Seat capacity filters enforce `seatsAvailable >= billableSeats`. Optional `Makkah ziyarat` / `Madinah ziyarat` apply per traveller only when requested. |
| **`CONST-DOM-03`** | **Empirical Provenance & Explicit Cache Freshness** | Every search and comparison output MUST include `fetchedAtPkt` (`Asia/Karachi`), `cacheHit`, `cacheAgeSeconds` (default `180s` TTL, bypassable with `refresh: true`), `portalMarkupDetectedPkr`, and `sourceUrl`. Missing optional fields return `null` rather than fabricated defaults. |

---

## 3. Context & Spec-Driven Governance Invariants (`CONST-CDD-01`)

| ID | Rule | Enforced Invariants & Authoritative Anchors |
| :--- | :--- | :--- |
| **`CONST-CDD-01`** | **Verbatim Prompt, Decision & Task Ledger Supremacy (`OD-06`)** | Every user prompt from `P-001` onward, every ratified `OD-*` decision, every `Spec NNNN`, and every slice/task outcome MUST be recorded in [`journal/PROMPT_LEDGER.md`](journal/PROMPT_LEDGER.md) and linked to its session entry in `docs/journal/sessions/`. Enforced deterministically by Gate 8 of `scripts/verify-cdd.mjs` (`npm run cdd:check`). |
