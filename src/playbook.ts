export const SAER_PLAYBOOK = `# saer-mcp v2.1 Operational Playbook (Al Ramlah Travels · SAER.PK)

## 1. Always Start With \`saer_status\`
- \`saer-mcp\` v2.1 runs over **pure Node 22 direct HTTP** against \`https://api.saer.pk\` (zero Chrome CDP background-tab stalls) with single-owner coordination on \`:8789\` (\`x-saer-token\`).
- Authentication uses Bearer JWT tokens (\`POST /api/agencies/unified-login\`) with proactive Bearer-to-Bearer rotation (\`POST /api/auth/refresh\`) 15 minutes before expiry.
- Check \`quota\` (rolling 60m cap: \`90 req/hr\` total / \`60 req/hr\` \`/flight-board\`), \`inReloadWindow\` (\`:59..:03\` Uvicorn reload), and \`cooldown\` before large sync operations.

## 2. Quota-Safe Split Export Scopes (\`saer_export_alramlah\` v2.1)
- **\`scope: "summary"\`**: Summary flight-board + single-call Group Tickets (\`GET /api/flights/agency?limit=1000&landing=0\`, zero \`offset=\` loop) + calculator hotel catalog + 12h \`16,000 PKR\` discount canary + zero-cost ticket-to-board join for CWB/meal/\`upstreamRefs\`.
- **\`scope: "deep_flights"\`**: Bounded \`?flight=\` expansion capped at \`<= 10\` uncached flights per RPC (\`deferredFlightIds[]\` for overflow), pre-queue physical flight deduplication, \`todayPkt + 2d\` lead-time cutoff, \`fixid=3797\` pre-queue quarantine, and isolated single-flight \`404\` \`churnedExternalIds[]\`.
- **\`scope: "tickets"\`**: Standalone Group Tickets with \`legs[]\`-derived stops (fixing SAER's false \`"1-Stop"\` on direct round-trips) and canonical \`portal_<24hex>\` provenance (\`portal_6a47f347cb7e30814815e0c6\` UpSky, \`portal_6a47f3cfcb7e30814815e0c8\` SkyPass, \`portal_6a64a79de34569f29b78f454\` -> \`travelnetwork\`).
- **\`scope: "land_only"\`**: Grouped Land-Only Umrah packages (\`hotelOptions[]\`, never 207 flat cards) with exact \`69,025 PKR\` CWB & \`42,230 PKR\` Infant pricing.
- **\`scope: "hotel_stays"\`**: 12h contracted Makkah/Madinah hotel SAR tariffs (\`÷ 75.50 PKR/SAR\`), ROE drift canary, and deterministic \`hotelTariffHash\`.

## 3. Resilience & Strictly Read-Only Safety Boundary (\`CONST-SEC-01\`, \`CONST-SYNC-02\`)
- **Zero mutations**: Strict read-only path allowlist blocks \`/book\`, \`/send-to-desk\`, \`/cancel\`, \`/pay-ledger\`, \`/deposits\`, \`/ticket-bookings\`, \`/fare-offer\`, \`/profile\`, and ungranted GDS/POS routes before network I/O.
- **Anti-ban protection**: \`concurrency = 1\` FIFO lock, \`4–8s\` standard / \`10–14s\` deep-flight jitter, \`0\` retries on \`429/403/5xx/CF\` with persistent \`>= 60m\` cooldown (\`max(60m, Retry-After + 120s)\`), and structured \`:59..:03\` \`502\` \`TRANSIENT_RELOAD\` (\`4m\` deferral without tripping the 60m WAF ban).

## 4. Pricing, Provenance & Redaction (\`CONST-DOM-01\`, \`CONST-SEC-03\`)
- SAER's \`16,000 PKR\` \`NEW AGENCIES DISCOUNT\` is **already pre-subtracted** in authenticated API responses (\`priceBasis: "b2b_net"\`, \`supportsCommissionDeduction: false\`, \`commissionAppliedPkr: 0\`). Never double-subtract it.
- Fulfillment policy: \`consolidator\` / \`prepaid_unheld\` (\`credit_limit: 0\`; Umrah seats are NOT held until manual WhatsApp hotel confirmation + send-to-desk).
- Client-facing quotes (\`saer_format_quote\`) strip \`saerNetPkr\`, portal markup internals, and \`saer.pk\` / \`Saer Karo\` supplier branding.
`;
