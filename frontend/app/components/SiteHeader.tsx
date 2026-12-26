"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { AuthUser } from "../lib/types";
import { t, type Locale, type Currency } from "../lib/i18n";
import { ChatIcon, LogoutIcon } from "./Icons";
import { API_URL, authHeaders } from "../lib/api";

interface SiteHeaderProps {
  locale: Locale;
  currency: Currency;
  onLocale: (l: Locale) => void;
  onCurrency: (c: Currency) => void;
  authUser: AuthUser | null;
  onLoginClick: () => void;
  onLogout: () => void;
}

const NAV = [
  { href: "/", key: "navHome" as const },
  { href: "/katalog", key: "navCatalog" as const },
  { href: "/moje-rezerwacje", key: "navMyBookings" as const },
];

export default function SiteHeader({
  locale,
  currency,
  onLocale,
  onCurrency,
  authUser,
  onLoginClick,
  onLogout,
}: SiteHeaderProps) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const accountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMenuOpen(false);
    setAccountOpen(false);
  }, [pathname]);

  useEffect(() => {
    document.body.style.overflow = menuOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!accountOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!accountRef.current?.contains(e.target as Node)) setAccountOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [accountOpen]);

  useEffect(() => {
    if (!authUser?.token || authUser.role === "OPERATOR") {
      setUnread(0);
      return;
    }
    let stop = false;
    const loadUnread = () => {
      fetch(`${API_URL}/threads/unread`, { headers: authHeaders(authUser.token) })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!stop && d) setUnread(Number(d.unread) || 0);
        })
        .catch(() => undefined);
    };
    loadUnread();
    const timer = window.setInterval(loadUnread, 8000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [authUser]);

  useEffect(() => {
    const base = document.title.replace(/^\(\d+\+?\)\s/, "");
    document.title = unread > 0 ? `(${unread > 9 ? "9+" : unread}) ${base}` : base;
    return () => {
      document.title = document.title.replace(/^\(\d+\+?\)\s/, "");
    };
  }, [unread, pathname]);

  const canSeeMessages =
    !!authUser && (authUser.role === "CLIENT" || authUser.role === "DISPATCHER" || authUser.role === "ADMIN");
  const isStaff =
    !!authUser && (authUser.role === "DISPATCHER" || authUser.role === "OPERATOR" || authUser.role === "ADMIN");
  const navItems = NAV.filter((item) => item.href !== "/moje-rezerwacje" || !isStaff);

  const initials = authUser
    ? authUser.full_name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0])
        .join("")
        .toUpperCase()
    : "";

  const isActive = (href: string) =>
    href === "/"
      ? pathname === "/"
      : pathname === href || pathname.startsWith(href + "/");

  const closeOpenThread = () => {
    window.dispatchEvent(new Event("digvo-close-thread"));
  };

  const closeThreadFromHeader = (event: { preventDefault: () => void }) => {
    closeOpenThread();
    if (pathname === "/wiadomosci") event.preventDefault();
  };

  const LocaleCurrency = () => (
    <div className="flex gap-2">
      <div className="flex bg-black/50 border border-white/[0.08] p-0.5 rounded-full">
        {(["pl", "en"] as Locale[]).map((code) => (
          <button
            key={code}
            type="button"
            onClick={() => onLocale(code)}
            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold uppercase ${
              locale === code ? "bg-white text-black" : "text-zinc-400 hover:text-white"
            }`}
          >
            {code}
          </button>
        ))}
      </div>
      <div className="flex bg-black/50 border border-white/[0.08] p-0.5 rounded-full">
        {(["PLN", "EUR"] as Currency[]).map((code) => (
          <button
            key={code}
            type="button"
            onClick={() => onCurrency(code)}
            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
              currency === code ? "bg-white text-black" : "text-zinc-400 hover:text-white"
            }`}
          >
            {code}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <header
      className="sticky top-0 z-40 glass border-b border-white/[0.07]"
      onClick={closeOpenThread}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-3">
        <Link href="/" className="flex items-center gap-2.5 press shrink-0" aria-label="Digvo — start">
          <span className="relative w-9 h-9 rounded-xl bg-white text-black font-bold text-lg tracking-tighter flex items-center justify-center overflow-hidden">
            D
            <span className="hazard absolute bottom-0 inset-x-0 h-1.5" />
          </span>
          <span className="text-[17px] font-semibold tracking-tight text-white">Digvo</span>
        </Link>

        <nav className="hidden md:flex items-center gap-1" aria-label="Główna nawigacja">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`px-3.5 py-1.5 rounded-full text-[13px] font-medium transition ${
                isActive(item.href) ? "bg-white text-black" : "text-zinc-400 hover:text-white"
              }`}
            >
              {t(locale, item.key)}
            </Link>
          ))}
          {isStaff && (
            <Link
              href="/panel"
              className={`px-3.5 py-1.5 rounded-full text-[13px] font-medium transition ${
                isActive("/panel") ? "bg-white text-black" : "text-zinc-400 hover:text-white"
              }`}
            >
              {t(locale, "navPanel")}
            </Link>
          )}
        </nav>
        <div className="flex items-center gap-2">
          <div className="hidden sm:block">
            <LocaleCurrency />
          </div>
          {canSeeMessages && (
            <Link
              href="/wiadomosci"
              onClick={closeThreadFromHeader}
              aria-label={t(locale, "navMessages")}
              className={`relative w-8 h-8 rounded-full flex items-center justify-center transition ${
                isActive("/wiadomosci")
                  ? "bg-white text-black"
                  : "bg-white/[0.06] text-zinc-300 hover:bg-white/[0.12] hover:text-white"
              }`}
            >
              <ChatIcon className="w-4 h-4" />
              {unread > 0 && (
                <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 inline-flex items-center justify-center rounded-full bg-brand text-black text-[10px] font-semibold">
                  {unread > 9 ? "9+" : unread}
                </span>
              )}
            </Link>
          )}
          {authUser ? (
            <div className="relative flex items-center gap-2" ref={accountRef}>
              <span className="hidden lg:inline text-xs text-zinc-400 max-w-[10rem] truncate">
                {authUser.full_name}
              </span>
              <button
                type="button"
                onClick={() => setAccountOpen((v) => !v)}
                className="w-8 h-8 rounded-full bg-brand text-black text-xs font-bold flex items-center justify-center"
                aria-label="Konto"
                aria-expanded={accountOpen}
              >
                {initials}
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="w-8 h-8 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 flex items-center justify-center"
                aria-label={t(locale, "logout")}
              >
                <LogoutIcon className="w-4 h-4" />
              </button>
              {accountOpen && (
                <div className="absolute right-0 top-11 z-50 w-56 rounded-2xl border border-white/[0.1] bg-[#121214] p-3 shadow-2xl shadow-black/50">
                  <p className="px-1 text-sm text-white truncate">{authUser.full_name}</p>
                  <Link
                    href="/konto"
                    onClick={() => setAccountOpen(false)}
                    className="mt-3 block w-full text-left px-1 py-2 text-sm text-zinc-300 hover:text-white transition"
                  >
                    {t(locale, "navAccount")}
                  </Link>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={onLoginClick}
              className="bg-brand hover:bg-brand-soft text-black text-sm font-semibold px-3.5 sm:px-4 py-2 rounded-full transition press"
            >
              {t(locale, "login")}
            </button>
          )}

          <button
            type="button"
            className="md:hidden w-10 h-10 rounded-full bg-white/[0.06] hover:bg-white/[0.12] flex flex-col items-center justify-center gap-[5px]"
            aria-label={menuOpen ? "Zamknij menu" : "Otwórz menu"}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span
              className={`block h-0.5 w-4 origin-center rounded-full bg-white transition duration-300 ease-out ${
                menuOpen ? "translate-y-[7px] rotate-45" : ""
              }`}
            />
            <span
              className={`block h-0.5 w-4 rounded-full bg-white transition duration-300 ease-out ${
                menuOpen ? "scale-x-0 opacity-0" : ""
              }`}
            />
            <span
              className={`block h-0.5 w-4 origin-center rounded-full bg-white transition duration-300 ease-out ${
                menuOpen ? "-translate-y-[7px] -rotate-45" : ""
              }`}
            />
          </button>
        </div>
      </div>

      <div
        className={`md:hidden overflow-hidden border-t border-white/[0.07] bg-[#0c0c0e]/98 backdrop-blur-xl transition-[grid-template-rows,opacity] duration-300 ease-out ${
          menuOpen ? "grid grid-rows-[1fr] opacity-100" : "grid grid-rows-[0fr] opacity-0 border-transparent"
        }`}
        aria-hidden={!menuOpen}
      >
        <div className="min-h-0 overflow-hidden">
          <nav className="max-w-7xl mx-auto px-4 py-4 flex flex-col gap-1" aria-label="Menu mobilne">
            {navItems.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={`px-4 py-3 rounded-xl text-[15px] font-medium transition ${
                  isActive(item.href) ? "bg-white text-black" : "text-zinc-300 hover:bg-white/[0.06]"
                }`}
              >
                {t(locale, item.key)}
              </Link>
            ))}
            {isStaff && (
              <Link
                href="/panel"
                className={`px-4 py-3 rounded-xl text-[15px] font-medium transition ${
                  isActive("/panel") ? "bg-white text-black" : "text-zinc-300 hover:bg-white/[0.06]"
                }`}
              >
                {t(locale, "navPanel")}
              </Link>
            )}
            {canSeeMessages && (
              <Link
                href="/wiadomosci"
                onClick={closeThreadFromHeader}
                className={`px-4 py-3 rounded-xl text-[15px] font-medium transition ${
                  isActive("/wiadomosci") ? "bg-white text-black" : "text-zinc-300 hover:bg-white/[0.06]"
                }`}
              >
                {t(locale, "navMessages")}
                {unread > 0 ? ` · ${unread}` : ""}
              </Link>
            )}
            {authUser && (
              <Link
                href="/konto"
                className={`px-4 py-3 rounded-xl text-[15px] font-medium transition ${
                  isActive("/konto") ? "bg-white text-black" : "text-zinc-300 hover:bg-white/[0.06]"
                }`}
              >
                {t(locale, "navAccount")}
              </Link>
            )}
            <div className="mt-3 pt-3 border-t border-white/[0.08]">
              <p className="px-4 mb-2 text-[11px] uppercase tracking-wider text-zinc-500">Język / waluta</p>
              <div className="px-4">
                <LocaleCurrency />
              </div>
            </div>
          </nav>
        </div>
      </div>
    </header>
  );
}