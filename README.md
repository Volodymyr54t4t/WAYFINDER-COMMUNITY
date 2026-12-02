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

The map uses the standard HTTPS OSM tile service with visible attribution. It loads tiles only for the active viewport, does not prefetch tiles, and lets the browser honor tile cache headers. For production, assess an OSM tile provider or self-hosting if traffic grows.

## Manual map check

1. Run npm run migrate, then npm run dev and open /account to register or sign in.
2. Open /map; it should center on Zhytomyr. Search a Ukrainian address, then choose a result to move the map.
3. Uncheck a category or choose a verification status and confirm that the marker results refresh.
4. Choose Add object, click its location on the map, fill the form, and save. The new marker should say New until explicitly confirmed or moderated.
5. Open its marker to inspect photos and status, submit a problem report, then confirm currentness.
6. Use the owner account or admin-only moderation endpoint to edit/delete. The API returns 401 without sign-in, 403 for disallowed roles or missing CSRF, and validates coordinates and image contents.
