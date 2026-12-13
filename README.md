# WAYFINDER COMMUNITY

A single-repository civic accessibility platform. It combines a responsive Ukrainian-language website, an Express REST API, and PostgreSQL storage for user-generated accessibility information.

## Requirements

- Node.js 20 or newer
- PostgreSQL 14 or newer

## Local setup

1. Create a PostgreSQL database and role, for example `wayfinder`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` and a random `SESSION_SECRET` of at least 32 characters.
3. Install dependencies with `npm install`.
4. Start the app using `npm run dev` or `npm start`. Both commands apply pending SQL migrations and import the bundled Zhytomyr Oblast snapshot of the official LUN accessibility map before starting the server. You can also run `npm run migrate` and `npm run import:lun` explicitly.
5. Set `OPENROUTESERVICE_API_KEY` in `.env` to enable server-side address search and route planning. The key is never sent to the browser.
6. Open http://localhost:3000.

The Express process serves both the website and `/api` routes. Uploaded images are stored in `uploads/` and are excluded from Git.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `SESSION_SECRET` | Yes | Session signing secret; at least 32 characters |
| `PORT` | No | HTTP port; defaults to `3000` |
| `NODE_ENV` | No | Use `production` to enable secure session cookies |
| `TRUST_PROXY` | No | Set `true` only behind a trusted HTTPS reverse proxy |
| `OPENROUTESERVICE_API_KEY` | For address search and route planning | Server-side HeiGIT/OpenRouteService key; never sent to the browser |
| `ELEVENLABS_API_KEY` | Optional | Server-side ElevenLabs key for spoken route guidance; never sent to the browser |
| `ELEVENLABS_VOICE_ID` | Optional | Ukrainian-capable voice ID from ElevenLabs; required together with the API key |
| `ELEVENLABS_MODEL_ID` | Optional | Speech model; defaults to `eleven_multilingual_v2` |
| `SPEEND_MERCHANT_UUID` | For crypto checkout | Speend merchant UUID; server-side only |
| `SPEEND_MAIN_API_KEY` | For crypto checkout | Speend main Payments API key; server-side only, never expose in frontend |
| `PUBLIC_APP_URL` | For Speend return links | Public HTTPS origin, for example `https://wcommunity.cvvgroup.dev` |
| `VAPID_PUBLIC_KEY` | Optional | Web Push application server public key |
| `VAPID_PRIVATE_KEY` | Optional | Web Push application server private key; keep secret |
| `VAPID_SUBJECT` | For push | Contact URI for Web Push

Speend checkout uses the **main Payments API key**, not the separate payouts key. Configure the Speend merchant UUID, the server-side key, and its outbound IP whitelist in the Speend merchant dashboard before enabling real payments. The API key is never sent to the browser.

## Pages

- `/` Overview and live counts from community records
- `/map` Leaflet map with community markers, OpenStreetMap tags and the separately attributed LUN / Ministry accessibility-monitoring layer across Zhytomyr Oblast
- `/routes` pedestrian route alternatives with a privacy-preserving comparison to nearby, verified community observations
- `/support` Speend crypto support invoices; checkout is enabled only after Speend credentials are configured
- `/places` accessibility places, search and add form
- `/reports` obstacle reports and photo upload
- `/community` community contribution overview
- `/account` registration, sign-in and sign-out
- `/about`, `/privacy`, `/accessibility`, `/guidelines` platform and information pages
- `/offline-drafts` IndexedDB drafts and authenticated synchronization
- `/analytics` and `/admin` restricted views for admin accounts

New registrations receive the `member` role. Promote a trusted account to `admin` directly in PostgreSQL (`UPDATE users SET role='admin' WHERE email='...';`) before testing the admin views. Do not expose database administration through the public API.

## Security

Write requests use a session-bound CSRF token in `X-CSRF-Token`. Passwords are hashed with bcrypt, database queries are parameterized, sessions are stored in PostgreSQL, authentication endpoints are rate limited, and uploaded images are restricted by type and size. Production deployments must use HTTPS, a strong secret, secure PostgreSQL credentials, backups and an appropriate reverse proxy configuration.


## Accessibility map API

The existing places table is extended by migration 002_accessibility_map.sql to avoid duplicating the accessibility-place entity. New photos and confirmations are stored in place_photos and place_confirmations; map problem reports reuse reports with an optional place_id. New map entries start with verification status new.

| Method and path | Purpose | Access |
| --- | --- | --- |
| GET /api/places | List/filter by bbox=west,south,east,north, category, status, search, limit | Public |
| GET /api/places/:id | Get one object and its photo metadata | Public |
| POST /api/places | Create an object and upload up to 5 photos | Signed-in; CSRF |
| PUT /api/places/:id | Update an object and optionally append photos | Author or admin; CSRF |
| DELETE /api/places/:id | Delete an object and its photos | Author or admin; CSRF |
| DELETE /api/places/:id/photos/:photoId | Delete a photo | Author or admin; CSRF |
| POST /api/places/:id/confirmations | Confirm the place is still current | Signed-in; CSRF |
| PATCH /api/places/:id/verification | Set verification status | Admin; CSRF |
| GET /api/places/:id/issues | List issue reports attached to a place | Public |
| POST /api/places/:id/issues | Report a problem with a place | Signed-in; CSRF |
| GET /api/geocode?q=... | Search Ukrainian addresses via HeiGIT Pelias | Public; rate limited |

## Community reports and moderation (migration 003)

Run `npm run migrate` after configuring the PostgreSQL connection. Reports accept up to five JPEG, PNG or WebP photos (5 MB each), coordinates, an optional address and linked accessibility place. New reports start as `new`. Moderation roles are `moderator` and `admin`; promote a trusted account with `UPDATE users SET role='moderator' WHERE email='...';` using a protected database console. Do not expose that database console to the public.

| Method and path | Purpose | Access |
| --- | --- | --- |
| GET /api/reports | Filter reports by bbox, category, status, date, search, and sort | Public |
| GET /api/reports/mine | List the signed-in user's reports | Signed-in |
| POST /api/reports | Create a report, photos, initial history event and notification | Signed-in; CSRF; rate limited |
| GET /api/reports/:id | Read report and public status history | Public |
| GET /api/reports/:id/history | Read full history including internal notes | Moderator/admin |
| PATCH /api/reports/:id/status | Apply an allowed status transition with explanation | Moderator/admin; CSRF |
| POST /api/reports/:id/moderation-notes | Add an internal moderation note | Moderator/admin; CSRF |
| POST /api/reports/:id/replies | Reply when the report asks for more information | Report author; CSRF |
| GET /api/notifications | Read the signed-in user's notification inbox | Signed-in |
| PATCH /api/notifications/read-all | Mark inbox notifications as read | Signed-in; CSRF |
| PATCH /api/notifications/:id/read | Mark one owned notification as read | Signed-in; CSRF |

Allowed report statuses are `new`, `review`, `confirmed`, `handed_off`, `needs_info`, `resolved`, and `rejected`. The API checks each transition, writes a history event, and notifies the report author. Report creation requires an `idempotency_key` UUID in multipart form data to avoid repeat submissions. Photos are checked by MIME type and file signature and metadata text is escaped by the frontend.

The map uses the standard HTTPS OSM tile service with visible attribution. It loads tiles only for the active viewport, does not prefetch tiles, and lets the browser honor tile cache headers. For production, assess an OSM tile provider or self-hosting if traffic grows.

## Manual map check

1. Run npm run migrate, then npm run dev and open /account to register or sign in.
2. Open /map; it should center on Zhytomyr. Search a Ukrainian address, then choose a result to move the map.
3. Uncheck a category or choose a verification status and confirm that the marker results refresh.
4. Choose Add object, click its location on the map, fill the form, and save. The new marker should say New until explicitly confirmed or moderated.
5. Open its marker to inspect photos and status, submit a problem report, then confirm currentness.
6. Use the owner account or admin-only moderation endpoint to edit/delete. The API returns 401 without sign-in, 403 for disallowed roles or missing CSRF, and validates coordinates and image contents.


## Community profiles, feed and reputation (migration 004)

Migration 004 adds public/member/private profile settings, unique usernames, avatar storage metadata, event-driven community feed entries, moderated comments and reports, one-reaction-per-user records, idempotent reputation transactions, and earned achievements. Profile city and identity details are omitted according to profile privacy. New actions come from PostgreSQL triggers on real place/report status changes; reactions and unverified submissions do not award points.

Reputation rules: +10 for a place verified by a moderator, +4 for a report confirmed by a moderator, +6 when that report is marked resolved, and +2 for a reporter clarification accepted back into review. Each source action can award at most once. Current month rankings use reputation transactions created since month start.

| Method and path | Purpose | Access |
| --- | --- | --- |
| GET /api/profiles/me | Read own profile and activity | Signed-in |
| PATCH /api/profiles/me | Edit name, username, bio, city, privacy and upload avatar | Signed-in; CSRF |
| DELETE /api/profiles/me/avatar | Remove own avatar | Signed-in; CSRF |
| GET /api/profiles/:username | Read a profile respecting its visibility | Public/member/owner |
| GET /api/community/feed?page=&limit=&type=&city= | Paginated activity feed | Public with privacy filtering |
| GET /api/community/leaderboard?period=all\|month&city= | Ranked public profiles | Public |
| GET /api/community/achievements | Achievement catalog and current-user earned state | Public |
| GET /api/community/rules | Reputation point rules | Public |
| GET /api/community/events/:id/comments | Read activity comments | Privacy filtered |
| POST /api/community/events/:id/comments | Comment or reply | Signed-in; CSRF; rate limited |
| PATCH /api/community/comments/:id | Edit own comment | Author; CSRF |
| DELETE /api/community/comments/:id | Remove own comment | Author; CSRF |
| POST/DELETE /api/community/events/:id/reactions | Set or remove one reaction | Signed-in; CSRF |
| POST /api/community/comments/:id/reports | Report a comment | Signed-in; CSRF; rate limited |
| POST /api/community/events/:id/reports | Report an activity | Signed-in; CSRF; rate limited |
| GET /api/community/moderation/reports | Review pending reports | Moderator/admin |
| PATCH /api/community/moderation/reports/:id | Dismiss or hide reported content | Moderator/admin; CSRF |
| PATCH /api/community/moderation/comments/:id | Hide, restore or remove a comment | Moderator/admin; CSRF |

Pages: `/community`, `/achievements`, `/members/:username`, and the expanded `/account` dashboard. New registrations receive a privacy-aware profile row and stable generated username automatically.

## Accessible route planning

Open `/routes` to choose an origin and destination using server-side address search, browser geolocation after explicit consent, or direct point selection on the map. The points can be swapped. The Express API sends a POST request to `https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson`; coordinates are ordered `[longitude, latitude]`, and the OpenRouteService key stays on the server. The page displays up to three alternatives, turn-by-turn instructions, and route-step markers on the map. OpenRouteService step types are presented as Ukrainian maneuver labels.

The route overlay is matched against existing `places`, active `reports`, and imported OpenStreetMap accessibility tags. Community reports within 45 m are sorted by their approximate position along the route and shown as things to check or work around; place records within 35 m provide infrastructure context. OSM `wheelchair=no` and `limited` tags within 60 m are shown in their own section and are never labeled as confirmed route barriers. Only places marked confirmed within the last 180 days count as verified supportive infrastructure. New, under-review, stale, and rejected place records are never presented as verified; rejected records are omitted. Active community reports are shown as reports, not confirmed physical facts. Completeness is reported as high only when recent verified observations appear on at least 70% of 500 m route sections, with at least two observations and no active reports; partial/insufficient labels describe database coverage, never safety.

Mobility settings affect only relative comparison of available records; they are not sent as constraints to OpenRouteService. Stair avoidance can only respond to existing report/obstacle text that explicitly mentions stairs. The provider still returns ordinary `foot-walking` routes, so no option guarantees step-free access. The numbered step list is navigation guidance, while community reports and OSM tags are separate observations that may be incomplete or outdated. After route planning, the user can explicitly grant browser geolocation to follow their live position, read turn instructions aloud, and receive cautious alerts about nearby community reports. Position fixes with reported accuracy worse than 35 metres are not shown as a precise location; the interface waits for a better GPS fix and reports its estimated accuracy. GPS coordinates stay in the browser and are not stored by WAYFINDER. ElevenLabs speech is proxied server-side for signed-in users when its key and voice ID are configured; otherwise the browser uses its Ukrainian speech voice when available. Planned origin, destination and route history are not stored. When someone explicitly reports a route problem, the selected point is stored as the location of a normal community report.

| Method and path | Purpose | Access |
| --- | --- | --- |
| POST `/api/routes/plan` | Fetch up to three pedestrian alternatives and compare nearby places/reports | Public; CSRF; rate limited |
| POST `/api/routes/feedback` | Submit a route barrier as a standard community report | Signed-in; CSRF; rate limited |
| GET `/api/voice/status` | Report whether server-side ElevenLabs voice is configured | Public; no secret returned |
| POST `/api/voice/speech` | Generate a short route instruction as MP3 | Signed-in; CSRF; rate limited |

Route planning requires `OPENROUTESERVICE_API_KEY`. Run `npm test` for mocked OpenRouteService and persistence-flow checks. The tests do not spend provider quota or write to a real database. For a live smoke check, run the app with the key configured and request a short route in `/routes`; provider access or quota errors are shown to the user without exposing the key.


## Progressive Web App (migration 005)

`npm run migrate` adds per-account Web Push subscriptions and an idempotency key for offline place submissions. `/offline-drafts` stores drafts and selected photo files in browser IndexedDB. Drafts are scoped to the signed-in account in that browser and are submitted with the session CSRF token after connectivity returns; the server enforces the existing field and photo validation and uses UUID idempotency keys. API responses, uploaded files and map tiles are not cached by the service worker. The service worker caches only the same-origin application shell and uses an offline explanation page for navigations that cannot reach the server.

Push notifications require HTTPS (localhost is supported for local development), browser permission, and VAPID keys. Copy `.env.example` to `.env`, then run `npm run vapid:generate` to create/update local VAPID keys; the script changes only `.env`, which is git-ignored. Configure `VAPID_SUBJECT` with a valid contact URI in production. Users opt in from `/account`. Push messages are sent for new reports and report status updates.

When supported, the service worker signals an open client to sync. Drafts synchronize only when the app is open, the user is authenticated, and the server is reachable. IndexedDB data remains on the local browser and is not encrypted at rest by this app. The offline fallback page itself works without a server connection; authenticated synchronization needs the server to be reachable.


## Official branding assets

The unmodified supplied artwork is stored at `public/assets/branding/wayfinder-community-original.png`. Transparent white and navy wordmarks are used on dark and light surfaces across the sidebar, top bar, dashboard, authentication forms, footer, offline page, loading state and empty states. PWA assets include 192, 256, 384 and 512 px application icons, 192 and 512 px maskable icons, a 180 px Apple touch icon, a 48 px favicon PNG and a 48 px ICO. Manifest colors provide the branded installed-app splash background where the platform generates one.


## OpenStreetMap accessibility data import

`npm run import:osm` fetches OpenStreetMap features in greater Zhytomyr and nearby suburbs that have an explicit `wheelchair=yes`, `wheelchair=limited`, or `wheelchair=no` tag. Unnamed features are retained with a transparent “Без назви” label and their OSM tag type. It does not infer accessibility from a business category or add ordinary places as accessible. `npm start` first applies migration `006_osm_accessibility_places.sql`; run `npm run import:osm` after that to populate the separate `osm_accessibility_places` table.

Imported features retain their OSM type/id, source tags, source update timestamp, and last-seen timestamp. The import is repeatable and updates existing OSM features by their stable IDs. These rows do not create community accounts, feed activity, reputation, or verified WAYFINDER places. The public read-only endpoint is `GET /api/open-data/places` (optional `bbox=west,south,east,north`, `status=yes|limited|no`, and `limit`). The map labels these as OSM tags; admin analytics counts them separately from user contributions.

The source query covers Zhytomyr and nearby suburbs (50.10–50.40 N, 28.45–28.85 E), uses the public Overpass API (override with `OVERPASS_API_URL` if needed), and requires outbound network access. Attribution: © OpenStreetMap contributors, available under the ODbL. OSM tags are community-mapped data and are not independently verified by WAYFINDER; the stated wheelchair tag alone does not guarantee that an entire venue or route is accessible.

## LUN accessibility-monitoring data

Migration `007_lun_accessibility_map.sql` creates a separate, read-only source table. `npm run import:lun` imports 4,473 point records for Zhytomyr Oblast from a bundled regional snapshot merged from ten official GeoJSON resources (hotels, infrastructure, housing, roads and footways, stops, buildings, other objects, shelters, constructions and establishments) into that table. `npm start` and `npm run dev` run the import automatically after migrations; the import is repeatable and does not modify or delete user places, reports, profiles or community activity. To refresh the dataset, replace the bundled files in `data/` with a newly filtered snapshot, then run `npm run import:lun`.

The source is the [Ministry of Communities, Territories and Infrastructure Development / LUN Barrier-Free Map dataset](https://data.gov.ua/dataset/546b7215-44f3-42eb-bf16-f74c9883a0b8), published with the [Creative Commons Attribution (CC BY) license](http://www.opendefinition.org/licenses/cc-by). The bundled source snapshot is December 2025. The regional snapshot selects records whose source field `addressAdminUnitL2` is exactly `Житомирська область`; source record names, assessments and links are retained. The map opens on Zhytomyr city and has a control to fit the full region. LUN markers cluster at regional zoom levels and expand to individual records when zoomed in. The data includes assessed objects and infrastructure, not only physical obstacles. Source ratings and checklist criteria are displayed as published, remain visually separate from community data, and never become WAYFINDER's `confirmed` status. `GET /api/lun/places` serves the records by map bounds and `GET /api/lun/metadata` provides attribution and counts. Source metadata and selection notes are recorded in `data/lun-source.json`.
