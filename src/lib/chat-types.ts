export type Role = "user" | "assistant";

export type ToolEvent = {
  id: string;
  name: string;
  args: unknown;
  result?: unknown;
  status: "running" | "done" | "error";
  isError?: boolean;
};

export type ChatMessage = {
  role: Role;
  content: string;
  toolCalls?: ToolEvent[];
  interrupted?: boolean;
};

export type UiMessage = ChatMessage & { id: string };

export type Profile = {
  id?: string;
  diet: string;
  allergens: string[];
  city: string;
  budget: number | null;
  address?: string | null;
};

export type Usage = {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
};

export type TurnDone = {
  type: "done";
  model: string;
  latency_ms: number;
  requests: number;
  usage: Usage;
};

export type CartItem = {
  dish_id: string;
  name: string;
  qty: number;
  price: number;
  line_total: number;
  veg_type?: string;
  safe_for_you?: boolean;
  violations?: string[];
};

export type CartState = {
  restaurant: {
    id: string;
    name: string;
    city: string;
    is_open: boolean;
    distance_km?: number;
  } | null;
  items: CartItem[];
  total: number;
  eta_minutes: number | null;
  has_violations?: boolean;
};

export type PreviewState = {
  confirmation_id: string;
  expires_at?: string;
  ttl_seconds?: number;
  restaurant?: { id: string; name: string; city?: string } | null;
  items?: CartItem[];
  total?: number;
  eta_minutes?: number | null;
  address?: string;
  requires_extra_confirmation?: boolean;
  over_budget?: boolean;
};

export type OrderState = {
  order_id?: string;
  id?: string;
  status: string;
  restaurant?: { id: string; name: string; city?: string } | null;
  items?: CartItem[];
  total?: number;
  eta_minutes?: number | null;
  address?: string | null;
  placed_at?: string;
  cancelled_at?: string | null;
  minutes_elapsed?: number;
  minutes_remaining?: number;
  timeline?: Array<{ status: string; at_minutes?: number; label?: string }>;
  requires_extra_confirmation?: boolean;
  over_budget?: boolean;
};

export type ApiError = {
  error: string;
  message: string;
  hint?: string;
};

// Apply one streamed text event. A replace event swaps the assistant text
// (used when the server rejects an ungrounded reply) instead of appending.
export function applyAssistantText(
  current: string,
  event: { delta: string; replace?: boolean },
): string {
  return event.replace === true ? event.delta : current + event.delta;
}

export type ChatEvent =
  | { type: "text"; delta: string; replace?: boolean }
  | { type: "tool-call"; id: string; name: string; args: unknown }
  | {
      type: "tool-result";
      id: string;
      name: string;
      args: unknown;
      result: unknown;
      isError: boolean;
    }
  | { type: "cart"; cart: CartState }
  | { type: "preview"; preview: PreviewState }
  | { type: "order"; order: OrderState }
  | { type: "error"; code: string; message: string; hint?: string }
  | TurnDone;
