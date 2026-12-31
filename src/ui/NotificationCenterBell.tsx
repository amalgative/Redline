import { useEffect, useRef, useState } from "react";
import { bus } from "../ipc/bus";
import { useLayoutStore } from "../state/layoutStore";
import { useNotificationsStore, type AppNotification } from "../state/notificationsStore";
import { useActiveDocSignatureSummary } from "./SignatureBanner";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";

function formatShortTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function NotificationCenterBell() {
  const tr = useT();
  const items = useNotificationsStore((s) => s.items);
  const popoverOpen = useNotificationsStore((s) => s.popoverOpen);
  const setPopoverOpen = useNotificationsStore((s) => s.setPopoverOpen);
  const togglePopover = useNotificationsStore((s) => s.togglePopover);
  const dismissNotification = useNotificationsStore((s) => s.dismissNotification);
  const recordNotificationReply = useNotificationsStore((s) => s.recordNotificationReply);
  const markAllRead = useNotificationsStore((s) => s.markAllRead);
  const clearAll = useNotificationsStore((s) => s.clearAll);
  const sigSummary = useActiveDocSignatureSummary();

  const btnRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<{ top: number; right: number }>({ top: 34, right: 12 });
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyBusyId, setReplyBusyId] = useState<string | null>(null);

  useModalEscape(popoverOpen, () => setPopoverOpen(false));

  useEffect(() => {
    if (!popoverOpen) return;
    const updatePos = () => {
      const rect = btnRef.current?.getBoundingClientRect();
      if (!rect) return;
      setAnchor({
        top: Math.round(rect.bottom + 4),
        right: Math.max(8, Math.round(window.innerWidth - rect.right)),
      });
    };
    updatePos();
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (btnRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setPopoverOpen(false);
    };
    window.addEventListener("resize", updatePos);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("resize", updatePos);
      document.removeEventListener("mousedown", onDown);
    };
  }, [popoverOpen, setPopoverOpen]);

  const unreadCount = items.filter((n) => !n.read).length;
  const hasSigAlert =
    sigSummary.kind === "problem" ||
    sigSummary.kind === "awaiting" ||
    sigSummary.kind === "untrusted" ||
    sigSummary.kind === "unverified";
  const badgeCount = unreadCount + (hasSigAlert ? 1 : 0);
  const hasDanger =
    sigSummary.kind === "problem" || items.some((n) => !n.read && n.severity === "error");
  const isLit = badgeCount > 0;

  const openSigPanel = () => {
    bus.emit("panel:open", { id: "signatures" });
    setPopoverOpen(false);
  };

  const runItemAction = (item: AppNotification) => {
    if (item.actionId === "openMarkups") {
      useLayoutStore.getState().setMarkupsCollapsed(false);
      setPopoverOpen(false);
    } else if (item.actionId === "inspectSignatures") {
      openSigPanel();
    } else if (item.actionId === "signNextField" && item.actionPayload) {
      bus.emit("sign:open", { targetField: item.actionPayload });
      setPopoverOpen(false);
    } else if (item.actionId === "openAi") {
      bus.emit("panel:open", { id: "ai" });
      setPopoverOpen(false);
    } else if (item.actionId === "reload") {
      window.location.reload();
    }
  };

  const submitQuickReply = async (item: AppNotification) => {
    const ch = item.replyChannel;
    const text = (replyDrafts[item.id] ?? "").trim();
    if (!ch || !text || replyBusyId) return;
    setReplyBusyId(item.id);
    try {
      if (ch.kind === "planroom") {
        const { sendPlanroomChat } = await import("./planroomSession");
        await sendPlanroomChat(text, ch.replyToId ? { replyTo: ch.replyToId } : undefined);
      } else if (ch.kind === "huddle") {
        const { sendHuddleChat } = await import("./huddleSession");
        await sendHuddleChat(text, ch.replyToId ? { replyTo: ch.replyToId } : undefined);
      } else if (ch.kind === "ai") {
        const { useAiPanelStore } = await import("../state/aiPanelStore");
        bus.emit("panel:open", { id: "ai" });
        useAiPanelStore.getState().setActiveTab("chat");
        useAiPanelStore.getState().setDraft(text);
        void useAiPanelStore.getState().send();
      }
      recordNotificationReply(item.id, text);
      setReplyDrafts((prev) => ({ ...prev, [item.id]: "" }));
    } finally {
      setReplyBusyId(null);
    }
  };

  const sigCard = (() => {
    if (sigSummary.kind === "none") return null;
    if (sigSummary.kind === "problem") {
      return {
        borderColor: "var(--danger)",
        textColor: "var(--danger)",
        text: tr("sigban.problem", { field: sigSummary.field, reason: tr(sigSummary.reasonKey) }),
        primaryAction: { label: tr("sigban.inspect"), onClick: openSigPanel },
        secondaryAction: null,
      };
    }
    if (sigSummary.kind === "verified") {
      return {
        borderColor: "var(--border)",
        textColor: "var(--text)",
        text: tr("sigban.verifiedMsg", {
          label: tr(sigSummary.certified ? "sigban.certifiedLabel" : "sigban.signedLabel"),
          count: sigSummary.count,
        }),
        primaryAction: { label: tr("sigban.signatures"), onClick: openSigPanel },
        secondaryAction: null,
      };
    }
    if (sigSummary.kind === "untrusted" || sigSummary.kind === "unverified") {
      const who = `${sigSummary.who}${sigSummary.extra > 0 ? ` (+${sigSummary.extra})` : ""}`;
      const suffix =
        sigSummary.awaiting > 0 ? tr("sigban.awaitingSuffix", { count: sigSummary.awaiting }) : "";
      return {
        borderColor: "var(--accent)",
        textColor: "var(--text)",
        text:
          sigSummary.kind === "untrusted"
            ? tr("sigban.untrustedMsg", { who, suffix })
            : tr(sigSummary.desktop ? "sigban.unverifiedDesktop" : "sigban.unverifiedWeb", {
                who,
                suffix,
              }),
        primaryAction: { label: tr("sigban.signatures"), onClick: openSigPanel },
        secondaryAction: null,
      };
    }
    return {
      borderColor: "var(--accent)",
      textColor: "var(--text)",
      text: tr("sigban.awaitingMsg", { count: sigSummary.count }),
      primaryAction: {
        label: tr("sigban.signNext"),
        onClick: () => {
          bus.emit("sign:open", { targetField: sigSummary.nextField });
          setPopoverOpen(false);
        },
      },
      secondaryAction: { label: tr("sigban.signatures"), onClick: openSigPanel },
    };
  })();

  const btnBorder = hasDanger
    ? "1px solid var(--danger)"
    : isLit
      ? "1px solid var(--accent)"
      : "1px solid var(--border)";
  const btnBg = hasDanger
    ? "color-mix(in srgb, var(--danger) 16%, var(--bg-elev))"
    : isLit
      ? "color-mix(in srgb, var(--accent) 16%, var(--bg-elev))"
      : "var(--bg-elev)";
  const btnColor = hasDanger ? "var(--danger)" : isLit ? "var(--text)" : "var(--text-dim)";

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-testid="menubar-notifications-btn"
        aria-label={
          badgeCount > 0 ? `Notifications (${badgeCount} active)` : "Notifications"
        }
        aria-expanded={popoverOpen}
        aria-haspopup="dialog"
        title={
          badgeCount > 0
            ? `Notifications — ${badgeCount} active alert${badgeCount === 1 ? "" : "s"}`
            : "Notifications"
        }
        onClick={togglePopover}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 5,
          height: "calc(24px * var(--ui-scale))",
          minWidth: "calc(24px * var(--ui-scale))",
          padding: "0 6px",
          borderRadius: 0,
          font: "inherit",
          cursor: "pointer",
          flex: "none",
          border: btnBorder,
          background: btnBg,
          color: btnColor,
        }}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {badgeCount > 0 && (
          <span
            data-testid="menubar-notifications-badge"
            style={{
              background: hasDanger ? "var(--danger)" : "var(--accent)",
              color: "#fff",
              fontSize: "0.75em",
              fontWeight: 700,
              padding: "1px 4px",
              lineHeight: 1,
            }}
          >
            {badgeCount > 99 ? "99+" : badgeCount}
          </span>
        )}
      </button>

      <span className="sr-only" role="status" aria-live="polite">
        {items[0] && !items[0].read ? items[0].message : ""}
      </span>

      {popoverOpen && (
        <div
          ref={popoverRef}
          data-testid="notifications-popover"
          role="dialog"
          aria-label="Notifications"
          style={{
            position: "fixed",
            top: anchor.top,
            right: anchor.right,
            width: "min(380px, calc(100vw - 16px))",
            maxHeight: "min(440px, calc(100vh - 56px))",
            zIndex: 220,
            display: "flex",
            flexDirection: "column",
            background: "var(--bg-panel)",
            border: "1px solid var(--border)",
            boxShadow: "0 12px 32px rgba(0, 0, 0, 0.5)",
            color: "var(--text)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "8px 10px",
              borderBottom: "1px solid var(--border)",
              fontSize: "0.88em",
            }}
          >
            <strong style={{ flex: "1 1 auto" }}>Notifications</strong>
            {unreadCount > 0 && (
              <button
                type="button"
                className="pnl-head-btn"
                onClick={markAllRead}
              >
                Mark read
              </button>
            )}
            {items.length > 0 && (
              <button
                type="button"
                className="pnl-head-btn"
                onClick={clearAll}
              >
                Clear
              </button>
            )}
            <button
              type="button"
              className="pnl-head-btn"
              aria-label="Close notifications"
              onClick={() => setPopoverOpen(false)}
            >
              ×
            </button>
          </div>

          <div
            style={{
              overflowY: "auto",
              padding: 8,
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            {sigCard && (
              <div
                data-testid="notifications-signature-card"
                style={{
                  border: "1px solid var(--border)",
                  borderLeft: `3px solid ${sigCard.borderColor}`,
                  background: "var(--bg-elev)",
                  padding: "8px 10px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  fontSize: "0.84em",
                }}
              >
                <div style={{ color: sigCard.textColor, lineHeight: 1.35 }}>
                  {sigCard.text}
                </div>
                <div className="pnl-btnrow pnl-btnrow--wrap">
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    onClick={sigCard.primaryAction.onClick}
                  >
                    {sigCard.primaryAction.label}
                  </button>
                  {sigCard.secondaryAction && (
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      onClick={sigCard.secondaryAction.onClick}
                    >
                      {sigCard.secondaryAction.label}
                    </button>
                  )}
                </div>
              </div>
            )}

            {items.map((item) => {
              const barColor =
                item.severity === "error"
                  ? "var(--danger)"
                  : item.severity === "warning"
                    ? "#f59e0b"
                    : item.read
                      ? "var(--border)"
                      : "var(--accent)";
              return (
                <div
                  key={item.id}
                  data-testid="notification-item"
                  style={{
                    border: "1px solid var(--border)",
                    borderLeft: `3px solid ${barColor}`,
                    background: item.read ? "var(--bg-panel)" : "var(--bg-elev)",
                    padding: "7px 10px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                    fontSize: "0.83em",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 6 }}>
                    <span
                      style={{
                        flex: "1 1 auto",
                        lineHeight: 1.35,
                        color: item.severity === "error" ? "var(--danger)" : "var(--text)",
                        wordBreak: "break-word",
                      }}
                    >
                      {item.message}
                    </span>
                    <button
                      type="button"
                      className="pnl-head-btn"
                      aria-label="Dismiss notification"
                      onClick={() => dismissNotification(item.id)}
                    >
                      ×
                    </button>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontSize: "0.82em", color: "var(--text-dim)", flex: "1 1 auto" }}>
                      {formatShortTime(item.createdAt)}
                    </span>
                    {item.actionId && item.actionLabel && (
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={() => runItemAction(item)}
                      >
                        {item.actionLabel}
                      </button>
                    )}
                  </div>
                  {item.repliedText && (
                    <div style={{ fontSize: "0.8em", color: "var(--text-dim)" }}>
                      ✓ Replied: {item.repliedText}
                    </div>
                  )}
                  {item.replyChannel && (
                    <div style={{ display: "flex", gap: 4, alignItems: "center", marginTop: 2 }}>
                      <input
                        type="text"
                        className="pnl-input"
                        data-testid="notification-quick-reply-input"
                        aria-label={item.replyChannel.placeholder ?? "Quick reply"}
                        placeholder={item.replyChannel.placeholder ?? "Write a quick reply…"}
                        value={replyDrafts[item.id] ?? ""}
                        disabled={replyBusyId === item.id}
                        onChange={(e) =>
                          setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void submitQuickReply(item);
                          }
                        }}
                        style={{ flex: "1 1 auto", minWidth: 0 }}
                      />
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        data-testid="notification-quick-reply-send"
                        disabled={replyBusyId === item.id || !(replyDrafts[item.id] ?? "").trim()}
                        onClick={() => void submitQuickReply(item)}
                      >
                        {replyBusyId === item.id ? "…" : "Reply"}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {!sigCard && items.length === 0 && (
              <div
                style={{
                  padding: "18px 10px",
                  textAlign: "center",
                  color: "var(--text-dim)",
                  fontSize: "0.85em",
                }}
              >
                No notifications
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
