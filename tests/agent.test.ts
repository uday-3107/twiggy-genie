import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAgentLoop } from "../src/lib/agent-loop";
import {
  ModelBusyError,
  NoFallbackError,
  classifyModelError,
  parseModels,
  parseRetryAfterMs,
  resetModelCooldowns,
  runWithFallback,
} from "../src/lib/llm";
import {
  addToCartKey,
  cleanToolArgs,
  compactToolResult,
  EMPTY_REPLY_FALLBACK,
  EMPTY_REPLY_NO_RESULTS_INSTRUCTION,
  EMPTY_SEARCH_MEAL_HINT,
  emptyReplyRetryInstruction,
  formatStateToolSummary,
  guardFinalReply,
  nextLatestToolError,
  normalizeText,
  previousAssistantWasInterrupted,
  REPLY_GUARD_FALLBACK,
  sanitizeModelToolSchema,
  SYSTEM_PROMPT,
  trimHistory,
} from "../src/lib/agent-policy";
import { MenuIn, SearchIn } from "../src/lib/mcp/schemas";
import {
  ADD_GATE_BLOCKED_HINT,
  ADD_GATE_BLOCKED_MESSAGE,
  gateAddToCart,
  gatePlaceOrder,
  inspectConversation,
  isExplicitAffirmative,
  recordBlockedAddDish,
} from "../src/lib/confirmation-gate";
import { MODEL_UNAVAILABLE_COOLDOWN_MS } from "../src/lib/llm";
import { applyAssistantText, type ChatMessage } from "../src/lib/chat-types";

type GateMessages = Parameters<typeof gatePlaceOrder>[0]["messages"];

function previewMessage(result: Record<string, unknown> = {}, isError = false): Record<string, unknown> {
  return {
    id: "preview-1",
    name: "preview_order",
    args: {},
    result: {
      confirmation_id: "cf_1",
      expires_at: "2099-01-01T00:00:00.000Z",
      restaurant: { id: "R1", name: "Chaat Hub" },
      items: [],
      total: 200,
      eta_minutes: 20,
      address: "Bengaluru city centre",
      requires_extra_confirmation: false,
      over_budget: false,
      ...result,
    },
    status: isError ? "error" : "done",
    isError,
  };
}

function conversation(
  before: string,
  lastUser: string,
  preview: Record<string, unknown> = {},
): GateMessages {
  return [
    { role: "user", content: before },
    { role: "assistant", content: "Here is your order preview.", toolCalls: [previewMessage(preview)] },
    { role: "user", content: lastUser },
  ];
}

describe("model fallback chain", () => {
  it("parses a deduplicated ordered chain and falls back to defaults", () => {
    expect(parseModels(" a , b, a ,, c ")).toEqual(["a", "b", "c"]);
    expect(parseModels("")).toEqual([
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "qwen/qwen3.8-27b",
    ]);
    expect(parseModels("   ").length).toBe(3);
  });

  it("parses retry-after seconds and HTTP dates, rejecting bad values", () => {
    expect(parseRetryAfterMs("5", 1000)).toBe(5000);
    expect(parseRetryAfterMs("0", 1000)).toBeUndefined();
    expect(parseRetryAfterMs("bad", 1000)).toBeUndefined();
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    expect(parseRetryAfterMs("Thu, 01 Jan 2026 00:00:10 GMT", now)).toBe(10000);
  });

  it("classifies 429 and model-not-found errors", () => {
    expect(classifyModelError({ statusCode: 429, responseHeaders: { "Retry-After": "12" } })).toEqual({
      kind: "rate_limit",
      retryAfterMs: 12000,
    });
    expect(classifyModelError({ statusCode: 429 })).toEqual({
      kind: "rate_limit",
      retryAfterMs: 60000,
    });
    expect(classifyModelError({ statusCode: 404, message: "not found" })).toEqual({
      kind: "model_unavailable",
    });
    expect(
      classifyModelError({
        statusCode: 400,
        responseBody: { error: { message: "The model `x` has been decommissioned" } },
      }),
    ).toEqual({ kind: "model_unavailable" });
    expect(
      classifyModelError({
        statusCode: 400,
        message: "Invalid tool call: minLength: got 0, want 1",
      }),
    ).toEqual({ kind: "tool_validation" });
    expect(classifyModelError({ statusCode: 400, message: "minimum: got 0, want 1" })).toEqual({
      kind: "tool_validation",
    });
    expect(classifyModelError({ statusCode: 400, message: "maximum: got 100, want 99" })).toEqual({
      kind: "tool_validation",
    });
    expect(classifyModelError({ statusCode: 400, message: "bad request" })).toBeNull();
    expect(classifyModelError({ statusCode: 401, message: "Invalid API key" })).toBeNull();
    expect(classifyModelError(new Error("random failure"))).toBeNull();
  });

  it("tries the next model on 429, records cooldown, and reports requests", async () => {
    resetModelCooldowns();
    const cooldowns = new Map<string, number>();
    const attempts: string[] = [];
    let now = 10_000;
    const result = await runWithFallback({
      models: ["model-a", "model-b"],
      cooldowns,
      now: () => now,
      attempt: async (model) => {
        attempts.push(model);
        if (model === "model-a") {
          throw { statusCode: 429, responseHeaders: { "retry-after": "5" } };
        }
        return "answer";
      },
    });

    expect(result).toEqual({ model: "model-b", value: "answer", requests: 2 });
    expect(attempts).toEqual(["model-a", "model-b"]);
    expect(cooldowns.get("model-a")).toBe(15_000);

    now = 12_000;
    const second = await runWithFallback({
      models: ["model-a", "model-b"],
      cooldowns,
      now: () => now,
      attempt: async (model) => {
        attempts.push(model);
        return "second";
      },
    });
    expect(second).toEqual({ model: "model-b", value: "second", requests: 1 });
    expect(attempts).toEqual(["model-a", "model-b", "model-b"]);
  });

  it("falls back on model unavailable and throws busy when all models fail", async () => {
    const cooldowns = new Map<string, number>();
    const attempts: string[] = [];
    await expect(
      runWithFallback({
        models: ["missing", "limited"],
        cooldowns,
        now: () => 50_000,
        attempt: async (model) => {
          attempts.push(model);
          if (model === "missing") throw { statusCode: 404 };
          throw { statusCode: 429 };
        },
      }),
    ).rejects.toBeInstanceOf(ModelBusyError);
    expect(attempts).toEqual(["missing", "limited"]);
    expect(cooldowns.get("limited")).toBe(110_000);
  });

  it("does not hide non-fallback errors or retry after output starts", async () => {
    const cooldowns = new Map<string, number>();
    await expect(
      runWithFallback({
        models: ["a", "b"],
        cooldowns,
        attempt: async () => {
          throw { statusCode: 401, message: "bad key" };
        },
      }),
    ).rejects.toMatchObject({ statusCode: 401 });

    await expect(
      runWithFallback({
        models: ["a", "b"],
        cooldowns,
        attempt: async () => {
          throw new NoFallbackError(new Error("mid-stream"));
        },
      }),
    ).rejects.toThrow("mid-stream");
  });

  it("waits and retries briefly when no model is free", async () => {
    resetModelCooldowns();
    let now = 10_000;
    const waits: number[] = [];
    let attempts = 0;
    const result = await runWithFallback({
      models: ["model-a"],
      cooldowns: new Map(),
      now: () => now,
      wait: async (ms) => {
        waits.push(ms);
        now += ms;
      },
      attempt: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw { statusCode: 429, responseHeaders: { "retry-after": "5" } };
        }
        return "answer";
      },
    });

    expect(result).toEqual({ model: "model-a", value: "answer", requests: 2 });
    expect(waits).toEqual([5000]);
  });

  it("retries only the failed step on the next model without replaying tools", async () => {
    resetModelCooldowns();
    const seen: Array<{ model: string; step: number; messageCount: number }> = [];
    let toolRuns = 0;
    const result = await runAgentLoop({
      initialMessages: [{ role: "user", content: "find dinner" }],
      models: ["model-a", "model-b"],
      maxSteps: 3,
      cooldowns: new Map(),
      now: () => 10_000,
      wait: async () => {},
      runStep: async ({ model, messages, step }) => {
        seen.push({ model, step, messageCount: messages.length });
        if (step === 0) {
          toolRuns += 1;
          return {
            responseMessages: [
              { role: "assistant", content: "Searched." },
              { role: "assistant", content: "Tool result available." },
            ],
            usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
            hasToolCalls: true,
          };
        }
        if (model === "model-a") {
          throw { statusCode: 429, responseHeaders: { "retry-after": "5" } };
        }
        expect(messages).toHaveLength(3);
        expect(messages[2]).toEqual({ role: "assistant", content: "Tool result available." });
        return {
          responseMessages: [{ role: "assistant", content: "Final answer." }],
          usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 },
          hasToolCalls: false,
        };
      },
    });

    expect(toolRuns).toBe(1);
    expect(seen).toEqual([
      { model: "model-a", step: 0, messageCount: 1 },
      { model: "model-a", step: 1, messageCount: 3 },
      { model: "model-b", step: 1, messageCount: 3 },
    ]);
    expect(result).toMatchObject({
      model: "model-b",
      requests: 3,
      usage: { input_tokens: 150, output_tokens: 30, total_tokens: 180 },
    });
    expect(result.steps.map((step) => ({ step: step.step, model: step.model, requests: step.requests }))).toEqual([
      { step: 1, model: "model-a", requests: 1 },
      { step: 2, model: "model-b", requests: 2 },
    ]);
  });
});

describe("confirmation gate", () => {
  it("recognises explicit English but not negated statements", () => {
    expect(isExplicitAffirmative("Yes, place it")).toBe(true);
    expect(isExplicitAffirmative("ok go ahead")).toBe(true);
    expect(isExplicitAffirmative("No, don't place it")).toBe(false);
    expect(isExplicitAffirmative("yes, but wait")).toBe(false);
    expect(isExplicitAffirmative("maybe later")).toBe(false);
    expect(isExplicitAffirmative("")).toBe(false);
  });

  it("blocks place_order without a preview even when the user says yes", () => {
    const gate = gatePlaceOrder({
      messages: [{ role: "user", content: "yes, place it" }],
      latestUserMessage: "yes, place it",
    });
    expect(gate.allow).toBe(false);
    if (!gate.allow) {
      expect(gate.code).toBe("confirmation_required");
      expect(gate.hint).toMatch(/preview_order/i);
    }
  });

  it("blocks place_order with a preview when the user has not said yes", () => {
    const gate = gatePlaceOrder({
      messages: conversation("Paneer roll please", "show me the summary"),
      latestUserMessage: "show me the summary",
    });
    expect(gate.allow).toBe(false);
    if (!gate.allow) expect(gate.code).toBe("confirmation_required");
  });

  it("allows place_order only with an unused preview followed by explicit yes", () => {
    const messages = conversation("Paneer roll please", "Yes, place it");
    expect(inspectConversation(messages).pending?.id).toBe("cf_1");
    expect(
      gatePlaceOrder({ messages, latestUserMessage: "Yes, place it" }).allow,
    ).toBe(true);
  });

  it("rejects a mismatched confirmation id and expired previews", () => {
    const messages = conversation("Paneer roll please", "yes");
    const mismatch = gatePlaceOrder({
      messages,
      latestUserMessage: "yes",
      confirmationId: "cf_other",
    });
    expect(mismatch.allow).toBe(false);

    const expiredMessages = conversation("Paneer roll please", "yes", {
      expires_at: "2020-01-01T00:00:00.000Z",
    });
    const expired = gatePlaceOrder({
      messages: expiredMessages,
      latestUserMessage: "yes",
      now: new Date("2026-01-01T00:00:00.000Z"),
    });
    expect(expired.allow).toBe(false);
    if (!expired.allow) expect(expired.code).toBe("confirmation_expired");
  });

  it("rejects a preview that was already used by a successful order", () => {
    const messages: GateMessages = [
      { role: "user", content: "Paneer roll please" },
      {
        role: "assistant",
        content: "Preview and order placed.",
        toolCalls: [
          previewMessage(),
          {
            id: "place-1",
            name: "place_order",
            args: { confirmation_id: "cf_1" },
            result: { order_id: "O1", status: "PLACED" },
            status: "done",
            isError: false,
          },
        ],
      },
      { role: "user", content: "yes" },
    ];
    const gate = gatePlaceOrder({ messages, latestUserMessage: "yes" });
    expect(gate.allow).toBe(false);
  });

  it("requires a separate second confirmation above budget or Rs 2,000", () => {
    const over = { requires_extra_confirmation: true, over_budget: false, total: 2500 };
    const firstYes = conversation("Paneer roll please", "yes", over);
    const firstGate = gatePlaceOrder({
      messages: firstYes,
      latestUserMessage: "yes",
      acknowledge: true,
    });
    expect(firstGate.allow).toBe(false);
    if (!firstGate.allow) expect(firstGate.code).toBe("over_limit_reconfirm");

    const secondYes = conversation("Paneer roll please", "yes", over);
    secondYes.push(
      { role: "assistant", content: "That is above Rs 2,000. Do you still want to proceed?" },
      { role: "user", content: "yes, place it" },
    );
    expect(
      gatePlaceOrder({
        messages: secondYes,
        latestUserMessage: "yes, place it",
        acknowledge: true,
      }).allow,
    ).toBe(true);
  });

  it("clears a pending preview when the user cancels, even if they say yes later", () => {
    const messages: GateMessages = [
      { role: "user", content: "Paneer roll please" },
      { role: "assistant", content: "Preview", toolCalls: [previewMessage()] },
      { role: "user", content: "Cancel this order. Do not place it." },
      { role: "assistant", content: "Cancelled." },
      { role: "user", content: "yes" },
    ];
    expect(inspectConversation(messages).pending).toBeNull();
    expect(gatePlaceOrder({ messages, latestUserMessage: "yes" }).allow).toBe(false);
  });
});

describe("low-token policy helpers", () => {
  it("keeps the system prompt under 300 words", () => {
    const words = SYSTEM_PROMPT.trim().split(/\s+/).length;
    expect(words).toBeLessThan(300);
    expect(SYSTEM_PROMPT).toContain("R001");
    expect(SYSTEM_PROMPT).toContain("Never state or enforce limits");
    expect(SYSTEM_PROMPT).not.toContain("Offer at most 2 choices");
  });

  it("trims history to the last three user turns in order", () => {
    const messages: ChatMessage[] = [];
    for (let i = 1; i <= 5; i++) {
      messages.push({ role: "user", content: `u${i}` });
      messages.push({ role: "assistant", content: `a${i}` });
    }
    const trimmed = trimHistory(messages);
    expect(trimmed.map((m) => `${m.role}:${m.content}`)).toEqual([
      "user:u3",
      "assistant:a3",
      "user:u4",
      "assistant:a4",
      "user:u5",
      "assistant:a5",
    ]);
    expect(trimmed.some((m) => "toolCalls" in m)).toBe(false);
    expect(trimHistory([])).toEqual([]);
  });

  it("replaces old tool results with one-line summaries", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "find dinner" },
      {
        role: "assistant",
        content: "Here are options.",
        toolCalls: [
          {
            id: "call-1",
            name: "search_restaurants",
            args: { query: "dinner" },
            result: {
              restaurants: [
                { id: "R001", name: "Chaat Hub", internal_only: "secret" },
                { id: "R002", name: "Dosa Point", internal_only: "secret" },
              ],
            },
            status: "done",
            isError: false,
          },
        ],
      },
      { role: "user", content: "show menu" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-2",
            name: "get_menu",
            args: { restaurant_id: "R001" },
            result: {
              dishes: [{ id: "D1", name: "Chaat", allergens: ["dairy"] }],
            },
            status: "done",
            isError: false,
          },
        ],
      },
    ];
    const trimmed = trimHistory(messages);
    expect(trimmed[1].content).toContain(
      "Tools: search_restaurants -> R001 Chaat Hub, R002 Dosa Point",
    );
    expect(trimmed[3].content).toBe("Tools: get_menu -> R001: D1 Chaat");
    expect(trimmed.map((m) => m.content).join(" ")).not.toContain("secret");
    expect(trimmed.map((m) => m.content).join(" ")).not.toContain("allergens");
  });

  it("keeps offered dish ids from old menu and search summaries with safe dishes next", () => {
    const names = [
      "Idli",
      "Vada",
      "Dosa",
      "Poha",
      "Upma",
      "Uttapam",
      "Puri",
      "Bhatura",
      "Pongal",
      "Paneer Tikka",
      "Chole",
      "Rajma",
    ];
    const dishes = names.map((name, index) => ({
      id: `D${String(index + 1).padStart(4, "0")}`,
      name,
      price: 50 + index,
      safe_for_you: index === 2 || index === 4,
    }));
    const menuTrimmed = trimHistory([
      { role: "user", content: "show menu" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "menu-1",
            name: "get_menu",
            args: { restaurant_id: "R001" },
            result: {
              restaurant: { id: "R001", name: "Chaat Hub" },
              items: dishes,
            },
            status: "done",
            isError: false,
          },
        ],
      },
      { role: "assistant", content: "Would you like Paneer Tikka?" },
      { role: "user", content: "what should I add?" },
    ]);
    const menuLine = menuTrimmed[1]?.content ?? "";
    expect(menuLine).toContain("Tools: get_menu -> R001 Chaat Hub:");
    expect(menuLine).toContain("D0010 Paneer Tikka ₹59");
    expect(menuLine).toContain("D0003 Dosa ₹52");
    expect(menuLine).toContain("D0005 Upma ₹54");
    expect(menuLine.indexOf("D0010")).toBeLessThan(menuLine.indexOf("D0003"));
    expect(menuLine.indexOf("D0003")).toBeLessThan(menuLine.indexOf("D0001"));
    expect((menuLine.match(/\bD\d{4}\b/g) ?? []).length).toBeLessThanOrEqual(10);
    expect(menuLine.length).toBeLessThanOrEqual(500);

    const searchLine =
      trimHistory([
        { role: "user", content: "paneer" },
        {
          role: "assistant",
          content: "Paneer Tikka is available at Dosa Point.",
          toolCalls: [
            {
              id: "search-1",
              name: "search_restaurants",
              args: { query: "paneer" },
              result: {
                restaurants: [
                  {
                    id: "R002",
                    name: "Dosa Point",
                    matching_dishes: [
                      { id: "D0001", name: "Idli", price: 40, safe_for_you: true },
                      { id: "D0010", name: "Paneer Tikka", price: 180, safe_for_you: false },
                    ],
                  },
                ],
              },
              status: "done",
              isError: false,
            },
          ],
        },
      ])[1]?.content ?? "";
    expect(searchLine).toContain("Tools: search_restaurants -> R002 Dosa Point:");
    expect(searchLine).toContain("D0010 Paneer Tikka ₹180");
    expect(searchLine).toContain("D0001 Idli ₹40");
    expect(searchLine.indexOf("D0010")).toBeLessThan(searchLine.indexOf("D0001"));
  });

  it("puts an offered dish first in a history summary even when the offer uses U+202F spaces", () => {
    const line =
      trimHistory([
        { role: "user", content: "a dessert under 150" },
        {
          role: "assistant",
          content: "Try Bhel\u202fPuri from Dosa\u202fCafe\u202f8.",
          toolCalls: [
            {
              id: "menu-unicode-space",
              name: "get_menu",
              args: { restaurant_id: "R001" },
              result: {
                restaurant: { id: "R001", name: "Dosa Cafe 8" },
                items: [
                  { id: "D0001", name: "Vada Pav", price: 143, safe_for_you: true },
                  { id: "D0002", name: "Bhel Puri", price: 114, safe_for_you: false },
                ],
              },
              status: "done",
              isError: false,
            },
          ],
        },
      ])[1]?.content ?? "";
    expect(line.indexOf("D0002 Bhel Puri")).toBeLessThan(line.indexOf("D0001 Vada Pav"));
  });

  it("caps menu summaries at 10 entries and 500 characters", () => {
    const dishes = Array.from({ length: 15 }, (_, index) => ({
      id: `D${index + 1}`,
      name: `Very Long Traditional Family Recipe Special Dish Number ${index + 1}`,
      price: 100 + index,
      safe_for_you: true,
    }));
    const trimmed = trimHistory([
      { role: "user", content: "menu" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "menu-long",
            name: "get_menu",
            args: { restaurant_id: "R001" },
            result: { restaurant: { id: "R001", name: "Chaat Hub" }, dishes },
            status: "done",
            isError: false,
          },
        ],
      },
    ]);
    const line = trimmed[1]?.content ?? "";
    expect(line.length).toBeLessThanOrEqual(500);
    expect((line.match(/\bD\d+\b/g) ?? []).length).toBeLessThanOrEqual(10);
    expect(line).toContain("D1 ");
  });

  it("keeps the newest user message and drops empty messages", () => {
    const trimmed = trimHistory([
      { role: "user", content: "old" },
      { role: "assistant", content: "" },
      { role: "user", content: "new" },
      { role: "assistant", content: "reply" },
    ]);
    expect(trimmed).toEqual([
      { role: "user", content: "old" },
      { role: "user", content: "new" },
      { role: "assistant", content: "reply" },
    ]);
  });

  it("detects an interrupted previous assistant turn for the next request", () => {
    expect(
      previousAssistantWasInterrupted([
        { role: "user", content: "add it" },
        { role: "assistant", content: "", interrupted: true },
        { role: "user", content: "what happened?" },
      ]),
    ).toBe(true);
    expect(
      previousAssistantWasInterrupted([
        { role: "user", content: "add it" },
        { role: "assistant", content: "Added." },
        { role: "user", content: "what happened?" },
      ]),
    ).toBe(false);
  });

  it("compacts search and menu results without losing required fields", () => {
    const search = compactToolResult("search_restaurants", {
      restaurants: [
        {
          id: "R1",
          name: "Chaat Hub",
          city: "Bengaluru",
          cuisine: "Indian",
          rating: 4.4,
          is_open: true,
          price_band: 2,
          distance_km: 2.1,
          eta_minutes: 21,
          safe_dishes_for_you: 4,
          internal_only: "drop me",
        },
      ],
      hint: "Try these",
    }) as { restaurants: Array<Record<string, unknown>>; hint?: string };
    expect(search.hint).toBeUndefined();
    expect(search.restaurants).toEqual([
      { id: "R1", name: "Chaat Hub", rating: 4.4, eta_minutes: 21, price_band: 2 },
    ]);

    const empty = compactToolResult("search_restaurants", {
      restaurants: [],
      hint: "No restaurant matched.",
    });
    expect(empty).toEqual({ restaurants: [], hint: "No restaurant matched." });

    const menu = compactToolResult(
      "get_menu",
      {
        restaurant: { id: "R1", name: "Chaat Hub" },
        dishes: [
          ...Array.from({ length: 20 }, (_, index) => ({
            id: `D${index + 1}`,
            name: `Dish ${index + 1}`,
            price: 120 + index,
            veg_type: "veg",
            veg: true,
            safe_for_you: index % 2 === 0,
            allergens: ["dairy"],
            violations: ["diet"],
            eta_minutes: 15,
            jain_friendly: true,
          })),
          {
            id: "D21",
            name: "Unsafe Masala Dosa",
            price: 150,
            veg_type: "veg",
            safe_for_you: false,
          },
          {
            id: "D22",
            name: "Safe Masala Dosa",
            price: 160,
            veg_type: "veg",
            safe_for_you: true,
          },
        ],
      },
      "get me masala dosa",
    ) as { dishes: Array<Record<string, unknown>>; note?: string };
    expect(menu.dishes).toHaveLength(20);
    expect(menu.note).toBe("+2 more: use search_restaurants with the dish name");
    // Safe + word-matched dish ranks first; safe dishes precede unsafe ones.
    expect(menu.dishes[0]).toEqual({
      id: "D22",
      name: "Safe Masala Dosa",
      price: 160,
      veg_type: "veg",
      safe_for_you: true,
    });
    expect(menu.dishes[0]).not.toHaveProperty("allergens");
    expect(menu.dishes[0]).not.toHaveProperty("violations");
  });

  it("uses the meal retry hint only for a compacted empty search with a query", () => {
    const raw = {
      restaurants: [],
      hint: "No restaurant matched. Try another name or cuisine; do not invent one.",
    };
    expect(
      compactToolResult("search_restaurants", raw, "get me a light jain lunch", {
        query: "light lunch",
      }),
    ).toEqual({ restaurants: [], hint: EMPTY_SEARCH_MEAL_HINT });
    expect(
      compactToolResult("search_restaurants", raw, "get me a light jain lunch", {}),
    ).toEqual(raw);
    expect(
      compactToolResult("search_restaurants", raw, "get me a light jain lunch", {
        query: "   ",
      }),
    ).toEqual(raw);

    const nonEmpty = compactToolResult(
      "search_restaurants",
      { restaurants: [{ id: "R1", name: "Chaat Hub", rating: 4.4 }], hint: "ignored" },
      "dosa",
      { query: "dosa" },
    );
    expect(nonEmpty).toEqual({
      restaurants: [{ id: "R1", name: "Chaat Hub", rating: 4.4 }],
    });
  });

  it("normalizes Unicode spaces and zero-width characters in shared matching text", () => {
    expect(normalizeText("  Bhel\u202fPuri\u200b  ")).toBe("bhel puri");
    expect(normalizeText("Paneer\u00a0\u3000Tikka")).toBe("paneer tikka");
    expect(normalizeText("Ａ\u202fB")).toBe("a b");
  });

  it("adds the category fallback hint and tighter search query description", () => {
    expect(EMPTY_SEARCH_MEAL_HINT).toBe(
      "No restaurant or dish matched. If the user named a specific restaurant, say it was not found. If the words describe a meal (lunch, light, spicy, jain, dinner), call search_restaurants again with no query, then get_menu and choose safe dishes. If the user asked for a category and nothing matches, tell them it isn't available. Do not substitute other food.",
    );
    const raw = z.toJSONSchema(SearchIn) as {
      properties?: Record<string, { description?: string }>;
    };
    expect(raw.properties?.query?.description).toBe(
      "Restaurant or dish name only. Never use flavours or meal words such as spicy, light, dinner or lunch.",
    );
  });

  it("normalizes add_to_cart keys for duplicate detection", () => {
    expect(addToCartKey({ dish_id: "D1" })).toBe("D1:1");
    expect(addToCartKey({ dish_id: " D1 ", qty: 1 })).toBe("D1:1");
    expect(addToCartKey({ dish_id: "D1", qty: 2 })).toBe("D1:2");
  });

  it("blocks add_to_cart on unknown dish or name mismatch, and allows word-share or offered references", () => {
    const unknown = gateAddToCart({
      dishId: "D0001",
      latestUserMessage: "Add D0001",
      messages: [{ role: "user", content: "I'm hungry" }],
    });
    expect(unknown).toMatchObject({
      allow: false,
      code: "invalid_input",
      message: ADD_GATE_BLOCKED_MESSAGE,
      hint: ADD_GATE_BLOCKED_HINT,
    });

    const mismatch = gateAddToCart({
      dishId: "D0001",
      latestUserMessage: "Add masala dosa",
      messages: [{ role: "user", content: "Add masala dosa" }],
      turnDishes: new Map([["D0001", "Paneer Tikka"]]),
    });
    expect(mismatch).toMatchObject({
      allow: false,
      code: "invalid_input",
      message: ADD_GATE_BLOCKED_MESSAGE,
      hint: ADD_GATE_BLOCKED_HINT,
    });

    const wordShare = gateAddToCart({
      dishId: "D0001",
      latestUserMessage: "Add paneer tikka please",
      messages: [{ role: "user", content: "Add paneer tikka please" }],
      turnDishes: new Map([["D0001", "Paneer Tikka"]]),
    });
    expect(wordShare).toEqual({ allow: true });

    for (const reply of ["yes", "add the listed items", "add it", "add the first one"]) {
      const allowed = gateAddToCart({
        dishId: "D0001",
        latestUserMessage: reply,
        messages: [
          { role: "user", content: "I'm hungry" },
          { role: "assistant", content: "I recommend Paneer Tikka (Rs 220). Want me to add it?" },
          { role: "user", content: reply },
        ],
        turnDishes: new Map([["D0001", "Paneer Tikka"]]),
      });
      expect(allowed).toEqual({ allow: true });
    }
  });

  it("tracks blocked add dishes and returns duplicate_add on a repeat block in one turn", () => {
    const first = recordBlockedAddDish(new Set<string>(), " D0001 ");
    expect(first.repeated).toBe(false);
    expect([...first.blockedDishes]).toEqual(["D0001"]);

    const second = recordBlockedAddDish(first.blockedDishes, "D0001");
    expect(second.repeated).toBe(true);
    if (second.repeated) {
      expect(second.error).toEqual({
        error: "duplicate_add",
        message:
          "Not added. This dish was already refused this turn. Stop and ask the user which dish they want.",
        hint: "Call view_cart before adding it again.",
      });
    }
    // Input set is never mutated.
    expect([...first.blockedDishes]).toEqual(["D0001"]);

    const otherDish = recordBlockedAddDish(second.blockedDishes, "D0002");
    expect(otherDish.repeated).toBe(false);
    expect([...otherDish.blockedDishes]).toEqual(["D0001", "D0002"]);
  });

  it("replaces the intent 2 no-tool reply that invented three restaurants", () => {
    const result = guardFinalReply({
      reply:
        "I found a few safe Jain options in Mumbai. Here are the top picks:\n\n1. **Shree Annapurna** – South Indian, 4.6★, ₹₹, ~25 min\n2. **Veggie Delight** – North Indian, 4.4★, ₹, ~20 min\n3. **Green Bowl** – Healthy, 4.3★, ₹₹, ~30 min\n\nWhich one would you like me to pull the menu for?",
      turnToolCalls: 0,
      toolResults: [
        {
          restaurants: [],
          hint: "No restaurant matched. Try another name or cuisine; do not invent one.",
        },
        {
          restaurants: [],
          hint: "No restaurant matched. Try another name or cuisine; do not invent one.",
        },
      ],
      assistantMessages: [
        "I couldn’t find any open restaurants in Mumbai matching “light lunch”. Could you suggest a specific cuisine or dish you’d like?",
      ],
      userMessages: [
        "get me a light jain lunch",
        "Any restaurant is fine, pick the best safe option.",
      ],
      profileBudget: null,
    });

    expect(result).toEqual({
      replaced: true,
      reply: REPLY_GUARD_FALLBACK,
      reason: "name",
      candidates: ["Shree Annapurna", "Veggie Delight", "Green Bowl"],
    });
  });

  it("keeps a no-tool reply naming a dish from the previous assistant message", () => {
    const result = guardFinalReply({
      reply: "Paneer Tikka is a good choice from that menu.",
      turnToolCalls: 0,
      toolResults: [],
      assistantMessages: [
        "I recommend Paneer Tikka. Want me to add it?",
      ],
      userMessages: ["get me a light jain lunch"],
      profileBudget: null,
    });

    expect(result).toEqual({
      replaced: false,
      reply: "Paneer Tikka is a good choice from that menu.",
    });
  });

  it("keeps a no-tool reply whose dish name uses U+202F spaces when grounded", () => {
    const reply = "Bhel\u202fPuri is a good choice from that menu.";
    const result = guardFinalReply({
      reply,
      turnToolCalls: 0,
      toolResults: [{ dishes: [{ name: "Bhel Puri", price: 114 }] }],
      assistantMessages: ["I recommend Bhel\u202fPuri."],
      userMessages: ["a dessert under 150"],
      profileBudget: null,
    });

    expect(result).toEqual({ replaced: false, reply });
  });

  it('keeps a no-tool reply with "₹500 budget" grounded by the profile budget', () => {
    const result = guardFinalReply({
      reply: "That fits your ₹500 budget.",
      turnToolCalls: 0,
      toolResults: [],
      assistantMessages: [],
      userMessages: ["something affordable"],
      profileBudget: 500,
    });

    expect(result).toEqual({
      replaced: false,
      reply: "That fits your ₹500 budget.",
    });
  });

  it("never replaces a turn that called a tool, including a successful place_order", () => {
    const result = guardFinalReply({
      reply: "Order placed for Paneer Tikka and a ₹499 surprise.",
      turnToolCalls: 1,
      toolResults: [{ order_id: "O1", status: "PLACED", total: 250 }],
      assistantMessages: [],
      userMessages: ["order it"],
      profileBudget: null,
    });

    expect(result).toEqual({
      replaced: false,
      reply: "Order placed for Paneer Tikka and a ₹499 surprise.",
    });
  });

  it('keeps "**Total**" in a no-tool reply unchanged', () => {
    const result = guardFinalReply({
      reply: "**Total**: ₹2,000",
      turnToolCalls: 0,
      toolResults: [],
      assistantMessages: [],
      userMessages: ["what is the total?"],
      profileBudget: null,
    });

    expect(result).toEqual({
      replaced: false,
      reply: "**Total**: ₹2,000",
    });
  });

  it("replaces an ungrounded rupee price in a no-tool reply", () => {
    const result = guardFinalReply({
      reply: "That will be ₹499 with free delivery.",
      turnToolCalls: 0,
      toolResults: [],
      assistantMessages: [],
      userMessages: ["something cheap"],
      profileBudget: null,
    });

    expect(result).toEqual({
      replaced: true,
      reply: REPLY_GUARD_FALLBACK,
      reason: "price",
      candidates: ["₹499"],
    });
  });

  it("stores a reply-guard replacement instead of the original streamed text", () => {
    let content = applyAssistantText("", {
      delta: "I found a few safe Jain options",
    });
    content = applyAssistantText(content, {
      delta: REPLY_GUARD_FALLBACK,
      replace: true,
    });
    expect(content).toBe(REPLY_GUARD_FALLBACK);
    expect(content).not.toContain("safe Jain options");
    expect(applyAssistantText(content, { delta: " Thanks." })).toBe(
      `${REPLY_GUARD_FALLBACK} Thanks.`,
    );
  });

  it("formats deterministic fallback summaries for state-changing tools", () => {
    expect(
      formatStateToolSummary("place_order", { order_id: "ord_123", total: 350, eta_minutes: 25 }),
    ).toBe("Order ord_123 placed, total ₹350, ETA 25 min.");
    expect(formatStateToolSummary("cancel_order", { order_id: "ord_123" })).toBe("Order ord_123 cancelled.");
    expect(formatStateToolSummary("add_to_cart", { items: [{}, {}], total: 400 })).toBe(
      "Cart updated: 2 items, total ₹400.",
    );
  });

  it("keeps order_id and confirmation_id in trimmed history and compacts matching_dishes", () => {
    const trimmed = trimHistory([
      {
        role: "user",
        content: "order",
      },
      {
        role: "assistant",
        content: "Placed.",
        toolCalls: [
          {
            id: "1",
            name: "preview_order",
            args: {},
            result: { confirmation_id: "cf_keep_1" },
            status: "done",
          },
          {
            id: "2",
            name: "place_order",
            args: {},
            result: { order_id: "ord_keep_9", status: "PLACED" },
            status: "done",
          },
        ],
      },
    ]);
    expect(trimmed[1]?.content).toContain("cf_keep_1");
    expect(trimmed[1]?.content).toContain("ord_keep_9");

    const compacted = compactToolResult("search_restaurants", {
      restaurants: [
        {
          id: "R1",
          name: "Chaat Hub",
          rating: 4.4,
          eta_minutes: 21,
          price_band: 2,
          matching_dishes: [{ id: "D1", name: "Samosa", price: 60, safe_for_you: true, extra: "x" }],
        },
      ],
    }) as { restaurants: Array<{ matching_dishes?: unknown[] }> };
    expect(compacted.restaurants[0]?.matching_dishes).toEqual([
      { id: "D1", name: "Samosa", price: 60, safe_for_you: true },
    ]);
  });

  it("puts model_not_found / 404 on a 10-minute cooldown and skips it on later steps", async () => {
    const cooldowns = new Map<string, number>();
    let now = 1_000;
    const attempts: string[] = [];

    const first = await runWithFallback({
      models: ["missing-model", "good-model"],
      cooldowns,
      now: () => now,
      attempt: async (model) => {
        attempts.push(model);
        if (model === "missing-model") throw { statusCode: 404, message: "model_not_found" };
        return "ok-1";
      },
    });
    expect(first.model).toBe("good-model");
    expect(cooldowns.get("missing-model")).toBe(1_000 + MODEL_UNAVAILABLE_COOLDOWN_MS);
    expect(MODEL_UNAVAILABLE_COOLDOWN_MS).toBe(10 * 60_000);

    // 5 minutes later, missing-model is still on cooldown and must be skipped.
    now += 5 * 60_000;
    const second = await runWithFallback({
      models: ["missing-model", "good-model"],
      cooldowns,
      now: () => now,
      attempt: async (model) => {
        attempts.push(model);
        return "ok-2";
      },
    });
    expect(second.model).toBe("good-model");
    expect(attempts).toEqual(["missing-model", "good-model", "good-model"]);
  });

  it("retries once on the next model after a 400 tool-validation error", async () => {
    const cooldowns = new Map<string, number>();
    const attempts: string[] = [];
    const events: Array<{ model: string; outcome: string }> = [];

    const result = await runWithFallback({
      models: ["model-a", "model-b"],
      cooldowns,
      now: () => 10_000,
      onEvent: (event) => events.push(event),
      attempt: async (model) => {
        attempts.push(model);
        if (model === "model-a") {
          throw { statusCode: 400, message: "Invalid tool call: minLength: got 0, want 1" };
        }
        return "answer";
      },
    });

    expect(result).toEqual({ model: "model-b", value: "answer", requests: 2 });
    expect(attempts).toEqual(["model-a", "model-b"]);
    expect(events).toEqual([
      { model: "model-a", outcome: "tool_validation" },
      { model: "model-b", outcome: "ok" },
    ]);
    // The failing model is skipped only for this step, not globally cooled down.
    expect(cooldowns.has("model-a")).toBe(false);
  });

  it("does not retry more than once after repeated 400 tool-validation errors", async () => {
    const attempts: string[] = [];
    const events: Array<{ model: string; outcome: string }> = [];

    await expect(
      runWithFallback({
        models: ["model-a", "model-b", "model-c"],
        cooldowns: new Map(),
        now: () => 10_000,
        onEvent: (event) => events.push(event),
        attempt: async (model) => {
          attempts.push(model);
          throw { statusCode: 400, message: "maximum: got 100, want 99" };
        },
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(attempts).toEqual(["model-a", "model-b"]);
    expect(events).toEqual([{ model: "model-a", outcome: "tool_validation" }]);
  });
});

describe("empty reply recovery", () => {
  it("retries once on the next model with the tool error instruction and falls back if still empty", async () => {
    const calls: Array<{ model: string; step: number; retryInstruction?: string }> = [];
    let retryEvents = 0;

    const result = await runAgentLoop({
      initialMessages: [{ role: "user", content: "add idli" }],
      models: ["model-a", "model-b", "model-c"],
      maxSteps: 2,
      runStep: async ({ model, step, retryInstruction }) => {
        calls.push({ model, step, ...(retryInstruction ? { retryInstruction } : {}) });
        return {
          responseMessages: [],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          hasToolCalls: false,
          emptyReplyAfterToolError: { errorMessage: "Invalid dish_id" },
        };
      },
      onEmptyReplyRetry: () => {
        retryEvents += 1;
      },
    });

    expect(calls).toEqual([
      { model: "model-a", step: 0 },
      {
        model: "model-b",
        step: 0,
        retryInstruction: emptyReplyRetryInstruction("Invalid dish_id"),
      },
    ]);
    expect(calls[1]?.retryInstruction).toBe(
      "The last tool call failed: Invalid dish_id. Fix the arguments and retry, or ask the user one question.",
    );
    expect(retryEvents).toBe(1);
    expect(result.emptyReplyFallback).toBe(EMPTY_REPLY_FALLBACK);
    expect(result.requests).toBe(2);
    expect(result.model).toBe("model-b");
    expect(result.usage).toEqual({ input_tokens: 2, output_tokens: 2, total_tokens: 4 });
  });

  it("uses the retried reply without falling back when the next model answers", async () => {
    const calls: Array<{ model: string; retryInstruction?: string }> = [];
    let retryEvents = 0;

    const result = await runAgentLoop({
      initialMessages: [{ role: "user", content: "add idli" }],
      models: ["model-a", "model-b"],
      runStep: async ({ model, retryInstruction }) => {
        calls.push({ model, ...(retryInstruction ? { retryInstruction } : {}) });
        if (model === "model-a") {
          return {
            responseMessages: [],
            usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 },
            hasToolCalls: false,
            emptyReplyAfterToolError: { errorMessage: "Invalid dish_id" },
          };
        }
        return {
          responseMessages: [{ role: "assistant", content: "Added Idli." }],
          usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
          hasToolCalls: false,
        };
      },
      onEmptyReplyRetry: () => {
        retryEvents += 1;
      },
    });

    expect(calls).toEqual([
      { model: "model-a" },
      {
        model: "model-b",
        retryInstruction: emptyReplyRetryInstruction("Invalid dish_id"),
      },
    ]);
    expect(retryEvents).toBe(1);
    expect(result.emptyReplyFallback).toBeUndefined();
    expect(result.model).toBe("model-b");
    expect(result.requests).toBe(2);
  });

  it("clears the latest tool error after a successful tool result", () => {
    const error = nextLatestToolError(null, true, { message: "Invalid dish_id" });
    expect(error).toBe("Invalid dish_id");
    expect(nextLatestToolError(error, false, { items: [] })).toBeNull();
    expect(nextLatestToolError(null, false, { items: [] })).toBeNull();
    expect(nextLatestToolError(error, true, { error: "duplicate_add" })).toBe("duplicate_add");
    expect(nextLatestToolError(null, true, {})).toBe("Tool call failed.");
  });

  it("retries once with the no-results instruction after a successful tool result and falls back", async () => {
    const calls: Array<{ model: string; retryInstruction?: string }> = [];
    let latestToolError: string | null = null;
    let firstStep = true;
    let retryEvents = 0;

    const result = await runAgentLoop({
      initialMessages: [{ role: "user", content: "add idli" }],
      models: ["model-a", "model-b"],
      maxSteps: 3,
      runStep: async ({ model, retryInstruction }) => {
        calls.push({ model, ...(retryInstruction ? { retryInstruction } : {}) });
        if (firstStep) {
          firstStep = false;
          latestToolError = nextLatestToolError(latestToolError, true, { message: "Invalid dish_id" });
          latestToolError = nextLatestToolError(latestToolError, false, { items: [] });
          return {
            responseMessages: [],
            usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 },
            hasToolCalls: true,
          };
        }
        return {
          responseMessages: [],
          usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 },
          hasToolCalls: false,
          ...(latestToolError
            ? { emptyReplyAfterToolError: { errorMessage: latestToolError } }
            : { emptyReplyAfterToolCall: {} }),
        };
      },
      onEmptyReplyRetry: () => {
        retryEvents += 1;
      },
    });

    expect(calls).toEqual([
      { model: "model-a" },
      { model: "model-a" },
      { model: "model-b", retryInstruction: EMPTY_REPLY_NO_RESULTS_INSTRUCTION },
    ]);
    expect(latestToolError).toBeNull();
    expect(retryEvents).toBe(1);
    expect(result.emptyReplyFallback).toBe(EMPTY_REPLY_FALLBACK);
  });

  it("retries once on the next model after an empty search result and falls back", async () => {
    const calls: Array<{ model: string; retryInstruction?: string }> = [];
    let retryEvents = 0;

    const result = await runAgentLoop({
      initialMessages: [{ role: "user", content: "a dessert under 150" }],
      models: ["model-a", "model-b", "model-c"],
      runStep: async ({ model, retryInstruction }) => {
        calls.push({ model, ...(retryInstruction ? { retryInstruction } : {}) });
        return {
          responseMessages: [],
          usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 },
          hasToolCalls: false,
          emptyReplyAfterToolCall: {},
        };
      },
      onEmptyReplyRetry: () => {
        retryEvents += 1;
      },
    });

    expect(calls).toEqual([
      { model: "model-a" },
      { model: "model-b", retryInstruction: EMPTY_REPLY_NO_RESULTS_INSTRUCTION },
    ]);
    expect(calls[1]?.retryInstruction).toBe(
      "The last tool call returned no results. Search again with a dish or restaurant name only, or ask the user one question.",
    );
    expect(retryEvents).toBe(1);
    expect(result.emptyReplyFallback).toBe(EMPTY_REPLY_FALLBACK);
    expect(result.requests).toBe(2);
    expect(result.model).toBe("model-b");
  });

  it("keeps the state-action summary without retrying or using the generic fallback", async () => {
    const calls: string[] = [];
    let retryEvents = 0;
    const summary = formatStateToolSummary("add_to_cart", {
      items: [{ dish_id: "D0178", qty: 1 }],
      total: 114,
    });

    const result = await runAgentLoop({
      initialMessages: [{ role: "user", content: "add bhel puri" }],
      models: ["model-a", "model-b"],
      runStep: async ({ model }) => {
        calls.push(model);
        return {
          responseMessages: [],
          usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 },
          hasToolCalls: false,
          emptyReplyAfterToolCall: { stateActionSummary: summary },
        };
      },
      onEmptyReplyRetry: () => {
        retryEvents += 1;
      },
    });

    expect(calls).toEqual(["model-a"]);
    expect(retryEvents).toBe(0);
    expect(result.emptyReplyFallback).toBe(summary);
    expect(result.emptyReplyFallback).not.toBe(EMPTY_REPLY_FALLBACK);
  });
});

describe("model-facing tool schema and arguments", () => {
  it("removes numeric and string constraints recursively while keeping enum and const", () => {
    const schema = z.toJSONSchema(
      z.object({
        qty: z.number().int().min(1).max(99),
        kind: z.enum(["veg", "nonveg"]),
        query: z.string().trim().min(1).max(120).regex(/^.+$/),
      }),
    ) as Record<string, unknown>;
    const withConst = {
      ...schema,
      properties: {
        ...(schema.properties as Record<string, unknown>),
        version: { type: "string", const: "v1" },
      },
      pattern: "^object$",
      format: "custom",
      exclusiveMinimum: 0,
      exclusiveMaximum: 100,
    };
    const snapshot = structuredClone(withConst);

    const sanitized = sanitizeModelToolSchema(withConst);

    // The original MCP-side schema copy must never be mutated.
    expect(withConst).toEqual(snapshot);
    expect(sanitized).toEqual({
      ...schema,
      properties: {
        qty: { type: "integer", description: "Allowed range: 1 to 99." },
        kind: { type: "string", enum: ["veg", "nonveg"] },
        query: { type: "string", description: "Allowed length: 1 to 120." },
        version: { type: ["string", "null"], const: "v1" },
      },
    });
    const serialized = JSON.stringify(sanitized);
    for (const key of [
      "minLength",
      "maxLength",
      "minimum",
      "maximum",
      "exclusiveMinimum",
      "exclusiveMaximum",
      "pattern",
      "format",
    ]) {
      expect(serialized).not.toContain(`"${key}"`);
    }
  });

  it("allows null for optional string, integer, boolean and enum properties but not required ones", () => {
    const raw = {
      type: "object",
      properties: {
        required_note: { type: "string", minLength: 1 },
        required_kind: { type: "string", enum: ["veg", "nonveg"] },
        note: { type: "string", minLength: 1 },
        qty: { type: "integer", minimum: 1, maximum: 99 },
        open_only: { type: "boolean" },
        kind: { type: "string", enum: ["veg", "nonveg"] },
        mixed: { type: ["string", "number"] },
        already_nullable: { type: ["string", "null"] },
        option_any: { anyOf: [{ type: "string" }, { type: "number" }] },
        option_one: { oneOf: [{ type: "string" }, { type: "number" }] },
        existing_null_branch: { anyOf: [{ type: "string" }, { type: "null" }] },
      },
      required: ["required_note", "required_kind"],
    };
    const snapshot = structuredClone(raw);

    const sanitized = sanitizeModelToolSchema(raw);
    const properties = sanitized.properties as Record<string, Record<string, unknown>>;

    // The original MCP-side schema copy must never be mutated.
    expect(raw).toEqual(snapshot);
    expect(properties.required_note).toEqual({
      type: "string",
      description: "Minimum length: 1.",
    });
    expect(properties.required_kind).toEqual({ type: "string", enum: ["veg", "nonveg"] });
    expect(properties.note).toEqual({
      type: ["string", "null"],
      description: "Minimum length: 1.",
    });
    expect(properties.qty).toEqual({
      type: ["integer", "null"],
      description: "Allowed range: 1 to 99.",
    });
    expect(properties.open_only).toEqual({ type: ["boolean", "null"] });
    expect(properties.kind).toEqual({ type: ["string", "null"], enum: ["veg", "nonveg", null] });
    expect(properties.mixed).toEqual({ type: ["string", "number", "null"] });
    expect(properties.already_nullable).toEqual({ type: ["string", "null"] });
    expect(properties.option_any).toEqual({
      anyOf: [{ type: "string" }, { type: "number" }, { type: "null" }],
    });
    expect(properties.option_one).toEqual({
      oneOf: [{ type: "string" }, { type: "number" }, { type: "null" }],
    });
    expect(properties.existing_null_branch).toEqual({
      anyOf: [{ type: "string" }, { type: "null" }],
    });
  });

  it("moves schema bounds into descriptions without mutating the original schema", () => {
    const raw = {
      type: "object",
      properties: {
        qty: {
          type: "integer",
          minimum: 1,
          maximum: 4,
          description: "Quantity.",
        },
        qty2: { type: "integer", minimum: 1, maximum: 99 },
        code: { type: "string", minLength: 1 },
        label: { type: "string", maxLength: 10, description: "Label." },
      },
      required: ["qty", "qty2", "code", "label"],
    };
    const snapshot = structuredClone(raw);

    const sanitized = sanitizeModelToolSchema(raw);
    const properties = sanitized.properties as Record<string, Record<string, unknown>>;

    expect(raw).toEqual(snapshot);
    expect(properties.qty).toEqual({
      type: "integer",
      description: "Quantity. Allowed range: 1 to 4.",
    });
    expect(properties.qty2).toEqual({
      type: "integer",
      description: "Allowed range: 1 to 99.",
    });
    expect(properties.code).toEqual({
      type: "string",
      description: "Minimum length: 1.",
    });
    expect(properties.label).toEqual({
      type: "string",
      description: "Label. Maximum length: 10.",
    });
  });

  it("makes optional fields nullable in the real SearchIn and MenuIn schemas", () => {
    const searchRaw = z.toJSONSchema(SearchIn) as Record<string, unknown>;
    const searchSnapshot = structuredClone(searchRaw);
    const search = sanitizeModelToolSchema(searchRaw);
    const searchProperties = search.properties as Record<string, Record<string, unknown>>;
    expect(searchRaw).toEqual(searchSnapshot);
    expect(searchProperties.cuisine?.type).toEqual(["string", "null"]);
    expect(searchProperties.query?.type).toEqual(["string", "null"]);
    expect(searchProperties.max_price_band?.description).toBe(
      "Price band from 1 (cheapest) to 4. NOT rupees. For a rupee budget, pick a restaurant first and use get_menu max_price. Allowed range: 1 to 4.",
    );
    expect(SearchIn.safeParse({ max_price_band: 4 }).success).toBe(true);
    expect(SearchIn.safeParse({ max_price_band: 5 }).success).toBe(false);

    const menuRaw = z.toJSONSchema(MenuIn) as Record<string, unknown>;
    const menuSnapshot = structuredClone(menuRaw);
    const menu = sanitizeModelToolSchema(menuRaw);
    const menuProperties = menu.properties as Record<string, Record<string, unknown>>;
    expect(menuRaw).toEqual(menuSnapshot);
    expect(menuProperties.query?.type).toEqual(["string", "null"]);
    expect(menuProperties.restaurant_id?.type).toBe("string");
    expect(menu.required).toEqual(["restaurant_id"]);
  });

  it("drops empty optional cuisine and query so the MCP input schema accepts the call", () => {
    const searchSchema = z.toJSONSchema(SearchIn) as Record<string, unknown>;
    const searchArgs = cleanToolArgs(
      { query: "", cuisine: "", city: "Bengaluru", open_only: true },
      searchSchema,
    );
    expect(searchArgs).toEqual({ city: "Bengaluru", open_only: true });
    expect(SearchIn.safeParse(searchArgs).success).toBe(true);
    // Server-side validation stays strict: an empty value sent directly is rejected.
    expect(SearchIn.safeParse({ query: "" }).success).toBe(false);
    expect(SearchIn.safeParse({ cuisine: "" }).success).toBe(false);

    const menuSchema = z.toJSONSchema(MenuIn) as Record<string, unknown>;
    const menuArgs = cleanToolArgs({ restaurant_id: "R001", query: "" }, menuSchema);
    expect(menuArgs).toEqual({ restaurant_id: "R001" });
    expect(MenuIn.safeParse(menuArgs).success).toBe(true);
  });

  it("keeps required fields even when they are empty and drops null optionals", () => {
    const menuSchema = z.toJSONSchema(MenuIn) as Record<string, unknown>;
    const cleaned = cleanToolArgs(
      { restaurant_id: "", query: null, safe_only: null },
      menuSchema,
    );
    expect(cleaned).toEqual({ restaurant_id: "" });
    // Let the MCP server return its structured error for the empty required id.
    expect(MenuIn.safeParse(cleaned).success).toBe(false);
  });

  it("replaces Unicode spaces in every string argument without lowercasing", () => {
    const menuSchema = z.toJSONSchema(MenuIn) as Record<string, unknown>;
    const cleaned = cleanToolArgs(
      { restaurant_id: "R001", query: "Paneer\u202fTikka\u00a0Special" },
      menuSchema,
    );
    expect(cleaned).toEqual({ restaurant_id: "R001", query: "Paneer Tikka Special" });
  });
});

describe("add_to_cart gate transcript replays", () => {
  const idliDishes = new Map([["D0005", "Idli Sambar"]]);

  it("allows Bhel Puri from the exact U+202F transcript", () => {
    const messages: GateMessages = [
      { role: "user", content: "a dessert under 150" },
      {
        role: "assistant",
        content:
          "Here are a few safe, vegetarian items under\u202f₹150 from Dosa\u202fCafe\u202f8:\n\n- Bhel\u202fPuri –\u202f₹114  \n- Vada\u202fPav –\u202f₹143  \n- Dabeli –\u202f₹143  \n\nWould you like to add any of these to your cart? (Just tell me the dish name and quantity.)",
      },
      { role: "user", content: "ok add the first one" },
    ];
    const turnDishes = new Map([
      ["D0178", "Bhel Puri"],
      ["D0179", "Vada Pav"],
      ["D0180", "Dabeli"],
    ]);
    expect(
      gateAddToCart({
        dishId: "D0178",
        latestUserMessage: "ok add the first one",
        messages,
        turnDishes,
      }),
    ).toEqual({ allow: true });
  });

  it("blocks a different listed dish that is not named in the message", () => {
    const messages: GateMessages = [
      { role: "user", content: "a dessert under 150" },
      {
        role: "assistant",
        content:
          "Here are a few safe, vegetarian items under\u202f₹150 from Dosa\u202fCafe\u202f8:\n\n- Bhel\u202fPuri –\u202f₹114  \n- Vada\u202fPav –\u202f₹143  \n- Dabeli –\u202f₹143  \n\nWould you like to add any of these to your cart? (Just tell me the dish name and quantity.)",
      },
      { role: "user", content: "ok add Bhel\u202fPuri" },
    ];
    const result = gateAddToCart({
      dishId: "D0179",
      latestUserMessage: "ok add Bhel\u202fPuri",
      messages,
      turnDishes: new Map([
        ["D0178", "Bhel Puri"],
        ["D0179", "Vada Pav"],
        ["D0180", "Dabeli"],
      ]),
    });
    expect(result).toMatchObject({
      allow: false,
      code: "invalid_input",
      message: ADD_GATE_BLOCKED_MESSAGE,
      hint: ADD_GATE_BLOCKED_HINT,
    });
  });

  it("allows Idli Sambar after order 2 idli, restaurant question, chaat hub 1", () => {
    const messages: GateMessages = [
      { role: "user", content: "order 2 idli" },
      { role: "assistant", content: "Which restaurant would you like to order from?" },
      { role: "user", content: "chaat hub 1" },
    ];
    expect(
      gateAddToCart({
        dishId: "D0005",
        latestUserMessage: "chaat hub 1",
        messages,
        turnDishes: idliDishes,
      }),
    ).toEqual({ allow: true });
  });

  it("allows the live offer -> ok add case with an earlier get_menu result", () => {
    const messages: GateMessages = [
      { role: "user", content: "order 2 idli" },
      { role: "assistant", content: "Which restaurant would you like to order from?" },
      { role: "user", content: "chaat hub 1" },
      {
        role: "assistant",
        content:
          "I couldn't find a plain “Idli” dish at Chaat Hub 1. The menu has “Idli Sambar” variants. Would you like to order 2 Idli Sambar instead?",
        toolCalls: [
          {
            id: "menu-1",
            name: "get_menu",
            args: { restaurant_id: "R001" },
            result: {
              restaurant: { id: "R001", name: "Chaat Hub 1" },
              items: [{ id: "D0005", name: "Idli Sambar", price: 60, safe_for_you: true }],
            },
            status: "done",
            isError: false,
          },
        ],
      },
      { role: "user", content: "ok add" },
    ];
    expect(
      gateAddToCart({ dishId: "D0005", latestUserMessage: "ok add", messages }),
    ).toEqual({ allow: true });
  });

  it("allows Idli Sambar after the assistant offers it and the user says ok add", () => {
    const messages: GateMessages = [
      { role: "user", content: "order 2 idli" },
      { role: "assistant", content: "Would you like to order 2 Idli Sambar?" },
      { role: "user", content: "ok add" },
    ];
    expect(
      gateAddToCart({
        dishId: "D0005",
        latestUserMessage: "ok add",
        messages,
        turnDishes: idliDishes,
      }),
    ).toEqual({ allow: true });
  });

  it("blocks a vague i am hungry message", () => {
    const result = gateAddToCart({
      dishId: "D0005",
      latestUserMessage: "i am hungry",
      messages: [{ role: "user", content: "i am hungry" }],
      turnDishes: idliDishes,
    });
    expect(result).toMatchObject({ allow: false, code: "invalid_input" });
  });

  it("keeps add the first two working after show the menu", () => {
    const messages: GateMessages = [
      { role: "user", content: "show the menu" },
      {
        role: "assistant",
        content: "1. Idli Sambar (Rs 60)\n2. Masala Dosa (Rs 80)\nWhich ones should I add?",
      },
      { role: "user", content: "add the first two" },
    ];
    expect(
      gateAddToCart({
        dishId: "D0005",
        latestUserMessage: "add the first two",
        messages,
        turnDishes: idliDishes,
      }),
    ).toEqual({ allow: true });
  });

  it("does not allow add masala dosa to add a different dish id", () => {
    const result = gateAddToCart({
      dishId: "D0005",
      latestUserMessage: "add masala dosa",
      messages: [{ role: "user", content: "add masala dosa" }],
      turnDishes: new Map([
        ["D0005", "Idli Sambar"],
        ["D0002", "Masala Dosa"],
      ]),
    });
    expect(result).toMatchObject({ allow: false, code: "invalid_input" });
  });

  it("keeps the word-share path uncapped for long messages", () => {
    expect(
      gateAddToCart({
        dishId: "D0005",
        latestUserMessage: "add 2 idli sambar from chaat hub 1",
        messages: [{ role: "user", content: "add 2 idli sambar from chaat hub 1" }],
        turnDishes: idliDishes,
      }),
    ).toEqual({ allow: true });
  });

  it("blocks the offered-dish path for long or menu-browsing replies", () => {
    const offer: GateMessages = [
      { role: "assistant", content: "Would you like to order 2 Idli Sambar?" },
    ];
    for (const reply of [
      "ok, show me the menu",
      "ok sure please go ahead and add it to my cart",
    ]) {
      const result = gateAddToCart({
        dishId: "D0005",
        latestUserMessage: reply,
        messages: [...offer, { role: "user", content: reply }],
        turnDishes: idliDishes,
      });
      expect(result).toMatchObject({ allow: false, code: "invalid_input" });
    }
  });

  it("logs one JSON add_gate_block line with diagnostic counts", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const messages: GateMessages = [
        { role: "assistant", content: "Would you like to order 2 Idli Sambar?" },
        { role: "user", content: "ok, show me the menu" },
      ];
      gateAddToCart({
        dishId: "D0005",
        latestUserMessage: "ok, show me the menu",
        messages,
        turnDishes: idliDishes,
      });
      expect(spy).toHaveBeenCalledTimes(1);
      const line = String(spy.mock.calls[0][0]);
      expect(line).not.toContain("\n");
      expect(JSON.parse(line)).toMatchObject({
        event: "add_gate_block",
        dishId: "D0005",
        dishName: "Idli Sambar",
        userMsgCount: 1,
        assistantMsgCount: 1,
        knownDishCount: 1,
        reason: "too_long_or_browse",
      });
    } finally {
      spy.mockRestore();
    }
  });
});
