"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import LegalAgreementContent from "@/components/legal-agreement-content";
import LegalPrivacyContent from "@/components/legal-privacy-content";
import AuthForm from "@/components/auth-form";
import PremiumModal from "@/components/premium-modal";
import MaxAppStartParam from "@/components/max-app-start-param";
import { RATES } from "@/lib/rates";
import type { PaymentProvider } from "@/lib/settings-store";

type DocumentId = "agreement" | "privacy";

interface LinkResponse {
  email?: string;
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
  const [linkLoading, setLinkLoading] = useState(false);
  const [error, setError] = useState("");
  const [initData, setInitData] = useState("");
  const [payOpen, setPayOpen] = useState(false);

  async function linkAccount(data: string): Promise<boolean> {
    const resolvedData =
      data ||
      (window as unknown as { WebApp?: { initData?: string } }).WebApp?.initData ||
      "";
    if (!resolvedData) {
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
      setEmail(String(body?.email ?? ""));
      setActive(body?.active === true);
      setAccepted(body?.accepted === true);
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Не удалось подтвердить аккаунт MAX. Повторите попытку.",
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
        if (sessionEmail) void linkAccount(data);
        window.clearInterval(timer);
      } else if (attempts >= 100) {
        window.clearInterval(timer);
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [sessionEmail]);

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
      setError(cause instanceof Error ? cause.message : "Не удалось сохранить согласие.");
    }
  }

  function openPayment() {
    if (!email || accepted === false) return;
    setPayOpen(true);
  }

  return (
    <>
      {documentId && <MaxAppStartParam documentId={documentId} />}
      <div className="max-app-topbar">
        <Link href="/max/app" className="max-app-brand">
          SaveTube
        </Link>
        <Link href="https://max.ru/id511004795744_2_bot" className="text-sm">
          Вернуться в чат
        </Link>
      </div>
      <nav className="max-app-tabs" aria-label="Разделы SaveTube">
        <Link href="/max/app" className={`max-app-tab ${!documentId ? "max-app-tab-active" : ""}`}>
          Аккаунт
        </Link>
        <Link href="/max/app#rates" className="max-app-tab">
          Тарифы
        </Link>
        <Link
          href="/max/app?doc=agreement"
          className={`max-app-tab ${documentId === "agreement" ? "max-app-tab-active" : ""}`}
        >
          Соглашение
        </Link>
        <Link
          href="/max/app?doc=privacy"
          className={`max-app-tab ${documentId === "privacy" ? "max-app-tab-active" : ""}`}
        >
          Конфиденциальность
        </Link>
      </nav>

      {documentId ? (
        documentId === "privacy" ? <LegalPrivacyContent /> : <LegalAgreementContent />
      ) : (
        <div className="space-y-6 py-6">
          {error && (
            <p className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
              {error}
            </p>
          )}

          {accepted === false ? (
            <section className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
              <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">Добро пожаловать!</h1>
              <p className="mt-3 text-sm leading-6 text-zinc-600 dark:text-zinc-400">
                Бот скачивает видео по ссылке. Нажимая «Принять и начать», вы соглашаетесь с офертой и политикой обработки данных.
              </p>
              <div className="mt-4 flex flex-wrap gap-2 text-sm">
                <Link href="/max/app?doc=agreement" className="max-app-tab">
                  Соглашение
                </Link>
                <Link href="/max/app?doc=privacy" className="max-app-tab">
                  Конфиденциальность
                </Link>
              </div>
              <button
                onClick={() => void acceptTerms()}
                disabled={!initData}
                className="mt-4 flex h-12 w-full items-center justify-center rounded-lg bg-sky-600 px-6 font-semibold text-white transition hover:bg-sky-700 disabled:opacity-50"
              >
                Принять и начать
              </button>
            </section>
          ) : (
            <>
              <section>
                <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">
                  {email ? "Аккаунт SaveTube" : "Вход в SaveTube"}
                </h1>
                {email ? (
                  <div className="mt-4 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
                    <p className="break-all text-sm text-zinc-600 dark:text-zinc-400">{email}</p>
                    <p className={`mt-2 text-sm font-semibold ${active ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}>
                      {active ? "Подписка активна" : "Активной подписки нет"}
                    </p>
                    {linkLoading && <p className="mt-2 text-sm text-zinc-500">Проверяем связь с MAX…</p>}
                  </div>
                ) : (
                  <div className="mt-4 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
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
                  <h2 className="text-xl font-bold text-zinc-900 dark:text-zinc-100">Тарифы</h2>
                  {active && <span className="text-sm text-zinc-500">Можно продлить</span>}
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  {RATES.filter((rate) => !rate.hidden).map((rate, index) => (
                    <button
                      key={rate.title}
                      onClick={() => void openPayment()}
                      disabled={!email || linkLoading}
                      className="rounded-xl border border-zinc-200 bg-white p-4 text-left transition hover:border-sky-500 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-sky-500 disabled:opacity-50"
                    >
                      <span className="block text-xl font-bold text-sky-700 dark:text-sky-400">
                        {rate.priceRub} ₽
                      </span>
                      <span className="mt-1 block text-sm text-zinc-500 dark:text-zinc-400">
                        {rate.title}
                      </span>
                      <span className="mt-2 block text-xs text-zinc-400">Тариф {index + 1}</span>
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => void openPayment()}
                  disabled={!email || linkLoading}
                  className="mt-4 flex h-12 w-full items-center justify-center rounded-lg bg-sky-600 px-6 font-semibold text-white transition hover:bg-sky-700 disabled:opacity-50"
                >
                  {active ? "Продлить или сменить тариф" : "Выбрать подписку"}
                </button>
                <p className="mt-2 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
                  Одна подписка действует на сайте, в миниаппе и в чат-боте MAX.
                </p>
              </section>
            </>
          )}
        </div>
      )}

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
