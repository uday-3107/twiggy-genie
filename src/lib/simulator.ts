// Status is computed from time, never stored, so serverless needs no worker.
export const ORDER_STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type TrackStatus = OrderStatus | "CANCELLED";

// Fixed minute marks. Delivery wins when an order is already at its ETA.
export const STATUS_MINUTES = { ACCEPTED: 2, PREPARING: 5, OUT_FOR_DELIVERY: 10 } as const;

export function minutesSince(placedAt: Date, now: Date) {
  return Math.max(0, Math.floor((now.getTime() - placedAt.getTime()) / 60_000));
}

export function statusAt(placedAt: Date, etaMinutes: number, now: Date): OrderStatus {
  const elapsed = minutesSince(placedAt, now);
  if (elapsed >= etaMinutes) return "DELIVERED";
  if (elapsed >= STATUS_MINUTES.OUT_FOR_DELIVERY) return "OUT_FOR_DELIVERY";
  if (elapsed >= STATUS_MINUTES.PREPARING) return "PREPARING";
  if (elapsed >= STATUS_MINUTES.ACCEPTED) return "ACCEPTED";
  return "PLACED";
}

// Hide steps that would happen after delivery, so the timeline always ends at DELIVERED.
export function timeline(etaMinutes: number) {
  const steps: { status: OrderStatus; at_minutes: number }[] = [
    { status: "PLACED", at_minutes: 0 },
    { status: "ACCEPTED", at_minutes: STATUS_MINUTES.ACCEPTED },
    { status: "PREPARING", at_minutes: STATUS_MINUTES.PREPARING },
    { status: "OUT_FOR_DELIVERY", at_minutes: STATUS_MINUTES.OUT_FOR_DELIVERY },
    { status: "DELIVERED", at_minutes: etaMinutes },
  ];
  return steps.filter((s) => s.status === "DELIVERED" || s.at_minutes < etaMinutes);
}
