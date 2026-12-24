"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../components/SiteFooter";
import { useAuth } from "../lib/auth";
import { t } from "../lib/i18n";
import { usePrefs } from "../lib/usePrefs";
import { API_URL, authHeaders, formatApiError } from "../lib/api";

function TestPayPage() {
  const { authUser, ready } = useAuth();
  const { locale, currency, setLocale, setCurrency } = usePrefs();
  const { logout } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token") || "";
  const [preview, setPreview] = useState<{
    machine_name?: string;
    amount_net?: number;
    lines?: { kind: string; label: string; amount_net: number }[];
  } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) {
      setError("Brak płatności.");
      return;
    }
    fetch(`${API_URL}/payments/sandbox/preview?token=${encodeURIComponent(token)}`)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(formatApiError(data.detail, "Nie udało się wczytać płatności."));
        setPreview(data);
      })
      .catch((err: Error) => setError(err.message));
  }, [token]);

  const confirm = async (method: "CARD" | "BLIK") => {
    if (!authUser) {
      setError("Zaloguj się ponownie.");
      return;
    }
    setBusy(true);
    const res = await fetch(`${API_URL}/payments/sandbox/confirm`, {
      method: "POST",
      headers: authHeaders(authUser.token),
      body: JSON.stringify({ token, method }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(formatApiError(data.detail, "Płatność nie przeszła."));
      return;
    }
    router.replace("/moje-rezerwacje");
  };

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
        <h1 className="text-2xl font-semibold">{t(locale, "payOnlineTitle")}</h1>
        <p className="mt-2 text-sm text-zinc-400">{t(locale, "payOnlineHint")}</p>
        {error && <p className="mt-4 text-sm text-rose-400">{error}</p>}
        {preview && (
          <div className="mt-6 border border-white/10 rounded-2xl p-4 space-y-2 text-sm">
            <p className="text-zinc-300">{preview.machine_name}</p>
            {(preview.lines || []).map((line) => (
              <p key={line.kind} className="flex justify-between text-zinc-400">
                <span>{line.label}</span>
                <span className="tabular-nums text-zinc-200">{line.amount_net} zł</span>
              </p>
            ))}
            {(preview.lines || []).length === 0 && <p>{t(locale, "payOnlineEmpty")}</p>}
            <p className="flex justify-between pt-2 border-t border-white/10">
              <span>Razem netto</span>
              <span className="tabular-nums">{preview.amount_net ?? 0} zł</span>
            </p>
          </div>
        )}
        {ready && preview && (preview.lines || []).length > 0 && (
          <div className="mt-6 flex flex-col gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => confirm("BLIK")}
              className="rounded-full bg-brand text-black py-2 text-sm font-medium disabled:opacity-50"
            >
              {t(locale, "payOnlineBlik")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => confirm("CARD")}
              className="rounded-full border border-white/15 py-2 text-sm disabled:opacity-50"
            >
              {t(locale, "payOnlineCard")}
            </button>
          </div>
        )}
      </main>
      <SiteFooter locale={locale} />
    </div>
  );
}

export default function TestPayPageWrapper() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#09090b]" />}>
      <TestPayPage />
    </Suspense>
  );
}