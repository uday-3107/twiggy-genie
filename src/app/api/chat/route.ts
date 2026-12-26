import { z } from "zod";
import { createGroq } from "@ai-sdk/groq";
import {
  dynamicTool,
  jsonSchema,
  streamText,
  isStepCount,
  type JSONSchema7,
  type ModelMessage,
  type ToolSet,
} from "ai";
import { authUser, bearer } from "@/lib/auth";
import { openMcp, type McpConnection } from "@/lib/mcp-client";
import {
  ModelBusyError,
  NoFallbackError,
  parseModels,
  type FallbackEvent,
} from "@/lib/llm";
import { runAgentLoop } from "@/lib/agent-loop";
import {
  addToCartKey,
  buildInstructions,
  cleanToolArgs,
  compactCartForPrompt,
  compactToolResult,
  formatStateToolSummary,
  guardFinalReply,
  MAX_HISTORY_TURNS,
  nextLatestToolError,
  previousAssistantWasInterrupted,
  sanitizeModelToolSchema,
  trimHistory,
} from "@/lib/agent-policy";
import {
  gateAddToCart,
  gatePlaceOrder,
  inspectConversation,
  recordBlockedAddDish,
  type PendingPreview,
} from "@/lib/confirmation-gate";
import type {
  CartState,
  ChatEvent,
  ChatMessage,
  OrderState,
  PreviewState,
  Usage,
} from "@/lib/chat-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ToolEventIn = z.object({
  id: z.string().max(120).optional(),
  name: z.string().max(80),
  args: z.unknown().optional(),
  result: z.unknown().optional(),
  status: z.enum(["running", "done", "error"]).optional(),
  isError: z.boolean().optional(),
});

const MessageIn = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(8000),
  toolCalls: z.array(ToolEventIn).max(60).optional(),
  interrupted: z.boolean().optional(),
});

const ChatIn = z.object({
  messages: z.array(MessageIn).min(1).max(40),
  active_order_id: z.string().trim().min(1).max(80).optional().nullable(),
});

function jsonError(error: string, message: string, hint: string, status: number): Response {
  return Response.json({ error, message, hint }, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeUsage(raw: unknown): Usage {
  const data = isRecord(raw) ? raw : {};
  const input = typeof data.inputTokens === "number" ? data.inputTokens : 0;
  const output = typeof data.outputTokens === "number" ? data.outputTokens : 0;
  const total = typeof data.totalTokens === "number" ? data.totalTokens : input + output;
  return { input_tokens: input, output_tokens: output, total_tokens: total };
}

const encoder = new TextEncoder();

export async function POST(req: Request) {
  const token = bearer(req);
  if (!token) {
    return jsonError("unauthorized", "Please sign in again.", "Create a new profile to get started.", 401);
  }
  let user;
  try {
    user = await authUser(req);
  } catch (error) {
    console.error("Chat auth lookup failed:", error instanceof Error ? error.message : "unknown");
    return jsonError("server_error", "We could not check your profile right now.", "Try again in a moment.", 500);
  }
  if (!user) {
    return jsonError("unauthorized", "Please sign in again.", "Create a new profile to get started.", 401);
  }

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return jsonError(
      "agent_not_configured",
      "The assistant is not configured yet.",
      "Add GROQ_API_KEY in the server environment, then restart.",
      503,
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return jsonError("invalid_input", "Invalid chat request.", "Send a JSON body with messages.", 400);
  }
  const parsed = ChatIn.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError(
      "invalid_input",
      "Invalid chat request.",
      "Send messages with role, content, and optional toolCalls.",
      400,
    );
  }

  const incoming = parsed.data.messages;
  let lastUser: (typeof incoming)[number] | undefined;
  for (let index = incoming.length - 1; index >= 0; index--) {
    if (incoming[index].role === "user") {
      lastUser = incoming[index];
      break;
    }
  }
  if (!lastUser) {
    return jsonError("invalid_input", "A user message is required.", "Type what you would like to order.", 400);
  }
  const latestUserMessage = lastUser.content;
  const historyMessages: ChatMessage[] = incoming.map((message) => ({
    role: message.role,
    content: message.content,
    interrupted: message.interrupted,
    toolCalls: message.toolCalls?.map((tool) => ({
      id: tool.id ?? "",
      name: tool.name,
      args: tool.args ?? {},
      result: tool.result,
      status: tool.status ?? (tool.isError ? "error" : "done"),
      isError: tool.isError,
    })),
  }));
  const history = trimHistory(historyMessages, MAX_HISTORY_TURNS);
  const interruptedPreviousTurn = previousAssistantWasInterrupted(historyMessages);
  const modelMessages: ModelMessage[] = history.map((message) => ({
    role: message.role,
    content: message.content,
  }));
  // Grounding data for the no-tool reply guard. The client keeps the full
  // conversation it sent, including each tool result and assistant reply.
  const historyToolResults: unknown[] = [];
  const historyAssistantMessages: string[] = [];
  const historyUserMessages: string[] = [];
  for (const message of incoming) {
    if (message.role === "assistant") historyAssistantMessages.push(message.content);
    if (message.role === "user") historyUserMessages.push(message.content);
    for (const tool of message.toolCalls ?? []) {
      if (tool.result !== undefined) historyToolResults.push(tool.result);
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let mcp: McpConnection | null = null;

      const send = (event: ChatEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
        } catch {
          closed = true;
        }
      };

      const closer = async () => {
        if (mcp) {
          await mcp.close();
          mcp = null;
        }
      };

      void (async () => {
        const startedAt = Date.now();
        let model = "";
        let requests = 0;
        let usage: Usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
        let failedAfterOutput = false;
        let lastStateAction = null as { name: string; result: Record<string, unknown> } | null;

        try {
          const url = new URL(req.url);
          mcp = await openMcp(url, token);
          const connection = mcp;

          const initialCartResult = await connection.call("view_cart", {});
          let cart: CartState | null = null;
          if (initialCartResult.ok && isRecord(initialCartResult.data)) {
            cart = initialCartResult.data as unknown as CartState;
            send({ type: "cart", cart });
          }

          const conversation = inspectConversation(incoming);
          let turnPreview: PendingPreview | null = conversation.pending ? { ...conversation.pending } : null;
          let activeOrderId = parsed.data.active_order_id ?? null;

          const instructions = buildInstructions(
            {
              profile: {
                diet: user.diet,
                allergens: user.allergens,
                city: user.city,
                budget: user.budget,
                delivery_address: user.address ?? `${user.city} city centre`,
              },
              cart: compactCartForPrompt(cart),
              pendingPreview: turnPreview
                ? {
                    confirmation_id: turnPreview.id,
                    requires_extra_confirmation: turnPreview.requiresExtra,
                    over_budget: turnPreview.overBudget,
                    expires_at: turnPreview.expiresAt ?? null,
                  }
                : null,
              active_order_id: activeOrderId,
            },
            { interruptedPreviousTurn },
          );

          let toolSeq = 0;
          let attemptHasOutput = false;
          let turnToolCalls = 0;
          let turnHadToolCalls = false;
          const turnToolResults: unknown[] = [];
          const addAttempts = new Set<string>();
          let blockedAddDishes = new Set<string>();
          const turnDishes = new Map<string, string>();
          // Only the latest model-facing tool result matters. An error arms the
          // empty-reply retry; any later successful result clears it.
          let latestToolError: string | null = null;

          const tools: ToolSet = {};
          for (const def of connection.tools) {
            tools[def.name] = dynamicTool({
              description: def.description ?? def.name,
              inputSchema: jsonSchema<Record<string, unknown>>(
                sanitizeModelToolSchema(def.inputSchema) as JSONSchema7,
              ),
              execute: async (args, options) => {
                attemptHasOutput = true;
                turnToolCalls += 1;
                turnHadToolCalls = true;
                const toolId = options?.toolCallId || `call_${++toolSeq}`;
                const rawToolArgs: Record<string, unknown> = isRecord(args) ? args : {};
                const toolArgs = cleanToolArgs(rawToolArgs, def.inputSchema);
                send({ type: "tool-call", id: toolId, name: def.name, args: toolArgs });

                if (def.name === "add_to_cart") {
                  const dishId = typeof toolArgs.dish_id === "string" ? toolArgs.dish_id : undefined;
                  const addGate = gateAddToCart({
                    dishId,
                    latestUserMessage,
                    messages: incoming,
                    turnDishes,
                  });
                  if (!addGate.allow) {
                    const blocked = recordBlockedAddDish(blockedAddDishes, dishId);
                    blockedAddDishes = blocked.blockedDishes;
                    const data = blocked.repeated
                      ? blocked.error
                      : { error: addGate.code, message: addGate.message, hint: addGate.hint };
                    latestToolError = nextLatestToolError(latestToolError, true, data);
                    send({
                      type: "tool-result",
                      id: toolId,
                      name: def.name,
                      args: toolArgs,
                      result: data,
                      isError: true,
                    });
                    return data;
                  }
                  const key = addToCartKey(toolArgs);
                  if (addAttempts.has(key)) {
                    const data = {
                      error: "duplicate_add",
                      message: "That item was already added in this turn.",
                      hint: "Call view_cart before adding it again.",
                    };
                    latestToolError = nextLatestToolError(latestToolError, true, data);
                    send({
                      type: "tool-result",
                      id: toolId,
                      name: def.name,
                      args: toolArgs,
                      result: data,
                      isError: true,
                    });
                    return data;
                  }
                  addAttempts.add(key);
                }

                if (def.name === "place_order") {
                  const gate = gatePlaceOrder({
                    messages: incoming,
                    latestUserMessage,
                    confirmationId:
                      typeof toolArgs.confirmation_id === "string" ? toolArgs.confirmation_id : undefined,
                    acknowledge: toolArgs.acknowledge === true,
                    currentPreview: turnPreview,
                    now: new Date(),
                  });
                  if (!gate.allow) {
                    const data = { error: gate.code, message: gate.message, hint: gate.hint };
                    latestToolError = nextLatestToolError(latestToolError, true, data);
                    send({
                      type: "tool-result",
                      id: toolId,
                      name: def.name,
                      args: toolArgs,
                      result: data,
                      isError: true,
                    });
                    return data;
                  }
                }

                if ((def.name === "track_order" || def.name === "cancel_order") && activeOrderId) {
                  if (typeof toolArgs.order_id !== "string" || !toolArgs.order_id.trim()) {
                    toolArgs.order_id = activeOrderId;
                  }
                }

                const result = await connection.call(def.name, toolArgs);
                const resultData = result.data;
                latestToolError = nextLatestToolError(latestToolError, result.isError, resultData);
                turnToolResults.push(resultData);
                send({
                  type: "tool-result",
                  id: toolId,
                  name: def.name,
                  args: toolArgs,
                  result: resultData,
                  isError: result.isError,
                });

                if (!result.isError && isRecord(resultData)) {
                  if (def.name === "get_menu") {
                    const list = Array.isArray(resultData.items)
                      ? resultData.items
                      : Array.isArray(resultData.dishes)
                        ? resultData.dishes
                        : [];
                    for (const item of list) {
                      if (isRecord(item) && typeof item.id === "string" && typeof item.name === "string") {
                        turnDishes.set(item.id, item.name);
                      }
                    }
                  }
                  if (def.name === "search_restaurants" && Array.isArray(resultData.restaurants)) {
                    for (const restaurant of resultData.restaurants) {
                      if (!isRecord(restaurant) || !Array.isArray(restaurant.matching_dishes)) continue;
                      for (const item of restaurant.matching_dishes) {
                        if (isRecord(item) && typeof item.id === "string" && typeof item.name === "string") {
                          turnDishes.set(item.id, item.name);
                        }
                      }
                    }
                  }
                  if (def.name === "add_to_cart" || def.name === "update_cart_item") {
                    turnPreview = null;
                    lastStateAction = { name: def.name, result: resultData };
                  }
                  if (def.name === "cancel_order") {
                    lastStateAction = { name: def.name, result: resultData };
                  }
                  if (def.name === "preview_order" && typeof resultData.confirmation_id === "string") {
                    turnPreview = {
                      id: resultData.confirmation_id,
                      messageIndex: incoming.length,
                      requiresExtra: resultData.requires_extra_confirmation === true,
                      overBudget: resultData.over_budget === true,
                      expiresAt: typeof resultData.expires_at === "string" ? resultData.expires_at : undefined,
                      overLimitErrorAt: null,
                    };
                    send({ type: "preview", preview: resultData as unknown as PreviewState });
                  }
                  if (def.name === "place_order" && typeof resultData.order_id === "string") {
                    turnPreview = null;
                    activeOrderId = resultData.order_id;
                    lastStateAction = { name: def.name, result: resultData };
                    send({ type: "order", order: resultData as unknown as OrderState });
                  }
                  if (def.name === "track_order" || def.name === "cancel_order") {
                    if (resultData.order_id || resultData.id) {
                      send({ type: "order", order: resultData as unknown as OrderState });
                    }
                  }
                }

                if (result.isError && isRecord(resultData) && def.name === "place_order") {
                  if (resultData.error === "over_limit_reconfirm" && turnPreview) {
                    turnPreview = { ...turnPreview, overLimitErrorAt: incoming.length };
                  }
                  if (resultData.error === "confirmation_used" || resultData.error === "confirmation_expired") {
                    turnPreview = null;
                  }
                }

                const freshCart = await connection.call("view_cart", {});
                if (freshCart.ok && isRecord(freshCart.data)) {
                  send({ type: "cart", cart: freshCart.data as unknown as CartState });
                }

                return compactToolResult(def.name, resultData, latestUserMessage, toolArgs);
              },
            });
          }

          const groq = createGroq({ apiKey });
          const models = parseModels();

          const runStep = async ({
            model: modelId,
            messages,
            retryInstruction,
          }: {
            model: string;
            messages: ModelMessage[];
            step: number;
            retryInstruction?: string;
          }) => {
            attemptHasOutput = false;
            let stepText = "";
            try {
              const result = streamText({
                model: groq(modelId),
                instructions: retryInstruction
                  ? `${instructions}\n\n${retryInstruction}`
                  : instructions,
                messages,
                tools,
                toolCallConcurrency: 1,
                stopWhen: isStepCount(1),
                maxOutputTokens: 1024,
                temperature: 0.2,
                maxRetries: 0,
                providerOptions: modelId.includes("gpt-oss")
                  ? { groq: { reasoningEffort: "low" } }
                  : undefined,
                abortSignal: req.signal,
              });

              for await (const part of result.stream) {
                if (part.type === "text-delta") {
                  if (part.text) {
                    attemptHasOutput = true;
                    stepText += part.text;
                    send({ type: "text", delta: part.text });
                  }
                  continue;
                }
                if (part.type === "tool-call") {
                  attemptHasOutput = true;
                  turnHadToolCalls = true;
                  continue;
                }
                if (part.type === "error") {
                  throw part.error;
                }
              }

              const stepResults = await result.steps;
              const responseMessages = await result.responseMessages;
              const hasToolCalls = (stepResults[0]?.toolCalls.length ?? 0) > 0;
              if (hasToolCalls) turnHadToolCalls = true;
              // Only check a terminal reply from a turn that used no tools at all.
              if (!hasToolCalls && turnToolCalls === 0 && !turnHadToolCalls) {
                const guard = guardFinalReply({
                  reply: stepText,
                  turnToolCalls,
                  toolResults: [...historyToolResults, ...turnToolResults],
                  assistantMessages: historyAssistantMessages,
                  userMessages: historyUserMessages,
                  profileBudget: user.budget,
                });
                if (guard.replaced) {
                  console.log(
                    JSON.stringify({
                      event: "reply_guard_replaced",
                      reason: guard.reason,
                      candidates: guard.candidates.slice(0, 3),
                      turnToolCalls,
                    }),
                  );
                  // The UI replaces the streamed content so its saved history
                  // stores the safe reply, not the rejected one.
                  send({ type: "text", delta: guard.reply, replace: true });
                }
              }
              // The model produced no text and no tool call. If this turn made
              // at least one tool call, recover with a summary, an error retry,
              // or a no-results retry depending on what happened.
              let emptyReplyAfterToolError: { errorMessage: string } | undefined;
              let emptyReplyAfterToolCall: { stateActionSummary?: string } | undefined;
              if (
                !hasToolCalls &&
                stepText.trim().length === 0 &&
                (turnToolCalls > 0 || turnHadToolCalls)
              ) {
                if (lastStateAction) {
                  emptyReplyAfterToolCall = {
                    stateActionSummary: formatStateToolSummary(
                      lastStateAction.name,
                      lastStateAction.result,
                    ),
                  };
                } else if (latestToolError !== null) {
                  emptyReplyAfterToolError = { errorMessage: latestToolError };
                } else {
                  emptyReplyAfterToolCall = {};
                }
              }
              return {
                responseMessages,
                usage: normalizeUsage(await result.usage),
                hasToolCalls,
                ...(emptyReplyAfterToolError ? { emptyReplyAfterToolError } : {}),
                ...(emptyReplyAfterToolCall ? { emptyReplyAfterToolCall } : {}),
              };
            } catch (error) {
              if (attemptHasOutput) {
                failedAfterOutput = true;
                throw new NoFallbackError(error);
              }
              throw error;
            }
          };

          const outcome = await runAgentLoop({
            initialMessages: modelMessages,
            models,
            maxSteps: 6,
            signal: req.signal,
            runStep,
            onEvent: (event: FallbackEvent) => {
              if (event.outcome === "rate_limit") {
                console.warn(
                  `Model ${event.model} rate limited; cooldown ${Math.round(event.retryAfterMs / 1000)}s.`,
                );
              } else if (event.outcome === "model_unavailable") {
                console.warn(`Model ${event.model} unavailable; trying next model.`);
              } else if (event.outcome === "tool_validation") {
                console.log(JSON.stringify({ event: "tool_validation_retry" }));
              }
            },
            onEmptyReplyRetry: () => {
              console.log(JSON.stringify({ event: "empty_reply_retry" }));
            },
            onStep: (info) => {
              console.log(
                JSON.stringify({
                  event: "chat_step",
                  step: info.step,
                  model: info.model,
                  latency_ms: info.latencyMs,
                  requests: info.requests,
                  usage: info.usage,
                }),
              );
            },
          });
          model = outcome.model;
          requests = outcome.requests;
          usage = outcome.usage;

          if (outcome.emptyReplyFallback) {
            // A successful state-changing tool must never be hidden behind the
            // generic empty-reply fallback; summarize its result instead.
            const fallback = lastStateAction
              ? formatStateToolSummary(lastStateAction.name, lastStateAction.result)
              : outcome.emptyReplyFallback;
            send({ type: "text", delta: fallback });
          }

          console.log(
            JSON.stringify({
              event: "chat_turn",
              model,
              latency_ms: Date.now() - startedAt,
              requests,
              usage,
              steps: outcome.steps.map((info) => ({
                step: info.step,
                model: info.model,
                requests: info.requests,
                usage: info.usage,
              })),
            }),
          );
          send({
            type: "done",
            model,
            latency_ms: Date.now() - startedAt,
            requests,
            usage,
          });
        } catch (error) {
          if (lastStateAction) {
            const summary = formatStateToolSummary(lastStateAction.name, lastStateAction.result);
            send({ type: "text", delta: summary });
            send({
              type: "done",
              model,
              latency_ms: Date.now() - startedAt,
              requests,
              usage,
            });
          } else if (failedAfterOutput) {
            send({
              type: "error",
              code: "stream_interrupted",
              message: "The reply was interrupted. Check your order status before retrying.",
              hint: "Do not send the same order again without checking.",
            });
          } else if (error instanceof ModelBusyError) {
            send({
              type: "error",
              code: "busy",
              message: "All models are busy right now. Please try again in a minute.",
              hint: "Wait a little, then send your message again.",
            });
          } else {
            console.error(
              "Chat agent failed:",
              error instanceof Error ? error.message : "unknown error",
            );
            send({
              type: "error",
              code: "agent_error",
              message: "Something went wrong while preparing the reply.",
              hint: "Try again in a moment.",
            });
          }
        } finally {
          await closer();
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // The client already closed the stream.
            }
          }
        }
      })();
    },
    cancel() {
      // The request abort signal stops model streaming; cleanup happens in start's finally.
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
