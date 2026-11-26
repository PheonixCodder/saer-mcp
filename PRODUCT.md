# Product

<!-- impeccable:product-schema 1 -->

## Platform

cli-and-mcp-server

## Users

1. **Al Ramlah Travels Operations Consultants & Leadership (`staff` & `super_admin`)**
   - Operating from Office No. 38, Street 1, Sector C, Askari 10, Airport Road, Lahore Cantt, Pakistan (`Asia/Karachi`, PKT UTC+5).
   - Searching wholesale Full Umrah Packages (`All flights`), custom-date Land Packages (`Without flight`), and Group Air Tickets on SAER.PK (`https://agent.saer.pk`) while responding live to pilgrim inquiries on WhatsApp and `/admin/desk`.
2. **AI Coding & Operations Agents (Antigravity, Claude Code, Codex)**
   - Invoking MCP tools (`saer_*`) on behalf of Al Ramlah Travels staff to filter dozens of flight boards, hotel/room matrices, land packages, and group ticket blocks in seconds, strip active SAER.PK portal markup to recover true net cost, compare Full Package vs DIY Land + Ticket arbitrage, download white-label SAER.PK PDF/Image exports, and draft client-safe WhatsApp quotes.

## Product Purpose

`saer-mcp` eliminates slow, error-prone manual browsing across dozens of flight cards, hotel rows, custom night-split land packages, and group tickets on `https://agent.saer.pk/umrah-packages` and `https://agent.saer.pk/group-tickets`. An operator states the pilgrim's exact requirements (gateway city, landing/departure airport, travel dates, duration or Makkah/Madinah night split, room sharing tier, Haram distance, Makkah road/side, airline/baggage, party count, Ziyarat, and margin) and immediately receives ranked, verified matches, near-miss diagnostics, and client-safe Al Ramlah Travels quotes.

## Positioning

1. **Full SAER.PK Business-Model Parity**: Supports both `All flights` full Umrah boards and `Without flight` custom night-split Land Packages alongside `/group-tickets` and `saer_package_vs_ticket` DIY cost comparison.
2. **Double-Markup Protection & Haramain Family Math**: Auto-detects any active `Profile > Markup` on SAER.PK so Al Ramlah markup is always computed cleanly on true `saerNetPkr`, while honoring `Adults`, `Children (with/without bed)`, `Infants (TBC / 0 seats)`, optional `Ziyarat`, and `"On Request"` preservation.
3. **2FA-Safe Local Browser Automation**: Drives a dedicated local Chrome session over CDP (`127.0.0.1:9335`) with manual one-time login (respecting Google Authenticator 2FA) while enforcing a hard constitutional ban against clicking `Book`, `Book Now`, `Send to desk`, or mutating the prepaid `LEDGER`.

## Operating Context

- **Agency**: Al Ramlah Travels (`سفريات الرملة`), Lahore Cantt, Pakistan (`+92 327 4029701` · `+92 319 0462638`, `https://alramlahtravels.com`).
- **Target Supplier Portal**: SAER.PK B2B Agent Portal (`https://agent.saer.pk/`, `/umrah-packages`, `/group-tickets`).
- **Currency & Margin Privacy**: SAER.PK quotes net agent PKR rates (optionally offset in browse UI by `Profile > Markup`). Internal MCP search outputs expose full net, portal markup, and retail breakdowns to operators, whereas client-facing quote formatters strictly strip wholesale net costs and SAER.PK supplier branding.

## Hard Constraints

- Never click `Book`, `Book Now`, `Place order`, `Send to desk`, `Cancel booking`, `Add deposit`, `Add bank account`, or `Profile` save buttons on `agent.saer.pk` (`CONST-SEC-01`).
- Never store or log passwords, 2FA codes, cookies, session tokens, or `~/.saer-mcp/token` inside Git, specs, fixtures, or chat (`CONST-SEC-02`).
- Never expose `saerNetPkr`, portal markup internals, or `saer.pk` / `Saer Karo` branding in client-facing WhatsApp quotes (`CONST-SEC-03`).
- Never add markup onto `0` / missing room tiers or `"Fare on request"` / `"Infant fare TBC"` rates; preserve them strictly as `null` (`"On Request"`) (`CONST-DOM-01`).
- Record every user prompt, architectural decision, and task outcome in `docs/journal/PROMPT_LEDGER.md` (`CONST-CDD-01`).
