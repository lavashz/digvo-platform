"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import LoginModal from "../components/LoginModal";
import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../components/SiteFooter";
import { SearchIcon } from "../components/Icons";
import { useAuth } from "../lib/auth";
import { API_URL } from "../lib/api";
import { DEMO_ACCOUNTS, SITE_PRESETS, VENDORS, resolveMachineVendor } from "../lib/vendors";
import { machineImageUrl } from "../lib/machineImages";
import type { Machine } from "../lib/types";
import { t, formatMoney } from "../lib/i18n";
import { usePrefs } from "../lib/usePrefs";
import Toast from "../components/Toast";
import { useFlash } from "../lib/flash";
import SoftSelect from "../components/SoftSelect";

function roadKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const r = 6371;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return Math.round(2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 1.25 * 10) / 10;
}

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
  const [sortBy, setSortBy] = useState<"DEFAULT" | "PRICE_ASC" | "PRICE_DESC" | "NAME" | "DISTANCE">("DEFAULT");
  const [siteId, setSiteId] = useState(SITE_PRESETS[0].id);
  const [radiusKm, setRadiusKm] = useState<"ALL" | "25" | "50" | "100">("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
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

  const site = SITE_PRESETS.find((item) => item.id === siteId) || SITE_PRESETS[0];

  const filtered = useMemo(() => {
    let list = machines.filter((m) => {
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
      const distance =
        m.base_lat != null && m.base_lng != null
          ? roadKm(m.base_lat, m.base_lng, site.lat, site.lng)
          : null;
      const matchesRadius =
        radiusKm === "ALL" || (distance != null && distance <= Number(radiusKm));
      return matchesVendor && matchesCategory && matchesSearch && matchesRadius;
    });

    if (sortBy === "PRICE_ASC") {
      list = [...list].sort((a, b) => a.daily_rate_net - b.daily_rate_net);
    } else if (sortBy === "PRICE_DESC") {
      list = [...list].sort((a, b) => b.daily_rate_net - a.daily_rate_net);
    } else if (sortBy === "NAME") {
      list = [...list].sort((a, b) => a.name.localeCompare(b.name, "pl"));
    } else if (sortBy === "DISTANCE") {
      list = [...list].sort((a, b) => {
        const da =
          a.base_lat != null && a.base_lng != null
            ? roadKm(a.base_lat, a.base_lng, site.lat, site.lng)
            : Number.POSITIVE_INFINITY;
        const db =
          b.base_lat != null && b.base_lng != null
            ? roadKm(b.base_lat, b.base_lng, site.lat, site.lng)
            : Number.POSITIVE_INFINITY;
        return da - db;
      });
    }
    return list;
  }, [machines, vendorFilter, categoryFilter, searchQuery, sortBy, site, radiusKm]);

  const money = (amount: number) => formatMoney(amount, currency, eurRate);
  const activeFilterCount =
    (vendorFilter !== "ALL" ? 1 : 0) +
    (categoryFilter !== "ALL" ? 1 : 0) +
    (sortBy !== "DEFAULT" ? 1 : 0) +
    (radiusKm !== "ALL" ? 1 : 0);

  const filterFields = (
    <>
      <label className="block">
        <span className="block text-[11px] text-zinc-500 mb-1.5 px-1">{t(locale, "catalogSite")}</span>
        <SoftSelect
          ariaLabel={t(locale, "catalogSite")}
          value={siteId}
          onChange={setSiteId}
          options={SITE_PRESETS.map((item) => ({
            value: item.id,
            label: item.label,
          }))}
        />
      </label>
      <label className="block">
        <span className="block text-[11px] text-zinc-500 mb-1.5 px-1">{t(locale, "catalogRadius")}</span>
        <SoftSelect
          ariaLabel={t(locale, "catalogRadius")}
          value={radiusKm}
          onChange={(v) => setRadiusKm(v as "ALL" | "25" | "50" | "100")}
          options={[
            { value: "ALL", label: t(locale, "catalogRadiusAll") },
            { value: "25", label: "25 km" },
            { value: "50", label: "50 km" },
            { value: "100", label: "100 km" },
          ]}
        />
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
          onChange={(v) => setSortBy(v as "DEFAULT" | "PRICE_ASC" | "PRICE_DESC" | "NAME" | "DISTANCE")}
          options={[
            { value: "DEFAULT", label: t(locale, "sortDefault") },
            { value: "DISTANCE", label: t(locale, "sortDistance") },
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
          lang={locale === "en" ? "en-GB" : "pl-PL"}
          value={fromDate}
          onChange={(e) => setFromDate(e.target.value)}
          className="w-full bg-panel-2 border border-white/[0.1] focus:border-brand/60 rounded-full px-4 py-3 text-sm text-white outline-none"
        />
      </label>
      <label className="block">
        <span className="block text-[11px] text-zinc-500 mb-1.5 px-1">{t(locale, "dateTo")}</span>
        <input
          type="date"
          lang={locale === "en" ? "en-GB" : "pl-PL"}
          value={toDate}
          min={fromDate || undefined}
          onChange={(e) => setToDate(e.target.value)}
          className="w-full bg-panel-2 border border-white/[0.1] focus:border-brand/60 rounded-full px-4 py-3 text-sm text-white outline-none"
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
    </>
  );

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
          <div className="mb-6">
            <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500 font-semibold">Digvo</p>
            <h1 className="mt-1 text-3xl sm:text-4xl font-semibold tracking-tight text-white">
              {t(locale, "catalog")}
            </h1>
            <p className="mt-2 text-sm text-zinc-400">{t(locale, "fromVendors")}</p>
          </div>

          <div className="flex flex-col gap-3 mb-5">
            <div className="flex gap-2">
              <label className="block relative flex-1">
                <span className="sr-only">Szukaj</span>
                <SearchIcon className="w-4 h-4 text-zinc-500 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t(locale, "searchPlaceholder")}
                  className="w-full bg-panel-2 border border-white/[0.1] focus:border-brand/60 rounded-full pl-11 pr-4 py-3 text-sm text-white outline-none"
                />
              </label>
              <button
                type="button"
                onClick={() => setFiltersOpen((v) => !v)}
                className="lg:hidden shrink-0 rounded-full border border-white/[0.1] bg-panel-2 px-4 py-3 text-sm text-white"
              >
                {t(locale, "catalogFilters")}
                {activeFilterCount > 0 ? ` · ${activeFilterCount}` : ""}
              </button>
            </div>

            <div className="hidden lg:flex lg:flex-wrap lg:items-end gap-3">{filterFields}</div>

            {filtersOpen && (
              <div className="lg:hidden rounded-3xl border border-white/[0.08] bg-[#111113] p-4 space-y-3">
                {filterFields}
                <button
                  type="button"
                  onClick={() => setFiltersOpen(false)}
                  className="w-full bg-brand hover:bg-brand-soft text-black font-semibold rounded-full py-3 text-sm"
                >
                  {t(locale, "catalogShowResults")}
                </button>
              </div>
            )}
          </div>
          <p className="text-xs text-zinc-500 mb-5">
            {filtered.length} {t(locale, "resultsOf")}
          </p>

          {loading ? (
            <div className="space-y-4">
              <p className="text-sm text-zinc-400 text-center sm:text-left">{t(locale, "apiWaking")}</p>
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
            <div className="py-16 text-center space-y-4">
              <p className="text-sm text-zinc-400">{t(locale, "noResults")}</p>
              {(activeFilterCount > 0 || searchQuery.trim()) && (
                <button
                  type="button"
                  onClick={() => {
                    setVendorFilter("ALL");
                    setCategoryFilter("ALL");
                    setSortBy("DEFAULT");
                    setRadiusKm("ALL");
                    setSearchQuery("");
                  }}
                  className="inline-flex bg-brand hover:bg-brand-soft text-black font-semibold px-5 py-2.5 rounded-full text-sm"
                >
                  {t(locale, "catalogClearFilters")}
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {filtered.map((m) => {
                const vendor = resolveMachineVendor(m);
                const img = machineImageUrl(m);
                const distance =
                  m.base_lat != null && m.base_lng != null
                    ? roadKm(m.base_lat, m.base_lng, site.lat, site.lng)
                    : null;
                const reserveHref =
                  fromDate && toDate
                    ? `/rezerwacja?machine=${m.id}&start=${fromDate}&end=${toDate}&site=${siteId}`
                    : `/rezerwacja?machine=${m.id}&site=${siteId}`;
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
                          {fromDate && toDate ? t(locale, "freeInRange") : t(locale, "setDatesFirst")}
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
                      <h2 className="mt-3 text-[15px] font-semibold text-white leading-snug tracking-tight line-clamp-2">
                        {m.name}
                      </h2>
                      <p className="mt-1.5 text-xs text-zinc-500">
                        {vendor.district} · {m.category}
                        {distance != null ? ` · ${distance} ${t(locale, "catalogKm")}` : ""}
                      </p>
                      <p className="mt-1.5 text-xs text-zinc-500">
                        {!m.udt_valid_until
                          ? t(locale, "udtMissing")
                          : m.udt_valid_until < new Date().toISOString().slice(0, 10)
                            ? t(locale, "udtExpired")
                            : `${t(locale, "udtValidUntil")} ${m.udt_valid_until}`}
                        {m.udt_document_url ? (
                          <>
                            {" · "}
                            <a
                              href={m.udt_document_url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-zinc-300 hover:text-white transition"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {t(locale, "udtDocument")}
                            </a>
                          </>
                        ) : null}
                      </p>
                      <Link
                        href={reserveHref}
                        className="mt-4 inline-flex items-center justify-center w-full bg-brand hover:bg-brand-soft text-black font-semibold px-4 py-2.5 rounded-full text-sm transition"
                      >
                        {t(locale, "reserve")}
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