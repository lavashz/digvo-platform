"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../components/SiteFooter";
import { useAuth } from "../lib/auth";
import { usePrefs } from "../lib/usePrefs";
import { API_URL, authHeaders, formatApiError } from "../lib/api";

function StripeReturnPage() {
  const { authUser, ready, logout } = useAuth();
  const { locale, currency, setLocale, setCurrency } = usePrefs();
  const router = useRouter();
  const searchParams = useSearchParams();
  const sessionId = searchParams.get("session_id") || "";
  const [error, setError] = useState("");

  useEffect(() => {
    if (!ready) return;
    if (!authUser) {
      setError("Zaloguj się ponownie.");
      return;
    }
    if (!sessionId) {
      setError("Brak sesji płatności.");
      return;
    }
    fetch(`${API_URL}/payments/stripe/confirm`, {
      method: "POST",
      headers: authHeaders(authUser.token),
      body: JSON.stringify({ session_id: sessionId }),
    })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(formatApiError(data.detail, "Płatność nie została potwierdzona."));
        router.replace("/moje-rezerwacje");
      })
      .catch((err: Error) => setError(err.message));
  }, [authUser, ready, router, sessionId]);

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100">
      <SiteHeader
        locale={locale}
        currency={currency}
        onLocale={setLocale}
        onCurrency={setCurrency}
        authUser={authUser}
        onLoginClick={() => undefined}
        onLogout={logout}
      />
      <main className="max-w-lg mx-auto px-4 py-16">
        <h1 className="text-2xl font-semibold">Płatność Stripe</h1>
        <p className="mt-2 text-sm text-zinc-400">
          {error || "Sprawdzam płatność i wracam do rezerwacji…"}
        </p>
      </main>
      <SiteFooter locale={locale} />
    </div>
  );
}

export default function StripeReturnPageWrapper() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#09090b]" />}>
      <StripeReturnPage />
    </Suspense>
  );
}