"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../components/SiteFooter";
import LoginModal from "../../components/LoginModal";
import { useAuth } from "../../lib/auth";
import { DEMO_ACCOUNTS } from "../../lib/vendors";
import { t } from "../../lib/i18n";
import { usePrefs } from "../../lib/usePrefs";
import { API_URL, formatApiError } from "../../lib/api";

function ConfirmPasswordInner() {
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
  const params = useSearchParams();
  const token = params.get("token") || "";
  const [status, setStatus] = useState<"wait" | "ok" | "fail">("wait");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!token) {
      setStatus("fail");
      setMessage(t(locale, "accountPasswordMissingToken"));
      return;
    }
    let cancelled = false;
    fetch(`${API_URL}/auth/password/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then(async (res) => {
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setStatus("fail");
          setMessage(formatApiError(data.detail, t(locale, "accountPasswordConfirmFail")));
          return;
        }
        setStatus("ok");
        setMessage(t(locale, "accountPasswordConfirmOk"));
      })
      .catch(() => {
        if (cancelled) return;
        setStatus("fail");
        setMessage(t(locale, "accountNetwork"));
      });
    return () => {
      cancelled = true;
    };
  }, [token, locale]);

  return (
    <div className="min-h-screen bg-[#09090b] text-[#f5f5f7] flex flex-col">
      <SiteHeader
        locale={locale}
        currency={currency}
        onLocale={setLocale}
        onCurrency={setCurrency}
        authUser={authUser}
        onLoginClick={() => setShowLogin(true)}
        onLogout={logout}
      />
      <main className="flex-1 w-full max-w-xl mx-auto px-5 sm:px-8 py-12">
        <section className="rounded-2xl border border-white/[0.08] bg-[#111113] px-5 py-6">
          <h1 className="text-2xl font-semibold tracking-tight text-white">
            {t(locale, "accountPasswordConfirmTitle")}
          </h1>
          <p className={`mt-4 text-sm leading-relaxed ${status === "fail" ? "text-red-300" : "text-zinc-300"}`}>
            {status === "wait" ? t(locale, "accountPasswordConfirmWait") : message}
          </p>
          {status !== "wait" && (
            <Link
              href="/konto"
              className="mt-6 inline-flex text-sm text-white border border-white/15 hover:bg-white/[0.06] px-3.5 py-1.5 rounded-full transition"
            >
              {t(locale, "accountTitle")}
            </Link>
          )}
        </section>
      </main>
      <SiteFooter locale={locale} />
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

export default function ConfirmPasswordPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#09090b]" />}>
      <ConfirmPasswordInner />
    </Suspense>
  );
}
