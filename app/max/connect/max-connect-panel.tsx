"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import AuthForm from "@/components/auth-form";

export default function MaxConnectPanel({
  ticket,
  initiallyVerified,
  initialEmail,
}: {
  ticket: string;
  initiallyVerified: boolean;
  initialEmail: string | null;
}) {
  const [verified, setVerified] = useState(initiallyVerified);
  const [email, setEmail] = useState(initialEmail);
  const [active, setActive] = useState(false);
  const [linked, setLinked] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function connect() {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/max/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.message || "Не удалось привязать аккаунт.");
      setEmail(String(body.email));
      setActive(body.active === true);
      setLinked(true);
    } catch (cause) {
      if (cause instanceof TypeError) {
        setError("Проверьте интернет-соединение и попробуйте ещё раз.");
      } else {
        setError(cause instanceof Error ? cause.message : "Не удалось привязать аккаунт.");
      }
    } finally {
      setLoading(false);
    }
  }

  if (linked) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300">
          <p className="font-semibold">Аккаунт привязан к MAX</p>
          <p className="mt-1 text-sm">{email}</p>
          <p className="mt-2 text-sm">
            {active ? "Подписка активна — можно отправлять боту ссылки." : "Подписка пока не активна."}
          </p>
        </div>
        {!active && (
          <a
            href="/max/pay"
            className="flex h-12 items-center justify-center rounded-lg bg-sky-600 px-6 font-semibold text-white transition hover:bg-sky-700"
          >
            Выбрать подписку
          </a>
        )}
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Вернитесь в чат с ботом и отправьте ссылку на видео RuTube.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!verified ? (
        <AuthForm
          onSuccess={async () => {
            setVerified(true);
            await connect();
          }}
        />
      ) : (
        <>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Аккаунт <span className="font-medium text-zinc-900 dark:text-zinc-100">{email}</span> будет
            привязан к вашему профилю MAX.
          </p>
          <button
            onClick={() => void connect()}
            disabled={loading}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-sky-600 px-6 font-semibold text-white transition hover:bg-sky-700 disabled:opacity-60"
          >
            {loading && <Loader2 className="size-5 animate-spin" />}
            Привязать аккаунт
          </button>
        </>
      )}
      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
