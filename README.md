# WAYFINDER COMMUNITY

A single-repository civic accessibility platform. It combines a responsive Ukrainian-language website, an Express REST API, PostgreSQL storage and an extensible place for a future WAYFINDER DEVICE integration. The physical device is not connected; no device telemetry is simulated.

## Requirements

- Node.js 20 or newer
- PostgreSQL 14 or newer

## Local setup

1. Create a PostgreSQL database and role, for example `wayfinder`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` and a random `SESSION_SECRET` of at least 32 characters.
3. Install dependencies with `npm install`.
4. Apply the initial schema with `npm run migrate`.
5. Start the app using `npm run dev` (development) or `npm start`.
6. Open `http://localhost:3000`.

The Express process serves both the website and `/api` routes. Uploaded images are stored in `uploads/` and are excluded from Git.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `SESSION_SECRET` | Yes | Session signing secret; at least 32 characters |
| `PORT` | No | HTTP port; defaults to `3000` |
| `NODE_ENV` | No | Use `production` to enable secure session cookies |
| `TRUST_PROXY` | No | Set `true` only behind a trusted HTTPS reverse proxy |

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
