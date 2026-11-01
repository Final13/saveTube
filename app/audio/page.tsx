import type { Metadata } from "next";
import Link from "next/link";
import AudioDownloadForm from "@/components/audio-download-form";
import FormTabs from "@/components/form-tabs";
import { getSession } from "@/lib/auth/session";
import { getPaymentProvider } from "@/lib/settings-store";

const DESCRIPTION =
  "Скачайте только звук из видео RuTube в M4A без потерь качества или в MP3 для совместимости. Онлайн-конвертер по ссылке для подписчиков Save-Tube.";

export const metadata: Metadata = {
  title: "Скачать аудио с RuTube — M4A и MP3 по ссылке",
  description: DESCRIPTION,
  alternates: { canonical: "/audio" },
  openGraph: {
    title: "Скачать аудио с RuTube — M4A и MP3 по ссылке",
    description: DESCRIPTION,
  },
};

export default async function AudioPage() {
  const session = await getSession();
  const provider = await getPaymentProvider();

  return (
    <>
      <section className="py-10 text-center sm:py-14">
        <h1 className="mx-auto max-w-3xl text-3xl font-bold sm:text-4xl">Скачать аудио с RuTube</h1>
        <p className="mx-auto mt-4 max-w-2xl text-zinc-600 dark:text-zinc-400">
          Вставьте ссылку на ролик и сохраните только звук: M4A в исходном качестве или MP3 для
          совместимости. Функция доступна по подписке.
        </p>
        <div className="mx-auto mt-8 max-w-2xl text-left">
          <AudioDownloadForm sessionEmail={session.email ?? null} provider={provider} />
        </div>
        <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
          Скачивая аудио, вы соглашаетесь с{" "}
          <Link
            href="/agreement"
            className="text-sky-700 dark:text-sky-400 underline hover:text-sky-800 dark:hover:text-sky-300"
          >
            условиями использования сайта
          </Link>
        </p>
        <FormTabs active="audio" />
      </section>

      <section className="mb-10 rounded-xl bg-slate-100 dark:bg-zinc-900 p-6 sm:p-10">
        <h2 className="text-2xl font-bold">Какой формат выбрать</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="rounded-lg bg-white p-4 dark:bg-zinc-800">
            <h3 className="font-semibold">M4A — исходное качество</h3>
            <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
              Сохраняет оригинальную аудиодорожку AAC без повторного сжатия. Обработка быстрее,
              а качество не снижается.
            </p>
          </div>
          <div className="rounded-lg bg-white p-4 dark:bg-zinc-800">
            <h3 className="font-semibold">MP3 — максимальная совместимость</h3>
            <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
              Подходит для старых плееров, автомагнитол и программ. Битрейт подбирается по
              исходной дорожке, без лишнего увеличения размера.
            </p>
          </div>
        </div>
        <p className="mt-4 text-zinc-600 dark:text-zinc-400">
          Скопируйте ссылку на видео RuTube, вставьте её в форму выше и выберите формат. Видео
          в готовый файл не попадёт — сохранится только аудиодорожка.
        </p>
      </section>
    </>
  );
}
