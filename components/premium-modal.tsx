"use client";

import { useEffect, useRef, useState } from "react";
import { Ban, Gauge, Loader2, MonitorPlay, MonitorSmartphone, X, Zap } from "lucide-react";
import { RATES } from "@/lib/rates";
import type { YookassaPaymentMethod } from "@/lib/payment-methods";
import type { PaymentProvider } from "@/lib/settings-store";
import SpeedoIcon from "@/components/speedo-icon";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const POLL_INTERVAL_MS = 5000;
const POLL_MAX_ATTEMPTS = 25; // ~2 минуты ожидания оплаты

// При открытии модалки по умолчанию выбран месячный тариф
const DEFAULT_RATE_INDEX = Math.max(
  0,
  RATES.findIndex((r) => r.days === 30),
);

// Бенефиты подписки на экране тарифов
const BENEFITS = [
  { icon: MonitorPlay, text: "Скачивание в 4K-качестве" },
  { icon: Gauge, text: "Увеличенная скорость загрузки" },
  { icon: Ban, text: "Без рекламы на сайте" },
  { icon: MonitorSmartphone, text: "Работает на всех устройствах" },
  { icon: Zap, text: "Ускорение сразу после оплаты" },
];

const PAYMENT_BADGES: Array<{
  src: string;
  alt: string;
  method: YookassaPaymentMethod;
}> = [
  { src: "/payments/card.svg", alt: "Банковская карта", method: "bank_card" },
  { src: "/payments/sbp.svg", alt: "СБП", method: "sbp" },
  { src: "/payments/tpay.svg", alt: "T-Pay", method: "tinkoff_bank" },
  { src: "/payments/sberpay.svg", alt: "SberPay", method: "sberbank" },
  { src: "/payments/umoney.svg", alt: "ЮMoney", method: "yoo_money" },
];

type Screen = "default" | "wait" | "success" | "error" | "confirm" | "confirm-success";

interface PremiumModalProps {
  open: boolean;
  initialScreen?: Screen;
  /** Email аккаунта из серверной сессии (null — не залогинен): привязка подписки, юр-строка */
  sessionEmail: string | null;
  /** Платёжный провайдер с сервера: фраза об автопродлении — только при yookassa */
  provider: PaymentProvider | null;
  onClose: () => void;
  onActivated: () => void;
}

function getEmailCookie(): string {
  if (typeof document === "undefined") return "";
  const row = document.cookie.split("; ").find((r) => r.startsWith("user_email="));
  return row ? decodeURIComponent(row.split("=")[1]) : "";
}

export default function PremiumModal({
  open,
  initialScreen = "default",
  sessionEmail,
  provider,
  onClose,
  onActivated,
}: PremiumModalProps) {
  // Компонент перемонтируется по key при каждом открытии — начальные состояния считаем на маунте
  const [screen, setScreen] = useState<Screen>(initialScreen);
  const [rateIndex, setRateIndex] = useState<number>(DEFAULT_RATE_INDEX);
  const [paymentMethod, setPaymentMethod] = useState<YookassaPaymentMethod>("bank_card");
  // Залогинен — email аккаунта (инпут = «email для чека», дефолт тот же), иначе — device-cookie
  const [email, setEmail] = useState(() => sessionEmail ?? getEmailCookie());
  const [checkEmail, setCheckEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const pollCount = useRef(0);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  // Сессия и провайдер приходят SSR-пропсами от страницы — без fetch на маунте,
  // иначе фраза об автопродлении и юр-строка вспыхивают с задержкой при каждом открытии.

  const stopPolling = () => {
    if (pollTimer.current) clearInterval(pollTimer.current);
    pollTimer.current = null;
    pollCount.current = 0;
  };

  // Чистим поллинг при размонтировании
  useEffect(() => stopPolling, []);

  const activate = (targetScreen: Screen) => {
    stopPolling();
    setScreen(targetScreen);
    onActivated();
  };

  const startPolling = (paymentId: number, userEmail: string) => {
    stopPolling();
    pollTimer.current = setInterval(async () => {
      pollCount.current++;
      if (pollCount.current > POLL_MAX_ATTEMPTS) {
        stopPolling();
        setScreen("error");
        return;
      }
      try {
        const res = await fetch(
          `/api/payment/status?payment_id=${paymentId}&email=${encodeURIComponent(userEmail)}`,
        );
        const data = await res.json();
        if (data.status) activate("success");
      } catch {
        // сеть моргнула — ждём следующий тик
      }
    }, POLL_INTERVAL_MS);
  };

  const handlePay = async () => {
    setError(null);

    let query: string;
    let bindEmail: string;
    if (sessionEmail) {
      // Привязку решает сервер по сессии; инпут — только email для чека
      const receipt = email.trim() || sessionEmail;
      if (!EMAIL_REGEX.test(receipt)) {
        setError("Пожалуйста, введите корректный E-Mail для чека");
        return;
      }
      query = `rate=${rateIndex}&receipt_email=${encodeURIComponent(receipt)}`;
      bindEmail = sessionEmail;
    } else {
      const trimmed = email.trim();
      if (!EMAIL_REGEX.test(trimmed)) {
        setError("Пожалуйста, введите корректный E-Mail адрес");
        return;
      }
      query = `email=${encodeURIComponent(trimmed)}&rate=${rateIndex}`;
      bindEmail = trimmed;
    }

    if (provider === "yookassa") query += `&method=${paymentMethod}`;

    const webApp = (window as unknown as { WebApp?: { openLink?: (url: string) => void } }).WebApp;
    const opensInMax = typeof webApp?.openLink === "function";
    const paymentWindow = opensInMax ? null : window.open("about:blank", "_blank");
    if (paymentWindow) paymentWindow.opener = null;

    setLoading(true);
    try {
      const res = await fetch(`/api/payment?${query}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Ошибка сервера, попробуйте позднее");
      if (opensInMax) {
        try {
          webApp.openLink!(String(data.url));
        } catch {
          window.location.assign(String(data.url));
          return;
        }
      } else if (paymentWindow) {
        paymentWindow.location.replace(String(data.url));
      } else {
        window.location.assign(String(data.url));
        return;
      }
      setScreen("wait");
      startPolling(data.payment_id, bindEmail);
    } catch (e) {
      paymentWindow?.close();
      setError(
        e instanceof TypeError
          ? "Проверьте интернет-соединение и попробуйте ещё раз."
          : e instanceof Error
            ? e.message
            : "Ошибка сервера, попробуйте позднее",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleCheck = async () => {
    setError(null);
    const trimmed = checkEmail.trim();
    if (!EMAIL_REGEX.test(trimmed)) {
      setError("Пожалуйста, введите корректный E-Mail адрес");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/payment/status?email=${encodeURIComponent(trimmed)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Ошибка сервера, попробуйте позднее");
      if (data.status) {
        activate("confirm-success");
      } else {
        throw new Error("На данный E-Mail не найдено активной подписки!");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка сервера, попробуйте позднее");
    } finally {
      setLoading(false);
    }
  };

  const reset = () => {
    stopPolling();
    setScreen("default");
    setRateIndex(DEFAULT_RATE_INDEX);
    setError(null);
    setCheckEmail("");
  };

  const close = () => {
    reset();
    onClose();
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/50 px-4 py-6"
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      <div className="max-h-[calc(100dvh-3rem)] w-full max-w-md space-y-3 overflow-y-auto rounded-xl bg-white p-6 shadow-xl dark:bg-zinc-900">
        <div className="flex items-start justify-between">
          <p className="flex items-center gap-2 text-lg font-semibold">
            <SpeedoIcon className="size-10 -mt-1 text-amber-500" /> Ускорить загрузку
          </p>
          <button onClick={close} aria-label="Закрыть">
            <X className="size-5 text-zinc-400 dark:text-zinc-500 transition hover:text-zinc-700" />
          </button>
        </div>

        {screen === "default" && (
          <>
            <div className="flex gap-2">
              {RATES.map((rate, i) =>
                rate.hidden ? null : (
                  <button
                    key={rate.title}
                    onClick={() => setRateIndex(i)}
                    className={`flex-1 rounded-lg border p-3 text-center transition flex flex-col ${
                      rate.oldPriceRub ? "" : "justify-center"
                    } ${
                      rateIndex === i
                        ? "border-sky-600 bg-sky-50 ring-1 ring-sky-600 dark:border-sky-500 dark:bg-sky-950 dark:ring-sky-500"
                        : "border-zinc-200 hover:border-zinc-400 dark:border-zinc-700 dark:hover:border-zinc-500"
                    }`}
                  >
                    {/* Строка скидки — только у тарифа со старой ценой;
                        у остальных цена с длительностью центрируются по вертикали */}
                    {rate.oldPriceRub ? (
                      <span className="flex h-5 items-center justify-center gap-1">
                        <span className="text-xs text-zinc-400 line-through dark:text-zinc-500">
                          {rate.oldPriceRub} ₽
                        </span>
                        <span className="rounded-full bg-amber-100 px-1.5 text-[10px] font-semibold leading-5 text-amber-700 dark:bg-amber-950 dark:text-amber-400">
                          -{Math.floor((1 - rate.priceRub / rate.oldPriceRub) * 100)}%
                        </span>
                      </span>
                    ) : null}
                    <span className="block text-xl font-bold text-sky-700 dark:text-sky-400">
                      {rate.priceRub} ₽
                    </span>
                    <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                      на {rate.title}
                    </span>
                  </button>
                ),
              )}
            </div>
            <ul className="space-y-1.5">
              {BENEFITS.map(({ icon: Icon, text }) => (
                <li
                  key={text}
                  className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300"
                >
                  <Icon className="size-4 shrink-0 text-sky-600 dark:text-sky-500" />
                  {text}
                </li>
              ))}
            </ul>
            {provider === "yookassa" && (
              <p className="text-left text-base leading-[1.6] text-zinc-500 dark:text-zinc-400">
                Автоматическое продление подписки. Можно отключить в любой момент в личном кабинете.
              </p>
            )}
            <input
              type="email"
              name="email"
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setError(null);
              }}
              placeholder={sessionEmail ? "E-Mail для чека" : "Ваш E-Mail"}
              className="h-11 w-full rounded-lg border border-zinc-300 px-4 outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 transition focus:border-sky-500 focus:ring-2 focus:ring-sky-200 dark:focus:ring-sky-800"
            />
            {sessionEmail && (
              <p className="-mt-2 text-left text-xs text-zinc-500 dark:text-zinc-400">
                На этот e-mail придёт чек.
              </p>
            )}
            {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            <div
              className="flex items-center justify-center gap-1.5"
              role="radiogroup"
              aria-label="Способ оплаты"
            >
              {PAYMENT_BADGES.map((badge) => (
                <label
                  key={badge.alt}
                  className={`min-w-0 max-w-16 flex-1 ${provider === "yookassa" && !loading ? "cursor-pointer" : ""}`}
                >
                  <input
                    type="radio"
                    name="payment-method"
                    value={badge.method}
                    checked={paymentMethod === badge.method}
                    onChange={() => setPaymentMethod(badge.method)}
                    disabled={provider !== "yookassa" || loading}
                    aria-label={badge.alt}
                    className="peer sr-only"
                  />
                  <span
                    className={`flex h-8 w-full items-center justify-center rounded-md border bg-white px-1.5 transition peer-focus-visible:ring-2 peer-focus-visible:ring-sky-200 peer-disabled:opacity-60 dark:bg-zinc-800 ${
                      provider === "yookassa" && paymentMethod === badge.method
                        ? "border-sky-600 ring-1 ring-sky-600 dark:border-sky-500 dark:ring-sky-500"
                        : "border-zinc-300 dark:border-zinc-700"
                    } ${provider === "yookassa" && !loading ? "hover:border-sky-500" : ""}`}
                  >
                    <img src={badge.src} alt={badge.alt} className="h-5 w-auto" />
                  </span>
                </label>
              ))}
            </div>
            <button
              onClick={handlePay}
              disabled={loading}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-sky-600 font-semibold text-white transition hover:bg-sky-700 disabled:opacity-60"
            >
              {loading ? <Loader2 className="size-5 animate-spin" /> : null}
              Оплатить
            </button>
            <button
              onClick={() => {
                setError(null);
                setScreen("confirm");
              }}
              className="w-full text-center text-sm text-sky-700 dark:text-sky-400 underline hover:text-sky-800 dark:hover:text-sky-300"
            >
              Я уже купил подписку
            </button>
            <p className="text-left text-xs leading-[1.6] text-zinc-500 dark:text-zinc-400">
              {/* Без сессии оплата = регистрация, с сессией — просто оплата */}
              {sessionEmail ? "Оплачивая" : "Регистрируясь"}, вы соглашаетесь с{" "}
              <a
                href="/agreement"
                target="_blank"
                rel="noreferrer"
                className="text-sky-700 transition hover:underline dark:text-sky-400"
              >
                Пользовательским соглашением
              </a>{" "}
              и подтверждаете ознакомление с{" "}
              <a
                href="/privacy-policy"
                target="_blank"
                rel="noreferrer"
                className="text-sky-700 transition hover:underline dark:text-sky-400"
              >
                Политикой конфиденциальности
              </a>
              .
            </p>
          </>
        )}

        {screen === "wait" && (
          <div className="space-y-3 text-center">
            <Loader2 className="mx-auto size-8 animate-spin text-sky-600" />
            <p className="font-semibold">Ожидаю оплату</p>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Статус оплаты проверяется каждые 5 секунд на протяжении 2-ух минут, просто подождите,
              не закрывайте окно
            </p>
          </div>
        )}

        {screen === "success" && (
          <div className="space-y-3">
            <p className="font-semibold text-green-700 dark:text-green-400">
              Оплата прошла успешно!
            </p>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Теперь Вы можете управлять потоками загрузки. Можете закрыть окно.
            </p>
          </div>
        )}

        {screen === "error" && (
          <div className="space-y-3">
            <p className="font-semibold text-red-600 dark:text-red-400">Оплата не прошла</p>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Оплата не прошла, попробуйте позже, либо если оплата все же прошла, нажмите «Я уже
              купил подписку» и проверьте свой E-Mail.
            </p>
            <button
              onClick={() => {
                setError(null);
                setScreen("confirm");
              }}
              className="w-full text-center text-sm text-sky-700 dark:text-sky-400 underline hover:text-sky-800 dark:hover:text-sky-300"
            >
              Я уже купил подписку
            </button>
          </div>
        )}

        {screen === "confirm" && (
          <>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Укажите E-Mail который вы указывали при оплате, и нажмите «Проверить»
            </p>
            <input
              type="email"
              name="email"
              autoComplete="email"
              value={checkEmail}
              onChange={(e) => {
                setCheckEmail(e.target.value);
                setError(null);
              }}
              placeholder="Ваш E-Mail"
              className="h-11 w-full rounded-lg border border-zinc-300 px-4 outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 transition focus:border-sky-500 focus:ring-2 focus:ring-sky-200 dark:focus:ring-sky-800"
            />
            {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            <button
              onClick={handleCheck}
              disabled={!checkEmail.trim() || loading}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-sky-600 font-semibold text-white transition hover:bg-sky-700 disabled:opacity-60"
            >
              {loading ? <Loader2 className="size-5 animate-spin" /> : null}
              Проверить
            </button>
            <button
              onClick={() => {
                setError(null);
                setScreen("default");
              }}
              className="w-full text-center text-sm text-zinc-500 underline hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-300"
            >
              Назад к тарифам
            </button>
          </>
        )}

        {screen === "confirm-success" && (
          <div className="space-y-3">
            <p className="font-semibold text-green-700 dark:text-green-400">
              Подписка активирована!
            </p>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Теперь Вы можете управлять потоками загрузки. Можете закрыть окно.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
