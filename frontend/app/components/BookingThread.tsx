"use client";

import { useEffect, useRef, useState } from "react";
import { API_URL, authHeaders, formatApiError } from "../lib/api";
import { t, type Locale } from "../lib/i18n";
import { statusMeta } from "../lib/vendors";
import { ArrowLeftIcon, XIcon } from "./Icons";

type ThreadMessage = {
  id: string;
  body: string;
  created_at: string;
  mine: boolean;
  sender_name: string | null;
};

type ThreadDispute = {
  status: string;
  reason: string;
  details: string | null;
  resolution: string | null;
};

type ThreadBooking = {
  status: string;
  start_time: string;
  end_time: string;
  delivery_address: string | null;
  machine_name: string | null;
};

type BookingThreadProps = {
  bookingId: string;
  machineName: string;
  counterpart: string;
  bookingStatus: string;
  token: string;
  locale: Locale;
  onClose: () => void;
  onChanged: () => void;
  embedded?: boolean;
};

const REASONS = ["DAMAGE", "DELAY", "PAYMENT", "OTHER"] as const;

const threadCache = new Map<
  string,
  {
    messages: ThreadMessage[];
    dispute: ThreadDispute | null;
    context: ThreadBooking | null;
    canWrite: boolean;
    peerReadAt: string | null;
  }
>();

function dayKey(iso: string) {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dayLabel(iso: string, locale: Locale) {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(iso) === dayKey(today.toISOString())) return t(locale, "threadToday");
  if (dayKey(iso) === dayKey(yesterday.toISOString())) return t(locale, "threadYesterday");
  return date.toLocaleDateString(locale === "en" ? "en-GB" : "pl-PL", {
    day: "numeric",
    month: "short",
  });
}

function timeLabel(iso: string, locale: Locale) {
  return new Date(iso).toLocaleTimeString(locale === "en" ? "en-GB" : "pl-PL", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function rangeLabel(start: string, end: string, locale: Locale) {
  const opts: Intl.DateTimeFormatOptions = {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  };
  const loc = locale === "en" ? "en-GB" : "pl-PL";
  return `${new Date(start).toLocaleString(loc, opts)} → ${new Date(end).toLocaleString(loc, opts)}`;
}

function initials(name: string) {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("");
}

export default function BookingThread({
  bookingId,
  machineName,
  counterpart,
  bookingStatus,
  token,
  locale,
  onClose,
  onChanged,
  embedded = false,
}: BookingThreadProps) {
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [dispute, setDispute] = useState<ThreadDispute | null>(null);
  const [context, setContext] = useState<ThreadBooking | null>(null);
  const [canWrite, setCanWrite] = useState(false);
  const [draft, setDraft] = useState("");
  const [reason, setReason] = useState<(typeof REASONS)[number]>("OTHER");
  const [details, setDetails] = useState("");
  const [resolution, setResolution] = useState("");
  const [disputeForm, setDisputeForm] = useState(false);
  const [resolveForm, setResolveForm] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);
  const [peerReadAt, setPeerReadAt] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const stickRef = useRef(true);
  const countRef = useRef(0);

  const reasonLabel = (value: string) => {
    if (value === "DAMAGE") return t(locale, "disputeDamage");
    if (value === "DELAY") return t(locale, "disputeDelay");
    if (value === "PAYMENT") return t(locale, "disputePayment");
    return t(locale, "disputeOther");
  };

  const scrollToEnd = () => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = list.scrollHeight;
    stickRef.current = true;
    setShowNew(false);
  };

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    const res = await fetch(`${API_URL}/bookings/${bookingId}/thread`, {
      headers: authHeaders(token),
    });
    const data = await res.json().catch(() => null);
    if (!silent) setLoading(false);
    if (!res.ok) {
      if (!silent) setError(formatApiError(data?.detail ?? data, "Nie udało się otworzyć rozmowy."));
      return;
    }
    const next = Array.isArray(data?.messages) ? data.messages : [];
    if (silent && next.length > countRef.current && !stickRef.current) setShowNew(true);
    countRef.current = next.length;
    setMessages(next);
    setDispute(data?.dispute || null);
    setContext(data?.booking || null);
    setCanWrite(Boolean(data?.can_write));
    setPeerReadAt(data?.peer_last_read_at || null);
    threadCache.set(bookingId, {
      messages: next,
      dispute: data?.dispute || null,
      context: data?.booking || null,
      canWrite: Boolean(data?.can_write),
      peerReadAt: data?.peer_last_read_at || null,
    });
    if (!silent) {
      setError("");
      onChanged();
    }
  };

  useEffect(() => {
    const cached = threadCache.get(bookingId);
    setDraft("");
    setDisputeForm(false);
    setResolveForm(false);
    setError("");
    setShowNew(false);
    stickRef.current = true;
    if (cached) {
      setMessages(cached.messages);
      setDispute(cached.dispute);
      setContext(cached.context);
      setCanWrite(cached.canWrite);
      setPeerReadAt(cached.peerReadAt);
      countRef.current = cached.messages.length;
      setLoading(false);
      load(true);
    } else {
      setMessages([]);
      setDispute(null);
      setContext(null);
      setCanWrite(false);
      setPeerReadAt(null);
      countRef.current = 0;
      load();
    }
    const timer = window.setInterval(() => {
      if (!document.hidden) load(true);
    }, 4000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingId, token]);

  useEffect(() => {
    if (embedded) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose, embedded]);

  useEffect(() => {
    if (stickRef.current) scrollToEnd();
  }, [messages, loading]);

  useEffect(() => {
    if (canWrite) inputRef.current?.focus();
  }, [canWrite, bookingId]);

  useEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = "0px";
    field.style.height = `${Math.min(field.scrollHeight, 120)}px`;
  }, [draft]);

  const send = async (text?: string) => {
    const body = (text ?? draft).trim();
    if (!body || busy) return;
    const temp: ThreadMessage = {
      id: `temp-${Date.now()}`,
      body,
      created_at: new Date().toISOString(),
      mine: true,
      sender_name: null,
    };
    setBusy(true);
    setDraft("");
    setMessages((prev) => [...prev, temp]);
    stickRef.current = true;
    const res = await fetch(`${API_URL}/bookings/${bookingId}/messages`, {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ body }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok) {
      setMessages((prev) => prev.filter((message) => message.id !== temp.id));
      setDraft(body);
      setError(formatApiError(data?.detail ?? data, "Nie udało się wysłać wiadomości."));
      return;
    }
    await load(true);
    onChanged();
  };

  const openDispute = async () => {
    if (busy) return;
    setBusy(true);
    const res = await fetch(`${API_URL}/bookings/${bookingId}/dispute`, {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ reason, details }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok) {
      setError(formatApiError(data?.detail ?? data, "Nie udało się otworzyć sporu."));
      return;
    }
    setDisputeForm(false);
    setDetails("");
    await load(true);
    onChanged();
  };

  const closeDispute = async () => {
    if (busy) return;
    setBusy(true);
    const res = await fetch(`${API_URL}/bookings/${bookingId}/dispute/resolve`, {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ resolution }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok) {
      setError(formatApiError(data?.detail ?? data, "Nie udało się zamknąć sporu."));
      return;
    }
    setResolution("");
    setResolveForm(false);
    await load(true);
    onChanged();
  };

  const status = context?.status || bookingStatus;
  const canOpenDispute =
    !dispute &&
    (status === "CONFIRMED" || status === "IN_PROGRESS" || status === "COMPLETED");
  const statusInfo = statusMeta(status, locale);

  const quickReplies = [
    t(locale, "threadQuick1"),
    t(locale, "threadQuick2"),
    t(locale, "threadQuick3"),
  ];

  return (
    <div className={embedded ? "h-full" : "fixed inset-x-0 bottom-0 top-16 z-30 flex items-end sm:items-stretch sm:justify-end"}>
      {!embedded && (
        <button
          type="button"
          aria-label={t(locale, "threadClose")}
          className="absolute inset-0 bg-black/60 backdrop-blur-sm"
          onClick={onClose}
        />
      )}
      <div
        className={
          embedded
            ? "h-full bg-[#121214] flex flex-col overflow-hidden"
            : "relative w-full sm:w-[420px] h-[92vh] sm:h-full rounded-t-3xl sm:rounded-none border border-white/[0.1] sm:border-y-0 sm:border-r-0 bg-[#121214] shadow-2xl shadow-black/60 flex flex-col overflow-hidden"
        }
      >
        <div className="px-4 py-3.5 border-b border-white/[0.08] flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-brand text-black text-xs font-semibold flex items-center justify-center shrink-0">
            {initials(counterpart) || "D"}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-white truncate">{counterpart || t(locale, "threadTitle")}</h3>
            <p className="text-xs text-zinc-400 truncate">{context?.machine_name || machineName}</p>
          </div>
          {canOpenDispute && (
            <button
              type="button"
              onClick={() => setDisputeForm((open) => !open)}
              className="text-[11px] font-medium border border-amber-500/40 text-amber-300 hover:bg-amber-400 hover:text-black px-2.5 py-1 rounded-full transition"
            >
              {t(locale, "disputeOpen")}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={embedded ? t(locale, "threadClose") : t(locale, "inboxBack")}
            className="w-8 h-8 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white flex items-center justify-center shrink-0"
          >
            {embedded ? <XIcon className="w-4 h-4" /> : <ArrowLeftIcon className="w-4 h-4" />}
          </button>
        </div>

        {context && (
          <div className="px-4 py-2.5 border-b border-white/[0.08] bg-white/[0.02]">
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-zinc-300">{rangeLabel(context.start_time, context.end_time, locale)}</p>
              <span className={`text-[11px] px-2 py-0.5 rounded-full ${statusInfo.cls}`}>{statusInfo.label}</span>
            </div>
            <p className="mt-1 text-xs text-zinc-500 truncate">
              {context.delivery_address || t(locale, "inboxPickup")}
            </p>
          </div>
        )}

        {dispute && (
          <div className="px-4 py-3 border-b border-white/[0.08] bg-white/[0.02]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-white">
                  {dispute.status === "OPEN" ? t(locale, "disputeOpenBadge") : t(locale, "disputeResolvedBadge")}
                  {" · "}
                  {reasonLabel(dispute.reason)}
                </p>
                {dispute.details && <p className="mt-1 text-xs text-zinc-400">{dispute.details}</p>}
                {dispute.resolution && <p className="mt-1 text-xs text-zinc-400">{dispute.resolution}</p>}
              </div>
              {dispute.status === "OPEN" && !resolveForm && (
                <button
                  type="button"
                  onClick={() => setResolveForm(true)}
                  className="shrink-0 text-[11px] font-medium border border-white/15 text-zinc-200 px-2.5 py-1 rounded-full"
                >
                  {t(locale, "disputeResolve")}
                </button>
              )}
            </div>
            {resolveForm && (
              <div className="mt-2 flex gap-2">
                <input
                  value={resolution}
                  onChange={(event) => setResolution(event.target.value.slice(0, 500))}
                  placeholder={t(locale, "disputeResolvePlaceholder")}
                  className="flex-1 rounded-full bg-panel-2 border border-white/[0.1] px-3 py-2 text-sm text-white outline-none"
                />
                <button
                  type="button"
                  onClick={closeDispute}
                  className="text-xs font-semibold bg-brand text-black px-3 py-2 rounded-full"
                >
                  {t(locale, "disputeResolve")}
                </button>
              </div>
            )}
          </div>
        )}

        <div className="relative flex-1 min-h-0">
          <div
            ref={listRef}
            onScroll={() => {
              const list = listRef.current;
              if (!list) return;
              const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
              stickRef.current = nearBottom;
              if (nearBottom) setShowNew(false);
            }}
            className="h-full overflow-y-auto px-4 py-4"
          >
            {loading && <p className="text-sm text-zinc-500">{t(locale, "threadLoading")}</p>}
            {!loading && messages.length === 0 && (
              <div className="h-full flex items-center justify-center px-6">
                <p className="text-sm text-zinc-500 text-center leading-relaxed">{t(locale, "threadEmpty")}</p>
              </div>
            )}
            {messages.map((message, index) => {
              const previous = messages[index - 1];
              const next = messages[index + 1];
              const newDay = !previous || dayKey(previous.created_at) !== dayKey(message.created_at);
              const grouped =
                !!previous &&
                previous.mine === message.mine &&
                !newDay &&
                new Date(message.created_at).getTime() - new Date(previous.created_at).getTime() < 5 * 60 * 1000;
              const lastInGroup =
                !next ||
                next.mine !== message.mine ||
                dayKey(next.created_at) !== dayKey(message.created_at) ||
                new Date(next.created_at).getTime() - new Date(message.created_at).getTime() >= 5 * 60 * 1000;
              const lastMine = [...messages].reverse().find((item) => item.mine);
              const read =
                message.mine &&
                lastMine?.id === message.id &&
                !!peerReadAt &&
                new Date(peerReadAt).getTime() >= new Date(message.created_at).getTime();
              return (
                <div key={message.id}>
                  {newDay && (
                    <div className="flex justify-center my-3">
                      <span className="text-[11px] text-zinc-500 bg-white/[0.04] px-2.5 py-1 rounded-full">
                        {dayLabel(message.created_at, locale)}
                      </span>
                    </div>
                  )}
                  <div className={`flex ${message.mine ? "justify-end" : "justify-start"} ${grouped ? "mt-1" : "mt-3"}`}>
                    <div className={`max-w-[78%] ${message.mine ? "items-end" : "items-start"} flex flex-col`}>
                      {!grouped && !message.mine && (
                        <p className="mb-1 px-1 text-[11px] text-zinc-500">{message.sender_name || "—"}</p>
                      )}
                      <div
                        className={`px-3.5 py-2 text-sm leading-snug whitespace-pre-wrap ${
                          message.mine
                            ? `bg-brand text-black ${lastInGroup ? "rounded-2xl rounded-br-md" : "rounded-2xl"}`
                            : `bg-white/[0.06] text-zinc-100 ${lastInGroup ? "rounded-2xl rounded-bl-md" : "rounded-2xl"}`
                        }`}
                      >
                        {message.body}
                      </div>
                      {lastInGroup && (
                        <p className="mt-1 px-1 text-[10px] text-zinc-500">{timeLabel(message.created_at, locale)}</p>
                      )}
                      {read && <p className="px-1 text-[10px] text-zinc-500">{t(locale, "threadRead")}</p>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {showNew && (
            <button
              type="button"
              onClick={scrollToEnd}
              className="absolute left-1/2 -translate-x-1/2 bottom-3 bg-brand text-black text-xs font-semibold px-3 py-1.5 rounded-full shadow-lg"
            >
              {t(locale, "threadNew")}
            </button>
          )}
        </div>

        <div className="px-4 py-3 border-t border-white/[0.08] space-y-2.5">
          {error && <p className="text-xs text-rose-300">{error}</p>}

          {disputeForm && (
            <div className="rounded-2xl border border-white/[0.08] p-3 space-y-2">
              <p className="text-xs text-zinc-400">{t(locale, "disputeHint")}</p>
              <div className="flex flex-wrap gap-1.5">
                {REASONS.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setReason(item)}
                    className={`text-xs px-2.5 py-1 rounded-full border transition ${
                      reason === item ? "border-brand bg-brand text-black" : "border-white/15 text-zinc-300"
                    }`}
                  >
                    {reasonLabel(item)}
                  </button>
                ))}
              </div>
              <textarea
                value={details}
                onChange={(event) => setDetails(event.target.value.slice(0, 500))}
                placeholder={t(locale, "disputeDetails")}
                rows={2}
                className="w-full resize-none rounded-2xl bg-panel-2 border border-white/[0.1] px-3 py-2 text-sm text-white outline-none"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setDisputeForm(false)}
                  className="text-xs font-medium border border-white/15 text-zinc-300 px-3 py-1.5 rounded-full"
                >
                  {t(locale, "disputeCancel")}
                </button>
                <button
                  type="button"
                  onClick={openDispute}
                  className="text-xs font-semibold bg-brand text-black px-3 py-1.5 rounded-full"
                >
                  {t(locale, "disputeSubmit")}
                </button>
              </div>
            </div>
          )}

          {canWrite ? (
            <>
              {messages.length === 0 && !draft && (
                <div className="flex flex-wrap gap-1.5">
                  {quickReplies.map((reply) => (
                    <button
                      key={reply}
                      type="button"
                      onClick={() => send(reply)}
                      className="text-[11px] border border-white/10 text-zinc-300 hover:border-brand/50 hover:text-white px-2.5 py-1 rounded-full transition"
                    >
                      {reply}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-end gap-2">
                <textarea
                  ref={inputRef}
                  value={draft}
                  rows={1}
                  onChange={(event) => setDraft(event.target.value.slice(0, 1000))}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      send();
                    }
                  }}
                  placeholder={t(locale, "threadPlaceholder")}
                  className="flex-1 resize-none rounded-2xl bg-panel-2 border border-white/[0.1] focus:border-brand/50 px-3.5 py-2.5 text-sm text-white outline-none max-h-[120px]"
                />
                <button
                  type="button"
                  disabled={!draft.trim() || busy}
                  onClick={() => send()}
                  className="bg-brand hover:bg-brand-soft disabled:opacity-40 text-black font-semibold px-4 py-2.5 rounded-full text-sm"
                >
                  {t(locale, "threadSend")}
                </button>
              </div>
              <div className="flex items-center justify-between gap-3">
                <p className="text-[11px] text-zinc-600">{t(locale, "threadEnterHint")}</p>
                {draft.length > 800 && <p className="text-[11px] text-zinc-500">{draft.length}/1000</p>}
              </div>
            </>
          ) : (
            <p className="text-xs text-zinc-500">{t(locale, "threadClosed")}</p>
          )}
        </div>
      </div>
    </div>
  );
}