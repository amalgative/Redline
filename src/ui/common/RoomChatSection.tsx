import { useEffect, useMemo, useRef, useState } from "react";

export interface RoomChatMessage {
  id: string;
  senderName: string;
  body: string;
  at: number;
  replyTo?: string;
  docId?: string;
  page?: number;
}

function formatChatTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function snippetOf(body: string, max = 64): string {
  const clean = body.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export interface RoomChatSectionProps {
  messages: readonly RoomChatMessage[];
  supported: boolean;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  error: string | null;
  canSend: boolean;
  readOnlyNote?: string;
  docNames: ReadonlyMap<string, string>;
  activeRef?: { label: string } | null;
  onSend: (body: string, opts: { tagCurrentPage?: boolean; replyTo?: string }) => Promise<string | null>;
  onLoadMore: () => Promise<void>;
  onJumpRef: (docId: string, page?: number) => Promise<void>;
  onVisibleChange?: (visible: boolean) => void;
  testIdPrefix?: string;
  placeholder?: string;
}

/**
 * Shared collapsible live chat UI for Huddle and Plan Room control rooms.
 * Supports chronological history pagination, quoted replies, and sheet/page jump references.
 */
export function RoomChatSection({
  messages,
  supported,
  loading,
  hasMore,
  loadingMore,
  error,
  canSend,
  readOnlyNote,
  docNames,
  activeRef,
  onSend,
  onLoadMore,
  onJumpRef,
  onVisibleChange,
  testIdPrefix = "huddle-chat",
  placeholder = "Message…",
}: RoomChatSectionProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [draft, setDraft] = useState("");
  const [tagPage, setTagPage] = useState(false);
  const [replyingTo, setReplyingTo] = useState<RoomChatMessage | null>(null);
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const prevLenRef = useRef(0);

  useEffect(() => {
    onVisibleChange?.(!collapsed && supported);
    return () => onVisibleChange?.(false);
  }, [collapsed, supported, onVisibleChange]);

  useEffect(() => {
    const el = listRef.current;
    if (!el || collapsed) {
      prevLenRef.current = messages.length;
      return;
    }
    // Keep scroll pinned to bottom when new messages append; preserve position when prepending older history.
    if (messages.length > prevLenRef.current && prevLenRef.current === 0) {
      el.scrollTop = el.scrollHeight;
    } else if (messages.length > prevLenRef.current) {
      el.scrollTop = el.scrollHeight;
    }
    prevLenRef.current = messages.length;
  }, [messages.length, collapsed]);

  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending || !draft.trim() || !canSend) return;
    setSending(true);
    try {
      const err = await onSend(draft, {
        tagCurrentPage: tagPage && !!activeRef,
        ...(replyingTo ? { replyTo: replyingTo.id } : {}),
      });
      if (!err) {
        setDraft("");
        setReplyingTo(null);
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="huddle-chat" data-testid={testIdPrefix}>
      <div className="pnl-subhead huddle-chat-head">
        <button
          type="button"
          className="huddle-chat-toggle"
          data-testid={`${testIdPrefix}-toggle`}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((v) => !v)}
        >
          <span>{collapsed ? "▸" : "▾"} Chat</span>
          <span className="huddle-chat-badge" data-testid={`${testIdPrefix}-count`}>
            {messages.length}
          </span>
        </button>
      </div>

      {!collapsed ? (
        <div className="huddle-chat-body">
          {!supported ? (
            <p className="hint" data-testid={`${testIdPrefix}-unsupported`}>
              Chat requires a newer Amalgative Server.
            </p>
          ) : (
            <>
              {loading && messages.length === 0 ? (
                <p className="hint" data-testid={`${testIdPrefix}-loading`}>Loading chat…</p>
              ) : messages.length === 0 ? (
                <p className="hint" data-testid={`${testIdPrefix}-empty`}>No messages yet.</p>
              ) : (
                <div className="huddle-chat-list" ref={listRef} data-testid={`${testIdPrefix}-list`}>
                  {hasMore ? (
                    <button
                      type="button"
                      className="pnl-linkbtn huddle-chat-load-more"
                      data-testid={`${testIdPrefix}-load-more`}
                      disabled={loadingMore}
                      onClick={() => void onLoadMore()}
                    >
                      {loadingMore ? "Loading older messages…" : "Load older messages"}
                    </button>
                  ) : null}
                  {messages.map((m) => {
                    const docLabel = m.docId ? (docNames.get(m.docId) ?? m.docId) : null;
                    const parent = m.replyTo ? byId.get(m.replyTo) : undefined;
                    return (
                      <div key={m.id} className="huddle-chat-msg" data-testid={`${testIdPrefix}-msg`}>
                        <div className="huddle-chat-meta">
                          <span className="huddle-chat-sender">{m.senderName}</span>
                          <span className="huddle-chat-meta-actions">
                            {canSend ? (
                              <button
                                type="button"
                                className="pnl-linkbtn huddle-chat-reply-btn"
                                data-testid={`${testIdPrefix}-reply-btn`}
                                onClick={() => setReplyingTo(m)}
                              >
                                Reply
                              </button>
                            ) : null}
                            <span className="hint huddle-chat-time">{formatChatTime(m.at)}</span>
                          </span>
                        </div>
                        {m.replyTo ? (
                          <div className="huddle-chat-quote" data-testid={`${testIdPrefix}-quote`}>
                            {parent ? `${parent.senderName}: ${snippetOf(parent.body)}` : "Earlier message"}
                          </div>
                        ) : null}
                        {docLabel ? (
                          <button
                            type="button"
                            className="pnl-linkbtn huddle-chat-ref"
                            data-testid={`${testIdPrefix}-ref`}
                            title={`Jump to ${docLabel}${m.page !== undefined ? ` page ${m.page + 1}` : ""}`}
                            onClick={() => void onJumpRef(m.docId!, m.page)}
                          >
                            {docLabel}
                            {m.page !== undefined ? ` p.${m.page + 1}` : ""}
                          </button>
                        ) : null}
                        <p className="huddle-chat-text">{m.body}</p>
                      </div>
                    );
                  })}
                </div>
              )}

              {error ? (
                <p className="pnl-note pnl-note--warn" data-testid={`${testIdPrefix}-error`}>
                  {error}
                </p>
              ) : null}

              {canSend ? (
                <form className="huddle-chat-form" data-testid={`${testIdPrefix}-form`} onSubmit={(e) => void onSubmit(e)}>
                  {replyingTo ? (
                    <div className="huddle-chat-replying" data-testid={`${testIdPrefix}-replying`}>
                      <span className="hint">
                        {`Replying to ${replyingTo.senderName}: ${snippetOf(replyingTo.body, 40)}`}
                      </span>
                      <button
                        type="button"
                        className="pnl-linkbtn"
                        aria-label="Cancel reply"
                        data-testid={`${testIdPrefix}-reply-cancel`}
                        onClick={() => setReplyingTo(null)}
                      >
                        ×
                      </button>
                    </div>
                  ) : null}
                  <div className="huddle-chat-compose">
                    <input
                      type="text"
                      className="pnl-input huddle-chat-input"
                      data-testid={`${testIdPrefix}-input`}
                      placeholder={placeholder}
                      maxLength={4000}
                      value={draft}
                      disabled={sending}
                      onChange={(e) => setDraft(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="pnl-btn pnl-btn--sm"
                      data-testid={`${testIdPrefix}-send`}
                      disabled={sending || !draft.trim()}
                    >
                      Send
                    </button>
                  </div>
                  <label
                    className="huddle-chat-tag"
                    title={activeRef ? `Tag ${activeRef.label}` : "Open a document first to tag its page"}
                  >
                    <input
                      type="checkbox"
                      checked={tagPage && !!activeRef}
                      disabled={!activeRef}
                      onChange={(e) => setTagPage(e.target.checked)}
                    />
                    <span className="hint">
                      {activeRef ? `Tag page (${activeRef.label})` : "Tag current page (open a document first)"}
                    </span>
                  </label>
                </form>
              ) : readOnlyNote ? (
                <p className="hint" data-testid={`${testIdPrefix}-readonly`}>
                  {readOnlyNote}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
