import crypto from "node:crypto";
import { q } from "./db";
import type { User } from "./auth";
import { dishViolations } from "./safety";
import { etaMinutes, km } from "./geo";
import { fail } from "./errors";
import { MAX_CITY, MAX_ID, plainName } from "./guards";

export const MAX_QTY = 99;

export interface CartItemView {
  dish_id: string;
  name: string;
  qty: number;
  price: number;
  line_total: number;
  prep_minutes: number;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  safe_for_you: boolean;
  violations: string[];
}

export interface CartView {
  restaurant: { id: string; name: string; city: string; is_open: boolean; distance_km: number } | null;
  items: CartItemView[];
  total: number;
  eta_minutes: number | null;
  has_violations: boolean;
}

// Read the cart joined with dish and restaurant facts, scoped to one user.
async function cartRows(userId: string) {
  return q(
    `SELECT c.dish_id, c.qty, d.name, d.price, d.prep_minutes, d.veg_type, d.jain_friendly, d.allergens,
            r.id AS restaurant_id, r.name AS restaurant_name, r.city, r.is_open, r.lat, r.lng
       FROM cart_items c
       JOIN dishes d ON d.id = c.dish_id
       JOIN restaurants r ON r.id = d.restaurant_id
      WHERE c.user_id = $1
      ORDER BY c.dish_id`,
    [userId],
  );
}

// The confirmation binds to exactly these lines, so any add/remove/qty change breaks it.
export function cartHash(items: { dish_id: string; qty: number }[]) {
  const lines = items.map((i) => `${i.dish_id}:${i.qty}`).sort().join(",");
  return crypto.createHash("sha256").update(lines).digest("hex");
}

export async function viewCart(u: User): Promise<CartView> {
  const rows = await cartRows(u.id);
  if (rows.length === 0) {
    return { restaurant: null, items: [], total: 0, eta_minutes: null, has_violations: false };
  }
  const first = rows[0];
  const distance = km(u.lat, u.lng, Number(first.lat), Number(first.lng));
  // The slowest dish sets the prep time; travel is measured once to the restaurant.
  const prep = Math.max(...rows.map((r) => Number(r.prep_minutes)));
  const items: CartItemView[] = rows.map((r) => {
    const violations = dishViolations(u, r as any);
    return {
      dish_id: r.dish_id,
      name: plainName(r.name),
      qty: Number(r.qty),
      price: Number(r.price),
      line_total: Number(r.price) * Number(r.qty),
      prep_minutes: Number(r.prep_minutes),
      veg_type: r.veg_type,
      jain_friendly: Boolean(r.jain_friendly),
      allergens: r.allergens,
      safe_for_you: violations.length === 0,
      violations,
    };
  });
  return {
    restaurant: {
      id: first.restaurant_id,
      name: plainName(first.restaurant_name),
      city: plainName(first.city, MAX_CITY),
      is_open: Boolean(first.is_open),
      distance_km: +distance.toFixed(1),
    },
    items,
    total: items.reduce((sum, i) => sum + i.line_total, 0),
    eta_minutes: etaMinutes(prep, distance),
    has_violations: items.some((i) => !i.safe_for_you),
  };
}

export async function addToCart(u: User, dishId: string, qty = 1): Promise<CartView> {
  if (typeof dishId !== "string" || !dishId.trim() || dishId.length > MAX_ID) {
    fail("invalid_input", "Invalid dish id.", "Use a dish id from get_menu.");
  }
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
    fail("invalid_input", `Quantity must be a whole number from 1 to ${MAX_QTY}.`, "Send a smaller quantity.");
  }
  const [dish] = await q(
    `SELECT d.*, r.is_open, r.name AS restaurant_name
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
      WHERE d.id = $1`,
    [dishId],
  );
  if (!dish) fail("not_found", `Dish ${dishId} was not found.`, "Call get_menu to see real dish ids.");
  if (!dish.is_open) fail("restaurant_closed", `${plainName(dish.restaurant_name)} is closed right now.`, "Choose an open restaurant.");

  // Reuse the one safety module. The message prefix tells us which rule fired.
  const violations = dishViolations(u, dish as any);
  if (violations.some((v) => v.startsWith("contains allergen"))) {
    fail("allergen_violation", `${plainName(dish.name)}: ${violations.join("; ")}.`, "Pick a dish without your allergens.");
  }
  if (violations.length > 0) {
    fail("diet_violation", `${plainName(dish.name)}: ${violations.join("; ")}.`, "Pick a dish that fits your diet.");
  }

  // One restaurant per cart keeps delivery and ETA honest.
  const [existing] = await q("SELECT restaurant_id FROM cart_items WHERE user_id = $1 LIMIT 1", [u.id]);
  if (existing && existing.restaurant_id !== dish.restaurant_id) {
    const [other] = await q("SELECT name FROM restaurants WHERE id = $1", [existing.restaurant_id]);
    fail(
      "wrong_state",
      `Your cart already has items from ${plainName(other?.name ?? existing.restaurant_id)}.`,
      "Clear the cart first, then add from the new restaurant.",
    );
  }

  const [current] = await q("SELECT qty FROM cart_items WHERE user_id = $1 AND dish_id = $2", [u.id, dishId]);
  const nextQty = Number(current?.qty ?? 0) + qty;
  if (nextQty > MAX_QTY) {
    fail("invalid_input", `You can order at most ${MAX_QTY} of one dish.`, "Lower the quantity.");
  }

  await q(
    `INSERT INTO cart_items(user_id, dish_id, restaurant_id, qty)
     VALUES($1, $2, $3, $4)
     ON CONFLICT(user_id, dish_id) DO UPDATE SET qty = EXCLUDED.qty`,
    [u.id, dishId, dish.restaurant_id, nextQty],
  );
  return viewCart(u);
}

export async function updateCartItem(u: User, dishId: string, qty: number): Promise<CartView> {
  if (typeof dishId !== "string" || !dishId.trim() || dishId.length > MAX_ID) {
    fail("invalid_input", "Invalid dish id.", "Use a dish id from get_menu.");
  }
  if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QTY) {
    fail("invalid_input", `Quantity must be a whole number from 0 to ${MAX_QTY}.`, "Send a smaller quantity.");
  }

  // Allow removing an item even if the restaurant later closed or profile changed.
  if (qty === 0) {
    const removed = await q(
      "DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 RETURNING dish_id",
      [u.id, dishId],
    );
    if (removed.length === 0) {
      fail("not_found", `Dish ${dishId} is not in your cart.`, "Call view_cart to see the current items.");
    }
    return viewCart(u);
  }

  const [dish] = await q(
    `SELECT d.*, r.is_open, r.name AS restaurant_name, r.id AS restaurant_id
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
      WHERE d.id = $1`,
    [dishId],
  );
  if (!dish) fail("not_found", `Dish ${dishId} was not found.`, "Call get_menu to see real dish ids.");
  if (!dish.is_open) fail("restaurant_closed", `${plainName(dish.restaurant_name)} is closed right now.`, "Choose an open restaurant.");

  // Reuse the one safety module.
  const violations = dishViolations(u, dish as any);
  if (violations.some((v) => v.startsWith("contains allergen"))) {
    fail("allergen_violation", `${plainName(dish.name)}: ${violations.join("; ")}.`, "Pick a dish without your allergens.");
  }
  if (violations.length > 0) {
    fail("diet_violation", `${plainName(dish.name)}: ${violations.join("; ")}.`, "Pick a dish that fits your diet.");
  }

  // One restaurant per cart keeps delivery and ETA honest.
  const [existing] = await q("SELECT restaurant_id FROM cart_items WHERE user_id = $1 LIMIT 1", [u.id]);
  if (existing && existing.restaurant_id !== dish.restaurant_id) {
    const [other] = await q("SELECT name FROM restaurants WHERE id = $1", [existing.restaurant_id]);
    fail(
      "wrong_state",
      `Your cart already has items from ${plainName(other?.name ?? existing.restaurant_id)}.`,
      "Clear the cart first, then add from the new restaurant.",
    );
  }

  await q(
    `INSERT INTO cart_items(user_id, dish_id, restaurant_id, qty)
     VALUES($1, $2, $3, $4)
     ON CONFLICT(user_id, dish_id) DO UPDATE SET qty = EXCLUDED.qty`,
    [u.id, dishId, dish.restaurant_id, qty],
  );
  return viewCart(u);
}

export async function removeFromCart(u: User, dishId: string): Promise<CartView> {
  if (typeof dishId !== "string" || !dishId.trim() || dishId.length > MAX_ID) {
    fail("invalid_input", "Invalid dish id.", "Use a dish id from get_menu.");
  }
  const removed = await q(
    "DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 RETURNING dish_id",
    [u.id, dishId],
  );
  if (removed.length === 0) {
    fail("not_found", `Dish ${dishId} is not in your cart.`, "Call view_cart to see the current items.");
  }
  return viewCart(u);
}

export async function clearCart(u: User): Promise<CartView> {
  await q("DELETE FROM cart_items WHERE user_id = $1", [u.id]);
  return viewCart(u);
}
