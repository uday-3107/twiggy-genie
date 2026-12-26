"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { ToolEvent, TurnDone, UiMessage } from "@/lib/chat-types";

type Props = {
  messages: UiMessage[];
  busy: boolean;
  error: string | null;
  meta: TurnDone | null;
  readOnly?: boolean;
  onSend: (text: string) => void;
  onSuggestion: (text: string) => void;
};

const SUGGESTIONS = [
  "Find a safe dinner near me",
  "Show my cart",
  "Track my last order",
];

function previewJson(value: unknown): string {
  if (value === undefined) return "Not available";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toolStatus(tool: ToolEvent): "running" | "done" | "error" {
  if (tool.isError) return "error";
  return tool.status;
}

function ToolChip({ tool, readOnly = false }: { tool: ToolEvent; readOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const status = toolStatus(tool);
  const statusLabel = status === "running" ? "running" : status === "error" ? "error" : "done";
  const detailsId = `tool-details-${tool.id}`;

  if (readOnly) {
    return (
      <div className={`tool-chip tool-chip-${status}`}>
        <div className="tool-chip-head tool-chip-head-static">
          <span className={`tool-dot tool-dot-${status}`} aria-hidden="true" />
          <span className="tool-name">{tool.name}</span>
          <span className="tool-status">{statusLabel}</span>
        </div>
      </div>
    );
  }

  return (
    <div className={`tool-chip tool-chip-${status}`}>
      <button
        type="button"
        className="tool-chip-head"
        aria-expanded={open}
        aria-controls={detailsId}
        aria-label={`${tool.name}, ${statusLabel}. ${open ? "Hide details" : "Show details"}`}
        onClick={() => setOpen((current) => !current)}
      >
        <span className={`tool-dot tool-dot-${status}`} aria-hidden="true" />
        <span className="tool-name">{tool.name}</span>
        <span className="tool-status">{statusLabel}</span>
        <span className="tool-chevron" aria-hidden="true">
          {open ? "Hide" : "Show"}
        </span>
      </button>
      <div id={detailsId} className="tool-details" hidden={!open}>
        <div>
          <p className="tool-label">Arguments</p>
          <pre>{previewJson(tool.args)}</pre>
        </div>
        {tool.result !== undefined ? (
          <div>
            <p className="tool-label">Result</p>
            <pre>{previewJson(tool.result)}</pre>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default function ChatPanel({
  messages,
  busy,
  error,
  meta,
  readOnly = false,
  onSend,
  onSuggestion,
}: Props) {
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollTo({ top: node.scrollHeight, behavior: reduceMotion ? "auto" : "smooth" });
  }, [messages, busy, error]);

  useEffect(() => {
    if (busy || readOnly) return;
    if (window.matchMedia("(pointer: fine)").matches) inputRef.current?.focus();
  }, [busy, readOnly]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const text = draft.trim();
    if (!text || busy || readOnly) return;
    setDraft("");
    onSend(text);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <section className="chat-panel" aria-label="Chat with Twiggy Genie">
      {readOnly ? (
        <div className="chat-readonly-banner" role="status">
          Past chat. Start a new chat to continue.
        </div>
      ) : null}
      <div className="chat-scroll" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="chat-empty">
            <div className="chat-empty-mark" aria-hidden="true">
              TG
            </div>
            <h2>What are you hungry for?</h2>
            <p>Tell Genie your mood, budget or a dish name. It checks your diet and allergies before suggesting food.</p>
            <div className="suggestion-row" aria-label="Suggested prompts">
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="suggestion-btn"
                  disabled={busy || readOnly}
                  onClick={() => {
                    if (!readOnly) onSuggestion(suggestion);
                  }}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="messages" aria-live="polite" aria-busy={busy}>
          {messages.map((message) => {
            const toolCalls = message.toolCalls ?? [];
            const thinking = busy && message.role === "assistant" && !message.content;
            return (
              <article key={message.id} className={`message-row message-${message.role}`}>
                <div className={`bubble bubble-${message.role}`}>
                  {message.content ? <p className="bubble-text">{message.content}</p> : null}
                  {message.interrupted ? (
                    <p className="interrupted-note">
                      This reply was interrupted. Check your cart or order before trying again.
                    </p>
                  ) : null}
                  {thinking ? (
                    <div className="thinking" role="status">
                      <span className="typing-dots" aria-hidden="true">
                        <span />
                        <span />
                        <span />
                      </span>
                      <span>Genie is thinking...</span>
                    </div>
                  ) : null}
                  {busy && message.role === "assistant" && message.content ? (
                    <span className="stream-cursor" aria-hidden="true" />
                  ) : null}
                  {toolCalls.length > 0 ? (
                    <div className="tool-list" aria-label="Tool calls">
                      {toolCalls.map((tool) => (
                        <ToolChip key={tool.id} tool={tool} readOnly={readOnly} />
                      ))}
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      </div>

      <div className="composer-wrap">
        {!readOnly && error ? (
          <div className="chat-error" role="alert">
            <strong>Could not finish that reply.</strong>
            <span>{error}</span>
          </div>
        ) : null}

        <form className="composer" onSubmit={submit}>
          <label className="sr-only" htmlFor="chat-input">
            Message Twiggy Genie
          </label>
          <textarea
            id="chat-input"
            ref={inputRef}
            value={draft}
            rows={1}
            maxLength={4000}
            enterKeyHint="send"
            placeholder={
              readOnly
                ? "Start a new chat to continue..."
                : busy
                  ? "Genie is replying..."
                  : "Ask Genie to find food or manage your order..."
            }
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
            disabled={busy || readOnly}
          />
          <button type="submit" className="send-btn" disabled={busy || readOnly || !draft.trim()}>
            {busy && !readOnly ? "Sending..." : "Send"}
          </button>
        </form>

        {!readOnly && meta ? (
          <p className="chat-meta">
            Answered by {meta.model} in {(meta.latency_ms / 1000).toFixed(1)}s · {meta.requests} model{" "}
            {meta.requests === 1 ? "request" : "requests"} · {meta.usage.total_tokens.toLocaleString("en-IN")} tokens
          </p>
        ) : null}
      </div>
    </section>
  );
}
