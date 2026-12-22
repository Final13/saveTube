"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import LegalAgreementContent from "@/components/legal-agreement-content";
import LegalPrivacyContent from "@/components/legal-privacy-content";
import AuthForm from "@/components/auth-form";
import PremiumModal from "@/components/premium-modal";
import MaxAppStartParam from "@/components/max-app-start-param";
import { RATES } from "@/lib/rates";
import { MAX_CONSENT_TEXT } from "@/lib/max/terms";
import type { PaymentProvider } from "@/lib/settings-store";

type DocumentId = "agreement" | "privacy";

interface LinkResponse {
  email?: string | null;
  active?: boolean;
  accepted?: boolean;
  message?: string;
}

export default function MaxAppHome({
  sessionEmail,
  active: initialActive,
  provider,
  documentId,
}: {
  sessionEmail: string | null;
  active: boolean;
  provider: PaymentProvider;
  documentId?: DocumentId;
}) {
  const [email, setEmail] = useState(sessionEmail);
  const [active, setActive] = useState(initialActive);
  const [accepted, setAccepted] = useState<boolean | null>(null);
  const [linkLoading, setLinkLoading] = useState(!sessionEmail && !documentId);
  const [error, setError] = useState("");
  const [initData, setInitData] = useState("");
  const [payOpen, setPayOpen] = useState(false);

  async function linkAccount(data: string): Promise<boolean> {
    const resolvedData =
      data ||
      (window as unknown as { WebApp?: { initData?: string } }).WebApp?.initData ||
      "";
    if (!resolvedData) {
      setLinkLoading(false);
      setError("Запуск из MAX не подтверждён. Откройте мини-приложение через чат-бота.");
      return false;
    }
    setLinkLoading(true);
    setError("");
    try {
      const response = await fetch("/api/max/webapp/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: resolvedData }),
      });
      const body = (await response.json().catch(() => null)) as LinkResponse | null;
      if (!response.ok) throw new Error(body?.message || "Не удалось подтвердить аккаунт MAX.");
      setEmail(body?.email || null);
      setActive(body?.active === true);
      setAccepted(body?.accepted === true);
      return true;
    } catch (cause) {
      setError(
        cause instanceof TypeError
          ? "Проверьте интернет-соединение и попробуйте ещё раз."
          : cause instanceof Error
            ? cause.message
            : "Не удалось подтвердить аккаунт MAX. Повторите попытку.",
      );
      return false;
    } finally {
      setLinkLoading(false);
    }
  }

  useEffect(() => {
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      const webApp = (window as unknown as { WebApp?: { initData?: string } }).WebApp;
      const data = webApp?.initData;
      if (data) {
        setInitData(data);
        void linkAccount(data);
        window.clearInterval(timer);
      } else if (attempts >= 100) {
        setLinkLoading(false);
        window.clearInterval(timer);
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, []);

  async function acceptTerms() {
    setError("");
    try {
      const response = await fetch("/api/max/webapp/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData }),
      });
      const body = (await response.json().catch(() => null)) as { message?: string } | null;
      if (!response.ok) throw new Error(body?.message || "Не удалось сохранить согласие.");
      setAccepted(true);
    } catch (cause) {
      setError(
        cause instanceof TypeError
          ? "Проверьте интернет-соединение и попробуйте ещё раз."
          : cause instanceof Error
            ? cause.message
            : "Не удалось сохранить согласие.",
      );
    }
  }

  function openPayment() {
    if (!email || accepted === false) return;
    setPayOpen(true);
  }

  return (
    <>
      <MaxAppStartParam documentId={documentId} />
      <div className="max-app-topbar">
        <Link href="/max/app" className="max-app-brand">
          SaveTube
        </Link>
        <Link
          href="/max/app"
          className={`max-app-account ${!documentId ? "max-app-account-active" : ""}`}
        >
          Аккаунт
        </Link>
      </div>

      {documentId ? (
        <div className="max-app-document">
          {documentId === "privacy" ? <LegalPrivacyContent /> : <LegalAgreementContent />}
        </div>
      ) : (
        <div className="space-y-5 py-4">
          {error && (
            <p className="rounded-xl border border-amber-800 bg-amber-950/30 p-4 text-sm text-amber-300">
              {error}
            </p>
          )}

          {accepted === false ? (
            <section className="rounded-2xl border border-zinc-800 bg-zinc-900 p-5">
              <h1 className="text-xl font-bold text-zinc-100">Добро пожаловать!</h1>
              <p className="mt-3 text-sm leading-6 text-zinc-400">
                {MAX_CONSENT_TEXT}
              </p>
              <button
                onClick={() => void acceptTerms()}
                disabled={!initData}
                className="mt-4 flex h-11 w-full items-center justify-center rounded-lg bg-sky-600 px-6 font-semibold text-white transition hover:bg-sky-700 disabled:opacity-50"
              >
                Принять и начать
              </button>
            </section>
          ) : (
            <>
              <section>
                <h1 className="text-xl font-bold text-zinc-100">
                  {email ? "Аккаунт SaveTube" : "Вход в SaveTube"}
                </h1>
                {email ? (
                  <div className="mt-3 rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
                    <p className="break-all text-sm text-zinc-400">{email}</p>
                    <p className={`mt-2 text-sm font-semibold ${active ? "text-emerald-400" : "text-amber-400"}`}>
                      {active ? "Подписка активна" : "Активной подписки нет"}
                    </p>
                  </div>
                ) : linkLoading ? (
                  <p className="mt-3 text-sm text-zinc-400">Проверяем вход в MAX…</p>
                ) : (
                  <div className="mt-3 rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
                    <AuthForm
                      onSuccess={async () => {
                        const linkedOk = await linkAccount(initData);
                        if (!linkedOk) {
                          const me = await fetch("/api/auth/me").then(
                            (response) => response.json().catch(() => null) as Promise<{ email?: string } | null>,
                          );
                          if (me?.email) setEmail(me.email);
                        }
                      }}
                    />
                  </div>
                )}
              </section>

              <section id="rates" className="scroll-mt-4">
                <div className="flex items-end justify-between gap-3">
                  <h2 className="text-lg font-bold text-zinc-100">Тарифы</h2>
                  {active && <span className="text-sm text-zinc-500">Можно продлить</span>}
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-3">
                  {RATES.filter((rate) => !rate.hidden).map((rate, index) => (
                    <button
                      key={rate.title}
                      onClick={() => void openPayment()}
                      disabled={!email || linkLoading}
                      className="rounded-xl border border-zinc-800 bg-zinc-900 p-3 text-left transition hover:border-sky-500 disabled:opacity-50"
                    >
                      <span className="block text-lg font-bold text-sky-400">
                        {rate.priceRub} ₽
                      </span>
                      <span className="block text-sm text-zinc-400">{rate.title}</span>
                      <span className="mt-1 block text-xs text-zinc-400">Тариф {index + 1}</span>
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => void openPayment()}
                  disabled={!email || linkLoading}
                  className="mt-3 flex h-11 w-full items-center justify-center rounded-lg bg-sky-600 px-6 font-semibold text-white transition hover:bg-sky-700 disabled:opacity-50"
                >
                  {active ? "Продлить или сменить тариф" : "Выбрать подписку"}
                </button>
                <p className="mt-2 text-xs leading-5 text-zinc-400">
                  Одна подписка действует на сайте, в миниаппе и в чат-боте MAX.
                </p>
              </section>
            </>
          )}
        </div>
      )}

      <nav className="max-app-legal" aria-label="Документы">
        <Link href="/max/app?doc=agreement">Пользовательское соглашение</Link>
        <Link href="/max/app?doc=privacy">Политика конфиденциальности</Link>
      </nav>

      <PremiumModal
        open={payOpen}
        sessionEmail={email}
        provider={provider}
        onClose={() => setPayOpen(false)}
        onActivated={() => {
          setActive(true);
          window.dispatchEvent(new Event("premium-activated"));
        }}
      />
    </>
  );
}
