"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import LoginModal from "../components/LoginModal";
import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../components/SiteFooter";
import { SearchIcon } from "../components/Icons";
import { useAuth } from "../lib/auth";
import { API_URL } from "../lib/api";
import { DEMO_ACCOUNTS, VENDORS, resolveMachineVendor } from "../lib/vendors";
import { machineImageUrl } from "../lib/machineImages";
import type { Machine } from "../lib/types";
import { t, formatMoney, type Locale, type Currency } from "../lib/i18n";
import { usePrefs } from "../lib/usePrefs";
import Toast from "../components/Toast";
import { useFlash } from "../lib/flash";
import SoftSelect from "../components/SoftSelect";

export default function CatalogPage() {
  const {
    authUser,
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
  const [eurRate, setEurRate] = useState(4.25);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [vendorFilter, setVendorFilter] = useState("ALL");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState<"DEFAULT" | "PRICE_ASC" | "PRICE_DESC" | "NAME">("DEFAULT");
  const [searchQuery, setSearchQuery] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const { flash, show, clear } = useFlash();

  useEffect(() => {
    const iso = (offsetDays: number) => {
      const d = new Date();
      d.setDate(d.getDate() + offsetDays);
      const p = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    };
    setFromDate(iso(1));
    setToDate(iso(2));
  }, []);

  useEffect(() => {
    fetch(`${API_URL}/fx/eur`)
      .then((r) => r.json())
      .then((d) => {
        if (d?.rate) setEurRate(Number(d.rate));
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const cat = params.get("category");
    if (cat) setCategoryFilter(cat);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    const qs =
      fromDate && toDate
        ? `?from_date=${encodeURIComponent(fromDate)}&to_date=${encodeURIComponent(toDate)}`
        : "";
    fetch(`${API_URL}/machines${qs}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((data) => {
        if (cancelled) return;
        setMachines(Array.isArray(data) ? data : []);
      })
      .catch(() => {
        if (cancelled) return;
        setMachines([]);
        setLoadError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fromDate, toDate, reloadTick]);

  const categories = useMemo(() => {
    const unique = Array.from(new Set(machines.map((m) => m.category)));
    return ["ALL", ...unique];
  }, [machines]);

  const filtered = useMemo(() => {
    let list = machines.filter((m) => {
      if ((m.name || "").toLowerCase().startsWith("test machine")) return false;
      const vendor = resolveMachineVendor(m);
      const matchesVendor = vendorFilter === "ALL" || vendor.id === vendorFilter;
      const matchesCategory =
        categoryFilter === "ALL" ||
        m.category === categoryFilter ||
        (categoryFilter === "Koparki" &&
          m.category.startsWith("Koparki") &&
          !m.category.toLowerCase().includes("ładowar")) ||
        (categoryFilter === "Ładowarki" &&
          (m.category === "Ładowarki" || m.category.startsWith("Ładowarki")));
      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        m.name.toLowerCase().includes(q) ||
        m.category.toLowerCase().includes(q) ||
        vendor.name.toLowerCase().includes(q);
      return matchesVendor && matchesCategory && matchesSearch;
    });

    if (sortBy === "PRICE_ASC") {
      list = [...list].sort((a, b) => a.daily_rate_net - b.daily_rate_net);
    } else if (sortBy === "PRICE_DESC") {
      list = [...list].sort((a, b) => b.daily_rate_net - a.daily_rate_net);
    } else if (sortBy === "NAME") {
      list = [...list].sort((a, b) => a.name.localeCompare(b.name, "pl"));
    }
    return list;
  }, [machines, vendorFilter, categoryFilter, searchQuery, sortBy]);

  const money = (amount: number) => formatMoney(amount, currency, eurRate);

  return (
    <div className="min-h-screen bg-[#09090b] text-[#f5f5f7] font-sans antialiased flex flex-col">
      <SiteHeader
        locale={locale}
        currency={currency}
        onLocale={setLocale}
        onCurrency={setCurrency}
        authUser={authUser}
        onLoginClick={() => setShowLogin(true)}
        onLogout={() => {
          logout();
          show("Wylogowano.", "info");
        }}
      />

      <main className="flex-1 relative">
        <div className="absolute inset-0 atmosphere opacity-40 pointer-events-none" />
        <div className="relative max-w-7xl mx-auto w-full px-5 sm:px-8 py-10 sm:py-12">
          <div className="mb-8">
            <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500 font-semibold">
              Digvo
            </p>
            <h1 className="mt-1 text-3xl sm:text-4xl font-semibold tracking-tight text-white">
              {t(locale, "catalog")}
            </h1>
            <p className="mt-2 text-sm text-zinc-400">{t(locale, "fromVendors")}</p>
          </div>

          <div className="flex flex-col lg:flex-row gap-3 lg:items-end mb-8">
            <label className="block relative flex-1 max-w-xl">
              <span className="block text-[11px] text-zinc-500 mb-1.5 px-1">Szukaj</span>
              <span className="relative block">
                <SearchIcon className="w-4 h-4 text-zinc-500 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t(locale, "searchPlaceholder")}
                  className="w-full bg-panel-2 border border-white/[0.1] focus:border-brand/60 rounded-full pl-11 pr-4 py-3 text-sm text-white outline-none"
                />
              </span>
            </label>
            <label className="block">
              <span className="block text-[11px] text-zinc-500 mb-1.5 px-1">Dostawca</span>
              <SoftSelect
                ariaLabel="Dostawca"
                value={vendorFilter}
                onChange={setVendorFilter}
                options={[
                  { value: "ALL", label: t(locale, "allVendors") },
                  ...Object.values(VENDORS).map((v) => ({
                    value: v.id,
                    label: v.shortName,
                  })),
                ]}
              />
            </label>
            <label className="block">
              <span className="block text-[11px] text-zinc-500 mb-1.5 px-1">Kategoria</span>
                <SoftSelect
                  ariaLabel="Kategoria"
                  value={categoryFilter}
                  onChange={setCategoryFilter}
                  options={Array.from(new Set([...categories, categoryFilter])).map((c) => ({
                    value: c,
                    label: c === "ALL" ? t(locale, "allCategories") : c,
                  }))}
                />
              </label>
              <label className="block">
                <span className="block text-[11px] text-zinc-500 mb-1.5 px-1">{t(locale, "sortBy")}</span>
                <SoftSelect
                  ariaLabel={t(locale, "sortBy")}
                  value={sortBy}
                  onChange={(v) =>
                    setSortBy(v as "DEFAULT" | "PRICE_ASC" | "PRICE_DESC" | "NAME")
                  }
                  options={[
                    { value: "DEFAULT", label: t(locale, "sortDefault") },
                    { value: "PRICE_ASC", label: t(locale, "sortPriceAsc") },
                    { value: "PRICE_DESC", label: t(locale, "sortPriceDesc") },
                    { value: "NAME", label: t(locale, "sortNameAsc") },
                  ]}
                />
              </label>

            <label className="block">
              <span className="block text-[11px] text-zinc-500 mb-1.5 px-1">{t(locale, "dateFrom")}</span>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="bg-panel-2 border border-white/[0.1] focus:border-brand/60 rounded-full px-4 py-3 text-sm text-white outline-none"
              />
            </label>
            <label className="block">
              <span className="block text-[11px] text-zinc-500 mb-1.5 px-1">{t(locale, "dateTo")}</span>
              <input
                type="date"
                value={toDate}
                min={fromDate || undefined}
                onChange={(e) => setToDate(e.target.value)}
                className="bg-panel-2 border border-white/[0.1] focus:border-brand/60 rounded-full px-4 py-3 text-sm text-white outline-none"
              />
            </label>
            {(fromDate || toDate) && (
              <button
                type="button"
                onClick={() => {
                  setFromDate("");
                  setToDate("");
                }}
                className="text-xs text-zinc-400 hover:text-white transition px-2 py-3"
              >
                {t(locale, "clearDates")}
              </button>
            )}


          </div>
            <p className="text-[11px] text-zinc-500 mb-2">{t(locale, "dateDefaultsHint")}</p>
          <p className="text-xs text-zinc-500 mb-5">
            {filtered.length} {t(locale, "resultsOf")}
          </p>

          {loading ? (
            <div className="space-y-4">
              <p className="text-sm text-zinc-400 text-center sm:text-left">
                {t(locale, "apiWaking")}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <div key={n} className="h-72 rounded-3xl skeleton" />
                ))}
              </div>
            </div>
          ) : loadError ? (
            <div className="py-16 text-center space-y-4">
              <p className="text-sm text-zinc-400 max-w-md mx-auto">{t(locale, "apiLoadFail")}</p>
              <button
                type="button"
                onClick={() => setReloadTick((n) => n + 1)}
                className="inline-flex bg-brand hover:bg-brand-soft text-black font-semibold px-5 py-2.5 rounded-full text-sm"
              >
                {t(locale, "apiRetry")}
              </button>
            </div>
          ) : filtered.length === 0 ? (
            <p className="text-sm text-zinc-400 py-16 text-center">{t(locale, "noResults")}</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {filtered.map((m) => {
                const vendor = resolveMachineVendor(m);
                const img = machineImageUrl(m);
                const reserveHref =
                  fromDate && toDate
                    ? `/rezerwacja?machine=${m.id}&start=${fromDate}&end=${toDate}`
                    : `/rezerwacja?machine=${m.id}`;
                return (
                  <article
                    key={m.id}
                    className="group rounded-2xl overflow-hidden bg-[#111113] border border-white/[0.06] hover:border-white/[0.14] transition-colors"
                  >
                    <Link href={reserveHref} className="block">
                      <div className="relative aspect-[4/3] overflow-hidden bg-[#1a1a1c]">
                        <img
                          src={img}
                          alt={m.name}
                          className="absolute inset-0 w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                          loading="lazy"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-transparent" />
                        <span
                          className={`absolute top-3 right-3 text-[11px] font-medium px-2.5 py-1 rounded-full border ${
                            fromDate && toDate
                              ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/20"
                              : "bg-white/10 text-zinc-300 border-white/15"
                          }`}
                        >
                          {fromDate && toDate
                            ? t(locale, "freeInRange")
                            : t(locale, "setDatesFirst")}
                        </span>
                        <div className="absolute bottom-3 left-3 right-3">
                          <p className="text-lg font-semibold text-white tracking-tight drop-shadow">
                            {money(m.daily_rate_net)}
                            <span className="text-xs font-normal text-zinc-300">{t(locale, "perDay")}</span>
                          </p>
                        </div>
                      </div>
                    </Link>
                    <div className="p-4">
                      {m.organization_id ? (
                        <Link
                          href={`/wypozyczalnia/${m.organization_id}`}
                          className="inline-flex text-[11px] font-medium bg-white/[0.06] text-zinc-200 px-2.5 py-1 rounded-full hover:text-white transition"
                        >
                          {vendor.shortName}
                        </Link>
                      ) : (
                        <span className="inline-flex text-[11px] font-medium bg-white/[0.06] text-zinc-200 px-2.5 py-1 rounded-full">
                          {vendor.shortName}
                        </span>
                      )}
                      <Link href={reserveHref} className="block">
                        <h2 className="mt-3 text-[15px] font-semibold text-white leading-snug tracking-tight line-clamp-2">
                          {m.name}
                        </h2>
                        <p className="mt-1.5 text-xs text-zinc-500">
                          {vendor.district} · {m.category}
                        </p>
                        <p className="mt-2 text-[11px] text-zinc-400 tabular-nums">
                          {t(locale, "cardDeposit")}: {money(m.deposit_amount)}
                          {" · "}
                          {t(locale, "cardBuffer").replace(
                            "{n}",
                            String(m.service_buffer_hours ?? 0)
                          )}
                          {" · "}
                          {t(locale, "cardTransport").replace(
                            "{n}",
                            String(m.transport_rate_per_km ?? 0)
                          )}
                          {m.udt_valid_until
                            ? ` · ${t(locale, "cardUdt").replace("{d}", m.udt_valid_until)}`
                            : ""}
                        </p>
                        <p className="mt-3 text-xs font-semibold text-brand group-hover:text-brand-soft transition">
                          {t(locale, "reserve")} →
                        </p>
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </main>

      <SiteFooter locale={locale} />
      
      <Toast flash={flash} onClose={clear} />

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