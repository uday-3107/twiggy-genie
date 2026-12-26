"use client";

import { useEffect, useState } from "react";
import type { CartItem, CartState, OrderState, PreviewState, Profile } from "@/lib/chat-types";

type Props = {
  cart: CartState | null;
  preview: PreviewState | null;
  order: OrderState | null;
  profile: Profile;
  busy: boolean;
  needsSecondConfirm: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onClearCart?: () => void;
  onRemoveItem?: (dishId: string) => void;
};

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});

const money = (value: number | null | undefined) => inr.format(typeof value === "number" ? value : 0);

const ORDER_STEPS = [
  { status: "PLACED", label: "Placed" },
  { status: "ACCEPTED", label: "Accepted" },
  { status: "PREPARING", label: "Preparing" },
  { status: "OUT_FOR_DELIVERY", label: "On the way" },
  { status: "DELIVERED", label: "Delivered" },
];

function dietKind(vegType: string | undefined): "veg" | "egg" | "nonveg" {
  const value = (vegType ?? "").toLowerCase();
  if (value.includes("non")) return "nonveg";
  if (value.includes("egg")) return "egg";
  return "veg";
}

function DietDot({ vegType }: { vegType?: string }) {
  const kind = dietKind(vegType);
  const label = kind === "veg" ? "Vegetarian" : kind === "egg" ? "Contains egg" : "Non-vegetarian";
  return <span className={`diet-dot diet-dot-${kind}`} role="img" aria-label={label} title={label} />;
}

function ItemsList({
  items,
  onRemove,
  busy,
}: {
  items?: CartItem[];
  onRemove?: (dishId: string) => void;
  busy?: boolean;
}) {
  if (!items || items.length === 0) {
    return <p className="muted-copy">No items to show yet.</p>;
  }
  return (
    <ul className="item-list">
      {items.map((item) => (
        <li key={item.dish_id} className="item-row">
          <div className="item-main">
            <DietDot vegType={item.veg_type} />
            <div>
              <p className="item-name">
                {item.name} <span className="item-qty">x {item.qty}</span>
              </p>
              {item.violations && item.violations.length > 0 ? (
                <p className="item-warning">Check: {item.violations.join(", ")}</p>
              ) : null}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <span className="item-price">{money(item.line_total)}</span>
            {onRemove ? (
              <button
                type="button"
                className="ghost-btn"
                onClick={() => onRemove(item.dish_id)}
                disabled={busy}
                aria-label={`Remove ${item.name}`}
              >
                Remove
              </button>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

function OrderTracker({ order }: { order: OrderState }) {
  if (order.status === "CANCELLED") {
    return (
      <section className="order-panel" aria-label="Order status">
        <div className="order-head">
          <h3>Order {order.order_id ?? order.id}</h3>
          <span className="status-pill status-cancelled">Cancelled</span>
        </div>
        <p className="muted-copy">This order was cancelled. No delivery is on the way.</p>
      </section>
    );
  }

  const currentIndex = Math.max(
    0,
    ORDER_STEPS.findIndex((step) => step.status === order.status),
  );
  const delivered = order.status === "DELIVERED";

  return (
    <section className="order-panel" aria-label="Order status">
      <div className="order-head">
        <h3>Order {order.order_id ?? order.id}</h3>
        <span className={`status-pill ${delivered ? "status-delivered" : "status-live"}`}>
          {delivered ? "Delivered" : "In progress"}
        </span>
      </div>
      <ol className="tracker" aria-label="Order progress">
        {ORDER_STEPS.map((step, index) => {
          const state = index < currentIndex ? "done" : index === currentIndex ? "current" : "todo";
          return (
            <li
              key={step.status}
              className={`tracker-step tracker-${state}`}
              aria-current={state === "current" ? "step" : undefined}
            >
              <span className="tracker-dot" aria-hidden="true">
                {index < currentIndex ? "✓" : index + 1}
              </span>
              <span className="tracker-label">
                <span className="sr-only">
                  {state === "done" ? "Completed: " : state === "current" ? "Current step: " : "Upcoming: "}
                </span>
                {step.label}
              </span>
            </li>
          );
        })}
      </ol>
      <div className="order-meta">
        {delivered ? (
          <p>Delivered. Enjoy your meal.</p>
        ) : typeof order.minutes_remaining === "number" ? (
          <p>About {Math.max(0, order.minutes_remaining)} min remaining</p>
        ) : typeof order.eta_minutes === "number" ? (
          <p>ETA {order.eta_minutes} min</p>
        ) : null}
        <p>
          {order.restaurant?.name ?? "Restaurant"} · {money(order.total)}
        </p>
        {order.address ? <p>{order.address}</p> : null}
      </div>
      <ItemsList items={order.items} />
    </section>
  );
}

function ConfirmationCard({
  preview,
  busy,
  needsSecondConfirm,
  onConfirm,
  onCancel,
}: {
  preview: PreviewState;
  busy: boolean;
  needsSecondConfirm: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const above2000 = (preview.total ?? 0) > 2000;
  const extra = preview.requires_extra_confirmation || preview.over_budget || above2000;
  const bannerText = preview.over_budget
    ? above2000
      ? "This order is above your budget and above ₹2,000. It needs an extra confirmation."
      : "This order is above your budget. It needs an extra confirmation."
    : above2000 || preview.requires_extra_confirmation
      ? "This order is above ₹2,000. It needs an extra confirmation."
      : "";

  return (
    <section className="confirmation-card" aria-labelledby="confirmation-card-title">
      {extra ? (
        <div className="amber-banner" role="status">
          <strong>{bannerText}</strong>
          <span>
            {needsSecondConfirm
              ? "Second confirmation needed: tap Yes, place order again if you still want it."
              : "Review the summary, then confirm. You may be asked once more."}
          </span>
        </div>
      ) : null}
      <div className="card-head">
        <h3 id="confirmation-card-title">Review your order</h3>
        <span className="warn-pill">Confirm</span>
      </div>
      <p className="preview-restaurant">{preview.restaurant?.name ?? "Your cart"}</p>
      <ItemsList items={preview.items} />
      <dl className="summary-list">
        <div>
          <dt>Total</dt>
          <dd>{money(preview.total)}</dd>
        </div>
        <div>
          <dt>ETA</dt>
          <dd>{typeof preview.eta_minutes === "number" ? `${preview.eta_minutes} min` : "Checking"}</dd>
        </div>
        <div>
          <dt>Deliver to</dt>
          <dd>{preview.address ?? "Default city address"}</dd>
        </div>
      </dl>
      <div className="confirm-actions">
        <button type="button" className="primary-btn" onClick={onConfirm} disabled={busy}>
          {busy ? "Working..." : "Yes, place order"}
        </button>
        <button type="button" className="secondary-btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </section>
  );
}

export default function SidePanel({
  cart,
  preview,
  order,
  profile,
  busy,
  needsSecondConfirm,
  onConfirm,
  onCancel,
  onClearCart,
  onRemoveItem,
}: Props) {
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    if (!preview) return;
    if (window.matchMedia("(max-width: 767px)").matches) setSheetOpen(true);
  }, [preview]);

  const cartTotal = cart?.total ?? 0;
  const itemCount = cart?.items.reduce((sum, item) => sum + item.qty, 0) ?? 0;
  const chipLabel = preview
    ? `Review order · ${money(preview.total)}`
    : cart && cart.items.length > 0
      ? `Cart · ${money(cartTotal)}`
      : "Cart · empty";
  const address = preview?.address ?? profile.address ?? `${profile.city} city centre`;

  return (
    <>
      <button
        type="button"
        className="cart-chip"
        aria-label={`${chipLabel}, ${itemCount} ${itemCount === 1 ? "item" : "items"}`}
        aria-expanded={sheetOpen}
        aria-controls="side-panel"
        onClick={() => setSheetOpen((open) => !open)}
      >
        <span>{chipLabel}</span>
        <span className="cart-chip-count">{itemCount}</span>
      </button>
      {sheetOpen ? (
        <button
          type="button"
          className="sheet-backdrop"
          aria-label="Close cart and order panel"
          onClick={() => setSheetOpen(false)}
        />
      ) : null}

      <aside id="side-panel" className={`side-panel ${sheetOpen ? "side-panel-open" : ""}`} aria-label="Cart and order">
        <div className="sheet-head">
          <h2>Your order</h2>
          <button
            type="button"
            className="sheet-close"
            aria-label="Close cart and order panel"
            onClick={() => setSheetOpen(false)}
          >
            Close
          </button>
        </div>

        <section className="panel-card profile-card" aria-label="Your preferences">
          <p className="eyebrow">Your preferences</p>
          <p className="profile-line">
            <strong>{profile.diet}</strong> · {profile.city}
          </p>
          <p className="muted-copy">
            Allergens: {profile.allergens.length > 0 ? profile.allergens.join(", ") : "none set"}
          </p>
          <p className="muted-copy">
            Budget: {profile.budget != null ? money(profile.budget) : "no limit"}
          </p>
        </section>

        {preview ? (
          <ConfirmationCard
            preview={preview}
            busy={busy}
            needsSecondConfirm={needsSecondConfirm}
            onConfirm={onConfirm}
            onCancel={onCancel}
          />
        ) : null}

        {order ? <OrderTracker order={order} /> : null}
        {!order && !preview ? (
          <section className="panel-card empty-panel" aria-label="Order status">
            <p className="eyebrow">Order status</p>
            <p className="muted-copy">No active order yet. When you place one, its progress will show here.</p>
          </section>
        ) : null}

        <section className="panel-card cart-card" aria-label="Cart">
          <div className="card-head">
            <h2>Cart</h2>
            {cart?.restaurant ? (
              <span className={`status-pill ${cart.restaurant.is_open ? "status-open" : "status-closed"}`}>
                {cart.restaurant.is_open ? "Open" : "Closed"}
              </span>
            ) : null}
          </div>
          {cart?.restaurant ? <p className="preview-restaurant">{cart.restaurant.name}</p> : null}
          {cart && cart.items.length > 0 ? (
            <>
              <ItemsList items={cart.items} onRemove={onRemoveItem} busy={busy} />
              <dl className="summary-list">
                <div>
                  <dt>Total</dt>
                  <dd>{money(cart.total)}</dd>
                </div>
                <div>
                  <dt>ETA</dt>
                  <dd>{cart.eta_minutes != null ? `${cart.eta_minutes} min` : "Set after adding items"}</dd>
                </div>
                <div>
                  <dt>Delivery address</dt>
                  <dd>{address}</dd>
                </div>
              </dl>
              {onClearCart ? (
                <div className="confirm-actions">
                  <button type="button" className="secondary-btn" onClick={onClearCart} disabled={busy}>
                    Clear cart
                  </button>
                </div>
              ) : null}
              {cart.has_violations ? (
                <div className="danger-banner" role="alert">
                  Some items conflict with your diet or allergies. Ask Genie for a safe swap before ordering.
                </div>
              ) : null}
            </>
          ) : (
            <div className="empty-state">
              <p className="empty-state-title">Your cart is empty</p>
              <p className="muted-copy">Ask Genie to find something you can eat, then add it here.</p>
            </div>
          )}
        </section>
      </aside>
    </>
  );
}
