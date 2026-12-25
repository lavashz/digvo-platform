"use client";

import type { ReactNode } from "react";
import LoginModal from "./LoginModal";
import SiteHeader from "./SiteHeader";
import SiteFooter from "./SiteFooter";
import Toast from "./Toast";
import { useAuth } from "../lib/auth";
import { DEMO_ACCOUNTS } from "../lib/vendors";
import { usePrefs } from "../lib/usePrefs";
import { useFlash } from "../lib/flash";
import { t } from "../lib/i18n";

export default function LegalShell({ children }: { children: ReactNode }) {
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
      <main className="flex-1 max-w-3xl mx-auto w-full px-5 sm:px-8 py-12 sm:py-16 space-y-6">
        {children}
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