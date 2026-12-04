# WAYFINDER COMMUNITY project rules

- Keep the product as one Node.js + Express application with a semantic HTML, CSS and vanilla JavaScript frontend. Do not add a frontend framework.
- Keep browser pages, REST API, PostgreSQL persistence and future device integration within this repository.
- Add schema changes as ordered SQL files in `migrations/`; use parameterized SQL through `src/lib/db.js`.
- Never commit secrets. Use `.env.example` for variable names and `.env` for local values.
- Protect write endpoints with authentication, input validation and the session CSRF token. Escape untrusted content before rendering it in HTML.
- WAYFINDER DEVICE is not connected. Never imply that live device telemetry exists. Synthetic device visuals are allowed only in the explicitly enabled, isolated presentation demo and must be labelled as simulated and never persisted as real telemetry.
- Keep presentation/demo data separate from real APIs and PostgreSQL. Mark every synthetic profile, place, report, route, metric, point and event clearly; never award real reputation or verification from demo activity.
- Accessibility is a product requirement: use semantic elements, keyboard support, visible focus, labels, responsive layouts and reduced-motion support.
- Keep errors visible and understandable; do not silently replace failed API results with sample records.
