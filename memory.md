# Memory

Working log. Update at the end of every work session: what is done, what is in progress, what is next.

## Current focus
- **Phase:** Day 2 (Tue 22 Dec): cart, orders, simulator, tests, first deploy
- **Working on:** nothing started yet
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

## Next up
1. Cart: add, view, remove, clear (single restaurant, closed rule, safety check)
2. Orders: preview (confirmation id), place, track, cancel
3. Status simulator from `placed_at`
4. Tests for the order flow
5. Seed script and first Vercel + Neon deploy

## Open items
- Neon `DATABASE_URL` and Vercel account: needed for Tuesday's deploy
- `GROQ_API_KEY`: needed from Day 4; keep out of git
- Update README status line and "coming" sections as each day lands

## Known issues
- `spice_level` has 0 values in the dataset, though the dataset README says 1 to 5
- Intent 6 names "Spice House 7", which matches no restaurant exactly
- Delivery address defaults to the city centre

## Decisions
See `DECISIONS.md`.
