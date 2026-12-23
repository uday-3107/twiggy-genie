import type { ModelMessage } from "ai";
import type { Usage } from "./chat-types";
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
};

export type AgentLoopResult = {
  usage: Usage;
  model: string;
  requests: number;
  steps: AgentStepInfo[];
};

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
  runStep: (input: { model: string; messages: ModelMessage[]; step: number }) => Promise<AgentStepResult>;
}): Promise<AgentLoopResult> {
  const models = options.models ?? parseModels();
  const maxSteps = Math.max(1, options.maxSteps ?? 6);
  const clock = options.now ?? Date.now;
  let messages = [...options.initialMessages];
  let totalUsage: Usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  let requests = 0;
  const steps: AgentStepInfo[] = [];

  for (let stepIndex = 0; stepIndex < maxSteps; stepIndex += 1) {
    const stepStartedAt = clock();
    const outcome = await runWithFallback({
      models,
      cooldowns: options.cooldowns,
      now: options.now,
      wait: options.wait,
      signal: options.signal,
      onEvent: options.onEvent,
      attempt: (model) => options.runStep({ model, messages, step: stepIndex }),
    });
    requests += outcome.requests;
    const { responseMessages, usage, hasToolCalls } = outcome.value;
    messages = [...messages, ...responseMessages];
    totalUsage = {
      input_tokens: totalUsage.input_tokens + usage.input_tokens,
      output_tokens: totalUsage.output_tokens + usage.output_tokens,
      total_tokens: totalUsage.total_tokens + usage.total_tokens,
    };
    const info: AgentStepInfo = {
      step: stepIndex + 1,
      model: outcome.model,
      usage,
      requests: outcome.requests,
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
  };
}
