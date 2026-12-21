# Decisions

- **Single Next.js app** (API + MCP + Genie UI) on Vercel; Postgres via `DATABASE_URL` (Neon), PGlite locally so dev/tests need no external DB.
- **Seed on first boot** from `data/*.json`, ids preserved (R001-R120, D0001-D3000).
- **Token = random secret, stored as sha256**; the same token works for REST and MCP bearer auth.
- **Safety rules live in one module** (`lib/safety.ts`): TS predicate and SQL twin. MCP tools and REST both use it, so the agent cannot bypass it.
- **ETA** = prep minutes + distance/25 km/h travel (min 3), from restaurant lat/lng to the user's address (city centre by default).
- **Search hides restaurants with zero safe dishes** for the user's profile unless `safe_only=false`.
- **Order simulator** (Day 2) is derived from `placed_at` + elapsed time, no background worker, so it works on serverless and is deterministic in tests.
