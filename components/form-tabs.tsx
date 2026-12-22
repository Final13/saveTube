import Image from "next/image";
import Link from "next/link";

// Активный пункт — текстовая плашка, неактивный — ссылка.
export default function FormTabs({
  active,
}: {
  active: "main" | "link" | "audio" | "playlist";
}) {
  const tabs = [
    { key: "main" as const, label: "Обычная форма", href: "/" },
    { key: "link" as const, label: "По ссылке", href: "/download-link/" },
    { key: "audio" as const, label: "Только звук", href: "/audio/" },
    { key: "playlist" as const, label: "Скачать плейлист", href: "/playlist/" },
  ];

  return (
    <div className="mt-3 flex flex-wrap justify-center gap-2">
      {tabs.map((tab) =>
        tab.key === active ? (
          <span
            key={tab.key}
            className="rounded-md bg-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700 dark:bg-zinc-800 dark:text-zinc-200"
          >
            {tab.label}
          </span>
        ) : (
          <Link
            key={tab.key}
            href={tab.href}
            className="rounded-md bg-slate-100 px-3 py-1.5 text-sm text-slate-500 transition hover:bg-slate-200 hover:text-slate-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            {tab.label}
          </Link>
        ),
      )}
      <a
        href="https://max.ru/id511004795744_2_bot?start=site_savetube"
        target="_blank"
        rel="noreferrer"
        aria-label="RuTube Max бот — открыть в новой вкладке"
        className="inline-flex items-center gap-1.5 rounded-md bg-[linear-gradient(120deg,#35b8f5_0%,#4657f2_50%,#9337e8_100%)] px-3 py-1.5 text-sm font-medium text-white shadow-sm transition hover:brightness-110"
      >
        <Image src="/max-logo.png" alt="" width={20} height={20} className="size-5 shrink-0 rounded-[4px]" />
        RuTube Max бот
      </a>
    </div>
  );
}
