import crypto from "node:crypto";
import { q } from "./db";
import type { User } from "./auth";
import { cartHash, viewCart, type CartView } from "./cart";
import { minutesSince, statusAt, timeline, type TrackStatus } from "./simulator";
import { fail } from "./errors";
import { MAX_ID, plainName } from "./guards";

const TTL_MS = 10 * 60 * 1000;
const RE_CONFIRM_ABOVE = 2000;

// Address is user data only. Restaurant text can never set it.
function deliveryAddress(u: User) {
  return u.address?.trim() || `${u.city} city centre`;
}

// Re-check everything at preview and place time, so a profile, restaurant or cart change cannot slip through.
async function assertOrderable(u: User, cart: CartView) {
  if (!cart.restaurant || cart.items.length === 0) {
    fail("wrong_state", "Your cart is empty.", "Add a dish before previewing or placing an order.");
  }
  const restaurants = await q(
    `SELECT DISTINCT d.restaurant_id
       FROM cart_items c JOIN dishes d ON d.id = c.dish_id
      WHERE c.user_id = $1
      LIMIT 2`,
    [u.id],
  );
  if (restaurants.length > 1) {
    fail(
      "wrong_state",
      "Your cart has items from more than one restaurant.",
      "Clear the cart and add dishes from one restaurant only.",
    );
  }
  if (!cart.restaurant.is_open) {
    fail("restaurant_closed", `${plainName(cart.restaurant.name)} is closed right now.`, "Choose an open restaurant.");
  }
  const bad = cart.items.find((i) => !i.safe_for_you);
  if (bad) {
    const allergen = bad.violations.some((v) => v.startsWith("contains allergen"));
    fail(
      allergen ? "allergen_violation" : "diet_violation",
      `${plainName(bad.name)}: ${bad.violations.join("; ")}.`,
      "Remove that dish or update your profile.",
    );
  }
  return cart.restaurant;
}

export async function previewOrder(u: User, opts: { now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const cart = await viewCart(u);
  const restaurant = await assertOrderable(u, cart);
  const id = "cf_" + crypto.randomBytes(18).toString("base64url");
  const expiresAt = new Date(now.getTime() + TTL_MS);
  await q(
    "INSERT INTO confirmations(id, user_id, cart_hash, total, expires_at) VALUES($1, $2, $3, $4, $5)",
    [id, u.id, cartHash(cart.items), cart.total, expiresAt],
  );
  return {
    confirmation_id: id,
    expires_at: expiresAt.toISOString(),
    ttl_seconds: Math.round(TTL_MS / 1000),
    restaurant,
    items: cart.items,
    total: cart.total,
    eta_minutes: cart.eta_minutes,
    address: deliveryAddress(u),
    requires_extra_confirmation: cart.total > RE_CONFIRM_ABOVE,
    over_budget: u.budget != null ? cart.total > u.budget : false,
  };
}

export async function placeOrder(
  u: User,
  confirmationId: string,
  opts: { acknowledge?: boolean; now?: Date } = {},
) {
  const now = opts.now ?? new Date();
  const acknowledge = opts.acknowledge ?? false;
  if (!confirmationId) {
    fail("confirmation_required", "A confirmation id is required.", "Call preview_order, show the summary, then place the order.");
  }
  if (confirmationId.length > MAX_ID) {
    fail("invalid_input", "Invalid confirmation id.", "Call preview_order to get a fresh id.");
  }

  // Check the id before the cart so a used id reports "used", not "empty cart".
  const [confirmation] = await q(
    "SELECT * FROM confirmations WHERE id = $1 AND user_id = $2",
    [confirmationId, u.id],
  );
  if (!confirmation) {
    fail("confirmation_required", "That confirmation id is not valid.", "Call preview_order to get a fresh id.");
  }
  if (confirmation.used_at) {
    fail("confirmation_used", "That confirmation was already used.", "Call preview_order again if you want to order more.");
  }
  if (new Date(confirmation.expires_at).getTime() <= now.getTime()) {
    fail("confirmation_expired", "That confirmation has expired.", "Call preview_order again.");
  }

  const cart = await viewCart(u);
  const restaurant = await assertOrderable(u, cart);
  if (cartHash(cart.items) !== confirmation.cart_hash) {
    fail("confirmation_required", "Your cart changed after the preview.", "Call preview_order again to get a new confirmation.");
  }
  if (Number(confirmation.total) !== cart.total) {
    fail("confirmation_required", "Prices changed after the preview.", "Call preview_order again for an updated total.");
  }

  const overBudget = u.budget != null && cart.total > u.budget;
  const overLimit = cart.total > RE_CONFIRM_ABOVE;
  if (!acknowledge && (overBudget || overLimit)) {
    const message =
      overBudget && overLimit
        ? `The total is above your ₹${u.budget} budget and the ₹${RE_CONFIRM_ABOVE} re-confirmation limit.`
        : overBudget
          ? `The total is above your ₹${u.budget} budget.`
          : `The total is above the ₹${RE_CONFIRM_ABOVE} re-confirmation limit.`;
    fail(
      "over_limit_reconfirm",
      message,
      "Ask the user to confirm the higher amount, then retry with acknowledge=true.",
    );
  }

  // One atomic UPDATE is the single-use gate. Two racing places cannot both win.
  const consumed = await q(
    `UPDATE confirmations SET used_at = $3
      WHERE id = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > $3 AND cart_hash = $4
      RETURNING id`,
    [confirmationId, u.id, now, confirmation.cart_hash],
  );
  if (consumed.length === 0) {
    fail("confirmation_used", "That confirmation is no longer valid.", "Call preview_order again.");
  }

  const orderId = "O" + crypto.randomUUID();
  await q(
    `INSERT INTO orders(id, user_id, restaurant_id, total, eta_minutes, address, lat, lng, placed_at)
     VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [orderId, u.id, restaurant.id, cart.total, cart.eta_minutes ?? 0, deliveryAddress(u), u.lat, u.lng, now],
  );
  for (const item of cart.items) {
    await q(
      "INSERT INTO order_items(order_id, dish_id, name, qty, price) VALUES($1, $2, $3, $4, $5)",
      [orderId, item.dish_id, plainName(item.name), item.qty, item.price],
    );
  }
  await q("DELETE FROM cart_items WHERE user_id = $1", [u.id]);
  return trackOrder(u, orderId, { now });
}

export async function trackOrder(u: User, orderId: string, opts: { now?: Date } = {}) {
  const now = opts.now ?? new Date();
  if (typeof orderId !== "string" || orderId.length > MAX_ID) {
    fail("invalid_input", "Invalid order id.", "Use the order id returned by place_order.");
  }
  const [order] = await q(
    `SELECT o.*, r.name AS restaurant_name
       FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.id = $1 AND o.user_id = $2`,
    [orderId, u.id],
  );
  if (!order) {
    fail("not_found", `Order ${orderId} was not found.`, "Use the order id returned by place_order.");
  }
  const placedAt = new Date(order.placed_at);
  const status: TrackStatus = order.cancelled_at
    ? "CANCELLED"
    : statusAt(placedAt, Number(order.eta_minutes), now);
  const items = await q(
    "SELECT dish_id, name, qty, price FROM order_items WHERE order_id = $1 ORDER BY dish_id",
    [orderId],
  );
  const elapsed = minutesSince(placedAt, now);
  return {
    order_id: order.id,
    status,
    restaurant: { id: order.restaurant_id, name: plainName(order.restaurant_name) },
    items: items.map((i) => ({
      ...i,
      name: plainName(i.name),
      line_total: Number(i.price) * Number(i.qty),
    })),
    total: order.total,
    eta_minutes: order.eta_minutes,
    placed_at: placedAt.toISOString(),
    minutes_elapsed: elapsed,
    minutes_remaining: status === "DELIVERED" || status === "CANCELLED" ? 0 : Math.max(0, Number(order.eta_minutes) - elapsed),
    address: order.address,
    cancelled_at: order.cancelled_at ? new Date(order.cancelled_at).toISOString() : null,
    timeline: timeline(Number(order.eta_minutes)),
  };
}

export async function cancelOrder(u: User, orderId: string, opts: { now?: Date } = {}) {
  const now = opts.now ?? new Date();
  if (typeof orderId !== "string" || orderId.length > MAX_ID) {
    fail("invalid_input", "Invalid order id.", "Use the order id returned by place_order.");
  }
  const [order] = await q(
    "SELECT id, cancelled_at, placed_at, eta_minutes FROM orders WHERE id = $1 AND user_id = $2",
    [orderId, u.id],
  );
  if (!order) {
    fail("not_found", `Order ${orderId} was not found.`, "Use the order id returned by place_order.");
  }
  if (order.cancelled_at) {
    fail("wrong_state", "That order is already cancelled.", "Call track_order to see its status.");
  }
  const status = statusAt(new Date(order.placed_at), Number(order.eta_minutes), now);
  if (status !== "PLACED" && status !== "ACCEPTED") {
    fail(
      "wrong_state",
      `Cannot cancel: the order is already ${status}.`,
      "Cancellation is only possible before the kitchen starts preparing.",
    );
  }
  await q("UPDATE orders SET cancelled_at = $3 WHERE id = $1 AND user_id = $2", [orderId, u.id, now]);
  return trackOrder(u, orderId, { now });
}

export async function listOrders(u: User, opts: { now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const rows = await q(
    `SELECT o.id, o.total, o.eta_minutes, o.placed_at, o.cancelled_at,
            r.id AS restaurant_id, r.name AS restaurant_name,
            (SELECT count(*)::int FROM order_items oi WHERE oi.order_id = o.id) AS items_count
       FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.user_id = $1
      ORDER BY o.placed_at DESC
      LIMIT 20`,
    [u.id],
  );
  return rows.map((o) => ({
    order_id: o.id,
    restaurant: { id: o.restaurant_id, name: plainName(o.restaurant_name) },
    total: o.total,
    items_count: o.items_count,
    status: o.cancelled_at
      ? "CANCELLED"
      : statusAt(new Date(o.placed_at), Number(o.eta_minutes), now),
    placed_at: new Date(o.placed_at).toISOString(),
  }));
}
