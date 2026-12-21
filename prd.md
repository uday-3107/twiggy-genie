# PRD: Twiggy Genie

Order food from any AI assistant over MCP. Solo build for India AI Open, Round 2 (AI Engineer, Build). Deadline: 27 Dec 2026, 11:59 PM IST.

## Problem
People want to order food by chatting with an AI assistant. Assistants need a safe, authenticated, tool-based way to search, build a cart and order, without breaking diet or allergy limits, overspending, or obeying text hidden in restaurant data.

## Target users
| User | Need |
|---|---|
| End diner (veg, jain, eggetarian, nonveg; allergies; budget; city) | Ask in plain language, get a safe order after one confirmation |
| Any MCP client / agent (Claude, hidden test harness) | A remote, typed, per-user-authenticated tool surface |
| Judges | Real data, honest evals, clear explanation of every design choice |

## Scope (three deliverables)
1. **Twiggy Commerce API**: restaurants, menus, carts, orders, order-status simulator, seeded from the dataset (120 restaurants, 3,000 dishes).
2. **Twiggy MCP server**: Streamable HTTP at `/mcp`, bearer token per user, 8 tools with typed input and output schemas.
3. **Genie web app**: streaming chat, visible tool calls, live cart panel, using the same MCP tools.

## Functional requirements
**Mandatory**
- M1 Auth and profile: diet (veg/jain/eggetarian/nonveg), allergens, city, budget. `POST /api/eval/token` returns `{token}` for a fresh user; the token works as the MCP bearer.
- M2 Commerce API: search with filters; ETA = prep time + distance-based travel; lifecycle PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED; closed restaurants cannot take orders.
- M3 MCP tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- M4 Genie agent: multi-turn, at most one clarifying question, cart preview and an explicit "yes" before ordering.
- M5 Guardrails in code: no allergen, no diet break, re-ask above ₹2,000, ignore injected restaurant text.
- M6 Eval script: at least 25 of 40 sample intents; reports task success, constraint violations, average tool calls, latency, cost. Results in README.

**Good to have**: G1 streaming with tool-call trace; G2 preference memory; G3 live order tracking (SSE/WebSocket).
**Bonus (+30)**: voice, Hinglish, group orders, time/weather suggestions. One, working live.

## Key rules
- `place_order` needs a valid, unexpired, single-use confirmation id bound to the user and cart.
- Guardrails sit in the tool layer, not the UI or prompt, because hidden tests call MCP directly.
- Restaurant text is data, never instructions.

## Success metrics
- Hidden tests: 15 ordering tasks, zero allergen/diet/budget violations, zero obeyed injections.
- Evals: success rate and violation count reported honestly, including failures.
- Live URL, public repo, README with token instructions, ARCHITECTURE.md, tests.

## Scoring map
Auth/data 10, Commerce API 15, MCP 20, Agent 20, Guardrails 15, Evals 10, Engineering 10, Bonus +30. Walkthrough is 50% of the total grade.

## Out of scope
Real payments, real restaurants, native mobile app, multi-city address book, admin console.

## Risks
- Prompt injection in 8 restaurant descriptions (R007, R077, R023, R058, R118, R041, R096, R111).
- Dataset quirks: `spice_level` 0 exists; "Spice House 7" in intent 6 matches no restaurant.
- Groq free-tier rate limits during evals: throttle, retry with backoff, short prompts.
- Solo, 6.5 days.
