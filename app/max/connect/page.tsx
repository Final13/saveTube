import type { Metadata } from "next";
import { getSession } from "@/lib/auth/session";
import { findUserById } from "@/lib/auth/user-store";
import { getMaxLinkTicket } from "@/lib/max/identity-store";
import MaxConnectPanel from "./max-connect-panel";

export const metadata: Metadata = {
  title: "Привязка аккаунта MAX",
  robots: { index: false, follow: false },
};

export default async function MaxConnectPage({
  searchParams,
}: {
  searchParams: Promise<{ ticket?: string | string[] }>;
}) {
  const params = await searchParams;
  const ticket = typeof params.ticket === "string" ? params.ticket : "";
  let validTicket = false;
  let loadError = "";
  try {
    validTicket = Boolean(ticket && (await getMaxLinkTicket(ticket)));
  } catch {
    loadError = "Сервис привязки временно недоступен. Попробуйте позже.";
  }

  const session = await getSession();
  const user = session.userId && !session.auto ? await findUserById(session.userId) : null;
  const verified = Boolean(user && session.email && user.email === session.email.toLowerCase());

  return (
    <div className="mx-auto max-w-xl py-10">
      <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">Привязка SaveTube к MAX</h1>
      <p className="mt-3 text-zinc-600 dark:text-zinc-400">
        Подтвердите аккаунт одноразовым кодом из письма. Бот будет проверять подписку этого аккаунта
        перед каждым скачиванием.
      </p>
      <div className="mt-6 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        {loadError ? (
          <p className="text-red-600 dark:text-red-400">{loadError}</p>
        ) : !validTicket ? (
          <p className="text-zinc-600 dark:text-zinc-400">
            Ссылка недействительна или истекла. Вернитесь в MAX и запросите новую командой /start.
          </p>
        ) : (
          <MaxConnectPanel
            ticket={ticket}
            initiallyVerified={verified}
            initialEmail={verified ? (user?.email ?? null) : null}
          />
        )}
      </div>
    </div>
  );
}
