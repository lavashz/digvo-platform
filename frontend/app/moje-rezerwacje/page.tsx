"use client";

import { Fragment, Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import LoginModal from "../components/LoginModal";
import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../components/SiteFooter";
import { FileIcon } from "../components/Icons";
import { useAuth } from "../lib/auth";
import { DEMO_ACCOUNTS, resolveMachineVendor, statusMeta, paymentMeta } from "../lib/vendors";
import type { Booking, Machine } from "../lib/types";
import { t, formatMoney, type Locale, type Currency } from "../lib/i18n";
import { usePrefs } from "../lib/usePrefs";
import Toast from "../components/Toast";
import { useFlash } from "../lib/flash";
import { API_URL, authHeaders, formatApiError } from "../lib/api";
import { machineImageUrl } from "../lib/machineImages";
import SoftSelect from "../components/SoftSelect";
import StarRating from "../components/StarRating";
import BookingThread from "../components/BookingThread";


function MyBookingsPage() {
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
  const [eurRate, setEurRate] = useState(4.25);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [loading, setLoading] = useState(false);
  const { flash, show, clear } = useFlash();
  const [extendDays, setExtendDays] = useState<Record<string, string>>({});
  const router = useRouter();
  const searchParams = useSearchParams();
  const [showNextSteps, setShowNextSteps] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Booking | null>(null);
  const [onlinePay, setOnlinePay] = useState(false);
  const [reviewRating, setReviewRating] = useState<Record<string, number>>({});
  const [reviewComment, setReviewComment] = useState<Record<string, string>>({});
  const [reviewHover, setReviewHover] = useState<Record<string, number>>({});
  const [threadBooking, setThreadBooking] = useState<Booking | null>(null);

useEffect(() => {
  if (searchParams.get("fresh") === "1") setShowNextSteps(true);
}, [searchParams]);

  useEffect(() => {
    fetch(`${API_URL}/payments/config`)
      .then((r) => r.json())
      .then((d) => setOnlinePay(Boolean(d?.sandbox) || Boolean(d?.stripe)))
      .catch(() => setOnlinePay(false));
  }, []);

const dismissNextSteps = () => {
  setShowNextSteps(false);
  router.replace("/moje-rezerwacje");
};

  useEffect(() => {
    fetch(`${API_URL}/machines`)
      .then((r) => r.json())
      .then((d) => setMachines(Array.isArray(d) ? d : []))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!authUser) {
      setBookings([]);
      setLoadError(false);
      return;
    }
    setLoading(true);
    setLoadError(false);
    fetch(`${API_URL}/bookings/my`, { headers: authHeaders(authUser.token) })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((d) => setBookings(Array.isArray(d) ? d : []))
      .catch(() => {
        setBookings([]);
        setLoadError(true);
      })
      .finally(() => setLoading(false));
  }, [authUser]);

  useEffect(() => {
    fetch(`${API_URL}/fx/eur`)
      .then((r) => r.json())
      .then((d) => {
        if (d?.rate) setEurRate(Number(d.rate));
      })
      .catch(() => undefined);
  }, []);

  const toLocalIso = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
  };

  const reloadMine = () => {
    if (!authUser) return;
    setLoading(true);
    setLoadError(false);
    fetch(`${API_URL}/bookings/my`, { headers: authHeaders(authUser.token) })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((d) => setBookings(Array.isArray(d) ? d : []))
      .catch(() => {
        setBookings([]);
        setLoadError(true);
      })
      .finally(() => setLoading(false));
  };

  const sendReview = async (bookingId: string) => {
    if (!authUser) return;
    const rating = reviewRating[bookingId] || 0;
    if (rating < 1) {
      show(t(locale, "reviewTitle"), "error");
      return;
    }
    const res = await fetch(`${API_URL}/bookings/${bookingId}/review`, {
      method: "POST",
      headers: { ...authHeaders(authUser.token), "Content-Type": "application/json" },
      body: JSON.stringify({
        rating,
        comment: reviewComment[bookingId] || "",
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      show(formatApiError(data, "Nie udało się zapisać opinii."), "error");
      return;
    }
    show(t(locale, "reviewThanks"), "success");
    reloadMine();
  };

  const extendByDays = async (b: Booking) => {
    if (!authUser) return;
    if (b.status !== "CONFIRMED" && b.status !== "IN_PROGRESS") {
      show(t(locale, "extendOnlyActive"), "error");
      return;
    }
    const days = Math.min(7, Math.max(1, Number(extendDays[b.id] || "1")));
    const start = new Date(b.start_time);
    const end = new Date(b.end_time);
    end.setDate(end.getDate() + days);
    const res = await fetch(`${API_URL}/bookings/${b.id}/schedule`, {
      method: "PATCH",
      headers: authHeaders(authUser.token),
      body: JSON.stringify({
        start_time: toLocalIso(start),
        end_time: toLocalIso(end),
        machine_id: b.machine_id,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      show(t(locale, "extendOk"));
      reloadMine();
    } else {
      show(formatApiError(data.detail, t(locale, "extendFail")), "error");
    }
  };

  const reportTransfer = async (bookingId: string) => {
    if (!authUser) return;
    const res = await fetch(`${API_URL}/bookings/${bookingId}/payment`, {
      method: "PATCH",
      headers: authHeaders(authUser.token),
      body: JSON.stringify({ payment_status: "TRANSFER_REPORTED" }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      show(formatApiError(data.detail, "Nie udało się zgłosić przelewu."), "error");
      return;
    }
    show("Zgłoszono przelew kaucji.", "success");
    reloadMine();
  };

  const reportExtension = async (bookingId: string) => {
    if (!authUser) return;
    const res = await fetch(`${API_URL}/bookings/${bookingId}/extension-payment`, {
      method: "PATCH",
      headers: authHeaders(authUser.token),
      body: JSON.stringify({ status: "REPORTED" }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      show(t(locale, "extensionHintReported"));
      reloadMine();
    } else {
      show(formatApiError(data.detail, t(locale, "extendFail")), "error");
    }
  };

  const reportRental = async (bookingId: string) => {
    if (!authUser) return;
    const res = await fetch(`${API_URL}/bookings/${bookingId}/rental-payment`, {
      method: "PATCH",
      headers: authHeaders(authUser.token),
      body: JSON.stringify({ status: "REPORTED" }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      show(t(locale, "rentalHintReported"));
      reloadMine();
    } else {
      show(formatApiError(data.detail, t(locale, "extendFail")), "error");
    }
  };

  const needsClientPay = (b: Booking) =>
    (b.status === "CONFIRMED" || b.status === "IN_PROGRESS" || b.status === "COMPLETED") &&
    ((!b.payment_status || b.payment_status === "AWAITING_TRANSFER") ||
      ((b.rental_due_net ?? 0) > 0 &&
        b.rental_status !== "REPORTED" &&
        b.rental_status !== "CONFIRMED") ||
      b.extension_status === "DUE");

    const payCardState = (b: Booking) => {
    if (b.deposit_settlement === "REFUNDED") return "done";
    if (b.deposit_settlement === "HELD") return "held";
    if (b.status === "CANCELLED" && b.payment_status !== "DEPOSIT_CONFIRMED") return "cancelled";
    if (b.status === "PENDING") return "pending";
    if (needsClientPay(b)) return "due";
    if (
      b.payment_status === "TRANSFER_REPORTED" ||
      b.rental_status === "REPORTED" ||
      b.extension_status === "REPORTED"
    )
      return "wait";
    return "done";
  };

  const reportOpenPayments = async (b: Booking) => {
    if (!authUser) return;
    const headers = authHeaders(authUser.token);
    try {
      if (!b.payment_status || b.payment_status === "AWAITING_TRANSFER") {
        const res = await fetch(`${API_URL}/bookings/${b.id}/payment`, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ payment_status: "TRANSFER_REPORTED" }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          show(formatApiError(data.detail, "Nie udało się zgłosić przelewu."), "error");
          return;
        }
      }
      if (
        (b.rental_due_net ?? 0) > 0 &&
        b.rental_status !== "REPORTED" &&
        b.rental_status !== "CONFIRMED"
      ) {
        const res = await fetch(`${API_URL}/bookings/${b.id}/rental-payment`, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ status: "REPORTED" }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          show(formatApiError(data.detail, t(locale, "extendFail")), "error");
          return;
        }
      }
      if (b.extension_status === "DUE") {
        const res = await fetch(`${API_URL}/bookings/${b.id}/extension-payment`, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ status: "REPORTED" }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          show(formatApiError(data.detail, t(locale, "extendFail")), "error");
          return;
        }
      }
      show(t(locale, "payCardWait"));
      reloadMine();
    } catch {
      show("Nie udało się zgłosić przelewu.", "error");
    }
  };

  const startOnlinePay = async (bookingId: string) => {
    if (!authUser) return;
    const res = await fetch(`${API_URL}/bookings/${bookingId}/online-checkout`, {
      method: "POST",
      headers: authHeaders(authUser.token),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.checkout_url) {
      show(formatApiError(data.detail, "Nie udało się otworzyć płatności online."), "error");
      return;
    }
    window.location.href = data.checkout_url;
  };

  const cancelBooking = async (bookingId: string) => {
    if (!authUser) return;
    const res = await fetch(`${API_URL}/bookings/${bookingId}/status`, {
      method: "PATCH",
      headers: authHeaders(authUser.token),
      body: JSON.stringify({ status: "CANCELLED" }),
    });
    const data = await res.json().catch(() => ({}));
    setCancelTarget(null);
    if (!res.ok) {
      show(formatApiError(data.detail, t(locale, "cancelFail")), "error");
      return;
    }
    show(t(locale, "cancelOk"), "success");
    reloadMine();
  };

  const machineName = (b: Booking) =>
    b.machine_name || machines.find((m) => m.id === b.machine_id)?.name || "Maszyna";

  const money = (n: number) => formatMoney(n, currency, eurRate);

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

      <main className="flex-1 max-w-7xl mx-auto w-full px-5 sm:px-8 py-10">
        <h1 className="text-3xl font-semibold tracking-tight text-white">
          {t(locale, "myBookings")}
        </h1>
        <p className="mt-2 text-sm text-zinc-400">{t(locale, "myBookingsSub")}</p>

        {authUser && showNextSteps && (
          <div className="mt-6 rounded-3xl border border-brand/30 bg-brand/[0.06] p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-white tracking-tight">
                  {t(locale, "nextStepsTitle")}
                </p>
                <p className="mt-1 text-xs text-zinc-400">{t(locale, "nextStepsSub")}</p>
              </div>
              <button
                type="button"
                onClick={dismissNextSteps}
                className="text-xs font-medium text-zinc-400 hover:text-white transition"
              >
                {t(locale, "nextStepsDismiss")}
              </button>
            </div>
            <ol className="mt-4 space-y-2 text-sm text-zinc-300 list-decimal list-inside">
              <li>{t(locale, "nextStep1")}</li>
              <li>
                {t(locale, "nextStep2")}
                <span className="block mt-1 text-xs text-zinc-400 list-none pl-0">
                  {t(locale, "depositInstrShort")}
                </span>
              </li>
              <li>{t(locale, "nextStep3")}</li>
            </ol>
          </div>
        )}

        {!ready ? (
          <div className="mt-10 space-y-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-16 rounded-2xl skeleton" />
            ))}
          </div>
        ) : !authUser ? (
          <div className="mt-10 rounded-3xl border border-white/[0.08] bg-[#111113] p-10 sm:p-14 text-center">
            <p className="text-lg font-semibold text-white tracking-tight">{t(locale, "loginTitle")}</p>
            <p className="mt-2 text-sm text-zinc-400 max-w-sm mx-auto">
              {t(locale, "loginBookingsHint")}
            </p>
            <button
              type="button"
              onClick={() => setShowLogin(true)}
              className="mt-6 bg-brand hover:bg-brand-soft text-black font-semibold px-6 py-3 rounded-full"
            >
              {t(locale, "login")}
            </button>
          </div>
        ) : loadError ? (
          <div className="mt-10 rounded-3xl border border-white/[0.08] bg-[#111113] p-10 text-center space-y-4">
            <p className="text-sm text-zinc-400 max-w-md mx-auto">{t(locale, "apiLoadFail")}</p>
            <button
              type="button"
              onClick={reloadMine}
              className="inline-flex bg-brand hover:bg-brand-soft text-black font-semibold px-5 py-2.5 rounded-full text-sm"
            >
              {t(locale, "apiRetry")}
            </button>
          </div>
        ) : bookings.length === 0 ? (
          <div className="mt-10 rounded-3xl border border-dashed border-white/[0.12] bg-[#111113] p-10 sm:p-14 text-center">
            <p className="text-lg font-semibold text-white tracking-tight">{t(locale, "noBookings")}</p>
            <p className="mt-2 text-sm text-zinc-400 max-w-sm mx-auto">
              <span className="text-zinc-200">{authUser.full_name}</span>{" "}
              {t(locale, "noBookingsHint")}
            </p>
            <Link
              href="/katalog"
              className="inline-flex mt-6 bg-brand hover:bg-brand-soft text-black font-semibold px-6 py-3 rounded-full text-sm"
            >
              {t(locale, "browse")} →
            </Link>
          </div>
        ) : (
          <div className="mt-8 overflow-x-auto scroll-thin">
            <table className="w-full min-w-[52rem] text-left text-sm">
              <thead className="border-b border-white/[0.08] text-zinc-500 text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="pb-3 pl-3 font-medium">{t(locale, "colMachine")}</th>
                  <th className="pb-3 font-medium">{t(locale, "colTerm")}</th>
                  <th className="pb-3 font-medium">{t(locale, "colOperator")}</th>
                  <th className="pb-3 font-medium">{t(locale, "colDelivery")}</th>
                  <th className="pb-3 font-medium">{t(locale, "colNet")}</th>
                  <th className="pb-3 pr-4 font-medium">{t(locale, "colStatus")}</th>
                  <th className="pb-3 pl-4 pr-3 font-medium text-right">{t(locale, "colActions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {bookings.map((b) => {
                  const st = statusMeta(b.status, locale);
                  const m = machines.find((x) => x.id === b.machine_id);
                  return (
                    <Fragment key={b.id}>
                    <tr className="hover:bg-white/[0.02]">
                      <td className="py-4 pl-3 pr-3 align-middle">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-12 h-12 rounded-xl overflow-hidden bg-[#1a1a1c] shrink-0 border border-white/[0.06]">
                            <img
                              src={
                                b.image_url ||
                                (m ? machineImageUrl(m) : machineImageUrl({
                                  name: b.machine_name || "",
                                  category: b.machine_category || "",
                                  image_url: b.image_url,
                                }))
                              }
                              alt=""
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div className="min-w-0">
                            <p className="text-white text-sm font-medium truncate">{machineName(b)}</p>
                            <p className="text-[11px] text-zinc-500 mt-0.5 truncate">
                              {b.organization_name ||
                                (m ? resolveMachineVendor(m).shortName : null) ||
                                "—"}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-4 pr-3 align-middle text-xs text-zinc-300">
                        <div>
                          {new Date(b.start_time).toLocaleString("pl-PL", {
                            day: "2-digit",
                            month: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </div>
                        <div className="text-zinc-500">
                          →{" "}
                          {new Date(b.end_time).toLocaleString("pl-PL", {
                            day: "2-digit",
                            month: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </div>
                      </td>
                      <td className="py-4 pr-3 align-middle text-xs text-zinc-300">
                        {b.operator_name || "—"}
                      </td>
                      <td
                        className="py-4 pr-3 align-middle text-xs text-zinc-300 max-w-[12rem] truncate"
                          title={b.delivery_address || t(locale, "pickupAtBase")}
>
                          {b.delivery_address || t(locale, "pickupAtBase")}
                      </td>
                      <td className="py-4 pr-3 align-middle font-semibold tabular-nums">
                        {money(b.total_price_net)}
                      </td>
                      <td className="py-4 pr-6 align-middle">
                        <div className="flex flex-col gap-1.5 items-start">
                          <span className={`px-2.5 py-1 rounded-full text-[11px] ${st.cls}`}>
                            {st.label}
                          </span>

                                                    {(() => {
                            const state = payCardState(b);
                            const showPayInfo =
                              state === "pending" ||
                              state === "due" ||
                              state === "wait" ||
                              (b.deposit_required ?? 0) > 0 ||
                              (b.rental_due_net ?? 0) > 0 ||
                              !!b.invoice_number;
                            if (!showPayInfo) return null;
                            return (
                              <div className="mt-1 w-full max-w-[16rem] rounded-2xl border border-white/[0.08] bg-white/[0.03] p-3 text-[11px] text-zinc-400 space-y-2">
                                <p className="text-xs font-medium text-white">
                                  {state === "pending"
                                    ? t(locale, "payCardPending")
                                    : state === "due"
                                    ? t(locale, "payCardDue")
                                    : state === "wait"
                                      ? t(locale, "payCardWait")
                                      : state === "held"
                                        ? t(locale, "depositSettleHeld")
                                        : state === "cancelled"
                                          ? statusMeta("CANCELLED", locale).label
                                          : b.deposit_settlement === "REFUNDED"
                                            ? t(locale, "depositSettleRefunded")
                                            : t(locale, "payCardDone")}
                                </p>
                                {state === "pending" ? null : (
                                  <>
                                    {b.deposit_payee && (
                                      <p>
                                        {t(locale, "depositPayTo")}:{" "}
                                        <span className="text-zinc-200">{b.deposit_payee}</span>
                                      </p>
                                    )}
                                    {b.deposit_iban && (
                                      <button
                                        type="button"
                                        className="block text-left tabular-nums text-brand hover:text-brand-soft break-all"
                                        onClick={() => {
                                          navigator.clipboard?.writeText(b.deposit_iban || "");
                                          show(t(locale, "depositCopyIban"), "info");
                                        }}
                                      >
                                        {b.deposit_iban}
                                      </button>
                                    )}
                                  </>
                                )}

                                {(b.deposit_required ?? 0) > 0 && (
                                  <p>
                                    {t(locale, "depositAmount")}:{" "}
                                    <span className="tabular-nums text-zinc-200">
                                      {money(b.deposit_required || 0)}
                                    </span>
                                    {" · "}
                                    {b.payment_status === "DEPOSIT_CONFIRMED"
                                      ? t(locale, "payLineDone")
                                      : b.payment_status === "TRANSFER_REPORTED"
                                        ? t(locale, "payLineWait")
                                        : t(locale, "payLineOpen")}
                                    {b.status !== "PENDING" &&
                                      b.deposit_transfer_title &&
                                      b.payment_status !== "DEPOSIT_CONFIRMED" && (
                                        <>
                                          {" · "}
                                          <button
                                            type="button"
                                            className="text-brand hover:text-brand-soft"
                                            onClick={() => {
                                              navigator.clipboard?.writeText(
                                                b.deposit_transfer_title || ""
                                              );
                                              show(t(locale, "depositCopyHint"), "info");
                                            }}
                                          >
                                            {b.deposit_transfer_title}
                                          </button>
                                        </>
                                      )}
                                  </p>
                                )}

                                {(b.rental_due_net ?? 0) > 0 && b.status !== "CANCELLED" && (
                                  <p>
                                    {t(locale, "rentalDue")}:{" "}
                                    <span className="tabular-nums text-zinc-200">
                                      {money(b.rental_due_net || 0)}
                                    </span>
                                    {" · "}
                                    {b.rental_status === "CONFIRMED"
                                      ? t(locale, "payLineDone")
                                      : b.rental_status === "REPORTED"
                                        ? t(locale, "payLineWait")
                                        : t(locale, "payLineOpen")}
                                    {b.status !== "PENDING" &&
                                      b.rental_transfer_title &&
                                      b.rental_status !== "CONFIRMED" && (
                                        <>
                                          {" · "}
                                          <button
                                            type="button"
                                            className="text-brand hover:text-brand-soft"
                                            onClick={() => {
                                              navigator.clipboard?.writeText(
                                                b.rental_transfer_title || ""
                                              );
                                              show(t(locale, "depositCopyHint"), "info");
                                            }}
                                          >
                                            {b.rental_transfer_title}
                                          </button>
                                        </>
                                      )}
                                  </p>
                                )}

                                {(b.extension_due_net ?? 0) > 0 && (
                                  <p>
                                    {t(locale, "extensionDue")}:{" "}
                                    <span className="tabular-nums text-zinc-200">
                                      {money(b.extension_due_net || 0)}
                                    </span>
                                    {" · "}
                                    {b.extension_status === "REPORTED"
                                      ? t(locale, "payLineWait")
                                      : t(locale, "payLineOpen")}
                                    {b.extension_transfer_title && (
                                      <>
                                        {" · "}
                                        <button
                                          type="button"
                                          className="text-brand hover:text-brand-soft"
                                          onClick={() => {
                                            navigator.clipboard?.writeText(
                                              b.extension_transfer_title || ""
                                            );
                                            show(t(locale, "depositCopyHint"), "info");
                                          }}
                                        >
                                          {b.extension_transfer_title}
                                        </button>
                                      </>
                                    )}
                                  </p>
                                )}
                                {b.invoice_number && (
                                  <p>
                                    {b.invoice_status === "ISSUED"
                                      ? t(locale, "invoiceIssued")
                                      : b.invoice_status === "CORRECTED"
                                        ? t(locale, "invoiceCorrected")
                                        : t(locale, "invoiceDraft")}
                                    {": "}
                                    <span className="text-zinc-200">{b.invoice_number}</span>
                                    {" · "}
                                    <span className="tabular-nums text-zinc-200">
                                      {money(b.invoice_amount_net || 0)}
                                    </span>
                                  </p>
                                )}
                                {(b.status === "COMPLETED" || b.status === "CANCELLED") &&
                                  b.payment_status === "DEPOSIT_CONFIRMED" &&
                                  !b.deposit_settlement && (
                                    <p>{t(locale, "depositSettlePending")}</p>
                                  )}
                              </div>
                            );
                          })()}
                        </div>
                      </td>
                      <td className="py-4 pl-4 pr-3 align-middle text-right">
                        <div className="flex flex-col items-end gap-1.5">
                          {needsClientPay(b) && (
                            <button
                              type="button"
                              onClick={() => reportOpenPayments(b)}
                              className="inline-flex items-center text-xs font-medium border border-brand/40 text-brand hover:bg-brand hover:text-black px-3 py-1.5 rounded-full transition"
                            >
                              {t(locale, "payReportAll")}
                            </button>
                          )}
                          {onlinePay && needsClientPay(b) && (
                            <button
                              type="button"
                              onClick={() => startOnlinePay(b.id)}
                              className="inline-flex items-center text-xs font-medium bg-brand text-black hover:bg-brand-soft px-3 py-1.5 rounded-full transition"
                            >
                              {t(locale, "payOnline")}
                            </button>
                          )}
                          <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                            {(b.status === "CONFIRMED" || b.status === "IN_PROGRESS") && (
                              <>
                                <div className="w-[6.75rem] shrink-0">
                                  <SoftSelect
                                    size="sm"
                                    value={extendDays[b.id] || "1"}
                                    onChange={(v) =>
                                      setExtendDays((prev) => ({ ...prev, [b.id]: v }))
                                    }
                                    options={[1, 2, 3, 4, 5, 6, 7].map((n) => ({
                                      value: String(n),
                                      label:
                                        n === 1
                                          ? t(locale, "day1")
                                          : t(locale, "dayN").replace("{n}", String(n)),
                                    }))}
                                    ariaLabel={t(locale, "extendByDays")}
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => extendByDays(b)}
                                  className="inline-flex items-center text-xs font-medium border border-brand/40 text-brand hover:bg-brand hover:text-black px-3 py-1.5 rounded-full transition"
                                >
                                  {t(locale, "extendOneDay")}
                                </button>
                              </>
                            )}

                            {(b.status === "CONFIRMED" || b.status === "PENDING") && (
                              <button
                                type="button"
                                onClick={() => setCancelTarget(b)}
                                className="inline-flex items-center text-xs font-medium border border-rose-500/40 text-rose-300 hover:bg-rose-400 hover:text-black px-3 py-1.5 rounded-full transition"
                              >
                                {t(locale, "cancelBooking")}
                              </button>
                            )}
                            
                            <button
                              type="button"
                              onClick={() => setThreadBooking(b)}
                              className={`inline-flex items-center text-xs font-medium border px-3 py-1.5 rounded-full transition ${
                                (b.unread_count || 0) > 0
                                  ? "border-brand/50 text-brand hover:bg-brand hover:text-black"
                                  : "border-white/15 text-zinc-300 hover:bg-white hover:text-black"
                              }`}
                            >
                              {b.dispute_status === "OPEN"
                                ? t(locale, "disputeButton")
                                : t(locale, "chatButton")}
                              {(b.unread_count || 0) > 0 ? ` · ${b.unread_count}` : ""}
                            </button>

                            <a
                              href={`${API_URL}/bookings/${b.id}/pdf`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs font-medium bg-white/[0.08] hover:bg-white hover:text-black border border-white/[0.12] px-3 py-1.5 rounded-full transition"
                            >
                              <FileIcon className="w-3.5 h-3.5" /> PDF
                            </a>
                            {b.invoice_number && (
                              <a
                                href={`${API_URL}/bookings/${b.id}/invoice-pdf`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center text-xs font-medium border border-white/15 text-zinc-200 hover:bg-white hover:text-black px-3 py-1.5 rounded-full transition"
                              >
                                {t(locale, "invoicePdf")}
                              </a>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                    {b.status === "COMPLETED" && (
                      <tr>
                        <td colSpan={7} className="px-3 pb-5">
                          <div className="rounded-2xl border border-white/[0.08] bg-[#111113] p-4 sm:p-5">
                            {b.review_rating ? (
                              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                                <div>
                                  <p className="text-xs text-zinc-500">{t(locale, "reviewDone")}</p>
                                  <div className="mt-1 flex items-center gap-2">
                                    <StarRating value={b.review_rating} size="sm" />
                                    <span className="text-sm text-white">{b.review_rating}/5</span>
                                  </div>
                                </div>
                                {b.review_comment ? (
                                  <p className="text-sm text-zinc-400 sm:border-l sm:border-white/[0.08] sm:pl-4">
                                    {b.review_comment}
                                  </p>
                                ) : null}
                              </div>
                            ) : (
                              <div className="flex flex-col lg:flex-row lg:items-end gap-4">
                                <div className="min-w-[16rem]">
                                  <p className="text-sm font-medium text-white">{t(locale, "reviewTitle")}</p>
                                  <p className="mt-1 text-xs text-zinc-500">{t(locale, "reviewHint")}</p>
                                  <div className="mt-3">
                                    <StarRating
                                      value={reviewRating[b.id] || 0}
                                      onChange={(n) =>
                                        setReviewRating((prev) => ({ ...prev, [b.id]: n }))
                                      }
                                      onHover={(n) =>
                                        setReviewHover((prev) => ({ ...prev, [b.id]: n }))
                                      }
                                    />
                                  </div>
                                  <p className="mt-2 text-xs text-zinc-400">
                                    {(() => {
                                      const shown = reviewHover[b.id] || reviewRating[b.id] || 0;
                                      if (!shown) return t(locale, "reviewPick");
                                      return t(
                                        locale,
                                        (`reviewStar${shown}` as
                                          | "reviewStar1"
                                          | "reviewStar2"
                                          | "reviewStar3"
                                          | "reviewStar4"
                                          | "reviewStar5")
                                      );
                                    })()}
                                  </p>
                                </div>
                                <label className="block flex-1">
                                  <textarea
                                    value={reviewComment[b.id] || ""}
                                    onChange={(e) =>
                                      setReviewComment((prev) => ({
                                        ...prev,
                                        [b.id]: e.target.value.slice(0, 500),
                                      }))
                                    }
                                    placeholder={t(locale, "reviewPlaceholder")}
                                    rows={3}
                                    className="w-full resize-none rounded-2xl bg-panel-2 border border-white/[0.1] focus:border-brand/60 px-4 py-3 text-sm text-white outline-none"
                                  />
                                </label>
                                <button
                                  type="button"
                                  disabled={!reviewRating[b.id]}
                                  onClick={() => sendReview(b.id)}
                                  className="inline-flex justify-center bg-brand hover:bg-brand-soft disabled:opacity-40 disabled:hover:bg-brand text-black font-semibold px-5 py-2.5 rounded-full text-sm"
                                >
                                  {t(locale, "reviewSend")}
                                </button>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>

      <SiteFooter locale={locale} />
        <Toast flash={flash} onClose={clear} />
        {cancelTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-5">
            <button
              type="button"
              aria-label="Zamknij"
              className="absolute inset-0 bg-black/70 backdrop-blur-sm"
              onClick={() => setCancelTarget(null)}
            />
            <div className="relative w-full max-w-sm rounded-3xl border border-white/[0.1] bg-[#121214] p-6 shadow-2xl shadow-black/60">
              <p className="text-[11px] uppercase tracking-wide text-zinc-500">
                {t(locale, "cancelModalEyebrow")}
              </p>
              <h3 className="mt-2 text-lg font-semibold text-white leading-snug">
                {t(locale, "cancelConfirm")}
              </h3>
              <p className="mt-1 text-sm text-zinc-300">
                {machineName(cancelTarget)}
              </p>
              <p className="mt-2 text-sm text-zinc-400">
                {t(locale, "cancelModalBody")}
              </p>
              <div className="mt-5 flex gap-2">
                <button
                  type="button"
                  onClick={() => setCancelTarget(null)}
                  className="flex-1 border border-white/15 text-zinc-300 font-medium rounded-full py-3 text-sm hover:bg-white/[0.06] transition"
                >
                  {t(locale, "cancelModalKeep")}
                </button>
                <button
                  type="button"
                  onClick={() => cancelBooking(cancelTarget.id)}
                  className="flex-[1.2] bg-rose-500 hover:bg-rose-400 text-white font-semibold rounded-full py-3 text-sm transition"
                >
                  {t(locale, "cancelModalConfirm")}
                </button>
              </div>
            </div>
          </div>
        )}
        {threadBooking && authUser && (
          <BookingThread
            bookingId={threadBooking.id}
            machineName={threadBooking.machine_name || ""}
            counterpart={threadBooking.organization_name || ""}
            bookingStatus={threadBooking.status}
            token={authUser.token}
            locale={locale}
            onClose={() => setThreadBooking(null)}
            onChanged={reloadMine}
          />
        )}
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

export default function MyBookingsPageWrapper() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#09090b] text-zinc-400 flex items-center justify-center text-sm">
          Ładowanie…
        </div>
      }
    >
      <MyBookingsPage />
    </Suspense>
  );
}