"use client";

import { FormEvent, useEffect, useState } from "react";
import LoginModal from "../components/LoginModal";
import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../components/SiteFooter";
import Toast from "../components/Toast";
import { useAuth, readStoredAuth } from "../lib/auth";
import { DEMO_ACCOUNTS } from "../lib/vendors";
import { t } from "../lib/i18n";
import { usePrefs } from "../lib/usePrefs";
import { useFlash } from "../lib/flash";
import { API_URL, AUTH_STORAGE_KEY, authHeaders, formatApiError } from "../lib/api";

export default function AccountPage() {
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
  const { flash, show, clear } = useFlash();

  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState("");
  const [loading, setLoading] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [repeatPassword, setRepeatPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const roleLabel =
    role === "DISPATCHER"
      ? t(locale, "dispatcher")
      : role === "OPERATOR"
        ? t(locale, "operator")
        : role === "ADMIN"
          ? t(locale, "accountAdmin")
          : t(locale, "accountClient");

  useEffect(() => {
    if (!ready) return;
    if (!authUser) {
      setEmail("");
      setFullName("");
      setPhone("");
      setRole("");
      return;
    }
    setLoading(true);
    setError(null);
    fetch(`${API_URL}/auth/me`, { headers: authHeaders(authUser.token) })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(formatApiError(data.detail, t(locale, "accountNeedLogin")));
        setEmail(data.email || "");
        setFullName(data.full_name || "");
        setPhone(data.phone || "");
        setRole(data.role || "");
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, [authUser, ready, locale]);

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!authUser) return;
    setSavingProfile(true);
    setError(null);
    try {
      const res = await fetch(`${API_URL}/auth/me`, {
        method: "PATCH",
        headers: authHeaders(authUser.token),
        body: JSON.stringify({ full_name: fullName.trim(), phone: phone.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(formatApiError(data.detail, "Nie udało się zapisać danych."));
        return;
      }
      const stored = readStoredAuth();
      if (stored) {
        localStorage.setItem(
          AUTH_STORAGE_KEY,
          JSON.stringify({ ...stored, full_name: data.full_name })
        );
      }
      show(t(locale, "accountSaved"), "success");
      window.location.reload();
    } catch {
      setError("Błąd połączenia z serwerem.");
    } finally {
      setSavingProfile(false);
    }
  };

  const savePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!authUser) return;
    if (newPassword !== repeatPassword) {
      setError(t(locale, "accountPasswordMismatch"));
      return;
    }
    setSavingPassword(true);
    setError(null);
    try {
      const res = await fetch(`${API_URL}/auth/password`, {
        method: "PATCH",
        headers: authHeaders(authUser.token),
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(formatApiError(data.detail, "Nie udało się zmienić hasła."));
        return;
      }
      setCurrentPassword("");
      setNewPassword("");
      setRepeatPassword("");
      show(t(locale, "accountPasswordChanged"), "success");
    } catch {
      setError("Błąd połączenia z serwerem.");
    } finally {
      setSavingPassword(false);
    }
  };

  const fieldClass =
    "mt-1.5 w-full rounded-xl border border-white/[0.1] bg-[#111113] px-3.5 py-2.5 text-sm text-white outline-none transition focus:border-white/25";

  return (
    <div className="min-h-screen bg-[#09090b] text-[#f5f5f7] flex flex-col">
      <SiteHeader
        locale={locale}
        currency={currency}
        onLocale={setLocale}
        onCurrency={setCurrency}
        authUser={authUser}
        onLoginClick={() => setShowLogin(true)}
        onLogout={() => {
          logout();
          show(t(locale, "loggedOut"), "info");
        }}
      />

      <main className="flex-1 max-w-2xl mx-auto w-full px-5 sm:px-8 py-10">
        <h1 className="text-2xl font-semibold tracking-tight text-white">{t(locale, "accountTitle")}</h1>
        <p className="mt-1 text-sm text-zinc-400">{t(locale, "accountSub")}</p>

        {!ready ? (
          <p className="mt-8 text-sm text-zinc-500">…</p>
        ) : !authUser ? (
          <div className="mt-8">
            <p className="text-sm text-zinc-400">{t(locale, "accountNeedLogin")}</p>
            <button
              type="button"
              onClick={() => setShowLogin(true)}
              className="mt-4 bg-brand hover:bg-brand-soft text-black text-sm font-semibold px-4 py-2.5 rounded-full transition"
            >
              {t(locale, "login")}
            </button>
          </div>
        ) : loading ? (
          <p className="mt-8 text-sm text-zinc-500">…</p>
        ) : (
          <div className="mt-8 space-y-8">
            {error && <p className="text-sm text-red-300">{error}</p>}

            <form onSubmit={saveProfile} className="rounded-xl border border-white/[0.08] bg-[#111113] p-5 sm:p-6">
              <div className="grid gap-4">
                <label className="block text-sm text-zinc-400">
                  {t(locale, "accountEmail")}
                  <input value={email} readOnly className={`${fieldClass} text-zinc-400`} />
                </label>
                <label className="block text-sm text-zinc-400">
                  {t(locale, "accountRole")}
                  <input value={roleLabel} readOnly className={`${fieldClass} text-zinc-400`} />
                </label>
                <label className="block text-sm text-zinc-400">
                  {t(locale, "accountName")}
                  <input
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    minLength={2}
                    required
                    className={fieldClass}
                  />
                </label>
                <label className="block text-sm text-zinc-400">
                  {t(locale, "accountPhone")}
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    minLength={6}
                    required
                    className={fieldClass}
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={savingProfile}
                className="mt-5 bg-brand hover:bg-brand-soft disabled:opacity-60 text-black text-sm font-semibold px-4 py-2.5 rounded-full transition"
              >
                {t(locale, "accountSave")}
              </button>
            </form>

            <form onSubmit={savePassword} className="rounded-xl border border-white/[0.08] bg-[#111113] p-5 sm:p-6">
              <h2 className="text-sm font-semibold text-white">{t(locale, "accountPassword")}</h2>
              <div className="mt-4 grid gap-4">
                <label className="block text-sm text-zinc-400">
                  {t(locale, "accountCurrentPassword")}
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    required
                    className={fieldClass}
                  />
                </label>
                <label className="block text-sm text-zinc-400">
                  {t(locale, "accountNewPassword")}
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    minLength={6}
                    required
                    className={fieldClass}
                  />
                </label>
                <label className="block text-sm text-zinc-400">
                  {t(locale, "accountRepeatPassword")}
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={repeatPassword}
                    onChange={(e) => setRepeatPassword(e.target.value)}
                    minLength={6}
                    required
                    className={fieldClass}
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={savingPassword}
                className="mt-5 bg-white hover:bg-zinc-200 disabled:opacity-60 text-black text-sm font-semibold px-4 py-2.5 rounded-full transition"
              >
                {t(locale, "accountChangePassword")}
              </button>
            </form>
          </div>
        )}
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
