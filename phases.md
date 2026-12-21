# Phases

Window: Mon 21 to Sun 27 Dec 2026. Submit by Sat night; Sunday is buffer.

| Phase | Day | Scope | Done when |
|---|---|---|---|
| 0 | Mon 21 | Docs, repo, schema, seed, auth, `/api/eval/token`, search, menu | Token works; filtered search returns results |
| 1 | Tue 22 | Cart, orders, simulator, closed-restaurant rule, tests, first deploy | Full order flow on live URL |
| 2 | Wed 23 | MCP server, 8 tools, schemas, bearer auth, confirmation id | Inspector runs full flow; `place_order` fails without valid id |
| 3 | Thu 24 | Guardrails: allergen, diet, budget, ₹2,000, injection, isolation tests | Trap tests pass |
| 4 | Fri 25 | Genie: streaming, tool trace, cart panel, multi-turn, one clarifying question, "yes" gate | Multi-turn demo works |
| 5 | Sat 26 | Eval script (25+ intents), fix failures, README, ARCHITECTURE.md, G2 memory if time | Real numbers in README |
| 6 | Sun 27 | Buffer, 15-scenario dry run, walkthrough prep, submit | Submitted before evening |

## Cut order if time runs short
1. Bonus features. 2. G3 live tracking. 3. G2 memory. 4. UI polish. Never cut guardrails, evals or tests.

## Walkthrough prep (50% of score)
Be ready to explain: why the confirmation id lives in code; how the agent decides to ask vs act; one eval failure and its fix; any line of the repo.
