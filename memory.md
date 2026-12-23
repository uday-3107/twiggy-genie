# Memory

Working log. Update at the end of every work session: what is done, what is in progress, what is next.

## Current focus
- **Phase:** Day 3 complete, deployed and verified (local and live MCP in MCP Inspector); next is Day 4
- **Working on:** nothing in progress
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
- [x] Neon Postgres project created in Singapore (`ap-southeast-1`), seeded once: 120 restaurants, 3000 dishes
- [x] Vercel project deployed in `sin1` with `DATABASE_URL`
- [x] Live smoke test passed on https://twiggy-genie-five-pi.vercel.app/ (token, add D0001, preview, place, track -> `PLACED`)
- [x] `README.md` live link added; `DECISIONS.md` deployment entry added

### Phase 2 (Day 3)
- [x] Installed exact `@modelcontextprotocol/sdk@1.32.3` (user approved); no service-logic changes
- [x] `src/lib/mcp/schemas.ts`: zod input/output schemas for all 8 tools, compact output shapes
- [x] `src/lib/mcp/server.ts`: `buildMcpServer(user)`, 8 tools
- [x] `src/app/mcp/route.ts`: bearer auth (`401` + `WWW-Authenticate`), stateless JSON transport, close in `finally`, GET/DELETE `405`
- [x] `tests/mcp.test.ts`: 10 tests (401, JSON/405, 8 tools + schemas, unknown name, full flow + reuse, bad confirmation, allergen, closed, no description, isolation)
- [x] `vitest.config.ts`: `@` → `src` alias for route imports in tests
- [x] Error-shape fix: errors return JSON only in `content[0].text` with `isError: true` and no `structuredContent`; tests parse text, raw `/mcp` check passed
- [x] README MCP section and Inspector steps documented
- [x] 34 tests passing; `npx tsc --noEmit` clean
- [x] Local and live MCP verified in MCP Inspector

## Next up
Day 4 only:
1. Budget handling
2. Prompt-injection checks
3. Per-user isolation tests
4. Review the ₹2,000 re-confirm

## Open items
- `GROQ_API_KEY`, `GROQ_MODEL`: needed from Day 4 (Genie); keep out of git
- `npm install` reported 2 advisories (1 moderate, 1 high); not auto-fixed, revisit before submission

## Known issues
- `spice_level` has 0 values in the dataset, though the dataset README says 1 to 5
- Intent 6 names "Spice House 7", which matches no restaurant exactly
- Delivery address defaults to the city centre
- Order insert happens after confirmation consume; a rare insert failure requires a new preview (single-use prevents double orders)
- Agent-facing guardrails (budget question, prompt-injected descriptions, ₹2,000 ask) are only expressed in tool descriptions so far; model-level checks arrive Day 4
- Genie UI and Groq agent not started

## Decisions
See `DECISIONS.md`.
