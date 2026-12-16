import type { Metadata } from "next";
import { getSession } from "@/lib/auth/session";
import { findUserById } from "@/lib/auth/user-store";
import { findMaxIdentityByAppUser } from "@/lib/max/identity-store";
import { getPaymentProvider } from "@/lib/settings-store";
import { RATES } from "@/lib/rates";
import MaxPayPanel from "./max-pay-panel";

export const metadata: Metadata = {
  title: "Подписка SaveTube для MAX",
  robots: { index: false, follow: false },
};

export default async function MaxPayPage() {
  const session = await getSession();
  const user = session.userId && !session.auto ? await findUserById(session.userId) : null;
  const verified = Boolean(user && session.email && user.email === session.email.toLowerCase());
  const identity = verified && user ? await findMaxIdentityByAppUser(user.id) : null;
  const provider = await getPaymentProvider();

  return (
    <div className="mx-auto max-w-xl py-10">
      <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">Подписка для бота MAX</h1>
      <p className="mt-3 text-zinc-600 dark:text-zinc-400">
        Используются обычные тарифы SaveTube: {RATES.map((rate) => `${rate.priceRub} ₽ / ${rate.title}`).join(", ")}.
        Скачивание на сайте и в боте работает по одной подписке.
      </p>
      <div className="mt-6 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        <MaxPayPanel
          needsAuth={!verified}
          linked={Boolean(identity)}
          sessionEmail={verified ? (user?.email ?? null) : null}
          provider={provider}
        />
      </div>
    </div>
  );
}
