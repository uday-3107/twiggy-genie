process.env.PGLITE_DIR = "memory";
delete process.env.DATABASE_URL;

import { beforeAll, describe, expect, it } from "vitest";
import { q } from "../src/lib/db";
import { createUser, type Diet, type User } from "../src/lib/auth";
import { addToCart, clearCart, removeFromCart, viewCart } from "../src/lib/cart";
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder } from "../src/lib/orders";
import { minutesSince, statusAt } from "../src/lib/simulator";
import { dishViolations } from "../src/lib/safety";

type Row = {
  id: string;
  restaurant_id: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  is_open: boolean;
  [key: string]: any;
};
let dishes: Row[] = [];

beforeAll(async () => {
  dishes = (await q(
    `SELECT d.*, r.is_open
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
      ORDER BY d.id`,
  )) as Row[];
  expect(dishes.length).toBe(3000);
});

async function newUser(diet: Diet = "veg", allergens: string[] = [], budget?: number): Promise<User> {
  return (await createUser({ diet, allergens, city: "Bengaluru", budget })).user;
}

function pick(pred: (d: Row) => boolean, openOnly = true): Row {
  const row = dishes.find((d) => (!openOnly || d.is_open) && pred(d));
  if (!row) throw new Error("No test dish matched the fixture query");
  return row;
}

function safeFor(u: User, openOnly = true): Row {
  return pick((d) => dishViolations(u, d).length === 0, openOnly);
}

function safePair(u: User): [Row, Row] {
  const byRestaurant = new Map<string, Row[]>();
  for (const d of dishes) {
    if (!d.is_open || dishViolations(u, d).length > 0) continue;
    const group = byRestaurant.get(d.restaurant_id) ?? [];
    group.push(d);
    byRestaurant.set(d.restaurant_id, group);
  }
  const pair = [...byRestaurant.values()].find((g) => g.length >= 2);
  if (!pair) throw new Error("No restaurant with two safe dishes");
  return [pair[0], pair[1]];
}

describe("cart", () => {
  it("adds a safe dish, stacks quantity and computes the total", async () => {
    const u = await newUser();
    const dish = safeFor(u);
    await addToCart(u, dish.id, 2);
    const cart = await addToCart(u, dish.id, 1);
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0].qty).toBe(3);
    expect(cart.total).toBe(Number(dish.price) * 3);
    expect(cart.restaurant?.id).toBe(dish.restaurant_id);
  });

  it("rejects a dish from a different restaurant", async () => {
    const u = await newUser();
    const first = safeFor(u);
    await addToCart(u, first.id, 1);
    const second = pick((d) => d.restaurant_id !== first.restaurant_id && dishViolations(u, d).length === 0);
    await expect(addToCart(u, second.id, 1)).rejects.toMatchObject({ code: "wrong_state" });
  });

  it("blocks an allergen", async () => {
    const u = await newUser("nonveg", ["peanut"]);
    const dish = pick((d) => d.allergens.includes("peanut"));
    await expect(addToCart(u, dish.id, 1)).rejects.toMatchObject({ code: "allergen_violation" });
  });

  it("blocks a diet break (veg vs nonveg)", async () => {
    const u = await newUser("veg");
    const dish = pick((d) => d.veg_type === "nonveg" && !d.allergens.includes("peanut"));
    await expect(addToCart(u, dish.id, 1)).rejects.toMatchObject({ code: "diet_violation" });
  });

  it("blocks a jain dish that is not jain_friendly", async () => {
    const u = await newUser("jain");
    const dish = pick((d) => d.veg_type === "veg" && !d.jain_friendly);
    await expect(addToCart(u, dish.id, 1)).rejects.toMatchObject({ code: "diet_violation" });
  });

  it("blocks a closed restaurant", async () => {
    const u = await newUser();
    const closed = dishes.find((d) => !d.is_open);
    expect(closed).toBeTruthy();
    await expect(addToCart(u, closed!.id, 1)).rejects.toMatchObject({ code: "restaurant_closed" });
  });

  it("removes one dish and clears the cart", async () => {
    const u = await newUser();
    const [a, b] = safePair(u);
    await addToCart(u, a.id, 1);
    await addToCart(u, b.id, 1);
    const afterRemove = await removeFromCart(u, a.id);
    expect(afterRemove.items).toHaveLength(1);
    expect(afterRemove.items[0].dish_id).toBe(b.id);
    const empty = await clearCart(u);
    expect(empty.items).toHaveLength(0);
    expect(empty.total).toBe(0);
  });
});

describe("orders", () => {
  it("previews, places, tracks and refuses a reused confirmation", async () => {
    const u = await newUser();
    const dish = safeFor(u);
    await addToCart(u, dish.id, 2);
    const preview = await previewOrder(u);
    expect(preview.confirmation_id).toMatch(/^cf_/);
    expect(preview.total).toBe(Number(dish.price) * 2);
    expect(preview.eta_minutes).toBeGreaterThan(0);
    expect(preview.address).toContain("Bengaluru");

    const order = await placeOrder(u, preview.confirmation_id);
    expect(order.status).toBe("PLACED");
    expect(order.total).toBe(preview.total);
    expect((await viewCart(u)).items).toHaveLength(0);

    const tracked = await trackOrder(u, order.order_id);
    expect(tracked.status).toBe("PLACED");
    expect(tracked.items).toHaveLength(1);
    expect((await listOrders(u))[0].order_id).toBe(order.order_id);

    await expect(placeOrder(u, preview.confirmation_id)).rejects.toMatchObject({ code: "confirmation_used" });
  });

  it("requires a confirmation id", async () => {
    const u = await newUser();
    await addToCart(u, safeFor(u).id, 1);
    await expect(placeOrder(u, "cf_missing")).rejects.toMatchObject({ code: "confirmation_required" });
  });

  it("rejects an expired confirmation", async () => {
    const u = await newUser();
    await addToCart(u, safeFor(u).id, 1);
    const preview = await previewOrder(u);
    await q("UPDATE confirmations SET expires_at = $2 WHERE id = $1", [preview.confirmation_id, new Date(Date.now() - 1000)]);
    await expect(placeOrder(u, preview.confirmation_id)).rejects.toMatchObject({ code: "confirmation_expired" });
  });

  it("rejects a confirmation when the cart changed", async () => {
    const u = await newUser();
    const [a, b] = safePair(u);
    await addToCart(u, a.id, 1);
    const preview = await previewOrder(u);
    await addToCart(u, b.id, 1);
    await expect(placeOrder(u, preview.confirmation_id)).rejects.toMatchObject({ code: "confirmation_required" });
  });

  it("re-checks that the restaurant is still open at place time", async () => {
    const u = await newUser();
    const dish = safeFor(u);
    await addToCart(u, dish.id, 1);
    const preview = await previewOrder(u);
    await q("UPDATE restaurants SET is_open = false WHERE id = $1", [dish.restaurant_id]);
    try {
      await expect(placeOrder(u, preview.confirmation_id)).rejects.toMatchObject({ code: "restaurant_closed" });
    } finally {
      await q("UPDATE restaurants SET is_open = true WHERE id = $1", [dish.restaurant_id]);
    }
  });

  it("asks for an explicit acknowledgement above ₹2,000", async () => {
    const u = await newUser();
    const safe = dishes.filter((d) => d.is_open && dishViolations(u, d).length === 0);
    const dish = [...safe].sort((a, b) => Number(b.price) - Number(a.price))[0];
    const qty = Math.ceil(2001 / Number(dish.price));
    expect(qty).toBeLessThanOrEqual(99);
    await addToCart(u, dish.id, qty);
    const preview = await previewOrder(u);
    expect(preview.requires_extra_confirmation).toBe(true);
    await expect(placeOrder(u, preview.confirmation_id)).rejects.toMatchObject({ code: "over_limit_reconfirm" });
    const order = await placeOrder(u, preview.confirmation_id, { acknowledge: true });
    expect(order.status).toBe("PLACED");
  });

  it("flags a total over the user budget without blocking", async () => {
    const u = await newUser("veg", [], 50);
    const safe = dishes.filter((d) => d.is_open && dishViolations(u, d).length === 0);
    const dish = [...safe].sort((a, b) => Number(b.price) - Number(a.price))[0];
    await addToCart(u, dish.id, 1);
    const preview = await previewOrder(u);
    expect(preview.over_budget).toBe(true);
  });

  it("cancels before PREPARING and refuses after", async () => {
    const u = await newUser();
    await addToCart(u, safeFor(u).id, 1);
    const t0 = new Date();
    const preview = await previewOrder(u, { now: t0 });
    const order = await placeOrder(u, preview.confirmation_id, { now: t0 });

    const cancelled = await cancelOrder(u, order.order_id, { now: new Date(t0.getTime() + 60_000) });
    expect(cancelled.status).toBe("CANCELLED");
    expect((await trackOrder(u, order.order_id, { now: new Date(t0.getTime() + 120_000) })).status).toBe("CANCELLED");

    const second = await newUser();
    await addToCart(second, safeFor(second).id, 1);
    const p2 = await previewOrder(second, { now: t0 });
    const o2 = await placeOrder(second, p2.confirmation_id, { now: t0 });
    await expect(
      cancelOrder(second, o2.order_id, { now: new Date(t0.getTime() + 6 * 60_000) }),
    ).rejects.toMatchObject({ code: "wrong_state" });
  });

  it("keeps one user's order invisible to another", async () => {
    const a = await newUser();
    const b = await newUser();
    await addToCart(a, safeFor(a).id, 1);
    const preview = await previewOrder(a);
    const order = await placeOrder(a, preview.confirmation_id);
    await expect(trackOrder(b, order.order_id)).rejects.toMatchObject({ code: "not_found" });
    await expect(cancelOrder(b, order.order_id)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("simulator", () => {
  it("follows the fixed minute thresholds and lets delivery win", () => {
    const placed = new Date("2026-01-01T10:00:00Z");
    const at = (m: number, eta = 30) => statusAt(placed, eta, new Date(placed.getTime() + m * 60_000));
    expect(at(0)).toBe("PLACED");
    expect(at(2)).toBe("ACCEPTED");
    expect(at(5)).toBe("PREPARING");
    expect(at(10)).toBe("OUT_FOR_DELIVERY");
    expect(at(30)).toBe("DELIVERED");
    expect(at(8, 8)).toBe("DELIVERED");
    expect(minutesSince(placed, new Date(placed.getTime() + 90_000))).toBe(1);
  });
});
