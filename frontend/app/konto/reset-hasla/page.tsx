"use client";

import { FormEvent, Suspense, useState } from "react";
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

function ResetPasswordInner() {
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
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(token ? null : t(locale, "resetMissing"));

  const fieldClass =
    "mt-1.5 w-full rounded-lg border border-white/[0.1] bg-[#0c0c0e] px-3 py-2.5 text-sm text-white outline-none transition focus:border-white/25";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (password !== repeat) {
      setError(t(locale, "resetMismatch"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${API_URL}/auth/password/reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, new_password: password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(formatApiError(data.detail, t(locale, "resetFail")));
        return;
      }
      setDone(true);
    } catch {
      setError(t(locale, "accountNetwork"));
    } finally {
      setBusy(false);
    }
  };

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
          <h1 className="text-2xl font-semibold tracking-tight text-white">{t(locale, "resetTitle")}</h1>
          <p className="mt-2 text-sm text-zinc-400 leading-relaxed">{t(locale, "resetHint")}</p>

          {done ? (
            <p className="mt-4 text-sm text-zinc-200">{t(locale, "resetOk")}</p>
          ) : token ? (
            <form onSubmit={submit} className="mt-5 max-w-md">
              <label className="block text-sm text-zinc-400">
                {t(locale, "accountNewPassword")}
                <input
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  minLength={6}
                  required
                  className={fieldClass}
                />
              </label>
              <label className="mt-4 block text-sm text-zinc-400">
                {t(locale, "accountRepeatPassword")}
                <input
                  type="password"
                  autoComplete="new-password"
                  value={repeat}
                  onChange={(e) => setRepeat(e.target.value)}
                  minLength={6}
                  required
                  className={fieldClass}
                />
              </label>
              {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
              <button
                type="submit"
                disabled={busy}
                className="mt-5 bg-brand hover:bg-brand-soft disabled:opacity-60 text-black text-sm font-semibold px-4 py-2 rounded-full transition"
              >
                {t(locale, "resetSave")}
              </button>
            </form>
          ) : (
            <p className="mt-4 text-sm text-red-300">{error}</p>
          )}

          {(done || !token) && (
            <button
              type="button"
              onClick={() => setShowLogin(true)}
              className="mt-6 inline-flex text-sm text-white border border-white/15 hover:bg-white/[0.06] px-3.5 py-1.5 rounded-full transition"
            >
              {t(locale, "login")}
            </button>
          )}
          {done && (
            <Link href="/" className="mt-4 ml-3 inline-flex text-sm text-zinc-400 hover:text-white transition">
              {t(locale, "navHome")}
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

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#09090b]" />}>
      <ResetPasswordInner />
    </Suspense>
  );
}
