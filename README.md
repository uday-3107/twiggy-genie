# Twiggy Genie

Order food from any AI assistant over MCP. A food-ordering backend (restaurants, menus, carts, orders), an authenticated MCP server that exposes it as tools, and a chat app (Genie) that uses those tools. Allergen, diet and spend rules are enforced in code, so a misbehaving model or a prompt-injected restaurant description cannot break them.

**Status:** Days 1 to 6 built; live. See `phases.md`.

**Live demo:** <https://twiggy-genie-five-pi.vercel.app/>

## Features

- Sign up with email and password (salted scrypt hash), log in (rotates bearer token), or create a fresh test user via `/api/eval/token`.
- Search restaurants by city, cuisine, rating, price, open status, ETA, or dish name (multi-word dish matching, ranked, with `matching_dishes`). Results show only places with at least one dish safe for you.
- Menus mark each dish as safe or not for your profile, with the reason.
- Cart: add, update quantity (`update_cart_item`), view, remove, clear. One restaurant per cart, closed restaurants and unsafe dishes are blocked.
- Order preview returns a server-side confirmation id (10-minute TTL, single use, bound to the cart). It flags `over_budget` and `requires_extra_confirmation` above ₹2,000.
- Place, track and cancel. Cancel is allowed only before `PREPARING`. Placing above the user's budget or ₹2,000 needs one explicit `acknowledge: true`; both are re-checked in code against the fresh cart and profile.
- Status simulator derives `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` from `placed_at`; no worker.
- MCP server at `/mcp`: stateless Streamable HTTP, JSON responses, bearer auth, 9 zod-typed tools. Every tool calls the same services and guardrails as the REST API, and schema validation failures return the same structured JSON errors.
- Profile `PATCH` preserves omitted fields (including allergens), rejects unknown allergens, and supports plain-text `address` (max 200, no control chars) and paired `lat`/`lng` via REST only.
- Genie chat UI & agent: streaming `/api/chat`, per-step Groq model fallback (`GROQ_MODELS`), chat-only `place_order`/`add_to_cart`/duplicate guards, login/signup toggle, per-item `Remove` and `Clear cart`, and active order tracking.

## Tech stack

| Tech | Role |
| --- | --- |
| Next.js 15 + TypeScript | One app for REST API, MCP endpoint and chat UI |
| Postgres (Neon in prod, PGlite locally) | Data store; same SQL in both |
| zod | Validates every request and tool input |
| MCP TypeScript SDK 1.32.3 | Stateless Streamable HTTP MCP server |
| Vercel AI SDK + Groq | Streaming agent with per-step model fallback (`GROQ_MODELS`) |
| vitest | Tests |

## Architecture

```mermaid
flowchart TB
  subgraph clients["Clients"]
    ui["Genie web app<br/>streaming chat, tool trace, live cart"]
    ext["Any MCP client<br/>Claude or the hidden test harness"]
  end

  subgraph app["Next.js app on Vercel"]
    agent["Agent route /api/chat<br/>Vercel AI SDK + Groq LLM"]
    mcp["MCP server /mcp<br/>Streamable HTTP, bearer token<br/>9 typed tools"]
    rest["REST API /api<br/>eval/token, me, restaurants, cart, orders"]
    guards["Guardrails in code, not prompt<br/>allergen, diet, budget, Rs 2,000 re-confirm<br/>confirmation id, injection sanitising"]
    svc["Commerce service<br/>search, menu, cart, orders, status simulator"]
  end

  db[("Postgres<br/>Neon in prod, PGlite locally")]
  seed["Seed data<br/>120 restaurants, 3,000 dishes"]

  ui -->|SSE stream| agent
  agent -->|MCP tool calls + Bearer| mcp
  ext -->|MCP over HTTP + Bearer| mcp
  ui -->|token, cart, track| rest
  mcp --> guards
  rest --> guards
  guards --> svc
  svc --> db
  seed -.->|loaded on first boot| db

  classDef client fill:#FFFFFF,stroke:#7A6859,color:#2B1F17
  classDef core fill:#FFF8F1,stroke:#E4572E,color:#2B1F17
  classDef safe fill:#FDECE7,stroke:#C0392B,stroke-width:2px,color:#2B1F17
  classDef store fill:#EEF7F1,stroke:#2E8B57,color:#2B1F17
  class ui,ext client
  class agent,mcp,rest,svc core
  class guards safe
  class db,seed store
```

The agent can only act through MCP tools, so it gets the same guardrails as any other client, including the hidden tests. Details in `ARCHITECTURE.md`.

## Project structure

```
data/        Provided dataset (restaurants, dishes, intents)
src/lib/     db (schema + seed), auth (tokens, scrypt login/signup), geo (ETA), safety (diet/allergen rules),
             guards (untrusted name sanitising + input limits), commerce (search, menu), cart,
             orders, simulator, errors (structured errors), http, llm, agent-loop, agent-policy,
             confirmation-gate, mcp-client, mcp/schemas, mcp/server
src/app/     api/ REST routes: eval/token, auth/signup, auth/login, me, restaurants,
             restaurants/:id/menu, cart, cart/:dishId, orders, orders/preview, orders/:id,
             orders/:id/cancel, chat; mcp/route.ts (bearer auth, stateless JSON transport)
src/components/ GenieApp, Onboarding, ChatPanel, SidePanel
tests/       vitest tests: safety/ETA, cart, orders, simulator, MCP, guardrails, agent
scripts/     seed.ts, eval.ts
```

## Setup

Prerequisites: Node 20+ (tested on 22).

```
npm install
PGLITE_DIR=memory npm run dev      # in-memory DB, seeds on first request
npm test
```

For Neon, seed once before the first deploy so serverless cold starts do not race the initial seed:

```
DATABASE_URL='postgresql://...' npm run seed
```

Environment variables (all optional locally):

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection string. If unset, a local PGlite DB is used |
| `PGLITE_DIR` | PGlite folder, or `memory` for a throwaway DB |
| `GROQ_API_KEY` | Groq API key for `/api/chat` |
| `GROQ_MODELS` | Comma-separated fallback chain (default `openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b`) |

## Usage: get a test token, sign up, or log in

```
curl -s -X POST localhost:3000/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"tw_..."}
```

Signup and login:

```
curl -s -X POST localhost:3000/api/auth/signup \
  -H "content-type: application/json" \
  -d '{"email":"user@example.com","password":"password123","diet":"veg","city":"Bengaluru","address":"12 MG Road"}'

curl -s -X POST localhost:3000/api/auth/login \
  -H "content-type: application/json" \
  -d '{"email":"user@example.com","password":"password123"}'
```

Each `/api/eval/token` call creates a fresh user with that profile. Use the token as `Authorization: Bearer <token>` on REST routes and `/mcp`.
Diets: `veg`, `jain`, `eggetarian`, `nonveg`. Cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.

## Screenshots / demo

*Coming (Genie UI on Day 5).*

## API

All routes except the two token routes need `Authorization: Bearer <token>`. Errors are JSON `{error, message, hint}` with codes from `rules.md`.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/eval/token` | Fresh user from a profile, returns `{token}` |
| POST | `/api/auth/signup` | Email + password (min 8) + profile + optional `address`/`lat`/`lng`, returns `{token, user}` |
| POST | `/api/auth/login` | Email + password, rotates token, returns `{token, user}` |
| GET / PATCH | `/api/me` | Read / update profile (including `address` and paired `lat`/`lng`); omitted fields are preserved |
| GET | `/api/restaurants` | Query: `city`, `cuisine`, `q`, `max_price_band`, `min_rating`, `max_eta`, `open_only`, `safe_only` (default true), `limit` |
| GET | `/api/restaurants/:id/menu` | Query: `max_price`, `spice_min`, `q`, `safe_only` |
| GET / POST / DELETE | `/api/cart` | View / add `{dish_id, qty?}` (qty 1–99) / clear |
| DELETE | `/api/cart/:dishId` | Remove one dish |
| POST | `/api/orders/preview` | Re-validate cart, return `confirmation_id` (TTL 10 min) and budget/₹2,000 flags |
| POST | `/api/orders` | Place `{confirmation_id, acknowledge?}`; `acknowledge` required above budget or ₹2,000 |
| GET | `/api/orders` | Recent orders for the token's user |
| GET | `/api/orders/:id` | Track status, ETA and timeline |
| POST | `/api/orders/:id/cancel` | Cancel before `PREPARING` |

## MCP endpoint

`POST /mcp` speaks Streamable HTTP and requires `Authorization: Bearer <token>`. It is stateless: each request builds a fresh server and transport and returns one JSON response (`enableJsonResponse: true`), so there is no SSE stream. `GET` and `DELETE` return 405. Missing or invalid tokens get 401 with `WWW-Authenticate: Bearer`. The route normalises `Accept`, so JSON-only, SSE-only or missing `Accept` clients still receive JSON.

| Tool | Purpose |
| --- | --- |
| `search_restaurants` | Search restaurants by name/cuisine or dish words; unknown names return an empty list plus a hint |
| `get_menu` | Menu with prices, ETA and safe/unsafe flags |
| `add_to_cart` | Add a dish; allergens, diet breaks, closed restaurants and restaurant mixing are rejected |
| `update_cart_item` | Set absolute quantity (`qty` 0–99; `0` removes); same safety/closed/one-restaurant checks for `qty > 0` |
| `view_cart` | Current cart, total and ETA |
| `preview_order` | Validate the cart and issue a single-use confirmation id; flags budget and ₹2,000 |
| `place_order` | Place with a confirmation id; explicit user yes, `acknowledge` above budget or ₹2,000 |
| `track_order` | Live status, ETA and timeline |
| `cancel_order` | Cancel before `PREPARING` |

Every tool declares zod `inputSchema` and `outputSchema`, with length and quantity limits. Success returns the same JSON in `content[0].text` and `structuredContent`. Errors, including SDK schema-validation failures, set `isError: true` with `{error, message, hint}` in `content[0].text` only and omit `structuredContent`, because clients validate it against the tool's `outputSchema`. Restaurant descriptions are never returned; names are stripped of control characters and capped at 80 characters.

### Verify with MCP Inspector

1. Start locally: `PGLITE_DIR=memory npm run dev`.
2. Get a token and save it:

   ```
   TOKEN=$(curl -s -X POST localhost:3000/api/eval/token \
     -H "content-type: application/json" \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru"}' \
     | sed -E 's/.*"token":"([^"]+)".*/\1/')
   ```

3. Run `npx @modelcontextprotocol/inspector`. In the UI choose transport **Streamable HTTP**, URL `http://localhost:3000/mcp`, and add header `Authorization: Bearer <token>`.
4. Connect, list tools (expect 9), then call `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

For the deployed app, use `https://twiggy-genie-five-pi.vercel.app/mcp` (verified live in MCP Inspector).

## Engineering decisions

- **One deployment** for API, MCP and UI: one link, one codebase, no CORS.
- **Safety rules in one module** with a TypeScript and a SQL version, so search, cart and order checks cannot drift apart.
- **Tokens stored as sha256 hashes**, so a database leak does not leak usable tokens.
- **Cart ETA uses the slowest dish** plus travel, so prep time is not underestimated.
- **Order status computed from time since placing**, not a background worker, so it works on serverless and tests can pass a clock.
- **Confirmation id stored server-side**: the model cannot invent one, which makes "confirm before ordering" a code rule, not a prompt wish. The row is consumed by one atomic `UPDATE` guarded by user, expiry and cart hash.
- **Cancel window is before `PREPARING`** (first 5 minutes), matching the lifecycle rule.
- **Default delivery address is the city centre** for ETA. A real address book is out of scope.
- **MCP is stateless JSON**: fresh server and transport per request, no sessions or SSE. That fits serverless, needs no sticky routing, and returns a complete response before the transport closes. `GET`/`DELETE` are 405 because there is no standing stream to open or end.
- **MCP tools are thin wrappers** around the same services as REST, so confirmation ids, safety and isolation stay in code. Inputs and outputs are zod schemas; outputs omit restaurant descriptions and never echo untrusted text.
- **Profile PATCH uses a default-free schema** (`ProfilePatchIn`), so omitting allergens preserves them. Unknown allergens are rejected; known aliases (`peanuts`, `nuts`) are normalised.
- **Budget is enforced in code at `place_order`** using the existing `over_limit_reconfirm` error: preview still reports `over_budget`, and one `acknowledge: true` covers both budget and the ₹2,000 limit. The fresh profile budget and cart total are checked at place time.
- **Mixed-restaurant carts are rechecked at preview and place** (`assertOrderable`), so an add race cannot turn into a cross-restaurant order.
- **Untrusted names are sanitised at output** with `plainName` (control characters stripped, whitespace collapsed, capped at 80). Restaurant descriptions are never returned, and no route or tool accepts an address.

More in `DECISIONS.md`.

## Testing

```
npm test          # 148 tests (6 files): safety/ETA, cart, orders, simulator, MCP, guardrails, agent
npx tsc --noEmit  # type check
npm run build     # production build
```

## Evals

Run `2026-12-26T02-36-39-453Z` (summary: `eval-results/summary-2026-12-26.md`). Scoring is code-based, with no LLM judge. Harness errors and rate-limited skips are reported separately; none occurred.

| Metric | Result |
| --- | --- |
| Intents run | ids 1–27 of `data/intents.json` (13 not run) |
| Finished | 27 |
| Passed | 24 / 27 (88.9%) |
| Passed excluding intent 5 | 24 / 26 (92.3%) |
| Constraint violations | 0 |
| Average tool calls per intent | 2.48 |
| Per-intent chat latency | p50 1,521 ms; p95 3,598 ms |
| Tokens | 236,589 in; 7,664 out |
| Cost | 0 (Groq free tier) |

Model mix by turn: `gpt-oss-120b` 50.8%, `gpt-oss-20b` 39.3%, `qwen3.8-27b` 9.8%. `gpt-oss-120b` hit its 100 requests/day limit during the last batch, so later intents ran on the weaker models.

**Failures:**
- **Intent 1:** the model searched with the word `"spicy"`, got an empty list, and ended the turn with an empty reply; the retry only ran after tool errors.
- **Intent 5:** unattainable: Pune has no Paneer Biryani in the dataset; shown as evidence, not hidden.
- **Intent 20:** the add gate wrongly blocked `"ok add the first one"` because the model's text used U+202F narrow no-break spaces, so the dish name did not match; Mumbai also has no dessert restaurant, which the reply did not say.

Earlier runs: the first 9 intents scored 33% because the eval's own fixed reply collided with the add gate (harness bug, fixed). A second run scored 66.7% and exposed that bounds stripped from model-facing schemas made the model pass a rupee amount as `max_price_band`, and that history summaries lost dish ids; both were fixed.

After the 27-intent run, these fixes landed: empty-reply retry after empty search, shared Unicode-space normalizer (gate, reply guard, history summary, tool args), a named-dish rule in the add gate, and the `search_restaurants` query description. A re-check of intents 1 and 20 is pending; no result is reported for it.

Run locally after starting the app (`PGLITE_DIR=memory npm run dev`) and setting `GROQ_API_KEY`:

```
npm run eval -- --ids 1-27 --delay 60
npm run eval -- --ids 1-27 --resume <run-id> --delay 60
```

`--resume <run-id>` reuses an existing run id and retries unfinished intents. Env vars: `EVAL_BASE_URL` (default `http://localhost:3000`), `EVAL_PRICE_IN_PER_M` and `EVAL_PRICE_OUT_PER_M` (price estimate inputs, default `0`), plus the app's `GROQ_API_KEY` and optional `GROQ_MODELS`.

## Limitations

- Small fallback models can mis-map dish ids (the server blocks unsafe ones) and describe errors loosely.
- 27 of 40 intents were run (ids 1–27); the other 13 were not.
- The 27-intent run was mixed-model because of Groq free-tier daily limits (`gpt-oss-120b` hit its 100 requests/day limit during the last batch).
- Menus show at most 20 dishes to the model at once.
- Ambiguous `"make it N"` picks one item.
- Chat gates and the reply guard are heuristics and live only in `/api/chat` (the reply guard once flagged "Shall I" as a name).
- Model statements about ingredients such as "no dairy" are not verified by data.
- Intent 5 is unattainable (Pune has no Paneer Biryani in the dataset). For intent 20 the dataset has no dessert restaurant in Mumbai and the reply did not say so; its failure itself was the add-gate bug.
- Blocked-add log lines contain the first 80 characters of the user's message.
- The confirmation is consumed just before the order row is inserted; if that insert fails, the user must preview again. No double orders are possible (see `DECISIONS.md`).
- Dataset quirks: `spice_level` includes 0 (README says 1 to 5); sample intent 6 names "Spice House 7", which matches no restaurant exactly.
- Distance uses straight-line km at a fixed speed, not real routing.
