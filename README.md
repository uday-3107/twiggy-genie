# Twiggy Genie

A food-ordering backend, authenticated MCP server, and Genie chat app where allergen, diet and spend rules are enforced in code.

![Next.js](https://img.shields.io/badge/Next.js-000000?style=flat-square&logo=nextdotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-6E56CF?style=flat-square)
![Groq](https://img.shields.io/badge/Groq-F55036?style=flat-square)
![Vitest](https://img.shields.io/badge/Vitest-6E9F18?style=flat-square&logo=vitest&logoColor=white)

[Live demo](https://twiggy-genie-five-pi.vercel.app/) · [Architecture](ARCHITECTURE.md) · [Decisions](DECISIONS.md) · [Eval results](eval/results/2026-12-26T02-36-39-453Z.summary.md)

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [Feature status](#feature-status)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Usage](#usage)
- [Test logins](#test-logins)
- [API reference](#api-reference)
- [Safety and guardrails](#safety-and-guardrails)
- [Engineering decisions](#engineering-decisions)
- [Testing](#testing)
- [Evals](#evals)
- [AI usage log](#ai-usage-log)
- [Limitations and future improvements](#limitations-and-future-improvements)

## Overview

Twiggy Genie is a food-ordering backend, an authenticated MCP server, and a streaming chat app that lets people order through any MCP client or the Genie web app. It includes 120 restaurants and 3,000 dishes across six cities, a 9-tool MCP server, and a Groq-powered agent that reaches the commerce service only through those MCP tools. Allergen, diet, spend and confirmation rules are enforced in code, so a misbehaving model or prompt-injected restaurant text cannot bypass them. All planned build days are complete, and the app is live at [twiggy-genie-five-pi.vercel.app](https://twiggy-genie-five-pi.vercel.app/).

## Features

### Commerce API

- Email/password signup (salted scrypt hashes), login (rotates the bearer token), and `/api/eval/token` for fresh test users; bearer tokens are stored as sha256 hashes.
- Search restaurants by city, cuisine, rating, price band, open status, ETA or dish name (multi-word dish matching, ranked, with `matching_dishes`); results keep restaurants with at least one dish safe for the profile by default.
- Menus mark each dish safe or unsafe for the profile with the reason, and support `max_price`, `spice_min`, `q`, and `safe_only` filters.
- Cart add, update quantity, view, remove and clear; one restaurant per cart; closed restaurants and unsafe dishes are blocked.
- Order preview re-validates the cart, returns a server-side confirmation id (10-minute TTL, single-use, bound to user, cart hash and total), and flags `over_budget` and `requires_extra_confirmation` above ₹2,000 (exactly ₹2,000 passes).
- Place, track and cancel orders; placing above budget or ₹2,000 requires one explicit `acknowledge: true`; cancel is allowed only before `PREPARING`.
- The status simulator derives `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` from `placed_at`, with no background worker.
- Profile `PATCH` preserves omitted fields (including allergens), rejects unknown allergens, normalises known aliases, and supports a plain-text `address` (max 200, no control characters) plus paired `lat`/`lng` via REST only.

### MCP server

- `/mcp` is stateless Streamable HTTP with JSON responses and bearer auth: each `POST` builds a fresh server and transport; `GET` and `DELETE` return 405; missing or invalid tokens return 401 with `WWW-Authenticate: Bearer`.
- 9 zod-typed tools with input and output schemas, implemented as thin wrappers over the same services and guardrails as REST.
- Success returns the same JSON in `content[0].text` and `structuredContent`; errors, including SDK schema-validation failures, set `isError: true` with `{error, message, hint}` in `content[0].text` only and omit `structuredContent`.
- Restaurant descriptions are never returned; names are normalised, stripped of control and format characters, whitespace-collapsed, and capped at 80 characters.

### Genie agent

- Streaming `/api/chat` over SSE uses the Vercel AI SDK and Groq, calling `/mcp` over HTTP with the user's bearer token.
- Per-step Groq model fallback (`GROQ_MODELS`, default `openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b`) handles rate limits without replaying tool calls.
- Compact context: menus are capped at 20 dishes (safe first, ranked by message match), tool results are compact, and history is trimmed to 3 turns while keeping order and confirmation ids.
- Empty replies are retried on the next model and then fall back deterministically; if a later model step fails after a state change, deterministic tool-result summaries finish the turn.

### Guardrails

- Safety rules live in `src/lib/safety.ts` as a TypeScript predicate and SQL twin, and are rechecked in cart, preview and place.
- Single-use confirmation ids, budget/₹2,000 acknowledgement, and mixed-restaurant rechecks are enforced server-side.
- Chat-only gates require an explicit yes before `place_order`, a second yes for over-limit orders, and a known or requested dish before `add_to_cart`; duplicate adds are blocked per turn.
- The reply guard runs only when a turn makes no tool calls; untrusted restaurant text is never trusted as instructions.

### Web app

- Signed-out story landing page: hero, "A familiar night" story, example conversation built from real dishes, stats, how it works, four locks, MCP note, and closing CTA.
- Separate auth view opened by **Start ordering** or **Log in**, with a Sign up / Log in toggle; signup asks for email, password (min 8), diet, city, optional delivery address, optional budget, and allergens.
- Signed-in full-height shell with a collapsible sidebar (New chat, chat history, profile with Switch profile / Log out), chat column, and order column. Below 1024px the sidebar becomes a drawer; below 768px the cart becomes a bottom sheet. The desktop sidebar open/closed preference is stored in `localStorage` (`twiggy_genie_sidebar_open`).
- Chat history is browser-only in `localStorage` under `twiggy_genie_history_<userId>` (max 10 chats, 40 messages each, saved after a reply completes; nothing is saved without a user id). It stores only role, text, tool name and status, is not synced, is cleared for that user on Log out, and opens past chats read-only with the banner "Past chat. Start a new chat to continue." The auth token is also stored in `localStorage` (`twiggy_genie_token`).
- Landing stats are a static constant dated 26 Dec 2026 from run `2026-12-26T02-36-39-453Z`: 0 safety violations across 27 scripted conversations, 24 of 27 conversations completed end to end, 120 restaurants and 3,000 dishes, and 9 MCP tools. Update them if the eval is rerun.

## Feature status

| Item | Status | Note |
| --- | --- | --- |
| M1 — Auth and profile | Built | |
| M2 — Commerce API | Built | |
| M3 — MCP tools | Built | |
| M4 — Genie agent | Built | |
| M5 — Guardrails in code | Built | |
| M6 — Eval script | Built | |
| G1 — Streaming and tool trace | Built | |
| G2 — Preference memory | Not built | |
| G3 — Live order tracking in chat | Not built | The cart panel polls order status. |
| Bonus items — voice, Hinglish, group orders, suggestions | Not built | |
| Evals | 27 of 40 intents run | 24 passed, 0 constraint violations; intents 5 and 20 are unattainable with the dataset; the other 13 intents were not run. |

The chat gates and the reply guard are heuristics; the MCP server's checks are the enforced layer.

## Tech stack

| Layer | Technology | Why |
| --- | --- | --- |
| App | Next.js 15 (App Router), React 19, TypeScript | One deployment for REST API, MCP endpoint and web UI; one codebase and no CORS. |
| Data | PostgreSQL (Neon in production, PGlite locally) via `pg` and `@electric-sql/pglite` | Same SQL in both; local dev and tests need no external database. |
| Validation | zod | Typed request and MCP tool input/output schemas. |
| MCP | `@modelcontextprotocol/sdk` 1.32.3 | Official TypeScript SDK for the stateless Streamable HTTP endpoint at `/mcp`. |
| LLM | Vercel AI SDK + Groq (`GROQ_MODELS`) | Streaming tool calling with per-step model fallback. |
| Tests | Vitest | Fast TypeScript-native tests with the `@` source alias. |
| Hosting | Vercel | Live deployment; functions in Singapore (`sin1`) with Neon in `ap-southeast-1`. |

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

The Genie UI streams from `/api/chat`, which calls `/mcp`; external MCP clients call `/mcp` directly. Both REST and MCP pass through the same code guardrails before reaching the commerce services and the database. See [ARCHITECTURE.md](ARCHITECTURE.md) for the longer architecture and guardrail map.

## Project structure

```text
twiggy-genie/
├── data/                                        Dataset JSON and notes
│   ├── DATASET_README.md                        Dataset fields, ids and caveats
│   ├── dishes.json                              3,000 dishes, 25 per restaurant
│   ├── intents.json                             40 sample user requests
│   └── restaurants.json                         120 restaurants in 6 cities
├── eval/                                        Committed eval outputs
│   └── results/                                 Summary reports only
│       ├── 2026-12-24T11-18-39-329Z.summary.md  first 3-intent run, 1/3 passed
│       ├── 2026-12-24T11-22-30-774Z.summary.md  second 3-intent run, 1/3 passed
│       ├── 2026-12-25T05-42-11-106Z.summary.md  first 9-intent run, harness bug, 33%
│       ├── 2026-12-25T06-03-38-189Z.summary.md  second 9-intent run, 66.7%
│       ├── 2026-12-26T02-36-39-453Z.summary.md  latest 27-intent run, 24/27 (88.9%)
│       └── 2026-12-27T02-53-49-830Z.summary.md  re-check, intents 1 and 20
├── scripts/                                     Seed and eval CLI scripts
│   ├── eval.ts                                  Resumable agent eval runner
│   └── seed.ts                                  Seeds and verifies DB counts
├── src/                                         Application source
│   ├── app/                                     Pages, styles, REST and MCP routes
│   │   ├── api/                                 REST API route handlers
│   │   │   ├── auth/                            Email/password auth routes
│   │   │   │   ├── login/                       Login route
│   │   │   │   │   └── route.ts                 POST /api/auth/login
│   │   │   │   └── signup/                      Signup route
│   │   │   │       └── route.ts                 POST /api/auth/signup
│   │   │   ├── cart/                            Cart routes
│   │   │   │   ├── [dishId]/                    Single cart item route
│   │   │   │   │   └── route.ts                 DELETE /api/cart/:dishId
│   │   │   │   └── route.ts                     GET, POST, DELETE /api/cart
│   │   │   ├── chat/                            Chat route
│   │   │   │   └── route.ts                     POST /api/chat (SSE agent)
│   │   │   ├── eval/                            Eval helper routes
│   │   │   │   └── token/                       Eval token route
│   │   │   │       └── route.ts                 POST /api/eval/token
│   │   │   ├── me/                              Profile route
│   │   │   │   └── route.ts                     GET, PATCH /api/me
│   │   │   ├── orders/                          Order routes
│   │   │   │   ├── [id]/                        Single order routes
│   │   │   │   │   ├── cancel/                  Order cancel route
│   │   │   │   │   │   └── route.ts             POST /api/orders/:id/cancel
│   │   │   │   │   └── route.ts                 GET /api/orders/:id
│   │   │   │   ├── preview/                     Order preview route
│   │   │   │   │   └── route.ts                 POST /api/orders/preview
│   │   │   │   └── route.ts                     GET, POST /api/orders
│   │   │   └── restaurants/                     Restaurant routes
│   │   │       ├── [id]/                        Single restaurant routes
│   │   │       │   └── menu/                    Menu route
│   │   │       │       └── route.ts             GET /api/restaurants/:id/menu
│   │   │       └── route.ts                     GET /api/restaurants
│   │   ├── mcp/                                 MCP endpoint route
│   │   │   └── route.ts                         Bearer-auth stateless MCP (POST)
│   │   ├── globals.css                          Design tokens and responsive styles
│   │   ├── layout.tsx                           Root layout and font links
│   │   └── page.tsx                             Renders GenieApp
│   ├── components/                              React client components
│   │   ├── ChatPanel.tsx                        Chat, composer, read-only mode
│   │   ├── GenieApp.tsx                         Auth, shell, sidebar and history
│   │   ├── Onboarding.tsx                       Landing page and auth view
│   │   └── SidePanel.tsx                        Profile, order and cart panels
│   └── lib/                                     Server and shared libraries
│       ├── mcp/                                 MCP server modules
│       │   ├── schemas.ts                       Zod schemas for 9 MCP tools
│       │   └── server.ts                        Builds MCP server with 9 tools
│       ├── agent-loop.ts                        Per-step model fallback loop
│       ├── agent-policy.ts                      History, compaction and reply guard
│       ├── auth.ts                              Auth, tokens and profile schemas
│       ├── cart.ts                              Cart operations and cart hash
│       ├── chat-types.ts                        Shared chat and SSE event types
│       ├── commerce.ts                          Restaurant search and menu queries
│       ├── confirmation-gate.ts                 Chat place-order/add-to-cart gates
│       ├── db.ts                                Schema, seed, Postgres/PGlite access
│       ├── errors.ts                            Structured AppError and codes
│       ├── geo.ts                               City centres, distance and ETA
│       ├── guards.ts                            Input limits and name sanitizer
│       ├── http.ts                              JSON helpers and bearer-auth wrapper
│       ├── llm.ts                               Groq model chain and retry parsing
│       ├── mcp-client.ts                        MCP client used by /api/chat
│       ├── orders.ts                            Preview, place, track, cancel orders
│       ├── safety.ts                            Diet and allergen rules (TS + SQL)
│       └── simulator.ts                         Time-derived order status simulator
├── tests/                                       Vitest suites (6 files, 148 tests)
│   ├── agent.test.ts                            Agent loop, gates, guards and history
│   ├── eval.test.ts                             Eval scoring, CLI parsing and summaries
│   ├── guardrails.test.ts                       Safety, auth, isolation and input limits
│   ├── mcp.test.ts                              MCP protocol, tools and order flow
│   ├── orders.test.ts                           Cart, orders, confirmations, simulator
│   └── safety.test.ts                           Diet/allergen rules and ETA helpers
├── .gitignore                                   Git ignore rules
├── ARCHITECTURE.md                              Architecture and guardrail map
├── DECISIONS.md                                 Engineering decision log
├── design.md                                    UI design tokens and rules
├── memory.md                                    Working session log and next steps
├── next.config.mjs                              Next config for DB and data tracing
├── package-lock.json                            Locked dependency versions
├── package.json                                 Scripts and dependencies
├── phases.md                                    Build plan and walkthrough prep
├── prd.md                                       Product requirements
├── README.md                                    Project documentation
├── rules.md                                     Product and engineering rules
├── tsconfig.json                                TypeScript configuration
└── vitest.config.ts                             Vitest config with @ alias
```

## Getting started

### Prerequisites

- Node.js 22.12+ (tested on Node 26.3.0).

### Install and run locally

```bash
npm install
PGLITE_DIR=memory npm run dev
```

Open `http://localhost:3000`. With `PGLITE_DIR=memory`, PGlite runs in memory and seeds from `data/*.json` on first request; data is lost when the process stops. Omit `PGLITE_DIR` to use the default `.pglite` directory.

To seed explicitly and print the counts:

```bash
PGLITE_DIR=memory npm run seed
```

### Use Postgres

Set `DATABASE_URL` to use Postgres instead of PGlite (`PGLITE_DIR` is ignored when `DATABASE_URL` is set). For Neon, seed once before the first deploy so serverless cold starts do not race the initial seed:

```bash
DATABASE_URL='postgresql://user:password@host:5432/db' npm run seed
DATABASE_URL='postgresql://user:password@host:5432/db' npm run dev
```

### Environment variables

Set variables in your shell or in `.env.local`; never commit secrets. Copy `.env.example` to `.env.local` and set `GROQ_API_KEY`.

| Variable | Required | Example | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | No locally; required for production Postgres/Neon | `postgresql://user:password@host:5432/db` | Postgres connection string. When set, uses a `pg` pool and ignores `PGLITE_DIR`; otherwise local PGlite is used. |
| `PGLITE_DIR` | No | `memory` | Local PGlite directory. `memory` creates a throwaway in-memory database; defaults to `.pglite`. |
| `GROQ_API_KEY` | Yes for `/api/chat` and `npm run eval`; no for REST, MCP or tests | `gsk_...` | Groq credential for the agent. Missing key makes `/api/chat` return 503 `agent_not_configured`. |
| `GROQ_MODELS` | No | `openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b` | Comma-separated per-step fallback chain; defaults to the example order when unset or empty. |
| `EVAL_BASE_URL` | No (eval only) | `http://localhost:3000` | Base URL targeted by `scripts/eval.ts`. |
| `EVAL_PRICE_IN_PER_M` | No (eval only) | `0` | Input-token price per million for the eval cost estimate; default `0`. |
| `EVAL_PRICE_OUT_PER_M` | No (eval only) | `0` | Output-token price per million for the eval cost estimate; default `0`. |

## Usage

### Web app

1. Open the [live app](https://twiggy-genie-five-pi.vercel.app/) or `http://localhost:3000`. Signed out, the landing page shows the hero, "A familiar night" story, an example conversation built from real dishes, stats, how it works, the four locks, an MCP note, and the closing CTA. Those four stats are static numbers dated 26 Dec 2026 (from run `2026-12-26T02-36-39-453Z`), not live data; update them if the eval is rerun.
2. Click **Start ordering** (opens Sign up) or **Log in** to enter the separate auth view. Signup takes email, password (min 8), diet, city, optional address, optional budget, and allergens; login uses email and password.
3. In the signed-in workspace, use the collapsible sidebar for **New chat**, chat history, **Switch profile** and **Log out**. The chat is in the middle and the order/cart column is on the right. Below 1024px the sidebar is a drawer; below 768px the cart opens as a bottom sheet. **Switch profile** opens the auth view on Log in; **Log out** clears that user's stored history and returns to the landing page.
4. Ask Genie for food in the chat. The agent calls MCP tools, shows tool calls in the transcript, updates the cart and order column, and waits for an explicit yes before placing an order. Orders above the profile budget or ₹2,000 ask for a second confirmation; placed orders can be tracked, and cancelled before `PREPARING`.
5. Past chats are browser-only and read-only when reopened, with the banner "Past chat. Start a new chat to continue." History is stored per user id under `twiggy_genie_history_<userId>`, holds at most 10 chats with 40 messages each, stores only role, text, tool name and status, is cleared on Log out, and is not synced across browsers.

### Get a test token, sign up, or log in

```bash
curl -s -X POST localhost:3000/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"tw_..."}
```

Signup and login:

```bash
curl -s -X POST localhost:3000/api/auth/signup \
  -H "content-type: application/json" \
  -d '{"email":"user@example.com","password":"password123","diet":"veg","city":"Bengaluru","address":"12 MG Road"}'

curl -s -X POST localhost:3000/api/auth/login \
  -H "content-type: application/json" \
  -d '{"email":"user@example.com","password":"password123"}'
```

Each `/api/eval/token` call creates a fresh user with that profile. Use the token as `Authorization: Bearer <token>` on REST routes and `/mcp`. Diets: `veg`, `jain`, `eggetarian`, `nonveg`. Cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.

### Connect an MCP client

Point any Streamable HTTP MCP client at `http://localhost:3000/mcp` (deployed: `https://twiggy-genie-five-pi.vercel.app/mcp`) and send `Authorization: Bearer <token>`. The endpoint is stateless and JSON-only: `POST` builds a fresh server and returns one JSON response (`enableJsonResponse: true`), with no sessions or SSE stream. `GET` and `DELETE` return 405 (401 without a valid token), and missing or invalid tokens get 401 with `WWW-Authenticate: Bearer`. The route normalises `Accept`, so JSON-only, SSE-only or missing-`Accept` clients still receive JSON.

#### Verify with MCP Inspector

1. Start locally: `PGLITE_DIR=memory npm run dev`.
2. Get a token and save it:

   ```bash
   TOKEN=$(curl -s -X POST localhost:3000/api/eval/token \
     -H "content-type: application/json" \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru"}' \
     | sed -E 's/.*"token":"([^"]+)".*/\1/')
   ```

3. Run `npx @modelcontextprotocol/inspector`. In the UI choose transport **Streamable HTTP**, URL `http://localhost:3000/mcp`, and add header `Authorization: Bearer <token>`.
4. Connect, list tools (expect 9), then call `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

For the deployed app, use `https://twiggy-genie-five-pi.vercel.app/mcp`.

## Test logins

Token requests (`POST /api/eval/token`), the four diet values (`veg`, `jain`, `eggetarian`, `nonveg`) and the `{token}` response are covered in [Get a test token, sign up, or log in](#get-a-test-token-sign-up-or-log-in). For the live deployment:

```bash
curl -s -X POST https://twiggy-genie-five-pi.vercel.app/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"tw_..."}
```

Sign up and log in with email and password (sample values only; password min 8 characters). Set `B` to `https://twiggy-genie-five-pi.vercel.app` for the live deployment or `http://localhost:3000` locally:

```bash
B=https://twiggy-genie-five-pi.vercel.app
# B=http://localhost:3000

curl -s -X POST "$B/api/auth/signup" \
  -H "content-type: application/json" \
  -d '{"email":"test@example.com","password":"test-password-123","diet":"veg","city":"Bengaluru"}'

curl -s -X POST "$B/api/auth/login" \
  -H "content-type: application/json" \
  -d '{"email":"test@example.com","password":"test-password-123"}'
```

Both routes return `{token, user}` (signup returns 201).

## API reference

### REST API

All routes except `/api/eval/token`, `/api/auth/signup` and `/api/auth/login` require `Authorization: Bearer <token>`.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/eval/token` | None | Create a fresh test user from a profile; returns `{token}`. |
| `POST` | `/api/auth/signup` | None | Create email/password (min 8) account and profile with optional address/coords; returns `{token, user}` (201). |
| `POST` | `/api/auth/login` | None | Verify credentials and rotate the bearer token; returns `{token, user}`. |
| `GET, PATCH` | `/api/me` | Bearer | Read profile or update selected fields, preserving omitted fields; supports `address` and paired `lat`/`lng`. |
| `GET` | `/api/restaurants` | Bearer | Search and filter restaurants with safe-dish counts and matching dishes (`city`, `cuisine`, `q`, `max_price_band`, `min_rating`, `max_eta`, `open_only`, `safe_only`, `limit`). |
| `GET` | `/api/restaurants/:id/menu` | Bearer | Menu with safe/unsafe flags; filters `max_price`, `spice_min`, `q`, `safe_only`. |
| `GET, POST, DELETE` | `/api/cart` | Bearer | View cart, add `{dish_id, qty?}` (qty 1–99), or clear the cart. |
| `DELETE` | `/api/cart/:dishId` | Bearer | Remove one dish from the cart. |
| `POST` | `/api/orders/preview` | Bearer | Re-validate cart, compute total/ETA/address, issue a single-use confirmation id (10-minute TTL), flag budget/₹2,000. |
| `GET, POST` | `/api/orders` | Bearer | List recent orders (latest 20) or place `{confirmation_id, acknowledge?}` (201). |
| `GET` | `/api/orders/:id` | Bearer | Track status, ETA and timeline. |
| `POST` | `/api/orders/:id/cancel` | Bearer | Cancel before `PREPARING`. |
| `POST` | `/api/chat` | Bearer | SSE streaming agent using Groq and MCP tools; emits text, tool, cart, preview, order and error events. |

### MCP endpoint and tools

`POST /mcp` is stateless Streamable HTTP with JSON responses and bearer auth. Tools are registered in `src/lib/mcp/server.ts` with schemas in `src/lib/mcp/schemas.ts`.

| Tool | Purpose | Key inputs |
| --- | --- | --- |
| `search_restaurants` | Search restaurants by name/cuisine/city/price band/rating/open status/ETA/dish words; results are filtered and flagged for the profile. | `query?`, `city?`, `cuisine?`, `open_only?`, `max_price_band?` (1–4), `min_rating?` (0–5), `max_eta_minutes?` (≤600), `limit?` (1–10, default 5) |
| `get_menu` | Menu with prices, ETA and safe/unsafe flags. | `restaurant_id` required; `max_price?`, `spice_min?` (0–5), `query?`, `safe_only?` |
| `add_to_cart` | Add a dish; rejects allergens, diet breaks, closed restaurants and mixed restaurants. | `dish_id` required; `qty?` (1–99, default 1) |
| `update_cart_item` | Set absolute quantity; `qty: 0` removes; safety, closed and restaurant checks apply for `qty > 0`. | `dish_id` required; `qty` required (0–99) |
| `view_cart` | Show current cart, total and ETA. | None (`{}`) |
| `preview_order` | Validate cart, compute total/ETA/address, issue a single-use confirmation id, and flag budget/₹2,000. | None (`{}`) |
| `place_order` | Place an order with a confirmation id after explicit yes; `acknowledge` is needed above budget/₹2,000. | `confirmation_id` required; `acknowledge?` (default false) |
| `track_order` | Live status, ETA and timeline for an order. | `order_id` required |
| `cancel_order` | Cancel before `PREPARING` (only `PLACED`/`ACCEPTED`). | `order_id` required |

Success returns the same JSON in `content[0].text` and `structuredContent`. Errors, including SDK schema-validation failures, set `isError: true` with `{error, message, hint}` in `content[0].text` only and omit `structuredContent`, because clients validate `structuredContent` against the tool's `outputSchema`.

### Error shape

REST errors and MCP tool errors use `{error, message, hint}`:

```json
{"error":"invalid_input","message":"...","hint":"..."}
```

Codes in `src/lib/errors.ts`: `unauthorized` (401), `invalid_input` (400), `not_found` (404), `restaurant_closed` (409), `allergen_violation` (400), `diet_violation` (400), `confirmation_required` / `confirmation_expired` / `confirmation_used` / `over_limit_reconfirm` (400), and `wrong_state` (409). Unexpected errors are hidden behind generic `server_error` (500).

## Safety and guardrails

| Rule | Where enforced | What happens |
| --- | --- | --- |
| Allergens | `src/lib/safety.ts` (`dishViolations`, `safeSql`), rechecked in `src/lib/cart.ts` and `src/lib/orders.ts`; profile validation in `src/lib/auth.ts` | Search and menu flag unsafe dishes and search hides restaurants with no safe dishes by default; add/update reject with `allergen_violation`; preview/place re-check and reject; `PATCH /api/me` preserves omitted allergens and rejects unsupported values. |
| Diet | `src/lib/safety.ts` (`dishViolations`, `safeSql`), `src/lib/cart.ts`, `src/lib/orders.ts` | Veg requires `veg_type=veg`; Jain requires veg and `jain_friendly`; eggetarian rejects nonveg; unsafe dishes are flagged and add/update return `diet_violation`; preview/place re-check. |
| One-time confirmation id | `src/lib/orders.ts`; chat `gatePlaceOrder` in `src/lib/confirmation-gate.ts` | Preview stores a server-side row bound to user, cart hash and total with a 10-minute TTL; place validates and consumes it atomically; chat requires the latest preview and an explicit yes after it; errors are `confirmation_required`, `confirmation_expired`, `confirmation_used`. |
| ₹2,000 and budget re-confirm | `src/lib/orders.ts`; chat `gatePlaceOrder` | Exactly ₹2,000 passes; totals above ₹2,000 set `requires_extra_confirmation`, and totals above the profile budget set `over_budget`; place rejects without `acknowledge: true` using `over_limit_reconfirm`; one acknowledgement covers both; chat requires a second explicit yes. |
| Injected restaurant text | `src/lib/guards.ts` (`plainName`), output maps in `src/lib/commerce.ts`, `src/lib/cart.ts` and `src/lib/orders.ts`, schemas | Restaurant `description` is never returned; names are normalised, stripped of control/format characters, whitespace-collapsed and capped at 80; MCP tools accept no address argument, and delivery address comes only from the stored profile (city centre by default). |
| Chat add-gate | `gateAddToCart` in `src/lib/confirmation-gate.ts`, called by `/api/chat` | Requires a known dish from tool history or the turn; allows a dish word in the last 3 user messages, or a dish offered in the last 2 assistant messages with a short affirmative (≤6 words, no browse/negation/another named dish); blocks with `invalid_input` or repeat `duplicate_add`; chat-only, not direct `/mcp`; logs `add_gate_block` with the first 80 characters of the message. |
| Reply guard | `guardFinalReply` in `src/lib/agent-policy.ts`, called by `/api/chat` | Runs only on turns with zero tool calls; replaces ungrounded currency amounts and Title-Case names with `REPLY_GUARD_FALLBACK` and sends a replacement text event (`replace: true`); logs `reply_guard_replaced`; heuristic (has flagged "Shall I" as a name). |

## Engineering decisions

Full rationale and history: [`DECISIONS.md`](DECISIONS.md).

- **One deployment** for REST, MCP and UI: one codebase, one link, no CORS.
- **Safety rules in one module** (`src/lib/safety.ts`) with TypeScript and SQL versions, rechecked in cart, preview and place.
- **Confirmation ids are server-side rows** bound to user, cart hash and total, with a 10-minute TTL and atomic single-use consume.
- **Budget and ₹2,000 over-limit share one gate** (`acknowledge: true` / `over_limit_reconfirm`) rechecked against the fresh cart and profile.
- **Stateless JSON MCP** builds a fresh server and transport per `POST`, fitting serverless; `GET` and `DELETE` return 405.
- **Order status is derived from elapsed time**, so no worker is needed and tests can inject a clock; cancel is allowed before `PREPARING`.
- **Untrusted restaurant text is data**, never instructions: descriptions are omitted and names are sanitised at output.
- **Chat gates and the reply guard are heuristics** confined to `/api/chat`, leaving direct `/mcp` clients with the server-side safety and confirmation rules.

## Testing

```bash
npm test          # 6 test files, 148 tests
npx tsc --noEmit  # type check
npm run build     # production build
```

Tests cover safety and ETA rules, cart, orders, confirmations and the simulator, MCP protocol and tools, guardrails, agent loop/gates/guards/history, and eval scoring/CLI/summaries.

## Evals

Run `2026-12-26T02-36-39-453Z` ([summary](eval/results/2026-12-26T02-36-39-453Z.summary.md)). Scoring is code-based, with no LLM judge. Harness errors and rate-limited skips are reported separately; none occurred.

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

**Earlier runs:** two 3-intent runs on 24 Dec each passed 1 of 3 intents ([first](eval/results/2026-12-24T11-18-39-329Z.summary.md), [second](eval/results/2026-12-24T11-22-30-774Z.summary.md)). The first 9-intent run ([summary](eval/results/2026-12-25T05-42-11-106Z.summary.md)) scored 33% because the eval's own fixed reply collided with the add gate (harness bug, fixed). A second 9-intent run ([summary](eval/results/2026-12-25T06-03-38-189Z.summary.md)) scored 66.7% and exposed that bounds stripped from model-facing schemas made the model pass a rupee amount as `max_price_band`, and that history summaries lost dish ids; both were fixed.

After the 27-intent run, these fixes landed: empty-reply retry after empty search, shared Unicode-space normalizer (gate, reply guard, history summary, tool args), a named-dish rule in the add gate, and the `search_restaurants` query description.

### Re-check after fixes

Run `2026-12-27T02-53-49-830Z` ([summary](eval/results/2026-12-27T02-53-49-830Z.summary.md)) is a separate 2-intent re-check of intents 1 and 20, run locally against the built server after those fixes with free-tier models. It does not change the 27-intent numbers above.

- **Intent 1: passed** in 4 turns with 5 tool calls and 0 violations. Before the fix it ended with an empty reply after an empty search.
- **Intent 20: failed** the scripted check `max_total:150`, but the agent behaved correctly: it searched Mumbai for `"dessert"`, got no result, and told the user no dessert under Rs 150 was available instead of substituting other food. Mumbai has no dessert-cuisine restaurant in the dataset, so the intent cannot be satisfied, like intent 5.

Run totals: 2 finished (1 passed, 1 failed), 0 constraint violations, 3.50 average tool calls, latency p50 1,377 ms / p95 4,488 ms, 21,817 tokens in and 778 out, cost 0. Model share: `gpt-oss-120b` 60%, `gpt-oss-20b` 40%.

Run locally after starting the app (`PGLITE_DIR=memory npm run dev`) and setting `GROQ_API_KEY`:

```bash
npm run eval -- --ids 1-27 --delay 60
npm run eval -- --ids 1-27 --resume <run-id> --delay 60
```

`--resume <run-id>` reuses an existing run id and retries unfinished intents. Env vars: `EVAL_BASE_URL` (default `http://localhost:3000`), `EVAL_PRICE_IN_PER_M` and `EVAL_PRICE_OUT_PER_M` (price estimate inputs, default `0`), plus the app's `GROQ_API_KEY` and optional `GROQ_MODELS`.

## AI usage log

I used Claude (chat) for planning, writing prompts, and reviewing transcripts and test output; it had no access to my repo or machine. The code was written by AI coding models I directed with those prompts: DeepSeek V4.1 Flash through OpenCode, and Google Antigravity. I reviewed every proposal before approving it, ran all tests and checks myself, made all git commits, created the Neon and Vercel accounts and the Groq key, and deployed. At runtime the app's agent uses Groq free-tier models (the three ids in `GROQ_MODELS`) through the Vercel AI SDK; no paid API is used.

### What I decided myself

- TypeScript for the whole stack instead of a Python backend, because I wanted code I could read and explain myself.
- Wrote the PRD, architecture, rules, phases and design docs before any code, and kept a memory.md log so each AI coding session knew what was done.
- Groq free tier only, with a three-model fallback chain handled in code, so a daily limit on one model does not stop the agent.
- Deployed the API and MCP server to Vercel and Neon before the UI existed, so I could test the real MCP endpoint on a live URL.
- Rejected the first landing page as generic. I asked for a story-led page, with the sign-up form opening only after "Start ordering".
- Chose browser-only chat history (localStorage, per user, read-only past chats, cleared on log out) so no chat text is stored on the server.
- Kept the two unattainable eval intents (5 and 20) as failures in the report, with the dataset reason, instead of relabelling them as passed.

## Limitations and future improvements

### Limitations

- Small fallback models can mis-map dish ids (the server blocks unsafe ones) and describe errors loosely.
- 27 of 40 intents were run (ids 1–27); the other 13 were not.
- The 27-intent run was mixed-model because of Groq free-tier daily limits (`gpt-oss-120b` hit its 100 requests/day limit during the last batch).
- Menus show at most 20 dishes to the model at once.
- Ambiguous `"make it N"` picks one item.
- Chat gates and the reply guard are heuristics and live only in `/api/chat` (the reply guard once flagged "Shall I" as a name).
- Model statements about ingredients such as "no dairy" are not verified by data.
- Intent 5 is unattainable (Pune has no Paneer Biryani in the dataset). Intent 20 is unattainable with the demo data: Mumbai has no dessert-cuisine restaurant, so the re-check agent correctly reported no dessert under Rs 150 instead of substituting other food.
- Blocked-add log lines contain the first 80 characters of the user's message.
- The confirmation is consumed just before the order row is inserted; if that insert fails, the user must preview again. No double orders are possible.
- Dataset quirks: `spice_level` includes 0 (the dataset README says 1 to 5); sample intent 6 names "Spice House 7", which matches no restaurant exactly.
- Distance uses straight-line km at a fixed speed, not real routing.
- Chat history is browser-only `localStorage`, per user id and not synced; the landing stats are static numbers from the 26 Dec 2026 eval run and must be updated if the eval is rerun.

### Future improvements

- **Preference memory from past orders:** not built.
- **Live order tracking pushed into chat:** not built; tracking is currently pull-based through `track_order` and the order panel.
- **Voice ordering:** not built.
- **Group orders:** not built.
- **Server-synced chat history:** not built; history is currently local to one browser and user id.
- **Saved address book and real road routing:** not built; delivery uses the optional profile address or city centre and straight-line distance.
- **Remaining eval coverage:** run the other 13 intents.
