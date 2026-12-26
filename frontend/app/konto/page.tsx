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
import { EyeIcon, EyeOffIcon } from "../components/Icons";

type AccountSection = "profile" | "security";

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

  const [section, setSection] = useState<AccountSection>("profile");
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [draftName, setDraftName] = useState("");
  const [draftPhone, setDraftPhone] = useState("");
  const [editing, setEditing] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showRepeatPassword, setShowRepeatPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [repeatPassword, setRepeatPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const initials = fullName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

  useEffect(() => {
    if (!ready) return;
    if (!authUser) {
      setEmail("");
      setFullName("");
      setPhone("");
      setLoadFailed(false);
      return;
    }
    setLoading(true);
    setLoadFailed(false);
    setError(null);
    fetch(`${API_URL}/auth/me`, { headers: authHeaders(authUser.token) })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(formatApiError(data.detail, t(locale, "accountLoadFail")));
        setEmail(data.email || "");
        setFullName(data.full_name || "");
        setPhone(data.phone || "");
        setDraftName(data.full_name || "");
        setDraftPhone(data.phone || "");
      })
      .catch((err: Error) => {
        setLoadFailed(true);
        setError(err.message);
      })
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
        body: JSON.stringify({ full_name: draftName.trim(), phone: draftPhone.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(formatApiError(data.detail, t(locale, "accountSaveFail")));
        return;
      }
      setFullName(data.full_name || "");
      setPhone(data.phone || "");
      setDraftName(data.full_name || "");
      setDraftPhone(data.phone || "");
      setEditing(false);
      const stored = readStoredAuth();
      if (stored) {
        localStorage.setItem(
          AUTH_STORAGE_KEY,
          JSON.stringify({ ...stored, full_name: data.full_name })
        );
        window.dispatchEvent(new Event("digvo-auth-updated"));
      }
      show(t(locale, "accountSaved"), "success");
    } catch {
      setError(t(locale, "accountNetwork"));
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
        setError(formatApiError(data.detail, t(locale, "accountPasswordFail")));
        return;
      }
      setCurrentPassword("");
      setNewPassword("");
      setRepeatPassword("");
      setPasswordOpen(false);
      show(t(locale, "accountPasswordMail"), "success");
    } catch {
      setError(t(locale, "accountNetwork"));
    } finally {
      setSavingPassword(false);
    }
  };

  const fieldClass =
    "mt-1.5 w-full rounded-lg border border-white/[0.1] bg-[#0c0c0e] px-3 py-2.5 text-sm text-white outline-none transition focus:border-white/25";
  const passwordInputClass =
    "w-full rounded-lg border border-white/[0.1] bg-[#0c0c0e] px-3 py-2.5 pr-11 text-sm text-white outline-none transition focus:border-white/25 [&::-ms-reveal]:hidden [&::-ms-clear]:hidden";

  const actionClass =
    "shrink-0 text-sm font-medium text-white border border-white/15 hover:bg-white/[0.06] px-3.5 py-1.5 rounded-full transition";

  const navButton = (id: AccountSection, label: string) => (
    <button
      type="button"
      onClick={() => {
        setSection(id);
        setEditing(false);
        setPasswordOpen(false);
        setError(null);
      }}
      className={`w-full text-left px-3 py-2.5 rounded-xl text-sm transition ${
        section === id
          ? "bg-white/[0.08] text-white font-medium"
          : "text-zinc-400 hover:bg-white/[0.04] hover:text-white"
      }`}
    >
      {label}
    </button>
  );

  const closePassword = () => {
    setPasswordOpen(false);
    setShowCurrentPassword(false);
    setShowNewPassword(false);
    setShowRepeatPassword(false);
    setCurrentPassword("");
    setNewPassword("");
    setRepeatPassword("");
    setError(null);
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
        onLogout={() => {
          logout();
          show(t(locale, "loggedOut"), "info");
        }}
      />

      <main className="flex-1 w-full max-w-5xl mx-auto px-5 sm:px-8 py-8 sm:py-10">
        {!ready || (authUser && loading) ? (
          <p className="text-sm text-zinc-500">…</p>
        ) : !authUser ? (
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-white">{t(locale, "accountTitle")}</h1>
            <p className="mt-6 text-sm text-zinc-400">{t(locale, "accountNeedLogin")}</p>
            <button
              type="button"
              onClick={() => setShowLogin(true)}
              className="mt-4 bg-brand hover:bg-brand-soft text-black text-sm font-semibold px-4 py-2.5 rounded-full transition"
            >
              {t(locale, "login")}
            </button>
          </div>
        ) : loadFailed ? (
          <p className="text-sm text-red-300">{error || t(locale, "accountLoadFail")}</p>
        ) : (
          <>
            <h1 className="text-2xl font-semibold tracking-tight text-white">{t(locale, "accountTitle")}</h1>
            <p className="mt-1 text-sm text-zinc-500">{t(locale, "accountSub")}</p>

            <div className="mt-8 grid grid-cols-1 md:grid-cols-[280px_minmax(0,1fr)] gap-6 items-start">
              <aside className="rounded-2xl border border-white/[0.08] bg-[#111113] p-4">
                <div className="flex items-center gap-3 px-1">
                  <div className="w-11 h-11 rounded-full bg-brand text-black text-sm font-bold flex items-center justify-center shrink-0">
                    {initials || "K"}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white leading-snug break-words">{fullName}</p>
                    <p className="text-xs text-zinc-500 leading-snug break-all">{email}</p>
                  </div>
                </div>
                <nav className="mt-4 flex flex-col gap-1" aria-label={t(locale, "accountTitle")}>
                  {navButton("profile", t(locale, "accountProfile"))}
                  {navButton("security", t(locale, "accountSecurity"))}
                </nav>
              </aside>

              <section className="min-w-0 rounded-2xl border border-white/[0.08] bg-[#111113] overflow-hidden">
                {error && <p className="px-5 pt-4 text-sm text-red-300">{error}</p>}

                {section === "profile" ? (
                  <div>
                    <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-white/[0.08]">
                      <div>
                        <h2 className="text-lg font-semibold tracking-tight text-white">
                          {t(locale, "accountProfile")}
                        </h2>
                        <p className="mt-1 text-sm text-zinc-500">{t(locale, "accountProfileHint")}</p>
                      </div>
                      {!editing && (
                        <button
                          type="button"
                          onClick={() => {
                            setDraftName(fullName);
                            setDraftPhone(phone);
                            setEditing(true);
                            setError(null);
                          }}
                          className={actionClass}
                        >
                          {t(locale, "accountEdit")}
                        </button>
                      )}
                    </div>

                    {!editing ? (
                      <dl>
                        {[
                          [t(locale, "accountName"), fullName],
                          [t(locale, "accountPhone"), phone || "—"],
                        ].map(([label, value]) => (
                          <div
                            key={label}
                            className="grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-1 px-5 py-4 border-b border-white/[0.06] last:border-b-0"
                          >
                            <dt className="text-sm text-zinc-500">{label}</dt>
                            <dd className="text-sm text-white">{value}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : (
                      <form onSubmit={saveProfile} className="px-5 py-5 max-w-md">
                        <label className="block text-sm text-zinc-400">
                          {t(locale, "accountName")}
                          <input
                            value={draftName}
                            onChange={(e) => setDraftName(e.target.value)}
                            minLength={2}
                            required
                            className={fieldClass}
                          />
                        </label>
                        <label className="mt-4 block text-sm text-zinc-400">
                          {t(locale, "accountPhone")}
                          <input
                            value={draftPhone}
                            onChange={(e) => setDraftPhone(e.target.value)}
                            minLength={6}
                            required
                            className={fieldClass}
                          />
                        </label>
                        <div className="mt-5 flex items-center gap-3">
                          <button
                            type="submit"
                            disabled={savingProfile}
                            className="bg-brand hover:bg-brand-soft disabled:opacity-60 text-black text-sm font-semibold px-4 py-2 rounded-full transition"
                          >
                            {t(locale, "accountSave")}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditing(false);
                              setDraftName(fullName);
                              setDraftPhone(phone);
                              setError(null);
                            }}
                            className="text-sm text-zinc-400 hover:text-white transition"
                          >
                            {t(locale, "accountCancel")}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                ) : (
                  <div>
                    <div className="px-5 py-4 border-b border-white/[0.08]">
                      <h2 className="text-lg font-semibold tracking-tight text-white">
                        {t(locale, "accountSecurity")}
                      </h2>
                      <p className="mt-1 text-sm text-zinc-500">{t(locale, "accountSecurityHint")}</p>
                    </div>

                    <div className="px-5 py-4 border-b border-white/[0.06]">
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-white">{t(locale, "accountEmail")}</p>
                          <p className="mt-1 text-sm text-zinc-300 break-all">{email}</p>
                          <p className="mt-1 text-xs text-zinc-500">{t(locale, "accountEmailLocked")}</p>
                        </div>
                      </div>
                    </div>

                    <div className="px-5 py-4">
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-white">{t(locale, "accountPassword")}</p>
                          <p className="mt-1 text-sm text-zinc-500">{t(locale, "accountPasswordHint")}</p>
                        </div>
                        {!passwordOpen && (
                          <button
                            type="button"
                            onClick={() => {
                              setPasswordOpen(true);
                              setError(null);
                            }}
                            className={actionClass}
                          >
                            {t(locale, "accountChange")}
                          </button>
                        )}
                      </div>

                      {passwordOpen && (
                        <form onSubmit={savePassword} className="mt-5 max-w-md">
                          <label className="block text-sm text-zinc-400">
                            {t(locale, "accountCurrentPassword")}
                            <span className="relative mt-1.5 block">
                              <input
                                type={showCurrentPassword ? "text" : "password"}
                                autoComplete="current-password"
                                value={currentPassword}
                                onChange={(e) => setCurrentPassword(e.target.value)}
                                required
                                className={passwordInputClass}
                              />
                              <button
                                type="button"
                                onClick={() => setShowCurrentPassword((v) => !v)}
                                aria-label={showCurrentPassword ? t(locale, "accountHidePassword") : t(locale, "accountShowPassword")}
                                className="absolute inset-y-0 right-1.5 flex w-8 items-center justify-center text-zinc-400 hover:text-white"
                              >
                                {showCurrentPassword ? <EyeOffIcon className="block w-4 h-4" /> : <EyeIcon className="block w-4 h-4" />}
                              </button>
                            </span>
                          </label>
                          <label className="mt-4 block text-sm text-zinc-400">
                            {t(locale, "accountNewPassword")}
                            <span className="relative mt-1.5 block">
                              <input
                                type={showNewPassword ? "text" : "password"}
                                autoComplete="new-password"
                                value={newPassword}
                                onChange={(e) => setNewPassword(e.target.value)}
                                minLength={6}
                                required
                                className={passwordInputClass}
                              />
                              <button
                                type="button"
                                onClick={() => setShowNewPassword((v) => !v)}
                                aria-label={showNewPassword ? t(locale, "accountHidePassword") : t(locale, "accountShowPassword")}
                                className="absolute inset-y-0 right-1.5 flex w-8 items-center justify-center text-zinc-400 hover:text-white"
                              >
                                {showNewPassword ? <EyeOffIcon className="block w-4 h-4" /> : <EyeIcon className="block w-4 h-4" />}
                              </button>
                            </span>
                          </label>
                          <label className="mt-4 block text-sm text-zinc-400">
                            {t(locale, "accountRepeatPassword")}
                            <span className="relative mt-1.5 block">
                              <input
                                type={showRepeatPassword ? "text" : "password"}
                                autoComplete="new-password"
                                value={repeatPassword}
                                onChange={(e) => setRepeatPassword(e.target.value)}
                                minLength={6}
                                required
                                className={passwordInputClass}
                              />
                              <button
                                type="button"
                                onClick={() => setShowRepeatPassword((v) => !v)}
                                aria-label={showRepeatPassword ? t(locale, "accountHidePassword") : t(locale, "accountShowPassword")}
                                className="absolute inset-y-0 right-1.5 flex w-8 items-center justify-center text-zinc-400 hover:text-white"
                              >
                                {showRepeatPassword ? <EyeOffIcon className="block w-4 h-4" /> : <EyeIcon className="block w-4 h-4" />}
                              </button>
                            </span>
                          </label>
                          <p className="mt-3 text-xs text-zinc-500">{t(locale, "accountPasswordConfirmNote")}</p>
                          <div className="mt-5 flex items-center gap-3">
                            <button
                              type="submit"
                              disabled={savingPassword}
                              className="bg-brand hover:bg-brand-soft disabled:opacity-60 text-black text-sm font-semibold px-4 py-2 rounded-full transition"
                            >
                              {t(locale, "accountChangePassword")}
                            </button>
                            <button
                              type="button"
                              onClick={closePassword}
                              className="text-sm text-zinc-400 hover:text-white transition"
                            >
                              {t(locale, "accountCancel")}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  </div>
                )}
              </section>
            </div>
          </>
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
