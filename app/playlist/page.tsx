import type { Metadata } from "next";
import Link from "next/link";
import PlaylistDownloadForm from "@/components/playlist-download-form";
import FormTabs from "@/components/form-tabs";
import { getSession } from "@/lib/auth/session";
import { getPaymentProvider } from "@/lib/settings-store";

const DESCRIPTION =
  "Посмотрите содержимое плейлиста RuTube по ссылке и скачайте выбранные видео в нужном качестве по подписке Save-Tube. Без программ и сторонних сервисов.";

export const metadata: Metadata = {
  title: "Скачать плейлист с RuTube — все видео по ссылке",
  description: DESCRIPTION,
  alternates: { canonical: "/playlist" },
  openGraph: {
    title: "Скачать плейлист с RuTube — все видео по ссылке",
    description: DESCRIPTION,
  },
};

export default async function PlaylistPage() {
  const session = await getSession();
  const provider = await getPaymentProvider();

  return (
    <>
      <section className="py-10 text-center sm:py-14">
        <h1 className="mx-auto max-w-3xl text-3xl font-bold sm:text-4xl">
          Скачать плейлист с RuTube
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-zinc-600 dark:text-zinc-400">
          Вставьте ссылку на плейлист, чтобы бесплатно посмотреть все его видео. Выберите качество
          и скачайте всю подборку или отдельные ролики по подписке.
        </p>
        <div className="mx-auto mt-8 max-w-3xl text-left">
          <PlaylistDownloadForm sessionEmail={session.email ?? null} provider={provider} />
        </div>
        <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
          Скачивая видео, вы соглашаетесь с{" "}
          <Link
            href="/agreement"
            className="text-sky-700 underline hover:text-sky-800 dark:text-sky-400 dark:hover:text-sky-300"
          >
            условиями использования сайта
          </Link>
        </p>
        <FormTabs active="playlist" />
      </section>

      <section className="mb-10 rounded-xl bg-slate-100 p-6 dark:bg-zinc-900 sm:p-10">
        <h2 className="text-2xl font-bold">Как скачать плейлист</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <div className="rounded-lg bg-white p-4 dark:bg-zinc-800">
            <h3 className="font-semibold">1. Откройте содержимое</h3>
            <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
              Скопируйте адрес плейлиста RuTube и нажмите «Показать плейлист». Названия, превью,
              описания и длительность роликов доступны бесплатно.
            </p>
          </div>
          <div className="rounded-lg bg-white p-4 dark:bg-zinc-800">
            <h3 className="font-semibold">2. Выберите видео</h3>
            <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
              Оставьте все ролики или отметьте только нужные и выберите желаемое качество. Если его
              нет, будет использовано ближайшее доступное ниже.
            </p>
          </div>
          <div className="rounded-lg bg-white p-4 dark:bg-zinc-800">
            <h3 className="font-semibold">3. Сохраните файлы</h3>
            <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
              По активной подписке ролики сохраняются последовательно в отдельные MP4-файлы с
              номером и названием. Разрешите множественные скачивания в браузере.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
