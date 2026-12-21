# Architecture

Follows the brief's three pieces: Commerce API, MCP server, Genie app. One Next.js (TypeScript) deployment.

## Tech stack
| Layer | Choice | Why |
|---|---|---|
| App | Next.js 15 (App Router), TypeScript | API, MCP and UI in one deploy |
| DB | Postgres: Neon in prod, PGlite locally | Same SQL everywhere, no local setup |
| MCP | Official TypeScript MCP SDK, Streamable HTTP at `/mcp` | Required transport |
| LLM | Vercel AI SDK, Groq (OpenAI-compatible API, tool calling; model set by `GROQ_MODEL`) | Streaming + tool calls |
| Validation | zod | Typed input and output schemas |
| Tests | vitest | Fast, TS native |
| Host | Vercel | Live link |

## Flow
```
Genie UI (chat, tool trace, cart panel)
   |  SSE stream
Agent route (/api/chat): LLM + MCP client
   |  MCP over HTTP, Bearer token
MCP server (/mcp): 8 tools, zod schemas  <-- also called directly by hidden tests
   |
Guardrail layer (lib/safety.ts, lib/guards.ts): allergen, diet, budget, 2000 re-confirm, confirmation id, text sanitising
   |
Commerce service (lib/commerce.ts, orders.ts): search, menu, cart, orders, simulator
   |
Postgres (users, restaurants, dishes, cart_items, orders, order_items, confirmations)
```
The agent only reaches data through MCP tools, so it gets exactly the same guardrails as the hidden tests.

## Order flow
1. `search_restaurants` then `get_menu`: results already filtered and flagged for the user's profile.
2. `add_to_cart`: rejected if dish breaks diet or allergen, or restaurant is closed or differs from cart's restaurant.
3. `preview_order`: re-validates the cart, computes total and ETA, stores a confirmation (user, cart hash, total, TTL 10 min) and returns its id. Totals above ₹2,000 are marked `requires_extra_confirmation`.
4. `place_order(confirmation_id)`: checks id exists, belongs to the user, not expired, not used, cart hash unchanged; above ₹2,000 also needs the explicit flag. Marks id used, creates order.
5. `track_order` / `cancel_order`: status computed from `placed_at` and elapsed time; cancel allowed only before PREPARING.

## Order simulator
Status derived from `now - placed_at` against fixed thresholds. No worker, so it works on serverless and tests can pass a clock.

## Guardrails (all in code)
| Rule | Where enforced |
|---|---|
| Allergen block | `safety.ts` on add_to_cart, preview, place |
| Diet block (jain, veg, eggetarian) | same |
| Over ₹2,000 re-confirm | preview flag + place_order check |
| Budget | preview returns `over_budget`; agent must ask |
| Closed restaurant | add_to_cart and place_order |
| Injection | restaurant text stripped/quoted before it leaves the tool layer; no tool arg derived from it; address fixed to user profile |
| Cross-user isolation | every query scoped by token's user id |

## Folder structure
```
data/                 restaurants.json, dishes.json, intents.json
src/lib/              db, auth, geo, safety, commerce, orders, guards, http
src/app/api/          eval/token, auth/signup, me, restaurants, cart, orders, chat
src/app/mcp/          Streamable HTTP route
src/app/              Genie UI
scripts/              seed.ts, eval.ts
tests/                safety, orders, mcp, isolation, injection
```

## Evals
`scripts/eval.ts` creates a token per intent profile, runs the agent end to end on 25+ intents, and checks each `expect` field in code. Reports task success, violations, average tool calls, latency, cost into README.

## Deployment
Vercel + Neon. Env: `DATABASE_URL`, `GROQ_API_KEY`, `GROQ_MODEL`. Seed by script before first deploy.
