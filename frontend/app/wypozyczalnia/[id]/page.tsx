"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import LoginModal from "../../components/LoginModal";
import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../components/SiteFooter";
import { useAuth } from "../../lib/auth";
import { API_URL } from "../../lib/api";
import { DEMO_ACCOUNTS, VENDORS } from "../../lib/vendors";
import { machineImageUrl } from "../../lib/machineImages";
import type { Machine } from "../../lib/types";
import { t, formatMoney } from "../../lib/i18n";
import { usePrefs } from "../../lib/usePrefs";
import Toast from "../../components/Toast";
import { useFlash } from "../../lib/flash";
import StarRating from "../../components/StarRating";

type VendorPage = {
  id: string;
  name: string;
  base_lat: number | null;
  base_lng: number | null;
  machine_count: number;
  machines: Machine[];
  rating_avg: number | null;
  rating_count: number;
  reviews: { rating: number; comment: string | null; created_at: string | null }[];
  oc_valid_until: string | null;
  oc_policy_url: string | null;
};

function vendorDistrict(name: string) {
  const n = name.toLowerCase();
  if (n.includes("terrarent")) return VENDORS.TERRARENT.district;
  if (n.includes("budlift")) return VENDORS.BUDLIFT.district;
  if (n.includes("kujawy")) return VENDORS.KUJAWY.district;
  return null;
}

function VendorStorefrontPage() {
  const params = useParams<{ id: string }>();
  const vendorId = params.id;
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
  const { flash, show, clear } = useFlash();
  const [vendor, setVendor] = useState<VendorPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setMissing(false);
    fetch(`${API_URL}/vendors/${vendorId}`)
      .then(async (res) => {
        if (res.status === 404) {
          if (!cancelled) setMissing(true);
          return null;
        }
        if (!res.ok) throw new Error("vendor");
        return res.json();
      })
      .then((data) => {
        if (!cancelled) setVendor(data);
      })
      .catch(() => {
        if (!cancelled) setMissing(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [vendorId]);

  const money = (amount: number) => formatMoney(amount, currency, 4.25);
  const district = vendor ? vendorDistrict(vendor.name) : null;
  const publicMachines = vendor?.machines || [];  const machineCount = publicMachines.length;
  const machineWord =
    locale === "en"
      ? machineCount === 1
        ? t(locale, "vendorMachineOne")
        : t(locale, "vendorMachines")
      : machineCount === 1
        ? t(locale, "vendorMachineOne")
        : machineCount % 10 >= 2 &&
            machineCount % 10 <= 4 &&
            (machineCount % 100 < 12 || machineCount % 100 > 14)
          ? t(locale, "vendorMachineFew")
          : t(locale, "vendorMachines");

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
          <Link href="/katalog" className="text-xs text-zinc-400 hover:text-white transition">
            ← {t(locale, "backToCatalog")}
          </Link>

          {loading ? (
            <div className="mt-8 h-40 rounded-3xl skeleton" />
          ) : missing || !vendor ? (
            <p className="mt-8 text-sm text-zinc-400">{t(locale, "vendorMissing")}</p>
          ) : (
            <>
              <div className="mt-6 mb-8">
                <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500 font-semibold">
                  {t(locale, "vendorLabel")}
                </p>
                <h1 className="mt-1 text-3xl sm:text-4xl font-semibold tracking-tight text-white">
                  {vendor.name}
                </h1>
                <p className="mt-2 text-sm text-zinc-400">
                  {district ? `${district} · ` : ""}
                  {machineCount} {machineWord}
                </p>
                <div className="mt-3 flex items-center gap-2">
                  {vendor.rating_count ? (
                    <>
                      <StarRating value={Math.round(vendor.rating_avg || 0)} size="sm" />
                      <span className="text-sm text-white">{vendor.rating_avg} / 5</span>
                      <span className="text-sm text-zinc-500">
                        · {vendor.rating_count}{" "}
                        {vendor.rating_count === 1
                          ? t(locale, "reviewOne")
                          : vendor.rating_count < 5
                            ? t(locale, "reviewFew")
                            : t(locale, "reviewCount")}
                      </span>
                    </>
                  ) : (
                    <span className="text-sm text-zinc-500">{t(locale, "reviewNone")}</span>
                  )}
                </div>
                <p className="mt-2 text-sm text-zinc-400">
                  {!vendor.oc_valid_until
                    ? t(locale, "ocMissing")
                    : vendor.oc_valid_until < new Date().toISOString().slice(0, 10)
                      ? t(locale, "ocExpired")
                      : `${t(locale, "ocValidUntil")} ${vendor.oc_valid_until}`}
                  {vendor.oc_policy_url ? (
                    <>
                      {" · "}
                      <a
                        href={vendor.oc_policy_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-zinc-300 hover:text-white transition"
                      >
                        {t(locale, "ocPolicy")}
                      </a>
                    </>
                  ) : null}
                </p>
                </div>

              {publicMachines.length === 0 ? (
                <p className="text-sm text-zinc-400 py-10">{t(locale, "vendorEmpty")}</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {publicMachines.map((m) => (
                    <Link
                      key={m.id}
                      href={`/rezerwacja?machine=${m.id}`}
                      className="group block rounded-2xl overflow-hidden bg-[#111113] border border-white/[0.06] hover:border-white/[0.14] transition-colors"
                    >
                      <div className="relative aspect-[4/3] overflow-hidden bg-[#1a1a1c]">
                        <img
                          src={machineImageUrl(m)}
                          alt={m.name}
                          className="absolute inset-0 w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                          loading="lazy"
                        />
                      </div>
                      <div className="p-4">
                        <h2 className="text-[15px] font-semibold text-white leading-snug">{m.name}</h2>
                        <p className="mt-1.5 text-xs text-zinc-500">{m.category}</p>
                        <p className="mt-1.5 text-xs text-zinc-500">
                          {!m.udt_valid_until
                            ? t(locale, "udtMissing")
                            : m.udt_valid_until < new Date().toISOString().slice(0, 10)
                              ? t(locale, "udtExpired")
                              : `${t(locale, "udtValidUntil")} ${m.udt_valid_until}`}
                          {m.udt_document_url ? (
                            <>
                              {" · "}
                              <span
                                role="link"
                                tabIndex={0}
                                className="text-zinc-300 hover:text-white transition cursor-pointer"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  window.open(m.udt_document_url || "", "_blank", "noopener,noreferrer");
                                }}
                              >
                                {t(locale, "udtDocument")}
                              </span>
                            </>
                          ) : null}
                        </p>
                        <p className="mt-3 text-sm font-semibold text-white">
                          {money(m.daily_rate_net)}
                          <span className="text-xs font-normal text-zinc-400">{t(locale, "perDay")}</span>
                        </p>
                        <span className="mt-4 inline-flex items-center justify-center w-full bg-brand text-black font-semibold px-4 py-2.5 rounded-full text-sm">
                          {t(locale, "reserve")}
                        </span>
                      </div>
                    </Link>
                  ))}
                </div>
              )}

              {(vendor.reviews || []).length > 0 && (
                <div className="mt-10">
                  <h2 className="text-lg font-semibold text-white">{t(locale, "reviewListTitle")}</h2>
                  <div className="mt-4 space-y-3">
                    {(vendor.reviews || []).map((review, index) => (
                      <div
                        key={`${review.created_at || "review"}-${index}`}
                        className="rounded-2xl border border-white/[0.06] bg-[#111113] p-4"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <StarRating value={review.rating} size="sm" />
                          {review.created_at ? (
                            <span className="text-xs text-zinc-500">
                              {new Date(review.created_at).toLocaleDateString(
                                locale === "en" ? "en-GB" : "pl-PL"
                              )}
                            </span>
                          ) : null}
                        </div>
                        {review.comment ? (
                          <p className="mt-2 text-sm text-zinc-300">{review.comment}</p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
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
export default function VendorStorefrontRoute() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#09090b] text-zinc-400 flex items-center justify-center text-sm">
          Ładowanie wypożyczalni…
        </div>
      }
    >
      <VendorStorefrontPage />
    </Suspense>
  );
}