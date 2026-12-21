# Decisions

- **Single Next.js app** (API + MCP + Genie UI) on Vercel; Postgres via `DATABASE_URL` (Neon), PGlite locally so dev/tests need no external DB.
- **Seed on first boot** from `data/*.json`, ids preserved (R001-R120, D0001-D3000).
- **Token = random secret, stored as sha256**; the same token works for REST and MCP bearer auth.
- **Safety rules live in one module** (`lib/safety.ts`): TS predicate and SQL twin. MCP tools and REST both use it, so the agent cannot bypass it.
- **ETA** = prep minutes + distance/25 km/h travel (min 3), from restaurant lat/lng to the user's address (city centre by default).
- **Search hides restaurants with zero safe dishes** for the user's profile unless `safe_only=false`.
- **Order simulator** (Day 2) is derived from `placed_at` + elapsed time, no background worker, so it works on serverless and is deterministic in tests.
- **Cart ETA** = slowest dish's prep time + travel from the restaurant to the user's lat/lng. Using the slowest dish avoids promising an ETA the kitchen cannot meet.
- **Simulator thresholds** (fixed): `ACCEPTED` at 2 min, `PREPARING` at 5, `OUT_FOR_DELIVERY` at 10, `DELIVERED` at the order's ETA. Delivery wins if the ETA is shorter than a later mark; the timeline drops steps that would fall after delivery. Cancel is allowed only while status is `PLACED` or `ACCEPTED` (before 5 min), per the lifecycle rule.
- **Confirmation id** is a random server-side row (user, cart hash, total, 10-minute expiry). `place_order` checks it, then consumes it with one atomic `UPDATE ... WHERE used_at IS NULL AND expires_at > now AND cart_hash = ...`. Used rows are kept so a retry reports `confirmation_used` instead of "not found". Concurrent places cannot both win.
- **Trade-off: the confirmation is consumed just before order rows are inserted.** There is no multi-statement transaction around the insert, so a rare insert failure leaves a used confirmation and no order; the user previews again. The alternative (insert first, consume later) risks two orders for one confirmation, which is worse. A failure never creates a duplicate order.
- **Order above ₹2,000** is rejected before consumption unless `acknowledge: true`; the user can retry the same confirmation after confirming. Budget only flags `over_budget` in preview (Day 4 handles the agent's question), so the budget rule never silently relaxes a hard limit.
- **Changing city updates lat/lng** in `PATCH /api/me`; otherwise ETA and the default address would stay tied to the old city.
- **Deployment:** Vercel Functions in Singapore (`sin1`) with Neon Postgres in Singapore (`ap-southeast-1`), so DB round trips stay close to both the functions and India. The app reads only `DATABASE_URL`. Neon was seeded once from local (120 restaurants, 3,000 dishes) before the first deploy, so two cold starts cannot race the first-boot seed. Live at https://twiggy-genie-five-pi.vercel.app/.
