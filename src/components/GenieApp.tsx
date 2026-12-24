"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ChatPanel from "./ChatPanel";
import Onboarding from "./Onboarding";
import SidePanel from "./SidePanel";
import { applyAssistantText } from "@/lib/chat-types";
import type {
  CartState,
  ChatEvent,
  ChatMessage,
  OrderState,
  PreviewState,
  Profile,
  ToolEvent,
  TurnDone,
  UiMessage,
} from "@/lib/chat-types";

const TOKEN_KEY = "twiggy_genie_token";
const MAX_WIRE_MESSAGES = 30;

function readStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function storeToken(token: string): void {
  try {
    window.localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Storage can be blocked in private mode; the session still works in memory.
  }
}

function clearStoredToken(): void {
  try {
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Ignore blocked storage.
  }
}

function isTerminalOrderStatus(status: string | null | undefined): boolean {
  if (typeof status !== "string") return false;
  const normalized = status.trim().toUpperCase();
  return normalized === "DELIVERED" || normalized === "CANCELLED";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `id_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  }
}

function toWireMessages(messages: UiMessage[]): ChatMessage[] {
  return messages.slice(-MAX_WIRE_MESSAGES).map((message) => {
    const base: ChatMessage = { role: message.role, content: message.content };
    if (message.interrupted) base.interrupted = true;
    if (message.toolCalls && message.toolCalls.length > 0) {
      base.toolCalls = message.toolCalls.map((tool) => {
        const item: ToolEvent = {
          id: tool.id,
          name: tool.name,
          args: tool.args ?? {},
          status: tool.status,
        };
        if (tool.isError !== undefined) item.isError = tool.isError;
        if (tool.result !== undefined) item.result = tool.result;
        return item;
      });
    }
    return base;
  });
}

function dispatchSseBlock(block: string, onEvent: (event: ChatEvent) => void): void {
  const dataLines: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return;
  const raw = dataLines.join("\n").trim();
  if (!raw || raw === "[DONE]") return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed) && typeof parsed.type === "string") {
      onEvent(parsed as ChatEvent);
    }
  } catch {
    // Ignore a malformed event; the stream may still continue.
  }
}

async function readSse(body: ReadableStream<Uint8Array>, onEvent: (event: ChatEvent) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      while (true) {
        const lf = buffer.indexOf("\n\n");
        const crlf = buffer.indexOf("\r\n\r\n");
        let index = -1;
        let length = 0;
        if (lf >= 0 && (crlf < 0 || lf < crlf)) {
          index = lf;
          length = 2;
        } else if (crlf >= 0) {
          index = crlf;
          length = 4;
        }
        if (index < 0) break;
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + length);
        dispatchSseBlock(block, onEvent);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) dispatchSseBlock(buffer, onEvent);
  } finally {
    reader.releaseLock();
  }
}

export default function GenieApp() {
  const [ready, setReady] = useState(false);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [bootError, setBootError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<Profile | null>(null);

  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<TurnDone | null>(null);
  const [cart, setCart] = useState<CartState | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [order, setOrder] = useState<OrderState | null>(null);
  const [needsSecondConfirm, setNeedsSecondConfirm] = useState(false);

  const streamingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    const stored = readStoredToken();
    if (!stored) {
      setReady(true);
      return;
    }

    setReady(false);
    setToken(stored);
    void (async () => {
      try {
        const meResponse = await fetch("/api/me", {
          headers: { Authorization: `Bearer ${stored}` },
          cache: "no-store",
        });
        if (cancelled) return;
        if (meResponse.status === 401) {
          clearStoredToken();
          setToken(null);
          setUser(null);
          setNotice("Your session expired. Create a new profile to continue.");
          setReady(true);
          return;
        }
        if (!meResponse.ok) throw new Error("profile request failed");
        const me: unknown = await meResponse.json();
        if (!isRecord(me)) throw new Error("invalid profile");
        if (cancelled) return;
        setUser(me as Profile);
        setNotice(null);
        setBootError(null);

        const cartResponse = await fetch("/api/cart", {
          headers: { Authorization: `Bearer ${stored}` },
          cache: "no-store",
        });
        if (!cancelled && cartResponse.ok) {
          const savedCart: unknown = await cartResponse.json();
          if (isRecord(savedCart)) setCart(savedCart as unknown as CartState);
        }
        if (!cancelled) setReady(true);
      } catch {
        if (!cancelled) {
          setBootError("We could not load your profile. Check your connection and try again.");
          setReady(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [bootAttempt]);

  const refreshCart = useCallback(async (activeToken: string) => {
    try {
      const response = await fetch("/api/cart", {
        headers: { Authorization: `Bearer ${activeToken}` },
        cache: "no-store",
      });
      if (!response.ok) return;
      const data: unknown = await response.json();
      if (isRecord(data)) setCart(data as unknown as CartState);
    } catch {
      // The copy inside the side panel will refresh again after the next tool call.
    }
  }, []);

  const resetSessionState = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    streamingRef.current = false;
    setStreaming(false);
    setMessages([]);
    setError(null);
    setMeta(null);
    setCart(null);
    setPreview(null);
    setOrder(null);
    setNeedsSecondConfirm(false);
  }, []);

  const handleNewProfile = useCallback(() => {
    clearStoredToken();
    resetSessionState();
    setToken(null);
    setUser(null);
    setNotice(null);
    setBootError(null);
    setReady(true);
  }, [resetSessionState]);

  const sessionExpired = useCallback(() => {
    clearStoredToken();
    resetSessionState();
    setToken(null);
    setUser(null);
    setNotice("Your session expired. Create a new profile to continue.");
    setReady(true);
  }, [resetSessionState]);

  const handleAuthed = useCallback(
    (newToken: string, profile: Profile) => {
      storeToken(newToken);
      resetSessionState();
      setToken(newToken);
      setUser(profile);
      setNotice(null);
      setBootError(null);
      setReady(true);
      void refreshCart(newToken);
    },
    [refreshCart, resetSessionState],
  );

  const applyEvent = useCallback((event: ChatEvent, assistantId: string) => {
    switch (event.type) {
      case "text":
        setMessages((current) =>
          current.map((message) =>
            message.id === assistantId
              ? { ...message, content: applyAssistantText(message.content, event) }
              : message,
          ),
        );
        break;
      case "tool-call":
        setMessages((current) =>
          current.map((message) => {
            if (message.id !== assistantId) return message;
            const tools = message.toolCalls ?? [];
            const found = tools.findIndex((tool) => tool.id === event.id);
            if (found >= 0) {
              const next = [...tools];
              next[found] = {
                ...next[found],
                name: event.name,
                args: event.args,
                status: "running",
                isError: undefined,
              };
              return { ...message, toolCalls: next };
            }
            return {
              ...message,
              toolCalls: [
                ...tools,
                { id: event.id, name: event.name, args: event.args, status: "running" },
              ],
            };
          }),
        );
        break;
      case "tool-result":
        setMessages((current) =>
          current.map((message) => {
            if (message.id !== assistantId) return message;
            const tools = message.toolCalls ?? [];
            const found = tools.findIndex((tool) => tool.id === event.id);
            const updated: ToolEvent = {
              id: event.id,
              name: event.name,
              args: event.args,
              result: event.result,
              status: event.isError ? "error" : "done",
              isError: event.isError,
            };
            if (found >= 0) {
              const next = [...tools];
              next[found] = { ...next[found], ...updated };
              return { ...message, toolCalls: next };
            }
            return { ...message, toolCalls: [...tools, updated] };
          }),
        );
        if (
          (event.name === "add_to_cart" || event.name === "update_cart_item") &&
          !event.isError
        ) {
          setPreview(null);
          setNeedsSecondConfirm(false);
        }
        if (event.name === "place_order" && isRecord(event.result)) {
          const result = event.result;
          if (!event.isError && typeof result.order_id === "string") {
            setPreview(null);
            setNeedsSecondConfirm(false);
            setOrder(result as unknown as OrderState);
          } else if (event.isError && result.error === "over_limit_reconfirm") {
            setNeedsSecondConfirm(true);
          } else if (
            event.isError &&
            (result.error === "confirmation_expired" || result.error === "confirmation_used")
          ) {
            setPreview(null);
            setNeedsSecondConfirm(false);
          } else if (
            event.isError &&
            result.error === "confirmation_required" &&
            typeof result.hint === "string" &&
            /(cart changed|prices changed|fresh id|not valid|no longer valid)/i.test(result.hint)
          ) {
            setPreview(null);
            setNeedsSecondConfirm(false);
          }
        }
        if (
          (event.name === "track_order" || event.name === "cancel_order") &&
          !event.isError &&
          isRecord(event.result) &&
          (typeof event.result.order_id === "string" || typeof event.result.id === "string")
        ) {
          setOrder(event.result as unknown as OrderState);
        }
        break;
      case "cart":
        setCart(event.cart);
        break;
      case "preview":
        setPreview(event.preview);
        setNeedsSecondConfirm(false);
        break;
      case "order":
        setOrder(event.order);
        break;
      case "error":
        setError(event.hint ? `${event.message} ${event.hint}` : event.message);
        setMessages((current) =>
          current.map((message) =>
            message.id === assistantId ? { ...message, interrupted: true } : message,
          ),
        );
        break;
      case "done":
        setMeta(event);
        break;
    }
  }, []);

  const handleSend = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || !token || streamingRef.current) return;

      const userMessage: UiMessage = { id: newId(), role: "user", content: text };
      const assistantId = newId();
      const assistantMessage: UiMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        toolCalls: [],
      };
      const history = [...messages, userMessage];

      const negative =
        /\b(cancel|stop|never\s*mind|no|nope|nah|don'?t\s+(?:place|order)|do\s+not\s+(?:place|order)|not\s+now|discard)\b/i;
      if (preview && negative.test(text)) {
        setPreview(null);
        setNeedsSecondConfirm(false);
      }
      setError(null);
      setMeta(null);
      setMessages([...history, assistantMessage]);
      setStreaming(true);
      streamingRef.current = true;

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            messages: toWireMessages(history),
            active_order_id: order?.order_id ?? order?.id ?? null,
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          const body: unknown = await response.json().catch(() => null);
          if (response.status === 401) {
            sessionExpired();
            return;
          }
          const message =
            isRecord(body) && typeof body.message === "string"
              ? body.message
              : "The assistant is unavailable right now.";
          const hint = isRecord(body) && typeof body.hint === "string" ? ` ${body.hint}` : "";
          setError(`${message}${hint}`);
          return;
        }

        if (!response.body) {
          setError("The assistant sent an empty reply. Please try again.");
          return;
        }

        await readSse(response.body, (event) => applyEvent(event, assistantId));
      } catch (caught) {
        if (caught instanceof DOMException && caught.name === "AbortError") return;
        setError("We could not reach the assistant. Check your connection and try again.");
        setMessages((current) =>
          current.map((message) =>
            message.id === assistantId ? { ...message, interrupted: true } : message,
          ),
        );
      } finally {
        streamingRef.current = false;
        setStreaming(false);
        if (abortRef.current === controller) abortRef.current = null;
        setMessages((current) =>
          current.filter(
            (message) =>
              message.id !== assistantId ||
              message.content.trim().length > 0 ||
              (message.toolCalls?.length ?? 0) > 0 ||
              message.interrupted === true,
          ),
        );
      }
    },
    [applyEvent, messages, preview, sessionExpired, token],
  );

  const handleConfirm = useCallback(() => {
    if (streamingRef.current) return;
    void handleSend("Yes, place order.");
  }, [handleSend]);

  const handleCancel = useCallback(() => {
    if (streamingRef.current) return;
    setPreview(null);
    setNeedsSecondConfirm(false);
    void handleSend("Cancel this order. Do not place it.");
  }, [handleSend]);

  const handleClearCart = useCallback(async () => {
    if (!token || streamingRef.current) return;
    setError(null);
    try {
      const response = await fetch("/api/cart", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.status === 401) {
        sessionExpired();
        return;
      }
      const data: unknown = await response.json().catch(() => null);
      if (response.ok && isRecord(data)) {
        setCart(data as unknown as CartState);
        setPreview(null);
        setNeedsSecondConfirm(false);
      } else if (isRecord(data) && typeof data.message === "string") {
        setError(data.message);
      }
    } catch {
      setError("Could not clear the cart. Please try again.");
    }
  }, [sessionExpired, token]);

  const handleRemoveCartItem = useCallback(
    async (dishId: string) => {
      if (!token || streamingRef.current) return;
      setError(null);
      try {
        const response = await fetch(`/api/cart/${encodeURIComponent(dishId)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (response.status === 401) {
          sessionExpired();
          return;
        }
        const data: unknown = await response.json().catch(() => null);
        if (response.ok && isRecord(data)) {
          setCart(data as unknown as CartState);
          setPreview(null);
          setNeedsSecondConfirm(false);
        } else if (isRecord(data) && typeof data.message === "string") {
          setError(data.message);
        }
      } catch {
        setError("Could not remove that item. Please try again.");
      }
    },
    [sessionExpired, token],
  );

  const activeOrderId = order?.order_id ?? order?.id ?? null;
  const activeOrderStatus = order?.status ?? null;

  useEffect(() => {
    if (!token || !activeOrderId) return;
    if (isTerminalOrderStatus(activeOrderStatus)) return;

    let stopped = false;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const response = await fetch(`/api/orders/${encodeURIComponent(activeOrderId)}`, {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          });
          if (!response.ok) return;
          const data: unknown = await response.json();
          if (!stopped && isRecord(data) && typeof data.status === "string") {
            if (isTerminalOrderStatus(data.status)) {
              stopped = true;
              window.clearInterval(timer);
            }
            setOrder(data as unknown as OrderState);
          }
        } catch {
          // Keep showing the last status; the next poll can recover.
        }
      })();
    }, 10_000);

    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [activeOrderId, activeOrderStatus, token]);

  return (
    <div className="genie-app">
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            TG
          </span>
          <div>
            <h1>Twiggy Genie</h1>
            <p>Food that fits you.</p>
          </div>
        </div>
        {token ? (
          <button type="button" className="ghost-btn" onClick={handleNewProfile}>
            New profile
          </button>
        ) : null}
      </header>

      <main className="app-main">
        {!ready ? (
          <section className="state-card" aria-live="polite">
            <p className="eyebrow">Twiggy Genie</p>
            <h2>Setting the table...</h2>
            <p className="muted-copy">Loading your profile and cart.</p>
          </section>
        ) : bootError ? (
          <section className="state-card" role="alert">
            <p className="eyebrow">Connection problem</p>
            <h2>We could not load your profile</h2>
            <p className="muted-copy">{bootError}</p>
            <div className="state-actions">
              <button type="button" className="primary-btn" onClick={() => setBootAttempt((n) => n + 1)}>
                Try again
              </button>
              <button type="button" className="secondary-btn" onClick={handleNewProfile}>
                New profile
              </button>
            </div>
          </section>
        ) : !token || !user ? (
          <Onboarding onDone={handleAuthed} notice={notice} />
        ) : (
          <div className="workspace">
            <ChatPanel
              messages={messages}
              busy={streaming}
              error={error}
              meta={meta}
              onSend={(text) => void handleSend(text)}
              onSuggestion={(text) => void handleSend(text)}
            />
            <SidePanel
              cart={cart}
              preview={preview}
              order={order}
              profile={user}
              busy={streaming}
              needsSecondConfirm={needsSecondConfirm}
              onConfirm={handleConfirm}
              onCancel={handleCancel}
              onClearCart={() => void handleClearCart()}
              onRemoveItem={(dishId) => void handleRemoveCartItem(dishId)}
            />
          </div>
        )}
      </main>
    </div>
  );
}
