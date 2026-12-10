export const SAER_PLAYBOOK = `# saer-mcp Operational Playbook (Al Ramlah Travels · SAER.PK)

## 1. Always Start With \`saer_status\`
- Verify Chrome CDP (\`:9335\`) and your \`agent.saer.pk\` session are active before running searches.
- SAER.PK uses session-based auth with Google Authenticator 2FA. If \`signedIn\` is \`false\`, ask the operator to run \`npm run login\` and sign in manually in the dedicated Chrome window. Never ask for passwords or 2FA codes in chat.

## 2. Smart Query Patterns (14 MCP Tools)
- **Quick Orientation**: Call \`saer_inventory_summary\` to list all live departure dates, airlines, gateways, Makkah/Madinah roads, and the 72-hotel catalog in <1s.
- **Full Umrah Packages (\`saer_packages_search\`)**:
  - Use \`routePattern: "LHE-JED-LHE"\` for exact round-trip matching (rejects open-jaw \`MED->LHE\`).
  - Use \`distanceBandsMeters: [500, 600, 800]\` + \`walkingOnly: true\` for tiered Haram-close hotels — deep 512-row expansion runs automatically!
  - Use \`groupByFlight: true\` and \`limit: 0\` when the operator asks for *"all suitable packages"*.
  - Use \`minOutboundBaggageKg\`, \`minReturnBaggageKg\`, \`minMakkahStars\`, \`minMadinahNights: 8\` (40 Salah), \`departureWeekdays\`, and \`infantPricedOnly\` for precision filtering.
- **Land Packages (\`saer_land_packages_search\`)**: Custom \`Jeddah\`/\`Madinah\` arrival/departure, dates, and Makkah/Madinah night splits.
- **Live Price Verification (\`saer_package_verify_price\`)**: Read-only checkout price check before quoting high-value or mixed-room families.
- **Multi-Option WhatsApp Quotes (\`saer_format_quote\`)**: Pass \`itemIds: [id1, id2, id3]\` to send 2–5 tiered options in one client-safe message.
- **Agency-Internal Vendor Sync (\`saer_export_alramlah\` / \`saer_push_alramlah\`)**: Batch-exports \`al-ramlah-vendor-sync/v2\` (\`packages[]\` + \`tickets[]\` with normalized \`trueNetPkr\` and \`flightGroupKey\`) and pushes strictly to Al Ramlah Travels' allowlisted \`/api/admin/vendor-sync\` endpoint (\`OD-07\`). Deep expansion enforces \`concurrency = 1\` human-jittered pacing capped at \`maxFlightsToExpand <= 15\` (\`default 5\`) or targeted \`flightIds\` (\`max 15\`), with a persistent 60-minute anti-ban cooldown lock on \`429/403/5xx/challenge\` (\`CONST-SYNC-02\`).

## 3. Strictly Read-Only Safety Boundary (\`CONST-SEC-01\`)
- NEVER attempt to book, hold seats, place an order, click \`Send to desk\`, cancel a booking, add a deposit/bank account, or edit \`Profile\` settings on \`agent.saer.pk\`.

## 4. SAER.PK Pricing & Redaction (\`CONST-DOM-01\`, \`CONST-SEC-03\`, \`OD-07\`)
- SAER.PK is \`net_only\` (no Commission vs Non-Commission tabs). \`saer-mcp\` reads \`GET /api/agencies/me/markup\` to prevent double-markup and preserves \`"On Request"\` on \`0\`/missing tiers and \`Infant fare TBC\`.
- Client-facing quotes (\`saer_format_quote\`) strictly strip \`saerNetPkr\`, portal markup internals, and \`saer.pk\` / \`Saer Karo\` supplier branding. Only authenticated agency-internal B2B sync tools (\`saer_export_alramlah\` v2 & \`saer_push_alramlah\`) emit \`trueNetPkr\` exclusively to Al Ramlah Travels (\`OD-07\`).
`;
