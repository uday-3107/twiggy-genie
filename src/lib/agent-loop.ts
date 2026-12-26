import type { ModelMessage } from "ai";
import type { Usage } from "./chat-types";
import {
  EMPTY_REPLY_FALLBACK,
  EMPTY_REPLY_NO_RESULTS_INSTRUCTION,
  emptyReplyRetryInstruction,
} from "./agent-policy";
import { parseModels, runWithFallback, type FallbackEvent } from "./llm";

export type AgentStepInfo = {
  step: number;
  model: string;
  usage: Usage;
  requests: number;
  latencyMs: number;
};

export type AgentStepResult = {
  responseMessages: ModelMessage[];
  usage: Usage;
  hasToolCalls: boolean;
  emptyReplyAfterToolError?: { errorMessage: string };
  emptyReplyAfterToolCall?: { stateActionSummary?: string };
};

export type AgentLoopResult = {
  usage: Usage;
  model: string;
  requests: number;
  steps: AgentStepInfo[];
  emptyReplyFallback?: string;
};

function addUsage(a: Usage, b: Usage): Usage {
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
  };
}

export async function runAgentLoop(options: {
  initialMessages: ModelMessage[];
  models?: string[];
  maxSteps?: number;
  cooldowns?: Map<string, number>;
  now?: () => number;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  onEvent?: (event: FallbackEvent) => void;
  onStep?: (info: AgentStepInfo) => void;
  onEmptyReplyRetry?: () => void;
  runStep: (input: {
    model: string;
    messages: ModelMessage[];
    step: number;
    retryInstruction?: string;
  }) => Promise<AgentStepResult>;
}): Promise<AgentLoopResult> {
  const models = options.models ?? parseModels();
  const maxSteps = Math.max(1, options.maxSteps ?? 6);
  const clock = options.now ?? Date.now;
  let messages = [...options.initialMessages];
  let totalUsage: Usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  let requests = 0;
  let emptyReplyFallback: string | undefined;
  const steps: AgentStepInfo[] = [];

  for (let stepIndex = 0; stepIndex < maxSteps; stepIndex += 1) {
    const stepStartedAt = clock();
    const runStepWithRetry = async () => {
      let attemptModels = models;
      let retryInstruction: string | undefined;
      let retriedEmpty = false;
      let stepRequests = 0;
      let stepUsage: Usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
      while (true) {
        const outcome = await runWithFallback({
          models: attemptModels,
          cooldowns: options.cooldowns,
          now: options.now,
          wait: options.wait,
          signal: options.signal,
          onEvent: options.onEvent,
          attempt: (model) =>
            options.runStep({
              model,
              messages,
              step: stepIndex,
              ...(retryInstruction ? { retryInstruction } : {}),
            }),
        });
        stepRequests += outcome.requests;
        stepUsage = addUsage(stepUsage, outcome.value.usage);
        const emptyAfterError =
          !outcome.value.hasToolCalls && outcome.value.emptyReplyAfterToolError !== undefined;
        const emptyAfterToolCall =
          !outcome.value.hasToolCalls && outcome.value.emptyReplyAfterToolCall !== undefined;
        const stateActionSummary =
          outcome.value.emptyReplyAfterToolCall?.stateActionSummary;
        // A successful state-changing tool keeps its deterministic summary and
        // is never retried or replaced with the generic fallback.
        if ((emptyAfterError || emptyAfterToolCall) && !stateActionSummary && !retriedEmpty) {
          const currentIndex = models.indexOf(outcome.model);
          const nextModels = currentIndex >= 0 ? models.slice(currentIndex + 1) : [];
          if (nextModels.length > 0) {
            retriedEmpty = true;
            retryInstruction = emptyAfterError
              ? emptyReplyRetryInstruction(
                  outcome.value.emptyReplyAfterToolError!.errorMessage,
                )
              : EMPTY_REPLY_NO_RESULTS_INSTRUCTION;
            options.onEmptyReplyRetry?.();
            attemptModels = nextModels;
            continue;
          }
        }
        return { outcome, stepRequests, stepUsage };
      }
    };

    const { outcome, stepRequests, stepUsage } = await runStepWithRetry();
    requests += stepRequests;
    const { responseMessages, hasToolCalls } = outcome.value;
    if (!hasToolCalls && outcome.value.emptyReplyAfterToolError !== undefined) {
      emptyReplyFallback = EMPTY_REPLY_FALLBACK;
    }
    if (!hasToolCalls && outcome.value.emptyReplyAfterToolCall !== undefined) {
      emptyReplyFallback =
        outcome.value.emptyReplyAfterToolCall.stateActionSummary ?? EMPTY_REPLY_FALLBACK;
    }
    messages = [...messages, ...responseMessages];
    totalUsage = addUsage(totalUsage, stepUsage);
    const info: AgentStepInfo = {
      step: stepIndex + 1,
      model: outcome.model,
      usage: stepUsage,
      requests: stepRequests,
      latencyMs: Math.max(0, clock() - stepStartedAt),
    };
    steps.push(info);
    options.onStep?.(info);
    if (!hasToolCalls) break;
  }

  return {
    usage: totalUsage,
    model: steps.at(-1)?.model ?? "",
    requests,
    steps,
    ...(emptyReplyFallback ? { emptyReplyFallback } : {}),
  };
}
