---
name: saer-portal-dom
description: "Authoritative domain, business-model, and DOM/XHR reference for the SAER.PK B2B Agent Portal (https://agent.saer.pk). Load before editing src/site/*, src/domain/*, or src/formatters/* so selectors, 2FA session handling, portal markup stripping, and read-only safety guards stay 100% aligned with live SAER.PK."
---

# SAER.PK Agent Portal Domain & DOM Guide (`agent.saer.pk`)

## 1. Portal Routes & Global Shell

- **Login**: `https://agent.saer.pk/` (session-based auth with `"Verifying session"` check on load + **Google Authenticator 2FA** required at sign-in; never automate/bypass 2FA — use `npm run login` on dedicated Chrome `:9335`).
- **Umrah Packages**: `https://agent.saer.pk/umrah-packages` (default post-login landing page).
- **Group Tickets**: `https://agent.saer.pk/group-tickets`.
- **Sidebar**: `Umrah`, `Flights`, `Group Tickets`, `Payments`, `Booking History`, `How to Use`.
- **Top Bar**: `24/7 HELPLINE (0300-0701506)`, read-only `LEDGER` balance pill (`PKR ...`), Notification bell, Agency dropdown (`Profile`, `Sign Out`).

## 2. Umrah Packages Modes (`/umrah-packages`)

1. **`All flights`**: Flight board grouped by date-range strips (`All dates`, `1 Dec – 15 Dec`, etc.) and flight cards (`airline`, `flight numbers`, `seats left`, `outbound/return legs`, `from PKR ...`, `Infant fare TBC`, `View N packages`). Expanded table columns: `Checkbox | Makkah hotel | Madinah hotel | Sharing | Double | Triple | Quad`. Clicking a hotel opens a detail modal (`star rating`, `distance from Haram`, `address`, `Google Maps link`, `hotel contact`).
   - Sidebar filters: `Room type` (`Sharing`, `Double`, `Triple`, `Quad`), `Hotel`, `Makkah — distance to Haram` (`Up to 300 m`, `300 – 600 m`, `600 m – 1 km`, `1 – 2 km`), `Makkah — road or side` (`Ibrahim Al Khalil Rd`, `Ajyad`, `Jabal Omar`), `Airlines`, `Lands in` (`Jeddah`, `Madinah`), `Package length` (`14 days`, `21 days`), `Departing from`.
2. **`With flight`**: Search-form mode with flight included.
3. **`Without flight` (Land Package)**: Custom `Lands in` (`Jeddah` | `Madinah`), `Their flight out`, `Flies home from` (`Jeddah` | `Madinah`), `Their flight home`, Makkah/Madinah night-split steppers, and Guests & Rooms (`Adults 12+`, `Children with bed 2–11`, `Children no bed 2–11`, `Infants <2`, `Sharing Yes/No`).

## 3. Group Tickets (`/group-tickets`)

- Search bar (`route, airline, sector or flight number`), dropdowns (`TYPE`, `SECTOR`, `AIRLINE`, `ANY DATE`), view toggle (`CARD` | `LIST`).
- Fields: airline, trip type (`ROUND-TRIP`, etc.), outbound/return legs (date, times, airport codes, stops & flight number), baggage (`30 + 7 KG`, `40 + 7 KG`, `20 + 7 KG`), `MEAL`, seats (`7 LEFT`, `14/40 SEATS`), `ADULT FARE`, `Child` fare, `Infant: Fare on request`.

## 4. Commercial Model & Markup Guard (`CONST-DOM-01`)

- **Single Net B2B Rate**: SAER.PK has NO Commission vs Non-Commission dual tabs.
- **Active Portal Markup (`Profile > Markup`)**: Global fixed PKR inputs (`Flight tickets`, `Group tickets`, `Umrah packages`) added live to browse prices (`+ PKR X your markup`) for Adults & Children (Infants exempt). Always detect & strip active portal markup to compute true `saerNetPkr` before applying Al Ramlah markup.
- **Native `Export` (`Send to your customer`)**: Non-destructive white-label PDF or Image ZIP export with `YOUR MARGIN` (`PKR` | `%`) and optional `Add flight details and price` on Land Packages.
- **Hard-Banned Mutations (`CONST-SEC-01`)**: Never click `Book`, `Book Now`, `Place order`, `Send to desk`, `Cancel booking`, `Add deposit`, `Add bank account`, or `Profile` save buttons.

## 5. Empirically Verified Read-Only JSON REST API (`https://api.saer.pk`)

Captured via `npm run discover` on `2026-11-26`:
- `GET /api/finance/reports/agency-balance` -> `{ balance }`
- `GET /api/agencies/me/markup` -> `{ group_tickets, umrah }`
- `GET /api/public-packages/flight-board` (`?refresh=true`) -> `{ flights: [...268 flights], hotels: { "name|city": { distance_meters, walking_time_minutes, address, road, hotel_type, shuttle, code, google_location_link, contact_number } }, room_types, per }`
- `GET /api/public-packages/flight-board?flight=<flight_id>` -> full hotel matrix (all ~512 rows) for one flight
- `POST /api/public-packages/search` (`with_flight: false`) -> custom-date Land Packages (`Without flight`)
- `GET /api/flights/agency?limit=1000&landing=0` -> Group Air Tickets inventory
- Enforced via `assertReadOnlyApiPath()` allowlist in `src/site/api.ts` (`CONST-SEC-01`).
