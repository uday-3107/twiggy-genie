export type PendingPreview = {
  id: string;
  messageIndex: number;
  requiresExtra: boolean;
  overBudget: boolean;
  expiresAt?: string;
  overLimitErrorAt: number | null;
};

export type ConversationState = {
  pending: PendingPreview | null;
  lastUserText: string;
  lastUserIndex: number;
};

export type PlaceOrderGate =
  | { allow: true }
  | {
      allow: false;
      code: "confirmation_required" | "confirmation_expired" | "over_limit_reconfirm";
      message: string;
      hint: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isExplicitAffirmative(text: string): boolean {
  const cleaned = text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^a-z\s']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return false;
  if (/\b(no|not|don't|do not|wait|cancel|stop|change|remove)\b/.test(cleaned)) return false;
  if (/\b(yes|yeah|yep|yup|confirm|confirmed|place it|go ahead|do it|proceed|ok|okay)\b/.test(cleaned)) {
    return true;
  }
  return false;
}

function readPreview(value: unknown, messageIndex: number): PendingPreview | null {
  const data = asObject(value);
  if (!data || typeof data.confirmation_id !== "string") return null;
  return {
    id: data.confirmation_id,
    messageIndex,
    requiresExtra: data.requires_extra_confirmation === true,
    overBudget: data.over_budget === true,
    expiresAt: typeof data.expires_at === "string" ? data.expires_at : undefined,
    overLimitErrorAt: null,
  };
}

type GateMessage = { role: string; content: string; toolCalls?: unknown[] };

export function inspectConversation(messages: GateMessage[]): ConversationState {
  let pending: PendingPreview | null = null;
  let lastUserText = "";
  let lastUserIndex = -1;

  messages.forEach((message, index) => {
    if (message.role === "user") {
      lastUserText = message.content;
      lastUserIndex = index;
      if (
        pending &&
        index > pending.messageIndex &&
        /\b(cancel|stop|never\s*mind|no|nope|nah|don'?t\s+(?:place|order)|do\s+not\s+(?:place|order)|not\s+now|discard)\b/i.test(
          message.content,
        )
      ) {
        pending = null;
      }
      return;
    }
    const calls = Array.isArray(message.toolCalls) ? message.toolCalls : [];
    for (const rawCall of calls) {
      if (!isRecord(rawCall)) continue;
      const call = rawCall;
      if (typeof call.name !== "string") continue;
      const failed = call.isError === true || call.status === "error";
      const data = asObject(call.result);
      if (call.name === "preview_order" && !failed && data) {
        pending = readPreview(data, index);
      }
      if (call.name === "place_order" && pending) {
        if (!failed && data && typeof data.order_id === "string") {
          pending = null;
        } else if (data?.error === "over_limit_reconfirm") {
          pending = { ...pending, overLimitErrorAt: index };
        } else if (data?.error === "confirmation_used" || data?.error === "confirmation_expired") {
          pending = null;
        }
      }
    }
  });

  return { pending, lastUserText, lastUserIndex };
}

export function gatePlaceOrder(options: {
  messages: GateMessage[];
  latestUserMessage: string;
  confirmationId?: string;
  acknowledge?: boolean;
  currentPreview?: PendingPreview | null;
  now?: Date;
}): PlaceOrderGate {
  const conversation = inspectConversation(options.messages);
  const preview = options.currentPreview ?? conversation.pending;
  const now = options.now ?? new Date();

  if (!preview) {
    return {
      allow: false,
      code: "confirmation_required",
      message: "An order needs a preview before it can be placed.",
      hint: "Call preview_order, show the items, total, ETA and address, then ask for an explicit yes.",
    };
  }

  if (options.confirmationId && options.confirmationId !== preview.id) {
    return {
      allow: false,
      code: "confirmation_required",
      message: "Use the confirmation id from the latest preview.",
      hint: "Call preview_order again and show the latest summary.",
    };
  }

  if (!isExplicitAffirmative(options.latestUserMessage)) {
    return {
      allow: false,
      code: "confirmation_required",
      message: "The user has not explicitly confirmed the order.",
      hint: "Do not place the order yet. Show the preview summary and ask: 'Shall I place this order?'",
    };
  }

  if (!(conversation.lastUserIndex > preview.messageIndex)) {
    return {
      allow: false,
      code: "confirmation_required",
      message: "The user must confirm after seeing the preview.",
      hint: "Show the preview summary and wait for the user's next explicit yes.",
    };
  }

  if (preview.expiresAt) {
    const expiry = Date.parse(preview.expiresAt);
    if (Number.isFinite(expiry) && expiry <= now.getTime()) {
      return {
        allow: false,
        code: "confirmation_expired",
        message: "The preview has expired.",
        hint: "Call preview_order again and show the fresh summary before asking for confirmation.",
      };
    }
  }

  const overLimit = preview.requiresExtra || preview.overBudget;
  if (overLimit && options.acknowledge === true) {
    const firstYesAfterPreview = options.messages.some(
      (message, index) =>
        index > preview.messageIndex &&
        index < conversation.lastUserIndex &&
        message.role === "user" &&
        isExplicitAffirmative(message.content),
    );
    const secondYesAfterPreview =
      options.messages.slice(preview.messageIndex + 1).filter(
        (message) => message.role === "user" && isExplicitAffirmative(message.content),
      ).length >= 2;
    const secondYesAfterError =
      preview.overLimitErrorAt !== null &&
      conversation.lastUserIndex > preview.overLimitErrorAt;
    const secondYes = firstYesAfterPreview && (secondYesAfterPreview || secondYesAfterError);
    if (!secondYes) {
      return {
        allow: false,
        code: "over_limit_reconfirm",
        message: "This order needs a separate second confirmation.",
        hint: "Explain the total is above budget or Rs 2,000 and ask if the user still wants to proceed. Only set acknowledge=true after that second explicit yes.",
      };
    }
  }

  return { allow: true };
}

export type AddToCartGate =
  | { allow: true }
  | { allow: false; code: "invalid_input"; message: string; hint: string };

function collectKnownDishes(messages: GateMessage[], extra?: Map<string, string>): Map<string, string> {
  const dishes = new Map<string, string>(extra);
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.toolCalls)) continue;
    for (const rawCall of message.toolCalls) {
      if (!isRecord(rawCall) || rawCall.isError === true || rawCall.status === "error") continue;
      const data = asObject(rawCall.result);
      if (!data) continue;
      if (rawCall.name === "get_menu") {
        const list = Array.isArray(data.items) ? data.items : Array.isArray(data.dishes) ? data.dishes : [];
        for (const item of list) {
          if (isRecord(item) && typeof item.id === "string" && typeof item.name === "string") {
            dishes.set(item.id, item.name);
          }
        }
      } else if (rawCall.name === "search_restaurants" && Array.isArray(data.restaurants)) {
        for (const restaurant of data.restaurants) {
          if (!isRecord(restaurant) || !Array.isArray(restaurant.matching_dishes)) continue;
          for (const item of restaurant.matching_dishes) {
            if (isRecord(item) && typeof item.id === "string" && typeof item.name === "string") {
              dishes.set(item.id, item.name);
            }
          }
        }
      }
    }
  }
  return dishes;
}

const GATE_STOPWORDS = new Set([
  "the", "and", "for", "with", "add", "order", "get", "want", "please",
  "dish", "dishes", "item", "items", "cart", "to", "my", "me", "a", "an", "of", "in",
]);

function significantWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !GATE_STOPWORDS.has(w));
}

function previousAssistantText(messages: GateMessage[]): string {
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      lastUserIndex = i;
      break;
    }
  }
  const end = lastUserIndex >= 0 ? lastUserIndex : messages.length;
  for (let i = end - 1; i >= 0; i--) {
    if (messages[i].role === "assistant") {
      return messages[i].content.trim();
    }
  }
  return "";
}

// Guard add_to_cart in /api/chat so only requested or offered known dishes can be added.
export function gateAddToCart(options: {
  dishId?: string;
  latestUserMessage: string;
  messages: GateMessage[];
  turnDishes?: Map<string, string>;
}): AddToCartGate {
  const dishId = options.dishId?.trim() ?? "";
  const knownDishes = collectKnownDishes(options.messages, options.turnDishes);
  const dishName = dishId ? knownDishes.get(dishId) : undefined;
  if (!dishName) {
    return {
      allow: false,
      code: "invalid_input",
      message: `Dish ${dishId || "(missing)"} has not been verified from menu or search results.`,
      hint: "Call get_menu first to verify the dish name",
    };
  }

  const text = options.latestUserMessage.trim();
  const userWords = new Set(significantWords(text));
  const dishWords = significantWords(dishName);
  if (dishWords.some((w) => userWords.has(w))) {
    return { allow: true };
  }

  const prevAssistant = previousAssistantText(options.messages).toLowerCase();
  const offeredInPrevAssistant = prevAssistant.includes(dishName.toLowerCase());
  if (offeredInPrevAssistant) {
    const affirmative =
      isExplicitAffirmative(text) || /\b(sure|please|sounds\s+good)\b/i.test(text);
    const addIntent = /\b(add|order|get|want|buy|give|i'?ll\s+(?:have|take|get)|put|pack)\b/i.test(text);
    const refWord = /\b(it|that|this|these|those|them|listed|all|first|second|last|same)\b/i.test(text);
    if (affirmative || (addIntent && refWord)) {
      return { allow: true };
    }
  }

  return {
    allow: false,
    code: "invalid_input",
    message: `Mismatch: ${dishId} (${dishName}) does not match the dish requested in "${text.slice(0, 60)}".`,
    hint: "Call get_menu first to verify the dish name",
  };
}
