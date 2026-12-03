# WAYFINDER COMMUNITY

A single-repository civic accessibility platform. It combines a responsive Ukrainian-language website, an Express REST API, PostgreSQL storage and an extensible place for a future WAYFINDER DEVICE integration. The physical device is not connected; no device telemetry is simulated.

## Requirements

- Node.js 20 or newer
- PostgreSQL 14 or newer

## Local setup

1. Create a PostgreSQL database and role, for example `wayfinder`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` and a random `SESSION_SECRET` of at least 32 characters.
3. Install dependencies with `npm install`.
4. Apply all pending SQL migrations with `npm run migrate`.
5. Add OPENROUTESERVICE_API_KEY to .env to enable server-side address search. The key is never sent to the browser.
6. Start the app using npm run dev (development) or npm start.
7. Open http://localhost:3000.

The Express process serves both the website and `/api` routes. Uploaded images are stored in `uploads/` and are excluded from Git.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `SESSION_SECRET` | Yes | Session signing secret; at least 32 characters |
| `PORT` | No | HTTP port; defaults to `3000` |
| `NODE_ENV` | No | Use `production` to enable secure session cookies |
| `TRUST_PROXY` | No | Set `true` only behind a trusted HTTPS reverse proxy |
| `OPENROUTESERVICE_API_KEY` | For address search | Server-side key for HeiGIT/OpenRouteService Pelias geocoding |

## Pages

- `/` Overview and live counts from community records
- `/map` Leaflet map with OpenStreetMap tiles and database-backed markers
- `/places` accessibility places, search and add form
- `/reports` obstacle reports and photo upload
- `/community` community contribution overview
- `/account` registration, sign-in and sign-out
- `/device` explicit not-connected status and integration boundary
- `/analytics` and `/admin` restricted views for admin accounts

New registrations receive the `member` role. Promote a trusted account to `admin` directly in PostgreSQL (`UPDATE users SET role='admin' WHERE email='...';`) before testing the admin views. Do not expose database administration through the public API.

## Security and future device integration

Write requests use a session-bound CSRF token in `X-CSRF-Token`. Passwords are hashed with bcrypt, database queries are parameterized, sessions are stored in PostgreSQL, authentication endpoints are rate limited, and uploaded images are restricted by type and size. Production deployments must use HTTPS, a strong secret, secure PostgreSQL credentials, backups and an appropriate reverse proxy configuration.

A device integration should get separate device identities and credentials, a versioned ingestion API, strict payload validation, replay protection, timestamp handling and a review path before device observations become public community records. None of those device endpoints are enabled yet.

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
