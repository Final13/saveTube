export const SITE_NAME = "Save-Tube.ru";

export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(
  /\/+$/,
  "",
);

export const SITE_DESCRIPTION =
  "Бесплатный онлайн-загрузчик видео с RuTube в MP4, Full HD и 4K. Скачивание звука в M4A и MP3 по подписке, без установки программ.";

export const SUPPORT_EMAIL = "s@save-tube.ru";
