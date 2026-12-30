<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Save-Tube — скачивание видео с RuTube

Next.js 16 + React 19, App Router, Tailwind v4, lucide-react, алиас `@/`. Только ru-язык.

Подробные справки (читать при работе в соответствующей зоне): `docs/deploy.md` (CI/CD), `docs/proxy-nodes.md`, `docs/payment-flow.md`, `docs/admin-payments.md`, `docs/auth.md`, `docs/max-bot.md`, `docs/backups.md`, `docs/incident-2026-09-10.md`.

## Скачивание (не ломать)

Только публичный API и CDN RuTube, сторонних сервисов нет.

- `lib/rutube.ts`: ссылки `/video/{id}/`, `/shorts/{id}/` (id = 32 hex); метаданные `rutube.ru/api/video/{id}/` (там НЕТ `video_balancer`; `duration` уже в секундах, НЕ делить на 1000); master `rutube.ru/api/play/options/{id}/?no_404=true&referer&pver=v2&client=wdp&mq=all&av1=1` → `video_balancer.default ?? video_balancer.m3u8` (у части лицензионных роликов есть только `m3u8`). **`mq=all&av1=1` обязательны** — иначе master урезан до 1080p. Master дублирует качества на 2 CDN (rtbcdn.ru + rutube.ru): дедуп по RESOLUTION, 2-й URL = fallback. Media m3u8 — относительные пути `*.ts`.
- `app/api/get-video-info` — задачная модель: POST → задача (`lib/tasks.ts`, in-memory, TTL 10 мин, дедуп по videoId) → СРАЗУ 202 `pending` + task_id — **без inline-ожидания (решение владельца)**; результат — poll `GET ?task_id` (1.5с, до 90с). Кеш-хит (55 мин) — `completed`+`data` сразу в POST. Ретраи 5× backoff (`lib/video-info-task.ts`), очередь `lib/task-queue.ts` (FIFO, `VIDEO_INFO_CONCURRENCY`=4, > `VIDEO_INFO_MAX_QUEUE`=100 → 429). HTTP-ошибки retriable (DC-бан = 404-заглушка), «контент недоступен» — нет.
- `app/api/get-segments` — так же: POST → 202 `pending` + task_id, poll → `completed` + `{segments, token}` / `failed`. Дедуп по md5(url), ретраи 5× (`lib/segments-task.ts`; неретраибельно: HTTP 404, невалидный URL, пустой плейлист). **Кеш-хит (30 мин) — старый синхронный ответ `{segments, token}` в POST (обратная совместимость).** Токен выдаётся в момент ответа — TTL тикает со скачивания.
- **Serverless (`process.env.VERCEL`):** фон после ответа не живёт → POST сразу 202, выполнение драйвит poll-GET (50с, `maxDuration: 60`; videoId в `task.payload`, single-flight `task.processing`). 404 (чужой инстанс) → клиент пересоздаёт задачу до 2 раз.
- `app/api/proxy?url=` — обязателен (CDN без CORS). Whitelist `*.rutube.ru`, `*.rtbcdn.ru` — не расширять.
- Клиент (`components/download-form.tsx`): пул одно-сегментных воркеров (дефолт 2, пополнение до `threadsRef` после каждого сегмента — потоки +/- на лету; воркер «качай до конца очереди» НЕ возвращать: `Promise.race` не просыпался), `slotStates` подгоняется в `changeThreads`, 4 ретрая с backoff на сегмент, Blob → `{title}-{quality}.mp4` (реально MPEG-TS; муксинг отложен).
- Аудио — отдельная `/audio` (`components/audio-download-form.tsx` + `lib/extract-audio.ts`). У RuTube нет отдельного audio-only HLS: AAC смешан с видео в TS, поэтому берётся самый лёгкий вариант качества, видеодорожка отбрасывается в браузере через Mediabunny. Выбор: M4A (packet-copy исходного AAC без перекодирования) или MP3 (`@mediabunny/mp3-encoder`, LAME WASM, динамический импорт только для MP3). Битрейт MP3 подбирается по фактическому `computePacketStats()` исходной дорожки: ближайший стандартный НЕ ниже исходного, с минимальным превышением. Обе карточки закрыты тем же клиентским премиум-гейтом и модалкой, что 4K. Серверный FFmpeg не использовать.
- Плейлисты — отдельная `/playlist`: ссылки `/plst/{id}/` и `?pl_id=`, публичные `/api/playlist/custom/{id}/` + постраничный `/videos` (максимум 50 страниц/1000 роликов). `get-playlist-info` бесплатно показывает все метаданные; `get-playlist-video` (POST и poll) требует `savetube_session` (userId+email), совпадение email тела POST и `hasActiveSubscription(identity)`; `user_email` без сессии НЕ принимается (даже старый), после logout 403. Клиент перепроверяет доступ на focus/pageshow/visibilitychange и мгновенно отменяет очередь по `savetube-logout`/storage `savetube-auth-logout` из ЛК. Качество — выбранное/ближайшее низшее (лимит 120/мин, обе задачи serverless-совместимые). Клиент `playlist-download-form.tsx` + `lib/playlist-download-client.ts` скачивает выбранные ролики последовательно в отдельные `NN-title-quality.mp4` (MPEG-TS, не ZIP), в памяти только один ролик, ошибка одного не останавливает остальные, есть отмена. Не переводить пакет на одиночные API — их лимиты 10/20 в минуту не рассчитаны на плейлист.

## MAX chat bot (не ломать)

- Кнопка MAX на сайте — `components/form-tabs.tsx`, `?start=site_savetube`; Rutster использует `?start=site_rutster`. `bot_started.payload` → `max_identities.referrer` (первый непустой источник сохраняется), затем `max_consent_events.referrer`; старые события = `unattributed`, не бэкфиллить по догадкам.
- Для скачивания — чат; `/max/app` — всегда тёмный компактный миниапп с документами, OTP-входом, аккаунтом, тарифами и оплатой через существующий `PremiumModal` (`components/max-app-home.tsx`). Документы публичны и открываются по `payload`/`WebAppStartParam`, ссылки на них внизу; `/max/legal` — только redirect на `/max/app`.
- Перед новыми задачами — согласие с офертой/политикой: `{prefix}max_consents` хранит текущие `max_user_id` + `MAX_TERMS_VERSION` (`lib/max/consent.ts`), `/start` показывает open_app-кнопки документов + callback `terms:accept`; после `/unlink` согласие сохраняется. Каждое принятие также атомарно пишется в `{prefix}max_consent_events`: версия/текст, серверное время, связанные ID, источник, callback, полный публичный профиль/чат и исходный update; для миниаппа — проверенные поля initData (без сырой подписи), IP/User-Agent. `event_key` = источник+версия+update/hash initData, дедуп, историю не чистить автоматически. `{prefix}max_consent_identity_links` — отдельная неизменяемая связь event → первый подтверждённый `app_user_id` + снимок email + `resolved_at`; заполняется атомарно во всех 3 способах логина и при accept с уже связанным аккаунтом, `INSERT IGNORE`, НЕ перезаписывается после unlink/relink. Приоритет — исходный `app_user_id` события; старые записи бэкфиллятся при ensure schema, если `app_users` существует. Уже запущенные задачи не блокируются.
- Вход/привязка MAX ↔ `app_users` строго 1:1, три способа: основной прямо в чате email+общий OTP (`lib/max/chat-auth.ts`, `lib/auth/otp.ts`, Redis state 10 мин, без cookie-сессии, email/код редактируются из payload завершённого update) + запасная ticket-ссылка `/max/connect` (явная OTP-сессия, НЕ `auto`) + миниапп с проверкой `initData` (`lib/max/webapp.ts`, HMAC, TTL 1ч, `initDataUnsafe` не доверять): существующая связь сразу восстанавливает общую cookie-сессию без повторного OTP, новая — только после свежего OTP ≤10 мин (`session.verifiedAt`), причём после `/unlink` OTP должен быть новее `unlinked_at`, иначе старая cookie молча перепривязывала аккаунт. В login-prompt чата кнопка «Через Max» — callback `login:max`, НЕ open_app: сбрасывает старое состояние и показывает шаг 1 email → шаг 2 код; миниапп для этого не открывается. `linkMaxVerifiedIdentity` общий; `linkMaxWebAppIdentity` алиас. Перед задачами `hasActiveSubscription`. `/login` и кнопки кабинета есть; `openLink` для банка в миниаппе. Метрика на `/max/app` отключена. Политика MAX 8.6–8.14 и согласие общие; версия `MAX_TERMS_VERSION` повышается при изменении текстов. Тарифы и webhook общие.
- Webhook только сохраняет dedup-event в MySQL и отвечает после commit. Очередь/lease/retry — `{prefix}max_jobs`; in-memory клиентские API и `/api/proxy` worker не использует. Подробная схема и env — `docs/max-bot.md`.
- PM2 `savetube-max-bot`, MySQL durable queue, FFmpeg media m3u8 → один MP4 `-c copy` (без faststart), FFprobe, resumable upload чанками с checkpoint. Spool вне каталога деплоя. MAX API требует Russian Trusted Root CA: `certs/russian-trusted-root-ca.pem` (исключён из `*.pem` в `.gitignore`, это публичный CA) + PM2 `NODE_EXTRA_CA_CERTS`, TLS не отключать.
- После ссылки — сообщение «Проверяю видео» с троеточием 1→2→3, по готовности то же сообщение заменяется выбором качества. После качества задача сразу в очередь, выбора формата НЕТ (старые `d:` callback поддерживаются для старых сообщений). Доставка автоматическая: video ≤250 МБ, иначе file с пояснением, БЕЗ нового скачивания (`delivery_mode`, `delivery_fallback`). File ≤4 ГБ; token приходит в ФИНАЛЬНОМ upload-ответе и сохраняется сразу (`onToken`). Свыше 4 ГБ — ошибка + ссылка на SaveTube, облако не используется. FFmpeg `-fs=fileMax+1`, concurrency ограничен квотой spool.
- Диск динамически: резерв 512 МБ, `-fs` = min(fileMax, (free−reserve)/dynamicConcurrency), concurrency=1 если free < fileMax×configuredConcurrency. Квота не должна вечно блокировать queued при free<fileMax; файл, не влезающий в текущий free, падает с понятным MaxFileTooLargeError. Не требовать fileMax свободного места безусловно (инцидент 24.12: free 3,44 ГБ, queued attempts=0).
- Spool-проверка ТОЛЬКО перед новым скачиванием (`queued`/`downloading`): `claimMaxJob(owner,false)` сначала берёт `new`/`uploading`/`ready_to_send` без неё, иначе файл 2,5 ГБ вечно блокирует свою же отправку (инцидент 17.12). Не возвращать глобальный capacity-check перед любыми claim. После upload+token локальный MP4 удаляется перед первой отправкой; cleanup каждые 60с удаляет файлы >24ч, кроме активных `downloading`/`uploading`. Retry незавершённого upload — в `uploading`, НЕ `ready_to_send`.
- Имя вложения — `maxDownloadName` (название + качество) → `makeMaxUploadFileName` (NFC, sanitize, ≤200 символов), НЕ UUID. `X-File-Name` — UTF-8 байты через latin1, `Content-Disposition` — ASCII fallback + `filename*`; `filename=` БЕЗ кавычек (MAX сохраняет их в имени → Windows «Ошибка сохранения файла», 17.12). Сырой Unicode в Headers запрещён (ByteString). Реальные file/video upload с кириллицей проверены.
- В ожидании показывается «Позиция N из M»: `calculateMaxQueueInfo` учитывает приоритет `new`/`uploading`/`ready_to_send`/`sending`, а не только created_at. Worker обновляет queued-сообщения каждые 10с (`refreshMaxQueuedMessages`), в прогрессе и обработке есть «⏳ Обновлено: HH:MM:SS» MSK + callback `s:{jobId}` «Статус» рядом с «Отменить» (реальная фаза/queue/progress). Для `ready_to_send` — движущийся индикатор без выдуманного процента + фактическое ожидание `мм:сс`; сообщение обновляется каждые 10с и между попытками отправки (`listMaxProcessingJobsWithMessages`, активные reporter'ы не дублируются). Прогнозов остатка времени НЕТ. Callback «Статус» берёт живой процент/фазу из `activeReporters` для `downloading`/`uploading` (БД только fallback), для `ready_to_send` показывает фактическое ожидание.
- `attachment.not.ready` — повтор с тем же token. После неизвестного результата финального send — `send_unknown`, автоматический повтор ЗАПРЕЩЁН (риск дублей); только явный retry пользователем.
- Новые сообщения с video/file удаляются через 24ч после отправки: `sendMaxVideo/File` возвращает `mid` → `delivery_message_id` + `delivery_delete_after` в `max_jobs`. `cleanupMaxDeliveredMessages` при старте и каждые 60с, ≤2 за проход с паузой 600мс (лимит MAX 2/с на чат), `DELETE /messages?message_id`, retry с backoff после сбоя; `message.not.found`/404 = уже удалено. После удаления статусное сообщение сообщает об истёкшем сроке. Старые вложения без сохранённого mid задним числом не удалить; сохранённые пользователем копии это не затрагивает.

## SEO (не откатывать)

- Sitemap — только `app/sitemap.ts` (MetadataRoute, `revalidate = 3600`); без файлов в public/ и кронов.
- robots.txt — статичный `public/robots.txt` (НЕ `app/robots.ts`): `User-agent: *`, закрыты `/api/` и `/*?`. При смене домена — обновить Sitemap/Host + `NEXT_PUBLIC_SITE_URL`.
- `metadataBase` + title template в `app/layout.tsx`, `alternates.canonical` на страницах, верификация google/yandex из env, иконка — `public/favicon.svg`.
- Метрика — `components/metrika.tsx` (lazyOnload) по `NEXT_PUBLIC_YM_ID`, цели через `lib/metrika.ts`. JSON-LD не используется.

## Темы (зафиксировано)

- Cookie `theme` = `light`/`dark`/`system` (365 дней). `lib/theme.tsx` — ThemeProvider + `useTheme()`, при `system` слушает prefers-color-scheme.
- `app/layout.tsx` — серверное чтение cookie (поэтому layout async, страницы dynamic), класс на `<html>` + `suppressHydrationWarning` + `public/theme.js` через `next/script beforeInteractive` в корневом `<head>` (анти-FOUC, не удалять; сырой `<script>` в React 19 даёт предупреждения). ThemeProvider оборачивает body.
- Tailwind v4 class-стратегия: `@custom-variant dark` в globals.css. **Палитра playerok (не откатывать):** в `@theme` переопределены `sky-*` (#1453FF акцент, #5286FF в dark) и `zinc-950/900/50` (#14161A фон, #282933 карточки, #F2F4F7 блоки светлой).
- Переключатель `components/theme-toggle.tsx` (pill, `role="switch"`): ползунок — SSR-проп `initialTheme` из layout. Шапка получает `initialLoggedIn` из layout (`getSession()`) — «Войти»/«Кабинет» не мигает.
- cursor-pointer на интерактивных — глобально в globals.css. Новым компонентам — обязательно `dark:`-варианты. Светлую тему не менять.

## Env

Полный список — `.env.example`. При отсутствии: `NEXT_PUBLIC_SITE_URL` — обязателен в проде (metadataBase/sitemap/canonical); `MYSQL_*` — платежи/метрики отключены; `PROXY_TOKEN_SECRET` — прокси 500 в проде; `NEXT_PUBLIC_RSY_ID` — нет РСЯ-баннера; `REDIS_URL` — auth-роуты 503 (оплата работает); `SMTP_*` — письма тихо пропускаются.

## Serverless (Vercel)

- **API rutube.ru банит DC-IP** (Vercel/AWS → 404/403-заглушка), CDN `*.rtbcdn.ru` — нет. Текстовые API-запросы — через `rutubeApiFetch()` в `lib/rutube.ts` + `RUTUBE_API_PROXY=http://user:pass@host:port` (undici ProxyAgent, дешёвый RU-прокси). Плейлисты и сегменты — всегда напрямую.
- **API T-Bank тоже режет зарубежные DC-IP** (проверено боем): `tbankRequest()` в `lib/tbank.ts` через `TBANK_API_PROXY` (формат как выше). Пусто — напрямую (VPS с RU-IP). API ЮKassa с Vercel доступен напрямую.
- In-memory лимиты/кеши — per-instance. Прод-MySQL на localhost VPS → на Vercel недоступна (платежи — «сервис недоступен»). Vercel = витрина со скачиванием, прод = VPS.

## Платежи и автопродление (не ломать)

- Тарифы 7д/39₽, 30д/89₽, 365д/299₽; элементы `RATES` не удалять/не переставлять (rate_index в платежах), скрытие — `Rate.hidden`. Потоки и 4K — только по подписке.
- MySQL-синглтон с авто-переподключением не откатывать; он только для обычных запросов, каждая транзакция — на отдельном соединении с закрытием в `finally` (`lib/mysql.ts`), параллельные транзакции на singleton запрещены. **Отвязка абсолютна:** tombstone `deleteRecurrent`; `upsertRecurrent` только под guard `activated`; продление, начатое до отвязки, биллинг не возобновляет.
- `getPaymentProvider()` — таймаут чтения 3с: fallback T-Bank на production, тестовая ЮKassa в dev (чтобы локально работали рекуррент и выбор способа); зависшая MySQL не должна блокировать SSR страниц, таймаут не убирать.
- Модалка получает provider/session SSR-пропсами на главной, `/download-link`, `/audio`, `/playlist`; перемонтирование по `key` и `?success`/`?error` через setTimeout — осознанно. Значки способов — radio-группа при YooKassa (дефолт карта), выбор → `method` → `payment_method_data.type`; коды только из `lib/payment-methods.ts`, при T-Bank неактивны.
- `payment_source` в `{prefix}payments`: `site` для сайта, `max` для внутренних вызовов `max-bot:*` только с проверенным `x-max-bot-api-secret` (существующий `MAX_WEBHOOK_SECRET`, заголовок одного IP недостаточен), `unknown` для старых записей. Автопродление берёт последний известный канал email через `getLastKnownPaymentSource()`. Backfill MAX — только при найденном `unknown`, иначе `UPDATE` не выполняется; без `JOIN` в самом `UPDATE`, партиями `LIMIT 100` (28.12: полный повторный `UPDATE` даже при нулевом остатке вызывал `Lock wait timeout` и блокировал админку). Старые записи не присваивает сайту бездоказательно. `/api/admin/metrics` блок `subscriptions`: count и рубли по site/max/unattributed за выбранное окно, в админке 2 графика «Подписки по каналам» и «Выручка по каналам, ₽». На них `unknown` отображается как «Автопродления сайта» — это подписки, оформленные на сайте до появления MAX (решение владельца); в БД источник не менять.
- Полные правила T-Bank/ЮKassa, рекуррента, модалки и автозаполнения email — `docs/payment-flow.md`; админка — `docs/admin-payments.md`.
- После реальной активации `markPaid` пишет `{prefix}max_payment_notifications` (payment_id UNIQUE, JOIN payments → app_users → max_identities, без связи MAX = пропуск). Worker раз в секунду отправляет ✅ тариф+срок+«отправьте RuTube-ссылку» для T-Bank/ЮKassa/renewal, lease/retry до 5. `send_unknown`/sent+ошибка complete = НЕ повторять во избежание дублей; `/unlink` отменяет pending/sending.
- Окончание подписки: `{prefix}max_expiry_notifications`, enqueue при старте и каждые 60с только для истёкших за последний час, worker отправляет «Продлите… /rates» с lease/retry до 5; если уже продлил — пропуск, `/unlink` отменяет pending/sending, история 30 дней.
- В MAX при отсутствии подписки и в `/rates` — 3 кнопки тарифов с emoji (⚡/🔥/👑), НЕ миниапп: `getOrCreateMaxPaymentUrl` заранее вызывает обычный `/api/payment` БЕЗ cookie и вставляет в кнопку ПРЯМОЙ `confirmation_url` провайдера (YooKassa/T-Bank), без `/max/pay/start`. URL+payment_id кешируются 15 мин в `{prefix}max_payment_tickets`, поэтому `/status`/`/rates` не плодят pending. Старые одноразовые ticket-ссылки `/max/pay/start` поддерживаются; при ошибке создания direct URL — fallback на такой ticket. Статусы ✅/❌. Внизу описания тарифов при YooKassa всегда строка про автопродление и отключение в ЛК; при T-Bank она скрыта.

## Авторизация и ЛК (OTP по email, зафиксировано)

**Паролей НЕТ** — вход по 6-значному коду на email (Redis `otp:{email}` EX 300); юзер создаётся при первой оплате (сессия сразу на год, welcome-письмо через `after()`). Сессия — iron-session (`lib/auth/session.ts`, cookie `savetube_session` на год, `SESSION_SECRET`); юзеры — `{prefix}app_users` (НЕ `users`). Cookie `user_email` (365д) — прем-маркер устройства для download-form, НЕ путать с сессией; `logout` её сносит. `/api/account*` без сессии — 401. Отвязка карты: `deleteRecurrent` всегда (tombstone — отвязка абсолютна, см. раздел ЮKassa), DELETE в ЮKassa best-effort. Письма (`lib/email.ts`) — через `after()`, ошибки глушим; поддержка `s@save-tube.ru`. Детали флоу и ЛК — `docs/auth.md`.

## Защита (зафиксировано)

- **Инцидент 2026-09-10 (ransomware-вайп БД; детали и flashback-метод — `docs/incident-2026-09-10.md`):** `bind-address = 127.0.0.1` (наружу НЕ открывать), пароль `savetube_user` сменён, юзеров `%` в mysql.user быть не должно.
- worker_threads не тянем (воркер старого бэка жрал 300-400 МБ).
- `lib/rate-limit.ts`: get-video-info 10/мин, get-segments 20/мин, прокси 16 одновременных стримов/IP (слот — `releaseOnce` идемпотентно, в `finally` и `cancel`; `cancel()` через `reader.cancel()`, не `body.cancel()` — на залоченном стриме `ERR_INVALID_STATE`).
- Прокси закрыт HMAC-токеном (`lib/proxy-token.ts`, TTL 3ч): выдаёт `get-segments`, клиент шлёт `&t=`, без токена — 403.

## Прокси-ноды (масштабирование)

Клиент выбирает ноду в `lib/proxy-nodes.ts` из `NEXT_PUBLIC_PROXY_URLS` (round-robin, на ретрае — следующая); **встроенный `/api/proxy` — fallback, только когда ВСЕ ноды отказали** (`MAX_RETRIES` = 4). Ноды открыты всем (токена НЕТ — решение владельца), логика зеркалит `app/api/proxy/route.ts`. Слот стрима — `releaseOnce` при ЛЮБОМ исходе (иначе утечка → 429 навсегда). Детали (server.js, троттлинг, деплой ноды, инцидент 2026-08-12) — `docs/proxy-nodes.md`.

## РСЯ

`components/rsy-banner.tsx`: desktop `R-A-{NEXT_PUBLIC_RSY_ID}-{9..11}`, mobile ≤768px `{12..14}`, партнёр 14782353. Схема как rutster: у блоков свои контейнеры, ротация 30с, рендер только активного после 450мс, до 3 попыток для пустого. Крестик после 5с: destroy + очистка всех блоков, возврат панели через 20с; на скрытой вкладке — пауза. Наружный контейнер — `w-full` без overflow/max-width, скрытие только `invisible`/transform (НЕ `display:none`: `CONTAINER_IS_HIDDEN`); неактивные блоки скрыты до своей очереди. Крестик `-top-8 right-0`. **Премиум без рекламы:** layout считает `hideAds` (email из сессии/cookie `user_email` → `hasActiveSubscription`, серверно; без MySQL — показывается), футер баннер не рендерит. ТЕСТ: показ — после старта скачивания (`ADS_AFTER_DOWNLOAD_ONLY`, событие `savetube-download-started`).

## Админка метрик (/admin)

- Доступ: email из `ADMIN_EMAILS` + ключ `ADMIN_KEY`; cookie `admin_session` = HMAC на ADMIN_KEY, 7 дней. **Без ADMIN_KEY закрыта полностью.** Логин rate-limit 5/мин. `lib/admin-auth.ts`, проверка — `getAdminEmail()`.
- Сбор: `trackRequest(route, request, handler)` из `lib/metrics.ts` — на ВСЕХ API-роутах (новые тоже оборачивать): route/ip/status/ms, fire-and-forget.
- Хранилище `lib/metrics-store.ts`: MySQL `{prefix}request_metrics`, автоочистка > 3 дней. Без MySQL — no-op, нули.
- Завершённые скачивания видео по источникам — `lib/download-metrics.ts`, `{prefix}download_metrics` (`site`/`max`, UUID с PK-дедупом, хранение 3 дня, без email/URL). `media_type` = `video`/`audio`/`legacy_start`; график и карточки считают ТОЛЬКО `video` после передачи готового файла браузеру (плейлист — каждый ролик) либо успешной отправки MAX (`job.id` после `completed`), аудио пишется отдельно и в видео не входит. Старые события запуска — `legacy_start`, НЕ присваивать им успех; в текущую метрику не попадают. Значение точки — число завершённых видео за её интервал, не одновременные загрузки и не уникальные videoId (повторное скачивание = новое событие).
- Согласия — `lib/max/consent-metrics.ts`, блок `consents`: total/chat/webapp + savetube/rutster/unattributed по `max_consent_events` за то же окно; карточки и SVG-график «Принятия согласия по сайтам».
- `GET /api/admin/metrics?window=15m|1h|6h|24h|3d`: summary, таймсерия, топ/подозрительные IP (много 429/403), статистика роутов, live (стримы `getConcurrencySnapshot()` + очередь `getTaskQueueSnapshot()` + аптайм).
- Дашборд `app/admin/metrics-dashboard.tsx`: автообновление 30с, свой SVG (recharts не тянем), тултипы с интервалом времени и значениями на всех графиках метрик и платежной панели. Страница `force-dynamic` + `noindex`, в robots.txt `Disallow: /admin`.

## CI/CD

Деплой по push в main: GitHub Actions → VPS 157.22.192.87 (юзер save-tube), **сборка в раннере** (`npm install` НЕ `ci`), pm2 `savetube` на порту 3000. Детали (Node 22 юзерспейс, симлинки, секреты, ловушки) — `docs/deploy.md`.

## Бэкапы БД (после инцидента 2026-09-10)

Ежедневный mysqldump → GitHub `workflow_dispatch` → Telegram; schedule Actions не использовать. Binlog и лимиты ISPmanager не менять. Полная схема, расписания, пути и лимиты — `docs/backups.md`.

## Отложено

- Мультиязычность.
- Настоящий муксинг TS→MP4.
