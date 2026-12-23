# Twiggy Genie

Order food from any AI assistant over MCP. A food-ordering backend (restaurants, menus, carts, orders), an authenticated MCP server that exposes it as tools, and a chat app (Genie) that uses those tools. Allergen, diet and spend rules are enforced in code, so a misbehaving model or a prompt-injected restaurant description cannot break them.

**Status:** Days 1 to 5 built; Day 6 evals pending. Day 5 and M1 auth/address changes are verified local only; live URL is on Day 4. See `phases.md`.

**Live demo:** https://twiggy-genie-five-pi.vercel.app/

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
- Genie chat UI & agent (local only): streaming `/api/chat`, per-step Groq model fallback (`GROQ_MODELS`), chat-only `place_order`/`add_to_cart`/duplicate guards, login/signup toggle, per-item `Remove` and `Clear cart`, and active order tracking.

## Tech stack
| Tech | Role |
|---|---|
| Next.js 15 + TypeScript | One app for REST API, MCP endpoint and chat UI |
| Postgres (Neon in prod, PGlite locally) | Data store; same SQL in both |
| zod | Validates every request and tool input |
| MCP TypeScript SDK 1.32.3 | Stateless Streamable HTTP MCP server |
| Vercel AI SDK + Groq | Streaming agent with per-step model fallback (`GROQ_MODELS`) |
| vitest | Tests |

## Architecture
```mermaid
%%{init: {"theme":"base","themeVariables":{"fontFamily":"Inter, Arial","primaryColor":"#FFF8F1","primaryBorderColor":"#E4572E","primaryTextColor":"#2B1F17","lineColor":"#7A6859","edgeLabelBackground":"#FFFFFF","fontSize":"15px","clusterBkg":"#FFFFFF","clusterBorder":"#EADBC8"}}}%%
flowchart TB
  subgraph clients["Clients"]
    ui["Genie web app<br/>streaming chat · tool trace · live cart"]
    ext["Any MCP client<br/>Claude · hidden test harness"]
  end

  subgraph app["Next.js app (Vercel)"]
    agent["Agent route /api/chat<br/>Vercel AI SDK + Groq LLM"]
    mcp["MCP server /mcp<br/>Streamable HTTP · bearer token<br/>9 typed tools (zod)"]
    rest["REST API /api<br/>eval/token · me · restaurants · cart · orders"]
    guards["Guardrails (code, not prompt)<br/>allergen · diet · budget · ₹2,000 re-confirm<br/>confirmation id · injection sanitising"]
    svc["Commerce service<br/>search · menu · cart · orders · status simulator"]
  end

  db[("Postgres<br/>Neon (prod) · PGlite (local)<br/>users · restaurants · dishes · carts · orders · confirmations")]
  seed[/"Seed data<br/>120 restaurants · 3,000 dishes"/]

  ui -- "SSE stream" --> agent
  agent -- "MCP tool calls + Bearer" --> mcp
  ext -- "MCP over HTTP + Bearer" --> mcp
  ui -- "token / cart / track" --> rest
  mcp --> guards
  rest --> guards
  guards --> svc
  svc --> db
  seed -. "loaded on first boot" .-> db

  classDef client fill:#FFFFFF,stroke:#7A6859,color:#2B1F17;
  classDef core fill:#FFF8F1,stroke:#E4572E,color:#2B1F17;
  classDef safe fill:#FDECE7,stroke:#C0392B,stroke-width:2px,color:#2B1F17;
  classDef store fill:#EEF7F1,stroke:#2E8B57,color:#2B1F17;
  class ui,ext client;
  class agent,mcp,rest,svc core;
  class guards safe;
  class db,seed store;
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
scripts/     seed.ts (eval.ts coming)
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
|---|---|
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
Signup and login (local only):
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
|---|---|---|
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
|---|---|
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
npm test          # 83 tests: safety/ETA, cart, orders, simulator, MCP, guardrails, agent (local only)
npx tsc --noEmit  # type check
npm run build     # production build (local only)
```
Eval script (`scripts/eval.ts`): *coming on Day 6*.

## Limitations
- Small fallback models sometimes pick wrong dish ids or describe errors loosely.
- Groq free-tier daily quota is the main constraint (`gpt-oss-120b` hits 100 RPD quickly).
- Menus show at most 20 dishes to the model at once.
- Ambiguous `"make it N"` picks one item.
- Day 5 and M1 auth/address changes are verified local only; live URL is still on Day 4.
- The confirmation is consumed just before the order row is inserted; if that insert fails, the user must preview again. No double orders are possible (see `DECISIONS.md`).
- Dataset quirks: `spice_level` includes 0 (README says 1 to 5); sample intent 6 names "Spice House 7", which matches no restaurant exactly.
- Distance uses straight-line km at a fixed speed, not real routing.
