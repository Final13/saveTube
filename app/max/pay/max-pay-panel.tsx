"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import AuthForm from "@/components/auth-form";
import PremiumModal from "@/components/premium-modal";
import type { PaymentProvider } from "@/lib/settings-store";

export default function MaxPayPanel({
  needsAuth,
  linked,
  sessionEmail,
  provider,
}: {
  needsAuth: boolean;
  linked: boolean;
  sessionEmail: string | null;
  provider: PaymentProvider;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  if (needsAuth) {
    return <AuthForm onSuccess={() => router.refresh()} />;
  }
  if (!linked || !sessionEmail) {
    return (
      <p className="text-zinc-600 dark:text-zinc-400">
        Этот аккаунт SaveTube ещё не привязан к MAX. Откройте бота, выполните /start и перейдите по
        его одноразовой ссылке привязки.
      </p>
    );
  }

  return (
    <>
      <div className="space-y-4">
        <p className="text-zinc-600 dark:text-zinc-400">
          Подписка будет оформлена на <span className="font-medium text-zinc-900 dark:text-zinc-100">{sessionEmail}</span>.
          После оплаты можно сразу возвращаться в чат MAX.
        </p>
        <button
          onClick={() => setOpen(true)}
          className="flex h-12 w-full items-center justify-center rounded-lg bg-sky-600 px-6 font-semibold text-white transition hover:bg-sky-700"
        >
          Выбрать подписку
        </button>
      </div>
      <PremiumModal
        open={open}
        sessionEmail={sessionEmail}
        provider={provider}
        onClose={() => setOpen(false)}
        onActivated={() => window.dispatchEvent(new Event("premium-activated"))}
      />
    </>
  );
}
