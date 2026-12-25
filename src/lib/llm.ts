export const DEFAULT_MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "qwen/qwen3.8-27b",
] as const;

export const DEFAULT_COOLDOWN_MS = 60_000;
export const MODEL_UNAVAILABLE_COOLDOWN_MS = 10 * 60_000;
export const MAX_BUSY_WAIT_MS = 8_000;

export type ModelErrorInfo =
  | { kind: "rate_limit"; retryAfterMs: number }
  | { kind: "model_unavailable" }
  | { kind: "tool_validation" };

export type FallbackEvent =
  | { model: string; outcome: "ok" }
  | { model: string; outcome: "rate_limit"; retryAfterMs: number }
  | { model: string; outcome: "model_unavailable" }
  | { model: string; outcome: "tool_validation" };

export class NoFallbackError extends Error {
  constructor(readonly original: unknown) {
    super("This failure happened after output started; do not retry on another model.");
    this.name = "NoFallbackError";
  }
}

export class ModelBusyError extends Error {
  constructor(readonly requests: number) {
    super("All configured models are cooling down or failed.");
    this.name = "ModelBusyError";
  }
}

export function parseModels(raw = process.env.GROQ_MODELS): string[] {
  const list = (raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const unique = [...new Set(list)];
  return unique.length > 0 ? unique : [...DEFAULT_MODELS];
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const record = headers as Record<string, unknown>;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() !== wanted) continue;
    if (typeof value === "string") return value;
    if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  }
  return undefined;
}

export function parseRetryAfterMs(
  value: string | undefined | null,
  nowMs = Date.now(),
): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) {
    const ms = seconds * 1000;
    return ms > 0 ? ms : undefined;
  }
  const date = Date.parse(trimmed);
  if (Number.isFinite(date)) {
    const ms = date - nowMs;
    return ms > 0 ? ms : undefined;
  }
  return undefined;
}

function getHeaders(error: Record<string, unknown>): unknown {
  return (
    error.responseHeaders ??
    error.headers ??
    (error.response as Record<string, unknown> | undefined)?.headers
  );
}

function getStatus(error: Record<string, unknown>): number | undefined {
  const raw = error.statusCode ?? error.status ?? (error.response as Record<string, unknown> | undefined)?.status;
  const status = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(status) ? status : undefined;
}

function getText(error: Record<string, unknown>): string {
  const parts: unknown[] = [
    error.code,
    error.type,
    error.message,
    error.responseBody,
    error.body,
    error.data,
  ];
  return parts
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object") {
        try {
          return JSON.stringify(part);
        } catch {
          return "";
        }
      }
      return "";
    })
    .join(" ");
}

function errorChain(error: unknown): Record<string, unknown>[] {
  const chain: Record<string, unknown>[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth++) {
    if (!current || typeof current !== "object") break;
    const record = current as Record<string, unknown>;
    chain.push(record);
    current = record.lastError ?? record.cause;
  }
  return chain;
}

export function classifyModelError(err: unknown, nowMs = Date.now()): ModelErrorInfo | null {
  const unavailable =
    /model[_\s-]?(?:not[_\s-]?found|unavailable|not[_\s-]?available)|no such model|does not exist|unknown model|invalid model|decommissioned|decommission/i;
  const toolValidation =
    /minLength|maxLength|minimum|maximum|tool[_\s-]?(?:call|use|validation)|function[_\s-]?call|schema validation|invalid tool/i;

  for (const entry of errorChain(err)) {
    const status = getStatus(entry);
    if (status === 429) {
      const retry = parseRetryAfterMs(headerValue(getHeaders(entry), "retry-after"), nowMs);
      return { kind: "rate_limit", retryAfterMs: retry ?? DEFAULT_COOLDOWN_MS };
    }
    if (status === 404 || unavailable.test(getText(entry))) {
      return { kind: "model_unavailable" };
    }
    if (status === 400 && toolValidation.test(getText(entry))) {
      return { kind: "tool_validation" };
    }
  }
  return null;
}

const sharedCooldowns = new Map<string, number>();

export function resetModelCooldowns(): void {
  sharedCooldowns.clear();
}

function waitForCooldown(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("Aborted"));
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    function onAbort() {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    }
    timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function runWithFallback<T>(options: {
  models?: string[];
  attempt: (model: string) => Promise<T>;
  cooldowns?: Map<string, number>;
  now?: () => number;
  onEvent?: (event: FallbackEvent) => void;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  maxWaitMs?: number;
}): Promise<{ model: string; value: T; requests: number }> {
  const models = options.models ?? parseModels();
  const cooldowns = options.cooldowns ?? sharedCooldowns;
  const now = options.now ?? Date.now;
  const wait = options.wait ?? waitForCooldown;
  const maxWaitMs = options.maxWaitMs ?? MAX_BUSY_WAIT_MS;
  const unavailable = new Set<string>();
  let requests = 0;
  let waitedMs = 0;
  let toolValidationRetries = 0;

  while (true) {
    let earliestCooldown = Infinity;
    for (const model of models) {
      if (unavailable.has(model)) continue;
      const cooldownUntil = cooldowns.get(model) ?? 0;
      if (cooldownUntil > now()) {
        earliestCooldown = Math.min(earliestCooldown, cooldownUntil);
        continue;
      }
      requests += 1;
      try {
        const value = await options.attempt(model);
        options.onEvent?.({ model, outcome: "ok" });
        return { model, value, requests };
      } catch (error) {
        if (error instanceof NoFallbackError) throw error.original;
        const current = now();
        const info = classifyModelError(error, current);
        if (!info) throw error;
        if (info.kind === "tool_validation") {
          if (toolValidationRetries >= 1) throw error;
          const currentIndex = models.indexOf(model);
          const hasNextModel = models
            .slice(currentIndex + 1)
            .some((next) => !unavailable.has(next));
          if (!hasNextModel) throw error;
          toolValidationRetries += 1;
          // Skip this model only for this step; do not add a global cooldown.
          unavailable.add(model);
          options.onEvent?.({ model, outcome: "tool_validation" });
          continue;
        }
        if (info.kind === "rate_limit") {
          const cooldownUntil = current + info.retryAfterMs;
          cooldowns.set(model, cooldownUntil);
          earliestCooldown = Math.min(earliestCooldown, cooldownUntil);
          options.onEvent?.({ model, outcome: info.kind, retryAfterMs: info.retryAfterMs });
        } else {
          const cooldownUntil = current + MODEL_UNAVAILABLE_COOLDOWN_MS;
          cooldowns.set(model, cooldownUntil);
          earliestCooldown = Math.min(earliestCooldown, cooldownUntil);
          unavailable.add(model);
          options.onEvent?.({ model, outcome: info.kind });
        }
      }
    }

    const waitMs = earliestCooldown - now();
    const remainingWaitMs = maxWaitMs - waitedMs;
    if (Number.isFinite(waitMs) && waitMs > 0 && waitMs <= remainingWaitMs) {
      await wait(waitMs, options.signal);
      waitedMs += waitMs;
      continue;
    }
    throw new ModelBusyError(requests);
  }
}
