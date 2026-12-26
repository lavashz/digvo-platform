"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import LoginModal from "../components/LoginModal";
import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../components/SiteFooter";
import BookingThread from "../components/BookingThread";
import { useAuth } from "../lib/auth";
import { DEMO_ACCOUNTS, statusMeta } from "../lib/vendors";
import { t } from "../lib/i18n";
import { usePrefs } from "../lib/usePrefs";
import { API_URL, authHeaders } from "../lib/api";
import { ArrowLeftIcon } from "../components/Icons";

type ThreadRow = {
  booking_id: string;
  machine_name: string | null;
  counterpart: string | null;
  status: string;
  start_time: string;
  end_time: string;
  delivery_address: string | null;
  last_body: string;
  last_at: string;
  last_mine: boolean;
  unread_count: number;
  dispute_status: string | null;
};

export default function MessagesPage() {
  const {
    authUser,
    ready,
    showLogin,
    setShowLogin,
    loginError,
    closeLogin,
    clearLoginError,
    logout,
    performLogin,
    performRegister,
    performVendorRegister,
    quickLogin,
  } = useAuth();
  const { locale, setLocale, currency, setCurrency } = usePrefs();
  const router = useRouter();
  const [threads, setThreads] = useState<ThreadRow[]>([]);
  const [filter, setFilter] = useState<"ALL" | "UNREAD">("ALL");
  const [selected, setSelected] = useState<ThreadRow | null>(null);
  const [wide, setWide] = useState<boolean | null>(null);

  const load = () => {
    if (!authUser) {
      setThreads([]);
      return;
    }
    fetch(`${API_URL}/threads`, { headers: authHeaders(authUser.token) })
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => setThreads(Array.isArray(d) ? d : []))
      .catch(() => setThreads([]));
  };

  useEffect(() => {
    setSelected(null);
    load();
    const timer = window.setInterval(load, 8000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authUser]);

  useEffect(() => {
    const close = () => setSelected(null);
    window.addEventListener("digvo-close-thread", close);
    return () => window.removeEventListener("digvo-close-thread", close);
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const sync = () => setWide(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const visible = threads.filter((row) => filter === "ALL" || row.unread_count > 0);

  const goBack = () => {
    if (window.history.length > 1) router.back();
    else router.push("/");
  };

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100">
      <SiteHeader
        locale={locale}
        currency={currency}
        onLocale={setLocale}
        onCurrency={setCurrency}
        authUser={authUser}
        onLoginClick={() => setShowLogin(true)}
        onLogout={logout}
      />
      <main className="max-w-7xl mx-auto px-4 sm:px-8 py-8">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={goBack}
            aria-label={t(locale, "inboxBack")}
            className="w-9 h-9 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 flex items-center justify-center"
          >
            <ArrowLeftIcon className="w-4 h-4" />
          </button>
          <h1 className="text-3xl font-semibold tracking-tight text-white">{t(locale, "inboxTitle")}</h1>
        </div>
        {!ready ? (
          <div className="mt-8 h-40 rounded-3xl skeleton" />
        ) : !authUser ? (
          <div className="mt-8 rounded-3xl border border-white/[0.08] bg-[#111113] p-10 text-center">
            <p className="text-sm text-zinc-400">{t(locale, "loginMessagesHint")}</p>
            <button
              type="button"
              onClick={() => setShowLogin(true)}
              className="mt-5 bg-brand text-black font-semibold px-5 py-2.5 rounded-full"
            >
              {t(locale, "login")}
            </button>
          </div>
        ) : (
          <>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setFilter("ALL")}
                className={`text-xs px-3 py-1.5 rounded-full border ${
                  filter === "ALL" ? "bg-white text-black border-white" : "border-white/15 text-zinc-300"
                }`}
              >
                {t(locale, "inboxAll")}
              </button>
              <button
                type="button"
                onClick={() => setFilter("UNREAD")}
                className={`text-xs px-3 py-1.5 rounded-full border ${
                  filter === "UNREAD" ? "bg-white text-black border-white" : "border-white/15 text-zinc-300"
                }`}
              >
                {t(locale, "inboxUnread")}
              </button>
            </div>
            <div className="mt-5 grid lg:grid-cols-[360px_1fr] min-h-[68vh] rounded-3xl border border-white/[0.08] overflow-hidden bg-[#111113]">
              <div className="border-b lg:border-b-0 lg:border-r border-white/[0.08] overflow-y-auto">
                {visible.length === 0 && (
                  <p className="p-5 text-sm text-zinc-500">
                    {filter === "UNREAD" ? t(locale, "inboxUnreadEmpty") : t(locale, "inboxEmpty")}
                  </p>
                )}
                {visible.map((row) => {
                  const status = statusMeta(row.status, locale);
                  return (
                    <button
                      key={row.booking_id}
                      type="button"
                      onClick={() => {
                        setSelected(row);
                        setThreads((prev) =>
                          prev.map((item) =>
                            item.booking_id === row.booking_id ? { ...item, unread_count: 0 } : item
                          )
                        );
                      }}
                      className={`w-full text-left px-4 py-3.5 border-b border-white/[0.06] transition ${
                        selected?.booking_id === row.booking_id ? "bg-white/[0.06]" : "hover:bg-white/[0.03]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <p className={`text-sm truncate ${row.unread_count ? "font-semibold text-white" : "font-medium text-zinc-200"}`}>
                          {row.counterpart || "—"}
                        </p>
                        <span className="text-[11px] text-zinc-500 shrink-0">
                          {new Date(row.last_at).toLocaleTimeString(locale === "en" ? "en-GB" : "pl-PL", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-zinc-400 truncate">{row.machine_name}</p>
                      <div className="mt-1.5 flex items-center gap-2">
                        <span className={`text-[10px] px-2 py-0.5 rounded-full ${status.cls}`}>{status.label}</span>
                        <span className="text-[11px] text-zinc-500 truncate">
                          {new Date(row.start_time).toLocaleDateString(locale === "en" ? "en-GB" : "pl-PL")}
                          {" · "}
                          {row.delivery_address || t(locale, "inboxPickup")}
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-3">
                        <p className={`text-xs truncate ${row.unread_count ? "text-zinc-200" : "text-zinc-500"}`}>
                          {row.last_mine ? t(locale, "inboxYou") : ""}
                          {row.last_body}
                        </p>
                        {row.unread_count > 0 && (
                          <span className="shrink-0 min-w-5 h-5 px-1 rounded-full bg-brand text-black text-[11px] font-semibold flex items-center justify-center">
                            {row.unread_count}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="hidden lg:block min-h-[68vh]">
                {wide && selected && authUser ? (
                  <BookingThread
                    bookingId={selected.booking_id}
                    machineName={selected.machine_name || ""}
                    counterpart={selected.counterpart || ""}
                    bookingStatus={selected.status}
                    token={authUser.token}
                    locale={locale}
                    embedded
                    onClose={() => setSelected(null)}
                    onChanged={load}
                  />
                ) : (
                  <div className="h-full flex items-center justify-center">
                    <p className="text-sm text-zinc-500">{t(locale, "inboxPick")}</p>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </main>
      <SiteFooter locale={locale} />
      {wide === false && selected && authUser && (
        <div className="lg:hidden">
          <BookingThread
            bookingId={selected.booking_id}
            machineName={selected.machine_name || ""}
            counterpart={selected.counterpart || ""}
            bookingStatus={selected.status}
            token={authUser.token}
            locale={locale}
            onClose={() => setSelected(null)}
            onChanged={load}
          />
        </div>
      )}
      <LoginModal
        open={showLogin}
        onClose={closeLogin}
        accounts={DEMO_ACCOUNTS}
        error={loginError}
        onClearError={clearLoginError}
        onLogin={performLogin}
        onRegister={performRegister}
        onVendorRegister={performVendorRegister}
        onQuickLogin={quickLogin}
      />
    </div>
  );
}