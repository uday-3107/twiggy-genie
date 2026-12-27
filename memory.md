# Memory

Working log. Update at the end of every work session: what is done, what is in progress, what is next.

## Current focus
- **Phase:** Day 6 complete — UI, evals and docs complete
- **Next:** Final live smoke test; submission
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

### Day 4 guardrails (done, deployed, live-verified)
- [x] `src/lib/auth.ts`: `ProfileIn` normalises known allergens, rejects unknown ones, caps lengths/budget; added default-free `ProfilePatchIn` so `PATCH /api/me` preserves omitted fields (allergens no longer wiped)
- [x] `src/lib/orders.ts`: budget enforced at `place_order` with existing `over_limit_reconfirm` (option A); one `acknowledge: true` covers budget and ₹2,000; fresh cart total must match confirmation total; mixed-restaurant recheck in `assertOrderable`; order IDs/confirmation IDs length-checked; order names sanitised
- [x] `src/lib/guards.ts`: `plainName` (strip control/format chars, collapse whitespace, cap 80) plus shared length/budget limits
- [x] `src/lib/mcp/schemas.ts` + `server.ts`: max lengths on all tool inputs; SDK schema-validation failures now return `{error:"invalid_input",message,hint}` JSON text with `isError: true` and no `structuredContent`
- [x] `commerce.ts` / `cart.ts` / REST routes: names sanitised at output; restaurant/menu query validation; cart/order/profile input limits; menu 404 uses structured `{error,message,hint}`; invalid profile uses `invalid_input`
- [x] `tests/guardrails.test.ts`: 18 tests covering diet/allergen revalidation for every diet, intents 12/19/26/33/40, PATCH allergen preservation, budget option A, 2000/2001 boundary, MCP validation errors, mixed cart, injection descriptions, name sanitising, address stripping, isolation, input hardening
- [x] Full suite: 52 tests passing; `npx tsc --noEmit` clean
- [x] Docs: `ARCHITECTURE.md` rule → file → test table; README guardrail/error/test updates; `rules.md` budget ask; `DECISIONS.md` entries
- [x] Deployed and live-verified on https://twiggy-genie-five-pi.vercel.app: `PATCH /api/me` keeps allergens; budget enforced at `place_order` via `over_limit_reconfirm` (one `acknowledge` covers budget and Rs 2,000); structured `invalid_input` errors; address input ignored
- [x] Verified live in MCP Inspector: `add_to_cart` qty 0 and 100 return structured `invalid_input`; fake confirmation id returns `confirmation_required`; `get_menu` R999 returns `not_found`; search "Spice House 7" returns an empty list with a hint

### Phase 3 (Day 5 — done, live-verified)
- [x] Genie chat UI and agent (`src/app/api/chat/route.ts`, `src/lib/llm.ts`, `agent-loop.ts`, `agent-policy.ts`, `confirmation-gate.ts`, `mcp-client.ts`, `src/components/*`); acts only through `/mcp` with user bearer token
- [x] Per-step Groq model fallback chain (`GROQ_MODELS=openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b`): 429 cooldown from `retry-after`, `model_not_found`/404 10-minute cooldown, no tool replay
- [x] Token control: compacted tool results (menus capped at 20, safe first, ranked by message match; compact search fields), history trimmed to 3 turns keeping order/confirmation ids (~1.4K–2.4K input tokens/step; ~12K total for one full order)
- [x] Chat-only code guards in `/api/chat`: `place_order` confirmation gate, `add_to_cart` dish-match/offer gate, duplicate add block per turn, deterministic tool-result summary if a later LLM step fails after a state change
- [x] Chat add gate: dish word in last 3 user messages (no length cap), or dish offered in last 2 assistant messages with a short affirmative (max 6 words, no browse words); every block logs one JSON `add_gate_block` line with reason `unknown_dish`, `mismatch`, `offer_not_found` or `too_long_or_browse`
- [x] `search_restaurants` ignores a cuisine filter that is not a real cuisine and matches valid cuisines by substring; `SYSTEM_PROMPT` rules: cuisine is only a cuisine type, act immediately after the user answers, one clarifying question per request, quote tool errors exactly
- [x] Live verified on https://twiggy-genie-five-pi.vercel.app: eval token, 9-tool MCP list, "Spice House 7" empty result with hint, signup, and live chat order ("order 2 idli", "ok add from chaat hub 1" added 2 Idli Sambar)
- [x] MCP 9th tool `update_cart_item` (`{dish_id, qty 0-99}`); `search_restaurants` dish-name matching (any non-stopword dish word, ranked) + `matching_dishes`; `"Spice House 7"` returns empty list with hint
- [x] M1 auth & address: `POST /api/auth/login` (rotates token), `POST /api/auth/signup` (email + scrypt password), idempotent nullable `email`/`password_hash` DB migration (tested on existing table), plain-text `address` (max 200, no control chars, REST signup/`PATCH /api/me` only), paired optional `lat`/`lng`
- [x] UI: Log in / Sign up toggle, per-item `Remove` and `Clear cart`, active order tracking
- [x] 93 tests passing, `npx tsc --noEmit` clean, `npm run build` passes

### Phase 4 (Day 6 — evals complete)
- [x] 27-intent eval run `2026-12-26T02-36-39-453Z` (`eval/results/2026-12-26T02-36-39-453Z.summary.md`): 24/27 passed (88.9%), 24/26 (92.3%) excluding intent 5, 0 constraint violations, 2.48 average tool calls per intent, latency p50 1,521 ms / p95 3,598 ms, tokens 236,589 in / 7,664 out, cost 0 (Groq free tier)
- [x] Intents 1–27 of `data/intents.json` run; the other 13 were not run; no harness errors or rate-limited skips
- [x] Model mix by turn: `gpt-oss-120b` 50.8%, `gpt-oss-20b` 39.3%, `qwen3.8-27b` 9.8%; `gpt-oss-120b` hit its 100 requests/day limit during the last batch, so later intents ran on weaker models
- [x] Failures documented: intent 1 empty reply after `"spicy"` search (retry only ran after tool errors); intent 5 unattainable (Pune has no Paneer Biryani, kept visible); intent 20 add gate blocked `"ok add the first one"` because of U+202F narrow no-break spaces in dish names (Mumbai also has no dessert restaurant, which the reply did not say)
- [x] Earlier runs: first 9 intents scored 33% because the eval fixed reply collided with the add gate (harness bug, fixed); second run scored 66.7% and exposed stripped model-facing schema bounds letting a rupee amount reach `max_price_band` and history summaries losing dish ids (both fixed)
- [x] Fixes landed after the 27-intent run: empty-reply retry after empty search, shared Unicode-space normalizer (gate, reply guard, history summary, tool args), named-dish rule in the add gate, `search_restaurants` query description
- [x] Eval docs updated in `README.md`, `memory.md` and `DECISIONS.md` after the 27-intent run
- [x] Re-check run `2026-12-27T02-53-49-830Z` (intents 1 and 20 only, after the fixes, local built server, free-tier models; separate from the 27-intent run): intent 1 passed (4 turns, 5 tool calls, 0 violations); intent 20 failed scripted `max_total:150` with an honest reply that no dessert under Rs 150 was available (Mumbai has no dessert-cuisine restaurant, so the intent is unattainable); totals: 2 finished (1 passed, 1 failed), 0 violations, 3.50 average tool calls, p50 1,377 ms / p95 4,488 ms, 21,817 tokens in / 778 out, cost 0; model share gpt-oss-120b 60%, gpt-oss-20b 40%; summary `eval/results/2026-12-27T02-53-49-830Z.summary.md`

### UI polish and docs (done, live-verified)
- [x] Signed-out landing story page (hero, "A familiar night", real-dish example conversation, stats, how it works, four locks, MCP note, closing CTA) and separate auth view opened by Start ordering / Log in
- [x] Signed-in full-height workspace with collapsible sidebar (New chat, history, profile Switch profile / Log out), chat and order columns; sidebar drawer below 1024px, cart bottom sheet below 768px; desktop sidebar preference in `localStorage`; optional `initialView` prop for Switch profile
- [x] Browser-only per-user chat history (`twiggy_genie_history_<userId>`, no shared fallback): max 10 chats/40 messages each, stores only role/text/tool name/status, saved after a reply completes, past chats read-only with banner "Past chat. Start a new chat to continue.", log out clears that user's history, not synced
- [x] Landing stats are a static constant dated 26 Dec 2026 from run `2026-12-26T02-36-39-453Z`: 0 violations, 24 of 27 conversations, 120 restaurants and 3,000 dishes, 9 MCP tools; update if eval is rerun
- [x] UI work finished and live-verified (landing/auth, shell/sidebar, responsive layouts, history caps/delete/clear, logout clears history, missing user id saves no key)
- [x] Docs refreshed: `README.md` restructured (badges, TOC, grouped features, tree with eval summaries, verified tables, guardrails, decisions, testing, evals, limitations), `DECISIONS.md` UI/history entries, `memory.md` status; `ARCHITECTURE.md` left read-only with stale items reported

## Next up
1. Final live smoke test
2. Submission

## Open items
- `GROQ_API_KEY`, `GROQ_MODELS`: needed for agent work; keep out of git
- `npm install` reported 2 advisories (1 moderate, 1 high); not auto-fixed, revisit before submission

## Known issues
- Small fallback models can mis-map dish ids (the server blocks unsafe ones) and describe errors loosely
- Groq free-tier daily limits (`gpt-oss-120b` hits 100 RPD quickly)
- Chat gates are heuristic and live only in `/api/chat`
- Blocked-add log lines contain the first 80 characters of the user's message
- Menus show at most 20 dishes to the model
- Ambiguous `"make it N"` picks one item
- `spice_level` has 0 values in the dataset, though the dataset README says 1 to 5
- Intent 6 names "Spice House 7", which matches no restaurant exactly
- Order insert happens after confirmation consume; a rare insert failure requires a new preview (single-use prevents double orders)
- Landing stats are static from the 26 Dec 2026 eval run and must be updated if the eval is rerun
- Chat history is browser-only `localStorage` per user id and read-only when reopened; not synced across browsers

## Decisions
See `DECISIONS.md`.
