# `saer-mcp` — Al Ramlah Travels · SAER.PK B2B Agent Portal MCP Server & CLI

A local TypeScript ESM **Model Context Protocol (MCP)** server and terminal CLI for **Al Ramlah Travels (`سفريات الرملة`)** that automates strictly **read-only** Umrah package and Group Air Ticket discovery on the **SAER.PK B2B Agent Portal (`https://agent.saer.pk`)** over a dedicated Google Chrome CDP session.

Instead of manually clicking through 260+ flight cards and 512 hotel combinations per flight, `saer-mcp` queries SAER.PK's authenticated read-only JSON endpoints sequentially (`concurrency = 1` with human-jittered pacing and a persistent 60-minute anti-ban circuit breaker) inside your dedicated Chrome tab—hydrating capped flight batches (`maxFlightsToExpand <= 15` or targeted `flightIds`) with full portal-markup stripping, progressive Haram distance banding, Haramain family & Ziyarat pricing, DIY vs Full-Package arbitrage, native white-label PDF/Image exports, and wholesale-redacted Al Ramlah Travels WhatsApp quotes.

---

## Architecture

```mermaid
flowchart LR
    Agent["AI Agent / MCP Host\n(Antigravity · Claude · Gemini)"] -->|MCP stdio + 45s patient()| Index["src/index.ts\n13 Tools + saer://playbook"]
    CLI["Terminal CLI\nnpm run cli"] --> Core
    Index --> Core{"Owner Election\n127.0.0.1:8789\nX-Saer-Token"}
    Core -->|Sibling process| Remote["src/remote.ts\nRemoteCore HTTP Proxy"]
    Remote -->|localhost HTTP| Server["src/server.ts\nOwner HTTP Server"]
    Core -->|First process| Local["src/core.ts\nLocalCore"]
    Server --> Local
    Local --> Mutex["FIFO Page Mutex\nsrc/chrome.ts"]
    Mutex -->|CDP :9335| Chrome["Dedicated Chrome\n~/.saer-mcp/chrome-profile"]
    Chrome <-->|Read-Only Allowlisted APIs| Saer["https://agent.saer.pk\nhttps://api.saer.pk"]
    Local --> Domain["src/domain/*\nMarkup Guard · Family Math\nAliases · Bands · Land-Cost"]
    Local --> Format["src/formatters/*\nWhatsApp Quotes (Redacted)\nAl Ramlah Studio v1 JSON"]
```

### Port & Profile Isolation (Local MCP Fleet)

| MCP Server | Coordinator Port | Chrome CDP Port | External Home Dir (Outside Git) |
| :--- | :---: | :---: | :--- |
| `flow-mcp` | `127.0.0.1:8787` | `:9333` | `~/.flow-mcp/` |
| `upsky-mcp` | `127.0.0.1:8788` | `:9334` | `~/.upsky-mcp/` |
| **`saer-mcp`** | **`127.0.0.1:8789`** (`SAER_MCP_PORT`) | **`:9335`** (`SAER_MCP_CDP_PORT`) | **`~/.saer-mcp/`** (`SAER_MCP_HOME`) |

---

## Key Capabilities

- **Bounded 512-Row Deep Expansion (`saerApiJsonBatch`, `concurrency = 1`)**: Solves SAER.PK's 3-row board truncation trap by pre-filtering eligible flights (or targeted `flightIds`, max `15`) and sequentially expanding all ~512 hotel combinations per flight with `180s` per-flight cache, `8–14s` human jitter, and an immediate 60-minute `~/.saer-mcp/cooldown.json` circuit breaker on `429/403/5xx` or CAPTCHA/2FA challenges.
- **Full SAER.PK Inventory Coverage**:
  - **Full Umrah Packages (`All flights`)**: Exact 3-leg/4-leg route patterns (`LHE-JED-LHE` rejects open-jaw `MED→LHE`), progressive Haram distance bands (`<=500m`, `501–600m`, `601–800m`), `walkingOnly` (`shuttle === false`), Makkah/Madinah road aliases (`Ibrahim Al Khalil`, `King Fahd`, `Azizia`, `Markaziah`), hotel stars (`1 STAR`–`5 STAR`, `ECONOMY PLUS`), directional `OB`/`IB` checked baggage + `2 PC` detection, 40-Salah night counts, departure weekdays, infant-priced filter, flight grouping (`groupByFlight: true`), and uncapped results (`limit: 0`).
  - **Land Packages (`Without flight`)**: Custom `Jeddah` / `Madinah` entry & exit, exact flight dates, custom Makkah/Madinah night splits, and guest/room counts.
  - **Group Air Tickets (`/group-tickets`)**: Origin-anchored directional sectors, airline aliases (`Saudia`/`SV`, `PIA`/`PK`, `Airblue`/`PA`, `Fly Jinnah`/`9P`, `Air Sial`/`PF`, `Flynas`/`XY`), Adult/Child/Infant-on-request pricing, and near-miss diagnostics.
  - **DIY Arbitrage (`saer_package_vs_ticket`)**: Computes implied land cost inside a Full Umrah Package and exact savings vs pairing a Land Package + Group Ticket separately.
- **Double-Markup Protection & Haramain Family Math (`CONST-DOM-01`–`02`)**: Reads live `GET /api/agencies/me/markup` so Al Ramlah `markupPkr` / `markupPercent` is always applied cleanly on true `saerNetPkr`. Preserves `0`/missing tiers and `Infant fare TBC` as `"On Request"`. Supports `Adults (12+)`, `Children (with bed)`, `Children (without bed)`, `Infants (<2, 0 seats)`, mixed-room allocations (`1 Triple + 1 Double`), and optional Makkah/Madinah Ziyarat.
- **Client-Safe Formatters & Native Exports (`CONST-SEC-03`)**:
  - Single or multi-option (`2–5` tiered options) Al Ramlah Travels WhatsApp quotes with **0% wholesale net or SAER.PK branding leakage**.
  - `al-ramlah-studio/v1` JSON export for `al-ramlah-travels`.
  - Non-destructive SAER.PK native `Export` (`PDF` or `Image` ZIP with custom margin and optional row selection) saved to `~/.saer-mcp/exports/`.

---

## Quick Start

### 1. Prerequisites
- **Node.js 22+ LTS** and **npm**
- **Google Chrome** installed locally (override path via `SAER_MCP_CHROME` if non-standard)

### 2. Install & Build
```bash
npm install
npm run build
```

### 3. Sign In Once (`npm run login`)
```bash
npm run login
```
This opens a dedicated Chrome window on CDP `:9335` (`~/.saer-mcp/chrome-profile`, leaving your personal Chrome untouched) at `https://agent.saer.pk/`. Sign in once and keep Chrome open (or let `~/.saer-mcp/.env` handle future sessions automatically).

### 4. Optional: Hands-Free Auto-Login After PC Reboots (`~/.saer-mcp/.env`)
Create a 2-line file **strictly outside the Git repository** at `~/.saer-mcp/.env` (Windows: `C:\Users\<you>\.saer-mcp\.env`):

```env
SAER_EMAIL=your-saer-agency-email@example.com
SAER_PASSWORD=your-saer-password
```

- When cookies expire or your PC reboots, `saer-mcp` performs a **single-attempt** auto-login automatically and immediately aborts (`0` retries) if a CAPTCHA, 2FA prompt, or portal error appears (`CONST-SEC-02`).
- Never place `.env` inside `c:\dev\saer-mcp`.

### 5. Verify Status
```bash
npm run cli -- status
```

---

## MCP Tool Surface (`14` Tools + `1` Resource)

| Tool / Resource | Purpose |
| :--- | :--- |
| `saer_status` | Checks Chrome CDP (`:9335`), coordinator (`:8789`), signed-in session, `autoLoginConfigured`, API-backed `LEDGER` balance, and active `Profile > Markup` |
| `saer_wait` | Polls background `task_id`(s) returned by the 45-second `patient()` timeout shield |
| `saer_inventory_summary` | Instant `<1s` catalog of live departure dates, gateway airports, airlines, Makkah/Madinah roads, and the full 72-hotel directory |
| `saer_packages_search` | Searches & ranks `All flights` Full Umrah Packages (with automatic 512-row deep expansion, progressive distance bands, multi-room budget parity, exact route patterns, flight grouping, and near-misses) |
| `saer_land_packages_search` | Searches custom-date `Without flight` Land Packages (`Jeddah`/`Madinah` entry/exit + Makkah/Madinah night splits) |
| `saer_packages_compare` | Apples-to-apples side-by-side comparison of selected `packageIds` (including deep rows `#3–#511`) |
| `saer_package_details` | Expands all ~512 hotel combinations and full hotel metadata for a specific `flightId` |
| `saer_package_verify_price` | Read-only live checkout price verification (`POST /api/public-packages/search`, `with_flight: true`) for exact family & mixed-room totals |
| `saer_tickets_search` | Searches & ranks `/group-tickets` with directional sectors, airline aliases, Adult/Child/Infant-on-request fares, and near-misses |
| `saer_package_vs_ticket` | Evaluates Full Umrah Package vs Land Package + Group Ticket arbitrage |
| `saer_package_export` | Triggers SAER.PK's non-destructive `Export` modal (`PDF` or `Image` ZIP) with custom margin and optional `hotelNames` checkbox selection |
| `saer_format_quote` | Generates client-safe Al Ramlah Travels WhatsApp quotes (single `itemId` or 2–5 tiered `itemIds[]`, strictly wholesale-redacted) |
| `saer_export_alramlah` | Exports normalized SAER.PK packages (`All flights` / `Without flight`) and Group Air Tickets in `al-ramlah-vendor-sync/v2` batch JSON (`trueNetPkr`, `flightGroupKey`) |
| `saer_push_alramlah` | Pushes an `al-ramlah-vendor-sync/v2` batch payload via Bearer-authenticated `POST` to Al Ramlah Travels `/api/admin/vendor-sync` (`ALRAMLAH_SYNC_URL` / `ALRAMLAH_SYNC_TOKEN`) |
| `saer://playbook` | MCP Resource with SAER.PK operational guidance, smart query patterns, and safety rules |

---

## Terminal CLI Usage

```bash
# Check Chrome, session, ledger balance, and active portal markup
npm run cli -- status

# Inspect live gateways, airlines, dates, roads, and Makkah hotels <= 600m
npm run cli -- inventory --city Makkah --max-distance 600 --walking-only

# Search 21-day Lahore packages (01–12 Dec), Sharing/Double <= PKR 280,000, tiered Haram bands
npm run cli -- packages --route LHE-JED-LHE --from 2026-12-01 --to 2026-12-12 --days 21 --rooms sharing,double --bands 500,600,800 --max-price 280000 --group-by-flight --limit 0

# Search custom-date Land Packages (Without flight)
npm run cli -- land --landing Jeddah --return-from Jeddah --from 2026-12-06 --to 2026-12-21 --makkah-nights 8 --madinah-nights 7 --adults 2

# Search Group Air Tickets
npm run cli -- tickets --sector LHE-JED --airline Saudia --markup 5000

# Compare Full Umrah Package vs Group Ticket + Land Package
npm run cli -- vs-ticket --name "21D SV Economy" --full 250000 --ticket 175000 --land 95000 --adults 2
```

---

## Connecting to MCP Clients

Portable configs are pre-wired in [.mcp.json](.mcp.json), [.gemini/settings.json](.gemini/settings.json), and [.agents/plugins/saer-workspace/mcp_config.json](.agents/plugins/saer-workspace/mcp_config.json):

```json
{
  "mcpServers": {
    "saer": {
      "command": "node",
      "args": ["dist/index.js"]
    }
  }
}
```

Multiple MCP host windows can connect simultaneously—the first process elects itself `"owner"` on `127.0.0.1:8789` (guarded by `Host` allowlisting + constant-time `X-Saer-Token` in `~/.saer-mcp/token`), and sibling processes automatically proxy through `RemoteCore`.

---

## Safety & Constitutional Invariants

Full registry in [docs/CONSTITUTION.md](docs/CONSTITUTION.md):

- **`CONST-SEC-01` (Zero Booking / Financial Mutation)**: Runtime code NEVER clicks or submits `Book`, `Book Now`, `Place order`, `Send to desk`, `Cancel booking`, `Add deposit`, `Add bank account`, or `Profile` edits. Every API request passes through the hardcoded read-only `assertReadOnlyApiPath()` allowlist in [src/site/api.ts](src/site/api.ts) and is verified by static source tests in [tests/security/logger-and-readonly.test.ts](tests/security/logger-and-readonly.test.ts).
- **`CONST-SEC-02` (Zero Credential / Token Leakage)**: Optional credentials live strictly outside Git (`~/.saer-mcp/.env`). [src/logger.ts](src/logger.ts) redacts emails, passwords, tokens, JWTs, OTPs, and session cookies and writes exclusively to `stderr` (keeping `stdout` 100% clean for MCP JSON-RPC).
- **`CONST-SEC-03` (Wholesale & Supplier Redaction)**: Client-facing WhatsApp quotes strip 100% of `saerNetPkr`, portal markup internals, and `saer.pk` / `Saer Karo` branding, verified in [tests/security/quote-redaction.test.ts](tests/security/quote-redaction.test.ts).
- **`CONST-SEC-04` (Strict TypeScript + Zod)**: `0` `any`, `@ts-ignore`, `@ts-expect-error`, or `eslint-disable`; 100% Zod validation at every entrypoint and parser.
- **`CONST-SEC-06` (Anti-Ban Pacing & 60-Minute Circuit Breaker)**: Strict `concurrency = 1` sequential execution (`0` parallel API workers or `Promise.all` portal bursts), `4–8s` standard API jitter and `8–14s` deep `?flight=` jitter, bounded `maxFlightsToExpand` (`1..15`, default `5`, `0` banned) + `flightIds` (`max 15`), zero `429/403/5xx` retries, and persistent `~/.saer-mcp/cooldown.json` lock verified in [tests/pacing.test.ts](tests/pacing.test.ts).

---

## Development, Testing & CDD/SDD Governance

This repository follows a **Beta-tier Context-Driven & Spec-Driven Development (CDD + SDD)** lifecycle with 11 workspace skills (`.agents/skills/`), 10 accepted specifications (`docs/specs/0001`–`0010`), ratified owner decisions ([docs/OWNER_DECISIONS.md](docs/OWNER_DECISIONS.md)), capability atlas ([docs/INDEX.md](docs/INDEX.md)), living scope ([docs/scope/scope.md](docs/scope/scope.md)), and an append-only verbatim prompt ledger ([docs/journal/PROMPT_LEDGER.md](docs/journal/PROMPT_LEDGER.md)).

```bash
npm run cdd:check    # 8-gate CDD, SDD, Skills, MCP Parity, Scope, Spec & Prompt Ledger verifier
npm run typecheck    # Strict TypeScript check (tsc --noEmit)
npm run lint         # ESLint check (0 errors)
npm test             # Hermetic Vitest suite (9 suites, 23 tests)
npm run build        # Compile TypeScript ESM to dist/
npm run discover     # Read-only empirical DOM/XHR snapshotter (outputs to gitignored tests/fixtures/saer/raw/)
```
