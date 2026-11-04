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
    </div>
  );
}
