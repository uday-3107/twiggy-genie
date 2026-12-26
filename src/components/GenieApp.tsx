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
const SIDEBAR_PREF_KEY = "twiggy_genie_sidebar_open";
const HISTORY_KEY_PREFIX = "twiggy_genie_history_";
const MAX_WIRE_MESSAGES = 30;
const MAX_HISTORY_CHATS = 10;
const MAX_HISTORY_MESSAGES = 40;
const HISTORY_TITLE_MAX = 40;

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

function readSidebarPreference(): boolean | null {
  try {
    const stored = window.localStorage.getItem(SIDEBAR_PREF_KEY);
    if (stored === "open") return true;
    if (stored === "closed") return false;
  } catch {
    // Storage can be blocked; fall back to the default.
  }
  return null;
}

function storeSidebarPreference(open: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_PREF_KEY, open ? "open" : "closed");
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

type StoredHistoryTool = {
  name: string;
  status: ToolEvent["status"];
};

type StoredHistoryMessage = {
  role: "user" | "assistant";
  text: string;
  toolCalls?: StoredHistoryTool[];
};

type StoredChat = {
  id: string;
  title: string;
  updatedAt: number;
  messages: StoredHistoryMessage[];
};

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function historyKeyForUser(userId: string | null | undefined): string | null {
  if (typeof userId !== "string") return null;
  const id = userId.trim();
  if (!id) return null;
  return `${HISTORY_KEY_PREFIX}${id}`;
}

function normalizeToolStatus(value: unknown): StoredHistoryTool["status"] | null {
  return value === "running" || value === "done" || value === "error" ? value : null;
}

function normalizeStoredMessage(value: unknown): StoredHistoryMessage | null {
  if (!isRecord(value)) return null;
  if (value.role !== "user" && value.role !== "assistant") return null;
  if (typeof value.text !== "string") return null;
  const message: StoredHistoryMessage = { role: value.role, text: value.text };
  if (Array.isArray(value.toolCalls)) {
    const toolCalls: StoredHistoryTool[] = [];
    for (const tool of value.toolCalls) {
      if (!isRecord(tool) || typeof tool.name !== "string") continue;
      const status = normalizeToolStatus(tool.status);
      if (!status) continue;
      toolCalls.push({ name: tool.name, status });
    }
    if (toolCalls.length > 0) message.toolCalls = toolCalls;
  }
  return message;
}

function normalizeStoredChat(value: unknown): StoredChat | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || value.id.length === 0) return null;
  if (
    typeof value.updatedAt !== "number" ||
    !Number.isFinite(value.updatedAt) ||
    Number.isNaN(new Date(value.updatedAt).getTime())
  ) {
    return null;
  }
  if (!Array.isArray(value.messages)) return null;
  const normalizedMessages: StoredHistoryMessage[] = [];
  for (const item of value.messages) {
    const message = normalizeStoredMessage(item);
    if (message) normalizedMessages.push(message);
  }
  const messages = normalizedMessages.slice(-MAX_HISTORY_MESSAGES);
  const firstUser = messages.find((message) => message.role === "user");
  if (!firstUser) return null;
  const title =
    typeof value.title === "string" && value.title.trim().length > 0
      ? value.title.trim()
      : firstUser.text.trim();
  if (!title) return null;
  return {
    id: value.id,
    title: title.slice(0, HISTORY_TITLE_MAX),
    updatedAt: value.updatedAt,
    messages,
  };
}

function readChatHistory(userId: string | null | undefined): StoredChat[] {
  const key = historyKeyForUser(userId);
  if (!key) return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const chats: StoredChat[] = [];
    for (const item of parsed) {
      const chat = normalizeStoredChat(item);
      if (chat) chats.push(chat);
    }
    chats.sort((a, b) => b.updatedAt - a.updatedAt);
    return chats.slice(0, MAX_HISTORY_CHATS);
  } catch {
    return [];
  }
}

function sanitizeChatForStorage(chat: StoredChat): StoredChat {
  return {
    id: chat.id,
    title: chat.title.slice(0, HISTORY_TITLE_MAX),
    updatedAt: chat.updatedAt,
    messages: chat.messages.slice(-MAX_HISTORY_MESSAGES).map((message) => {
      const stored: StoredHistoryMessage = { role: message.role, text: message.text };
      if (message.toolCalls && message.toolCalls.length > 0) {
        stored.toolCalls = message.toolCalls.map((tool) => ({ name: tool.name, status: tool.status }));
      }
      return stored;
    }),
  };
}

function writeChatHistory(userId: string | null | undefined, chats: StoredChat[]): void {
  const key = historyKeyForUser(userId);
  if (!key) return;
  try {
    const payload = chats.slice(0, MAX_HISTORY_CHATS).map(sanitizeChatForStorage);
    window.localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // Storage can be blocked or full; keep using the in-memory list.
  }
}

function clearChatHistory(userId: string | null | undefined): void {
  const key = historyKeyForUser(userId);
  if (!key) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore blocked storage.
  }
}

function toolStatusForStorage(tool: ToolEvent): StoredHistoryTool["status"] {
  if (tool.isError) return "error";
  return tool.status;
}

function toStoredHistoryMessages(messages: UiMessage[]): StoredHistoryMessage[] {
  const storedMessages: StoredHistoryMessage[] = [];
  for (const message of messages) {
    const stored: StoredHistoryMessage = { role: message.role, text: message.content };
    const toolCalls = (message.toolCalls ?? []).map((tool) => ({
      name: tool.name,
      status: toolStatusForStorage(tool),
    }));
    if (toolCalls.length > 0) stored.toolCalls = toolCalls;
    if (message.role === "assistant" && stored.text.trim().length === 0 && !stored.toolCalls) continue;
    if (message.role === "user" && stored.text.trim().length === 0) continue;
    storedMessages.push(stored);
  }
  return storedMessages.slice(-MAX_HISTORY_MESSAGES);
}

function toUiHistoryMessages(chat: StoredChat): UiMessage[] {
  return chat.messages.map((message, messageIndex) => ({
    id: `history-${chat.id}-${messageIndex}`,
    role: message.role,
    content: message.text,
    ...(message.toolCalls && message.toolCalls.length > 0
      ? {
          toolCalls: message.toolCalls.map((tool, toolIndex) => ({
            id: `history-${chat.id}-${messageIndex}-${toolIndex}`,
            name: tool.name,
            args: undefined,
            status: tool.status,
            ...(tool.status === "error" ? { isError: true } : {}),
          })),
        }
      : {}),
  }));
}

function formatChatTime(timestamp: number, now = new Date()): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const hours24 = date.getHours();
  const hours12 = hours24 % 12 || 12;
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const time = `${hours12}:${minutes} ${hours24 >= 12 ? "PM" : "AM"}`;
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return `Today ${time}`;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return `Yesterday ${time}`;
  const year = date.getFullYear() !== now.getFullYear() ? ` ${date.getFullYear()}` : "";
  return `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}${year}, ${time}`;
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
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [isDesktop, setIsDesktop] = useState(false);
  const [startInAuth, setStartInAuth] = useState(false);
  const [chats, setChats] = useState<StoredChat[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [pastChatId, setPastChatId] = useState<string | null>(null);

  const streamingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const pendingHistorySaveRef = useRef(false);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const storedPreference = readSidebarPreference();
    if (storedPreference !== null) setDesktopSidebarOpen(storedPreference);
    const desktopQuery = window.matchMedia("(min-width: 1024px)");
    setIsDesktop(desktopQuery.matches);
    const onViewportChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
      if (event.matches) setSidebarOpen(false);
    };
    desktopQuery.addEventListener("change", onViewportChange);
    return () => desktopQuery.removeEventListener("change", onViewportChange);
  }, []);

  useEffect(() => {
    setChats(readChatHistory(user?.id));
    setActiveChatId(null);
    setPastChatId(null);
  }, [user?.id]);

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
    pendingHistorySaveRef.current = false;
    setStreaming(false);
    setMessages([]);
    setError(null);
    setMeta(null);
    setCart(null);
    setPreview(null);
    setOrder(null);
    setNeedsSecondConfirm(false);
    setChats([]);
    setActiveChatId(null);
    setPastChatId(null);
  }, []);

  const handleNewProfile = useCallback(() => {
    clearStoredToken();
    resetSessionState();
    setToken(null);
    setUser(null);
    setNotice(null);
    setBootError(null);
    setReady(true);
    setStartInAuth(false);
  }, [resetSessionState]);

  const closeSidebar = useCallback(() => {
    setSidebarOpen(false);
    sidebarToggleRef.current?.focus();
  }, []);

  const toggleSidebar = useCallback(() => {
    if (window.matchMedia("(min-width: 1024px)").matches) {
      const next = !desktopSidebarOpen;
      setDesktopSidebarOpen(next);
      storeSidebarPreference(next);
      return;
    }
    setSidebarOpen((current) => !current);
    sidebarToggleRef.current?.focus();
  }, [desktopSidebarOpen]);

  const handleNewChat = useCallback(() => {
    // Stop the live stream before clearing so a late reply cannot land in the new chat.
    abortRef.current?.abort();
    abortRef.current = null;
    streamingRef.current = false;
    pendingHistorySaveRef.current = false;
    setStreaming(false);
    setMessages([]);
    setError(null);
    setMeta(null);
    setPreview(null);
    setNeedsSecondConfirm(false);
    setActiveChatId(null);
    setPastChatId(null);
    setSidebarOpen(false);
    window.setTimeout(() => {
      document.getElementById("chat-input")?.focus({ preventScroll: true });
    }, 0);
  }, []);

  const handleOpenChat = useCallback(
    (chatId: string) => {
      if (pastChatId === chatId) {
        setSidebarOpen(false);
        return;
      }
      if (!pastChatId && activeChatId === chatId) {
        setSidebarOpen(false);
        return;
      }
      const chat = chats.find((item) => item.id === chatId);
      if (!chat) return;

      // Opening a past chat leaves any live stream; it is no longer the active chat.
      abortRef.current?.abort();
      abortRef.current = null;
      streamingRef.current = false;
      pendingHistorySaveRef.current = false;
      setStreaming(false);
      setMessages(toUiHistoryMessages(chat));
      setError(null);
      setMeta(null);
      setPreview(null);
      setNeedsSecondConfirm(false);
      setActiveChatId(null);
      setPastChatId(chat.id);
      setSidebarOpen(false);
    },
    [activeChatId, chats, pastChatId],
  );

  const handleDeleteChat = useCallback(
    (chatId: string) => {
      const nextChats = chats.filter((chat) => chat.id !== chatId);
      setChats(nextChats);
      writeChatHistory(user?.id, nextChats);
      if (activeChatId === chatId) setActiveChatId(null);
      if (pastChatId === chatId) {
        pendingHistorySaveRef.current = false;
        setPastChatId(null);
        setMessages([]);
        setError(null);
        setMeta(null);
        setPreview(null);
        setNeedsSecondConfirm(false);
      }
    },
    [activeChatId, chats, pastChatId, user?.id],
  );

  const handleClearHistory = useCallback(() => {
    clearChatHistory(user?.id);
    pendingHistorySaveRef.current = false;
    setChats([]);
    setActiveChatId(null);
    if (pastChatId) {
      setPastChatId(null);
      setMessages([]);
      setError(null);
      setMeta(null);
      setPreview(null);
      setNeedsSecondConfirm(false);
    }
  }, [pastChatId, user?.id]);

  const handleLogout = useCallback(() => {
    clearChatHistory(user?.id);
    setSidebarOpen(false);
    handleNewProfile();
    setStartInAuth(false);
  }, [handleNewProfile, user?.id]);

  const handleSwitchProfile = useCallback(() => {
    setSidebarOpen(false);
    handleNewProfile();
    setStartInAuth(true);
  }, [handleNewProfile]);

  useEffect(() => {
    if (!sidebarOpen) return;
    const sidebar = sidebarRef.current;
    if (!sidebar) return;
    const getFocusable = () =>
      Array.from(
        sidebar.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => {
        if (element.getClientRects().length === 0) return false;
        const style = window.getComputedStyle(element);
        return style.visibility !== "hidden" && style.display !== "none";
      });

    getFocusable()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setSidebarOpen(false);
        sidebarToggleRef.current?.focus();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = getFocusable();
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (!sidebar.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen]);

  const sessionExpired = useCallback(() => {
    clearStoredToken();
    resetSessionState();
    setToken(null);
    setUser(null);
    setNotice("Your session expired. Create a new profile to continue.");
    setReady(true);
    setStartInAuth(false);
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
      setStartInAuth(false);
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
      if (!text || !token || streamingRef.current || pastChatId) return;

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
      let replyFinished = false;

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
        replyFinished = true;
      } catch (caught) {
        if (caught instanceof DOMException && caught.name === "AbortError") return;
        setError("We could not reach the assistant. Check your connection and try again.");
        setMessages((current) =>
          current.map((message) =>
            message.id === assistantId ? { ...message, interrupted: true } : message,
          ),
        );
      } finally {
        pendingHistorySaveRef.current = replyFinished;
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
    [applyEvent, messages, pastChatId, preview, sessionExpired, token],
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

  // Save only after an assistant turn has fully finished, never while streaming.
  useEffect(() => {
    if (!pendingHistorySaveRef.current || streaming) return;
    pendingHistorySaveRef.current = false;
    const userId = user?.id;
    if (!userId) return;
    const storedMessages = toStoredHistoryMessages(messages);
    const firstUser = storedMessages.find((message) => message.role === "user");
    if (!firstUser) return;
    const existing = activeChatId ? chats.find((chat) => chat.id === activeChatId) : undefined;
    const chatId = existing?.id ?? newId();
    const title = (existing?.title ?? firstUser.text.trim()).slice(0, HISTORY_TITLE_MAX);
    if (!title) return;
    const chat: StoredChat = {
      id: chatId,
      title,
      updatedAt: Date.now(),
      messages: storedMessages,
    };
    const nextChats = [chat, ...chats.filter((item) => item.id !== chatId)].slice(0, MAX_HISTORY_CHATS);
    writeChatHistory(userId, nextChats);
    setChats(nextChats);
    if (chatId !== activeChatId) setActiveChatId(chatId);
  }, [activeChatId, chats, messages, streaming, user?.id]);

  const pastChat = pastChatId ? chats.find((chat) => chat.id === pastChatId) ?? null : null;
  const currentChatId = pastChat ? pastChat.id : activeChatId;
  const sidebarVisible = isDesktop ? desktopSidebarOpen : sidebarOpen;

  return (
    <div className="genie-app">
      <header className="app-header">
        {token && user ? (
          <button
            ref={sidebarToggleRef}
            type="button"
            className="menu-btn"
            aria-label={sidebarVisible ? "Close sidebar" : "Open sidebar"}
            aria-controls="app-sidebar"
            aria-expanded={sidebarVisible}
            onClick={toggleSidebar}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
              <rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
              <path d="M9 4v16" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
          </button>
        ) : null}
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            TG
          </span>
          <div>
            <h1>Twiggy Genie</h1>
            <p>Food that fits you.</p>
          </div>
        </div>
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
          <Onboarding
            onDone={handleAuthed}
            notice={notice}
            initialView={startInAuth ? "auth" : "landing"}
          />
        ) : (
          <div className={`workspace${desktopSidebarOpen ? "" : " workspace-sidebar-collapsed"}`}>
            <aside
              id="app-sidebar"
              ref={sidebarRef}
              className={`app-sidebar ${sidebarOpen ? "app-sidebar-open" : ""}`}
              aria-label="Chat sidebar"
            >
              <div className="sidebar-head">
                <button type="button" className="primary-btn sidebar-new-chat" onClick={handleNewChat}>
                  New chat
                </button>
                <button
                  type="button"
                  className="sidebar-close"
                  aria-label="Close chat menu"
                  onClick={closeSidebar}
                >
                  Close
                </button>
              </div>

              <section className="sidebar-history" aria-labelledby="sidebar-history-title">
                <div className="sidebar-history-head">
                  <h2 id="sidebar-history-title" className="sidebar-heading">
                    Chat history
                  </h2>
                  {chats.length > 0 ? (
                    <button type="button" className="sidebar-clear-btn" onClick={handleClearHistory}>
                      Clear history
                    </button>
                  ) : null}
                </div>
                {chats.length === 0 ? (
                  <p className="muted-copy sidebar-empty">No chats yet. Saved chats will appear here.</p>
                ) : (
                  <ul className="chat-history-list">
                    {chats.map((chat) => {
                      const current = chat.id === currentChatId;
                      return (
                        <li
                          key={chat.id}
                          className={`chat-history-item${current ? " chat-history-item-current" : ""}`}
                        >
                          <button
                            type="button"
                            className="chat-history-open"
                            aria-current={current ? "true" : undefined}
                            onClick={() => handleOpenChat(chat.id)}
                          >
                            <span className="chat-history-title">{chat.title}</span>
                            <span className="chat-history-time">{formatChatTime(chat.updatedAt)}</span>
                          </button>
                          <button
                            type="button"
                            className="chat-history-delete"
                            aria-label={`Delete ${chat.title}`}
                            onClick={() => handleDeleteChat(chat.id)}
                          >
                            Delete
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="sidebar-profile" aria-label="Your profile">
                <div>
                  <p className="eyebrow">Your profile</p>
                  <p className="profile-line">
                    <strong>{user.diet}</strong> · {user.city}
                  </p>
                </div>
                <div className="sidebar-actions">
                  <button type="button" className="secondary-btn" onClick={handleSwitchProfile}>
                    Switch profile
                  </button>
                  <button type="button" className="secondary-btn" onClick={handleLogout}>
                    Log out
                  </button>
                </div>
              </section>
            </aside>
            {sidebarOpen ? (
              <button
                type="button"
                className="sidebar-backdrop"
                aria-label="Close chat menu"
                onClick={closeSidebar}
              />
            ) : null}
            <ChatPanel
              key={pastChat ? `past-${pastChat.id}` : "live"}
              messages={messages}
              busy={pastChat ? false : streaming}
              error={pastChat ? null : error}
              meta={pastChat ? null : meta}
              readOnly={Boolean(pastChat)}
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
