import { normalizeText } from "./agent-policy";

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
  return normalizeText(text)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !GATE_STOPWORDS.has(w));
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function isNegatedAdd(text: string): boolean {
  return /\b(no|not|don't|do not|wait|cancel|stop|remove|change)\b/i.test(text);
}

// Short affirmative/add replies used when the previous assistant already offered the dish.
function hasAddAffirmative(text: string): boolean {
  const cleaned = text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^a-z\s']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return false;
  return /\b(yes|yeah|yep|yup|ok|okay|sure|add|please|fine|confirm|confirmed|haan|go ahead|do it)\b/.test(
    cleaned,
  );
}

// Browse/menu words mean the user is still exploring, so an offered dish must not be added.
const BROWSE_INTENT =
  /\b(menu|menus|show|list|see|browse|look|search|find|what|which|how|where|price|prices|options?|recommend|suggest|more)\b/i;

function recentUserTexts(
  messages: GateMessage[],
  latestUserMessage: string,
  max: number,
): string[] {
  const texts = messages
    .filter((message) => message.role === "user")
    .map((message) => message.content.trim())
    .filter(Boolean);
  const latest = latestUserMessage.trim();
  if (latest && texts[texts.length - 1] !== latest) texts.push(latest);
  return texts.slice(-max);
}

function logAddGateBlock(options: {
  dishId: string;
  dishName: string;
  latestUserMessage: string;
  messages: GateMessage[];
  knownDishCount: number;
  reason: "unknown_dish" | "mismatch" | "offer_not_found" | "too_long_or_browse";
}): void {
  const assistantMessages = options.messages.filter((message) => message.role === "assistant");
  const lastAssistant =
    assistantMessages.length > 0
      ? assistantMessages[assistantMessages.length - 1].content.trim()
      : "";
  // One compact JSON line per block so Vercel logs can explain the next live failure.
  console.log(
    JSON.stringify({
      event: "add_gate_block",
      dishId: options.dishId,
      dishName: options.dishName,
      latestUserMessage: options.latestUserMessage.slice(0, 80),
      userMsgCount: options.messages.filter((message) => message.role === "user").length,
      assistantMsgCount: assistantMessages.length,
      lastAssistantText: lastAssistant.slice(0, 120),
      knownDishCount: options.knownDishCount,
      reason: options.reason,
    }),
  );
}

export const ADD_GATE_BLOCKED_MESSAGE =
  "Not added: the user has not chosen this dish. Do not retry this dish. Ask the user to name or confirm a dish.";
export const ADD_GATE_BLOCKED_HINT =
  "Ask the user which dish they want. Do not call add_to_cart for this dish again this turn.";
export const ADD_GATE_REPEAT_MESSAGE =
  "Not added. This dish was already refused this turn. Stop and ask the user which dish they want.";

export type BlockedAddRecord =
  | { blockedDishes: Set<string>; repeated: false }
  | {
      blockedDishes: Set<string>;
      repeated: true;
      error: { error: "duplicate_add"; message: string; hint: string };
    };

// Remember refused dishes for this turn. The second refusal reuses the
// duplicate-add response so the model stops retrying the same dish.
export function recordBlockedAddDish(
  blockedDishes: ReadonlySet<string>,
  dishId: string | undefined,
): BlockedAddRecord {
  const key = dishId?.trim() ?? "";
  const next = new Set(blockedDishes);
  if (key && next.has(key)) {
    return {
      blockedDishes: next,
      repeated: true,
      error: {
        error: "duplicate_add",
        message: ADD_GATE_REPEAT_MESSAGE,
        hint: "Call view_cart before adding it again.",
      },
    };
  }
  if (key) next.add(key);
  return { blockedDishes: next, repeated: false };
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
    logAddGateBlock({
      dishId,
      dishName: dishName ?? "",
      latestUserMessage: options.latestUserMessage,
      messages: options.messages,
      knownDishCount: knownDishes.size,
      reason: "unknown_dish",
    });
    return {
      allow: false,
      code: "invalid_input",
      message: ADD_GATE_BLOCKED_MESSAGE,
      hint: ADD_GATE_BLOCKED_HINT,
    };
  }

  const text = normalizeText(options.latestUserMessage);
  const dishWords = significantWords(dishName);

  // Word-share path: the dish name appears in any of the last 3 user messages.
  // No length cap here, because "add 2 idli sambar from chaat hub 1" is a valid order.
  const userWords = new Set(
    recentUserTexts(options.messages, options.latestUserMessage, 3).flatMap((message) =>
      significantWords(message),
    ),
  );
  if (dishWords.some((word) => userWords.has(word))) {
    return { allow: true };
  }

  // Offered-dish path: the dish was named in one of the last 2 assistant messages.
  const assistantTexts = options.messages
    .filter((message) => message.role === "assistant")
    .map((message) => message.content);
  const normalizedDishName = normalizeText(dishName);
  const offeredInLastTwo =
    normalizedDishName.length > 0 &&
    assistantTexts
      .slice(-2)
      .some((message) => normalizeText(message).includes(normalizedDishName));

  if (!offeredInLastTwo) {
    logAddGateBlock({
      dishId,
      dishName,
      latestUserMessage: options.latestUserMessage,
      messages: options.messages,
      knownDishCount: knownDishes.size,
      reason: "offer_not_found",
    });
    return {
      allow: false,
      code: "invalid_input",
      message: ADD_GATE_BLOCKED_MESSAGE,
      hint: ADD_GATE_BLOCKED_HINT,
    };
  }

  // If the user explicitly named a different known dish, this offered dish is
  // not their choice even when both appeared in the same assistant list.
  const userPadded = ` ${text} `;
  const namesAnotherDish = [...knownDishes.values()].some((rawName) => {
    const name = normalizeText(rawName);
    return (
      name.length > 0 &&
      name !== normalizedDishName &&
      userPadded.includes(` ${name} `)
    );
  });
  if (namesAnotherDish) {
    logAddGateBlock({
      dishId,
      dishName,
      latestUserMessage: options.latestUserMessage,
      messages: options.messages,
      knownDishCount: knownDishes.size,
      reason: "mismatch",
    });
    return {
      allow: false,
      code: "invalid_input",
      message: ADD_GATE_BLOCKED_MESSAGE,
      hint: ADD_GATE_BLOCKED_HINT,
    };
  }

  // Offered replies must stay short and must not ask to browse the menu first.
  if (countWords(text) > 6 || BROWSE_INTENT.test(text)) {
    logAddGateBlock({
      dishId,
      dishName,
      latestUserMessage: options.latestUserMessage,
      messages: options.messages,
      knownDishCount: knownDishes.size,
      reason: "too_long_or_browse",
    });
    return {
      allow: false,
      code: "invalid_input",
      message: ADD_GATE_BLOCKED_MESSAGE,
      hint: ADD_GATE_BLOCKED_HINT,
    };
  }

  const addIntent = /\b(add|order|get|want|buy|give|i'?ll\s+(?:have|take|get)|put|pack)\b/i.test(text);
  const refWord = /\b(it|that|this|these|those|them|listed|all|first|second|last|same)\b/i.test(text);
  const eligible =
    !isNegatedAdd(text) && (hasAddAffirmative(text) || (addIntent && refWord));
  if (eligible) {
    return { allow: true };
  }

  logAddGateBlock({
    dishId,
    dishName,
    latestUserMessage: options.latestUserMessage,
    messages: options.messages,
    knownDishCount: knownDishes.size,
    reason: "mismatch",
  });
  return {
    allow: false,
    code: "invalid_input",
    message: ADD_GATE_BLOCKED_MESSAGE,
    hint: ADD_GATE_BLOCKED_HINT,
  };
}
