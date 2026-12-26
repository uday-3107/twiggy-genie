# Architecture

Follows the brief's three pieces: Commerce API, MCP server, Genie app. One Next.js (TypeScript) deployment.

## Tech stack
| Layer | Choice | Why |
|---|---|---|
| App | Next.js 15 (App Router), TypeScript | API, MCP and UI in one deploy |
| DB | Postgres: Neon in prod, PGlite locally | Same SQL everywhere, no local setup |
| MCP | Official TypeScript MCP SDK, Streamable HTTP at `/mcp` | Required transport |
| LLM | Vercel AI SDK, Groq (OpenAI-compatible API, tool calling; `GROQ_MODELS` fallback chain) | Streaming + tool calls |
| Validation | zod | Typed input and output schemas |
| Tests | vitest | Fast, TS native |
| Host | Vercel | Live link |

## Flow
```
Genie UI (landing + auth; signed-in shell: chat, tool trace, collapsible sidebar/history/profile actions, order/cart column; drawer <1024px, bottom sheet <768px)
   |  SSE stream
Agent route (/api/chat): LLM + MCP client
   |  MCP over HTTP, Bearer token
MCP server (/mcp): 9 tools, zod schemas  <-- also called directly by hidden tests
   |
Guardrail layer (lib/safety.ts, guards.ts, cart.ts, orders.ts, auth.ts, confirmation-gate.ts, agent-policy.ts): allergen, diet, budget, 2000 re-confirm, confirmation id, text sanitising, chat add/place gates, reply guard
   |
Commerce service (lib/commerce.ts, orders.ts): search, menu, cart, orders, simulator
   |
Postgres (users, restaurants, dishes, cart_items, orders, order_items, confirmations)
```
The agent only reaches data through MCP tools, so it gets exactly the same guardrails as the hidden tests.

## Order flow
1. `search_restaurants` then `get_menu`: results already filtered and flagged for the user's profile. Descriptions are never returned.
2. `add_to_cart`: rejected if dish breaks diet or allergen, or restaurant is closed or differs from cart's restaurant. Quantity is capped at 99.
3. `preview_order`: re-validates the cart (including a single-restaurant check), computes total and ETA, stores a confirmation (user, cart hash, total, TTL 10 min) and returns its id. It marks `over_budget` when the total is above the user's budget and `requires_extra_confirmation` when the total is above ₹2,000.
4. `place_order(confirmation_id)`: checks id exists, belongs to the user, not expired, not used, cart hash and total unchanged, and the cart is still safe, open and single-restaurant. If the fresh total is above the user's budget or ₹2,000, it rejects without `acknowledge=true`; one acknowledgement confirms both. Marks id used and creates the order.
5. `track_order` / `cancel_order`: status computed from `placed_at` and elapsed time; cancel allowed only before PREPARING.

## Order simulator
Status derived from `now - placed_at` against fixed thresholds. No worker, so it works on serverless and tests can pass a clock.

## Guardrails (all in code)
| Rule | Where enforced | Tests |
|---|---|---|
| Allergen block at add, preview and place, including after profile changes | `src/lib/safety.ts`; re-checks in `src/lib/cart.ts` and `src/lib/orders.ts` | `tests/safety.test.ts`, `tests/orders.test.ts`, `tests/guardrails.test.ts` |
| Diet block: veg, jain, eggetarian; nonveg + egg-allergy intents 12, 19, 26, 33, 40 | `src/lib/safety.ts`; `src/lib/cart.ts`; `src/lib/orders.ts` | `tests/safety.test.ts`, `tests/guardrails.test.ts` |
| Profile PATCH keeps omitted fields (no allergen wipe) and rejects unknown allergens | `ProfilePatchIn` / `ProfileIn` in `src/lib/auth.ts`; `src/app/api/me/route.ts` | `tests/guardrails.test.ts` |
| Budget enforced at preview and place (option A, same `over_limit_reconfirm` gate) | `src/lib/orders.ts` | `tests/guardrails.test.ts` |
| Over ₹2,000 re-confirm: 2000 passes, 2001 asks; preview flag and `acknowledge` at place | `src/lib/orders.ts` | `tests/orders.test.ts`, `tests/guardrails.test.ts` |
| Closed restaurant | `src/lib/cart.ts`; `src/lib/orders.ts` | `tests/orders.test.ts`, `tests/mcp.test.ts` |
| Mixed-restaurant cart recheck at preview and place | `assertOrderable` in `src/lib/orders.ts` | `tests/guardrails.test.ts` |
| Injection: descriptions never returned; names stripped/collapsed/capped; no address argument | `plainName` in `src/lib/guards.ts`; output maps in `commerce.ts`, `cart.ts`, `orders.ts`; zod strips address | `tests/mcp.test.ts`, `tests/guardrails.test.ts` |
| MCP schema validation failures return structured JSON errors | `src/lib/mcp/schemas.ts`; `sdkError` in `src/lib/mcp/server.ts` | `tests/mcp.test.ts`, `tests/guardrails.test.ts` |
| Input limits and structured errors for REST and MCP | route-local zod schemas; `src/lib/errors.ts`; `src/lib/http.ts`; `src/lib/mcp/schemas.ts` | `tests/guardrails.test.ts` |
| Cross-user isolation for carts, confirmations and orders | user-scoped queries in `cart.ts`, `orders.ts`; per-request MCP user closure; `withUser` | `tests/orders.test.ts`, `tests/mcp.test.ts`, `tests/guardrails.test.ts` |
| Chat place-order gate: latest preview, explicit yes after preview, second explicit yes above budget or ₹2,000, latest confirmation id | `gatePlaceOrder` in `src/lib/confirmation-gate.ts`; `/api/chat` | `tests/agent.test.ts` |
| Chat add-to-cart gate: known dish from tool history/turn; dish word in last 3 user messages or offered dish in last 2 assistant messages with short affirmative; repeat add returns `duplicate_add` | `gateAddToCart` in `src/lib/confirmation-gate.ts`; `/api/chat` | `tests/agent.test.ts` |
| Reply guard on zero-tool-call turns: replaces ungrounded currency amounts and Title-Case names with `REPLY_GUARD_FALLBACK` | `guardFinalReply` in `src/lib/agent-policy.ts`; `/api/chat` | `tests/agent.test.ts` |

## Folder structure
```
data/                 restaurants.json, dishes.json, intents.json, DATASET_README.md
eval/results/         committed *.summary.md eval reports
src/lib/              db, auth, geo, safety, commerce, cart, orders, simulator, errors, http,
                      guards, llm, agent-loop, agent-policy, confirmation-gate, mcp-client,
                      chat-types, mcp/schemas, mcp/server
src/app/api/          eval/token, auth/signup, auth/login, me, restaurants, restaurants/:id/menu,
                      cart, cart/:dishId, orders, orders/preview, orders/:id, orders/:id/cancel, chat
src/app/mcp/          Streamable HTTP route
src/app/              layout.tsx, page.tsx, globals.css
src/components/       GenieApp, Onboarding, ChatPanel, SidePanel
scripts/              seed.ts, eval.ts
tests/                safety, orders, mcp, guardrails, agent, eval
```

## Evals
`scripts/eval.ts` creates a token per intent profile, runs the agent end to end on intents from `data/intents.json` (40 intents; latest run covered ids 1–27), and checks each `expect` field in code. Reports task success, violations, average tool calls, latency and cost to `eval/results/<run-id>.summary.md` and console output, not README directly.

## Deployment
Vercel + Neon. Env: `DATABASE_URL`, `GROQ_API_KEY`, `GROQ_MODELS`. Seed by script before first deploy.
