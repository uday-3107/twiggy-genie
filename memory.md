# Memory

Working log. Update at the end of every work session: what is done, what is in progress, what is next.

## Current focus
- **Phase:** Day 2 (Tue 22 Dec): cart, orders, simulator, tests, first deploy
- **Working on:** code and local verification done; waiting for user to commit, deploy to Vercel + Neon, and confirm the live URL
- **Files in progress:** none

## Completed
### Phase 0 (Mon 21 Dec)
- [x] Docs: `prd.md`, `ARCHITECTURE.md`, `rules.md`, `phases.md`, `design.md`, `README.md`
- [x] `src/lib/db.ts`: schema, seed from `data/*.json`, Postgres or PGlite
- [x] `src/lib/auth.ts`: profile validation, token creation (sha256), lookup
- [x] `src/lib/geo.ts`: city centres, distance, ETA
- [x] `src/lib/safety.ts`: diet and allergen rules (TS + SQL)
- [x] `src/lib/commerce.ts`: search restaurants, get menu
- [x] Routes: `eval/token`, `auth/signup`, `me`, `restaurants`, `restaurants/:id/menu`
- [x] `tests/safety.test.ts`: 7 tests passing; `tsc` clean
- [x] Verified locally on Node 26 (token, search, menu, 401)
- [x] Repo: github.com/uday-3107/twiggy-genie, docs and Day 1 pushed

### Phase 1 (Day 2)
- [x] `src/lib/errors.ts`: `AppError` + structured `{error, message, hint}` with HTTP status mapping
- [x] `src/lib/cart.ts`: add, view, remove, clear; one restaurant per cart, closed and safety checks, cart hash
- [x] `src/lib/simulator.ts`: fixed thresholds (2/5/10 min), delivered at ETA, injectable clock, timeline
- [x] `src/lib/orders.ts`: preview (confirmation id, 10-min TTL), place (atomic single-use consume, ₹2,000 acknowledge), track, cancel before PREPARING, list
- [x] `src/lib/http.ts`: `withUser` maps `AppError` to structured responses, hides unexpected errors
- [x] Routes: `api/cart`, `api/cart/[dishId]`, `api/orders`, `api/orders/preview`, `api/orders/[id]`, `api/orders/[id]/cancel`
- [x] `api/me` PATCH now updates lat/lng when city changes
- [x] `scripts/seed.ts`: verifies seed counts
- [x] `tests/orders.test.ts`: 17 tests (cart rules, confirmation lifecycle, expiry, cart tamper, closed restaurant, ₹2,000, budget flag, cancel window, isolation, simulator)
- [x] 24 tests pass; `tsc` clean; full REST flow checked on local dev (token, add, preview, place, track, cancel, reuse -> `confirmation_used`)
- [x] `README.md` and `DECISIONS.md` updated; README does not claim a live link yet

## Next up
1. User runs git commands and deploys to Vercel + Neon; confirms the live URL
2. Update README live link after confirmation
3. Day 3: MCP server at `/mcp` with 8 tools, bearer auth, typed zod input/output schemas, MCP Inspector check

## Open items
- Neon `DATABASE_URL` and Vercel account: needed for Tuesday's deploy
- Seed Neon once from local with `DATABASE_URL=... npm run seed` before first deploy, so two cold starts cannot race the seed
- `GROQ_API_KEY`, `GROQ_MODEL`: needed from Day 4 (Genie); keep out of git
- Update README status line and "coming" sections as each day lands

## Known issues
- `spice_level` has 0 values in the dataset, though the dataset README says 1 to 5
- Intent 6 names "Spice House 7", which matches no restaurant exactly
- Delivery address defaults to the city centre
- Order insert happens after confirmation consume; a rare insert failure requires a new preview (single-use prevents double orders)
- No MCP yet, so agent-facing guardrails (budget question, injection, ₹2,000 ask) are only partly wired (Day 3-4)

## Decisions
See `DECISIONS.md`.
