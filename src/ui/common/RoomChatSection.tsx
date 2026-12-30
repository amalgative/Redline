import { useEffect, useMemo, useRef, useState } from "react";
import {
  filterChatMessagesForMentions,
  filterParticipants,
  findActiveMention,
  insertMention,
  mentionTokenFor,
  messageMentionsUser,
  parseChatMentions,
  type ActiveMention,
  type ChatParticipant,
} from "./chatMentions";

const MARKUP_TOKEN_RX = /(#markup:[A-Za-z0-9_:-]+)/g;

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
  onJumpRef: (docId: string, page?: number, markupId?: string) => Promise<void>;
  onJumpMarkup?: (markupId: string) => void;
  selectedMarkupId?: string | null;
  highlightedMessageId?: string | null;
  onVisibleChange?: (visible: boolean) => void;
  testIdPrefix?: string;
  placeholder?: string;
  participants?: readonly ChatParticipant[];
  currentUser?: string | null;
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
  onJumpMarkup,
  selectedMarkupId = null,
  highlightedMessageId = null,
  onVisibleChange,
  testIdPrefix = "huddle-chat",
  placeholder = "Message…",
  participants = [],
  currentUser = null,
}: RoomChatSectionProps) {
  const [pulseId, setPulseId] = useState<string | null>(null);
  useEffect(() => {
    if (!highlightedMessageId) return;
    setPulseId(highlightedMessageId);
    const t = window.setTimeout(() => setPulseId((cur) => (cur === highlightedMessageId ? null : cur)), 4500);
    return () => window.clearTimeout(t);
  }, [highlightedMessageId]);
  useEffect(() => {
    if (!pulseId || !listRef.current) return;
    const esc = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(pulseId) : pulseId;
    const el = listRef.current.querySelector(`[data-msg-id="${esc}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [pulseId, messages]);
  const [collapsed, setCollapsed] = useState(false);
  const [draft, setDraft] = useState("");
  const [caret, setCaret] = useState(0);
  const [activeIdx, setActiveIdx] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [tagPage, setTagPage] = useState(false);
  const [replyingTo, setReplyingTo] = useState<RoomChatMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [mentionsOnly, setMentionsOnly] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const prevLenRef = useRef(0);
  const prevFirstIdRef = useRef<string | null>(null);
  const prevScrollHeightRef = useRef(0);
  const prevScrollTopRef = useRef(0);

  useEffect(() => {
    onVisibleChange?.(!collapsed && supported);
    return () => onVisibleChange?.(false);
  }, [collapsed, supported, onVisibleChange]);

  useEffect(() => {
    const el = listRef.current;
    const firstId = messages[0]?.id ?? null;
    if (!el || collapsed) {
      prevLenRef.current = messages.length;
      prevFirstIdRef.current = firstId;
      return;
    }
    if (messages.length > prevLenRef.current) {
      if (prevLenRef.current === 0) {
        el.scrollTop = el.scrollHeight;
      } else if (prevFirstIdRef.current && firstId && firstId !== prevFirstIdRef.current) {
        // Older messages were prepended: preserve the reader's visual position.
        const delta = el.scrollHeight - prevScrollHeightRef.current;
        el.scrollTop = prevScrollTopRef.current + Math.max(0, delta);
      } else {
        el.scrollTop = el.scrollHeight;
      }
    }
    prevLenRef.current = messages.length;
    prevFirstIdRef.current = firstId;
    prevScrollHeightRef.current = el.scrollHeight;
    prevScrollTopRef.current = el.scrollTop;
  }, [messages, collapsed]);

  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);

  const mentionCount = useMemo(() => {
    if (!currentUser?.trim()) return 0;
    let count = 0;
    for (const m of messages) {
      if (messageMentionsUser(m.body, currentUser)) count += 1;
    }
    return count;
  }, [messages, currentUser]);

  const visibleMessages = useMemo(
    () => filterChatMessagesForMentions(messages, currentUser, mentionsOnly),
    [messages, currentUser, mentionsOnly],
  );

  const activeMention: ActiveMention | null = useMemo(() => {
    if (!canSend || !participants.length) return null;
    const found = findActiveMention(draft, caret);
    if (!found || dismissedAt === found.start) return null;
    return found;
  }, [canSend, participants.length, draft, caret, dismissedAt]);

  const suggestions = useMemo(
    () => (activeMention ? filterParticipants(participants, activeMention.query, currentUser) : []),
    [activeMention, participants, currentUser],
  );

  useEffect(() => {
    setActiveIdx(0);
  }, [activeMention?.start, activeMention?.query]);

  const applyMention = (p: ChatParticipant) => {
    if (!activeMention) return;
    const token = mentionTokenFor(p);
    const { nextText, nextCaret } = insertMention(draft, activeMention, token);
    setDraft(nextText);
    setCaret(nextCaret);
    setDismissedAt(null);
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(nextCaret, nextCaret);
    }, 0);
  };

  const quickMention = (token: string) => {
    if (!canSend) return;
    const sep = draft && !/\s$/.test(draft) ? " " : "";
    const nextText = `${draft}${sep}@${token} `;
    setDraft(nextText);
    setCaret(nextText.length);
    setDismissedAt(null);
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(nextText.length, nextText.length);
    }, 0);
  };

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
        setCaret(0);
        setDismissedAt(null);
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
        {currentUser?.trim() ? (
          <button
            type="button"
            className={`pnl-btn2 pnl-btn2--sm${mentionsOnly ? " active" : ""}`}
            data-testid={`${testIdPrefix}-mentions-filter`}
            aria-pressed={mentionsOnly}
            title="Show only messages mentioning you"
            onClick={() => setMentionsOnly((v) => !v)}
          >
            {`@Me${mentionCount > 0 ? ` (${mentionCount})` : ""}`}
          </button>
        ) : null}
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
              ) : visibleMessages.length === 0 ? (
                <p className="hint" data-testid={`${testIdPrefix}-mentions-empty`}>
                  No @mentions for you yet.
                </p>
              ) : (
                <div
                  className="huddle-chat-list"
                  ref={listRef}
                  data-testid={`${testIdPrefix}-list`}
                  role="log"
                  aria-live="polite"
                  aria-relevant="additions"
                >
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
                  {visibleMessages.map((m) => {
                    const docLabel = m.docId ? (docNames.get(m.docId) ?? m.docId) : null;
                    const parent = m.replyTo ? byId.get(m.replyTo) : undefined;
                    const mentionsMe = messageMentionsUser(m.body, currentUser);
                    const segments = parseChatMentions(m.body);
                    return (
                      <div
                        key={m.id}
                        className={`huddle-chat-msg${mentionsMe ? " huddle-chat-msg-mentioned" : ""}${pulseId === m.id ? " huddle-chat-msg-highlighted" : ""}`}
                        data-testid={`${testIdPrefix}-msg`}
                        data-msg-id={m.id}
                      >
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
                        <p className="huddle-chat-text">
                          {segments.map((seg, i) =>
                            seg.type === "mention" && seg.token ? (
                              canSend ? (
                                <button
                                  key={`${m.id}-m-${i}`}
                                  type="button"
                                  className={`huddle-chat-mention${messageMentionsUser(seg.value, currentUser) ? " huddle-chat-mention-me" : ""}`}
                                  title={`Mention @${seg.token}`}
                                  onClick={() => quickMention(seg.token!)}
                                >
                                  {seg.value}
                                </button>
                              ) : (
                                <span
                                  key={`${m.id}-m-${i}`}
                                  className={`huddle-chat-mention${messageMentionsUser(seg.value, currentUser) ? " huddle-chat-mention-me" : ""}`}
                                >
                                  {seg.value}
                                </span>
                              )
                            ) : (
                              <span key={`${m.id}-t-${i}`}>
                                {seg.value.split(MARKUP_TOKEN_RX).map((part, j) => {
                                  if (part.startsWith("#markup:")) {
                                    const mkId = part.slice("#markup:".length);
                                    return (
                                      <button
                                        key={`${m.id}-mk-${i}-${j}`}
                                        type="button"
                                        className="huddle-chat-markup-ref"
                                        data-testid={`${testIdPrefix}-markup-ref`}
                                        title={`Jump to markup ${mkId}`}
                                        onClick={() => {
                                          if (onJumpMarkup) onJumpMarkup(mkId);
                                          else if (m.docId) void onJumpRef(m.docId, m.page, mkId);
                                        }}
                                      >
                                        #{mkId.slice(0, 8)}
                                      </button>
                                    );
                                  }
                                  return <span key={`${m.id}-tx-${i}-${j}`}>{part}</span>;
                                })}
                              </span>
                            ),
                          )}
                        </p>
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
                  <div className="huddle-chat-compose-wrap">
                    {activeMention && suggestions.length > 0 ? (
                      <div
                        className="huddle-chat-mentions"
                        role="listbox"
                        aria-label="Mention participant"
                        data-testid={`${testIdPrefix}-mentions`}
                      >
                        {suggestions.map((p, idx) => {
                          const token = mentionTokenFor(p);
                          return (
                            <button
                              key={`${p.id}-${token}`}
                              type="button"
                              role="option"
                              aria-selected={idx === activeIdx}
                              className={`huddle-chat-mention-item${idx === activeIdx ? " sel" : ""}`}
                              data-testid={`${testIdPrefix}-mention-option`}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                applyMention(p);
                              }}
                            >
                              <span className="huddle-chat-mention-name">@{token}</span>
                              {p.name !== token ? <span className="hint">{p.name}</span> : null}
                              {p.role ? <span className="hint">{p.role}</span> : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                    <div className="huddle-chat-compose">
                      <input
                        ref={inputRef}
                        type="text"
                        className="pnl-input huddle-chat-input"
                        data-testid={`${testIdPrefix}-input`}
                        placeholder={placeholder}
                        maxLength={4000}
                        value={draft}
                        disabled={sending}
                        onChange={(e) => {
                          setDraft(e.target.value);
                          setCaret(e.target.selectionStart ?? e.target.value.length);
                          setDismissedAt(null);
                        }}
                        onClick={(e) => setCaret(e.currentTarget.selectionStart ?? draft.length)}
                        onKeyUp={(e) => setCaret(e.currentTarget.selectionStart ?? draft.length)}
                        onKeyDown={(e) => {
                          if (activeMention && suggestions.length > 0) {
                            if (e.key === "ArrowDown") {
                              e.preventDefault();
                              setActiveIdx((i) => (i + 1) % suggestions.length);
                              return;
                            }
                            if (e.key === "ArrowUp") {
                              e.preventDefault();
                              setActiveIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
                              return;
                            }
                            if (e.key === "Tab" || e.key === "Enter") {
                              e.preventDefault();
                              const pick = suggestions[activeIdx] ?? suggestions[0];
                              if (pick) applyMention(pick);
                              return;
                            }
                            if (e.key === "Escape") {
                              e.preventDefault();
                              setDismissedAt(activeMention.start);
                              return;
                            }
                          }
                        }}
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
                  </div>
                  <div className="pnl-row-wrap">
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
                    {selectedMarkupId && (
                      <button
                        type="button"
                        className="huddle-chat-link-btn"
                        data-testid={`${testIdPrefix}-link-markup`}
                        title={`Append #markup:${selectedMarkupId} to message`}
                        onClick={() => {
                          const token = `#markup:${selectedMarkupId}`;
                          setDraft((d) => (d.includes(token) ? d : `${d.trim() ? `${d.trim()} ` : ""}${token} `));
                          inputRef.current?.focus();
                        }}
                      >
                        Link Markup
                      </button>
                    )}
                  </div>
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
