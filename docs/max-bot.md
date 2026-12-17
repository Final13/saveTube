# Чат-бот MAX

Бот скачивает публичные видео RuTube только для привязанных пользователей SaveTube с активной подпиской. Миниапп и отдельная платёжная система не используются.

## Пользовательский поток

1. `/start` → одноразовая ссылка `/max/connect?ticket=…` (15 минут, в MySQL только SHA-256 тикета).
2. Вход на сайте по обычному OTP подтверждает владение email. `session.auto` после оплаты для привязки недостаточен. Связь MAX ↔ `app_users.id` строго 1:1; `/unlink` отвязывает и отменяет задачи.
3. Ссылка `/video/{32 hex}/` или `/shorts/{32 hex}/` → качество → выбор «Видео в MAX» (≤250 МБ) или «Файл MP4» (≤4 ГБ) → прогресс → вложение отдельным сообщением. Если выбрано video, а результат >250 МБ, автоматически отправляется file с пояснением, повторное скачивание не выполняется.
4. `/rates` показывает текущий `RATES`; кнопка ведёт на `/max/pay`. Страница требует OTP-сессию и существующую MAX-привязку, использует текущую `PremiumModal`, T-Bank/ЮKassa и платёжные webhook. Подписка общая для сайта и бота.
5. `/status`, `/help`, `/unlink`; у задач есть callback-кнопки качества, формата, отмены и повтора. Callback проверяет владельца `max_user_id`, доступ повторно проверяется перед сборкой/upload/send.

Прогресс — не нативный компонент MAX: одно сообщение. У скачивания/сборки и upload своя реальная шкала 0–100%. После upload показываются обе завершённые стадии по 100%, размер файла и «MAX обрабатывает видео/файл — ожидание N мин» без фиктивных 99%: процент обработки MAX API не возвращает. Начало ожидания хранится в `processing_started_at`, не сбрасывается при retry/restart того же token и очищается при новом скачивании. Дополнительно показывается ориентировочный остаток диапазоном: стартовая оценка по длительности/размеру/качеству, а при наличии ≥3 похожих завершённых задач — percentiles 25/90 фактического ожидания среди ≤200 последних (`lib/max/estimate.ts`, история video и file не смешивается). После превышения диапазона текст явно сообщает об этом, задача продолжает ждать. Во время ожидания сообщение обновляется только при смене минуты, без чередования «отправка»/«обработка» каждые 30 секунд. Группы и каналы игнорируются, только диалог с ботом.

## Архитектура

```text
MAX → POST /api/max/webhook (HTTPS 443, X-Max-Bot-Api-Secret)
→ transaction INSERT IGNORE max_updates + identity → HTTP 200 после commit
→ PM2 savetube-max-bot → max_jobs
→ getVideoInfo() из lib/rutube.ts → выбранный media m3u8 напрямую в FFmpeg
→ один MP4 (-c copy, без faststart) → FFprobe
→ бинарный resumable upload → attachment token → POST /messages
```

- API `https://platform-api2.max.ru`, `Authorization: <MAX_BOT_TOKEN>` без Bearer. Собственный клиент `lib/max/api.ts`; SDK не нужен.
- `lib/max/update.ts`: `message_created`, `message_callback`, `bot_started`; int64 ID не округляются (`json-bigint`). Dedup по `mid`/`callback_id`, для bot_started — составной ключ.
- MySQL `{prefix}max_identities`, `max_link_tickets`, `max_updates`, `max_jobs`; таблицы создаются автоматически. Отдельная Redis-очередь не нужна, Redis остаётся для OTP.
- Очередь MySQL: FIFO внутри фаз, lease 60 секунд + heartbeat, retry/backoff, queue limit, восстановление после рестарта. Сначала захватываются `new`/`uploading`/`ready_to_send` без проверки диска; `queued`/`downloading` — только после проверки spool. Проверка места не должна блокировать resume upload или повторную отправку уже загруженного файла. В ожидании показывается «Позиция N из M» с учётом этого приоритета; сообщения обновляются каждые 15 секунд и при постановке в очередь. In-memory `/api/get-video-info`, `/api/get-segments`, `/api/proxy` и их HMAC/rate-limit worker не вызывает.
- `scripts/max-bot-worker.ts` запускается через `tsx`; production — Node 22 `--env-file=.env`. При старте проверяет FFmpeg/FFprobe, MySQL, `GET /me`, регистрирует меню через `PATCH /me/commands` и webhook с тремя update types. Ошибка регистрации меню не останавливает обработку сообщений.
- FFmpeg пишет `<job>.part.mp4`, затем атомарно переименовывает в `<job>.mp4`; TS-файл и второй проход faststart не нужны. Основной playlist имеет CDN fallback. `-fs=fileMax+1` не даёт записать заметно больше 4 ГБ.
- Имя вложения — название ролика + качество (`maxDownloadName`), с sanitize и лимитом 200 символов (`makeMaxUploadFileName`), не UUID. Кириллица передаётся UTF-8 байтами в `X-File-Name`; `Content-Disposition` содержит ASCII fallback и `filename*`; `filename=` передаётся без кавычек, иначе MAX включает их в имя и Windows не может сохранить файл.
- Upload: чанки 8 МиБ, `Content-Range`. MAX подтверждает их накопительным диапазоном `0-end/total`; после сверки сохраняются `upload_offset` и `upload_checkpoint_valid=1`. Перед следующим чанком checkpoint помечается неподтверждённым. GET upload URL на текущем CDN возвращает 404, поэтому после перезапуска используется последний подтверждённый checkpoint; при потере ответа или отклонении диапазона создаётся новая upload-сессия с байта 0. Видео с RuTube при этом заново не скачивается. Для video и file реально проверены resume с 1 МиБ и получение final token на MP4 размером 11 053 871 байт; для video также проверен полный повтор после невалидного checkpoint.
- Для video token выдаёт `POST /uploads?type=video`; для file `POST /uploads?type=file` возвращает только URL, а token приходит в JSON финального чанка и сразу сохраняется через `onToken`. Реальный MP4 `type=file` upload проверен. `attachment.not.ready` → тот же token через 30 секунд; окно ожидания — `MAX_BOT_JOB_TIMEOUT_MS` (30 минут = 60 попыток), минимум 20. По его исчерпании предлагается ручной retry того же token, а не `send_unknown`: MAX явно отклонил attachment, сообщение не отправлено.
- После network failure финального `POST /messages` статус `send_unknown`: автоматического повтора нет, чтобы не было дублей. Пользователь проверяет чат и явно нажимает повтор. Так же восстанавливается прерванный `sending` после PM2 restart.

## Запуск и действия в MAX

1. Локальный `.env` в деплой не попадает: проверить `MAX_BOT_TOKEN`, `MAX_WEBHOOK_SECRET`, `MAX_WEBHOOK_URL`, актуальные `MYSQL_*` и пути FFmpeg/FFprobe в GitHub Secret `ENV_FILE`. Бинарники должны существовать на VPS и быть исполняемыми; CI их не устанавливает.
2. Задеплоить стандартным push в `main`. CI поднимет Next.js и `savetube-max-bot`; MySQL-таблицы и добавление `upload_checkpoint_valid`, `processing_started_at`, `delivery_mode`, `delivery_fallback` выполняются автоматически, SQL вручную не нужен.
3. При успешном старте worker сам вызывает `POST /subscriptions`. Отдельно регистрировать webhook в MAX не нужно. Проверка: `pm2 logs savetube-max-bot` содержит `MAX bot worker started`, без ошибок MySQL, FFmpeg, TLS или subscription.
4. В уже созданном боте отправить `/start`. Если диалог был открыт до регистрации webhook, прежнее событие `bot_started` не дошло — ручная команда обрабатывается тем же кодом. Перейти по ссылке привязки, подтвердить email OTP, затем отправить RuTube-ссылку и выбрать качество.
5. `/status` проверяет общую подписку SaveTube, `/rates` открывает общие тарифы и оплату. Новый бот, миниапп и отдельный бот для бизнеса не нужны. Модерация и письменное согласование сервисных сообщений должны быть завершены в MAX, если ещё не выполнены.

## Env и ресурсы

Полный блок — `.env.example`. Обязательны `MAX_BOT_TOKEN`, `MAX_WEBHOOK_SECRET`, `MAX_WEBHOOK_URL`, существующие `MYSQL_*`; для привязки также `SESSION_SECRET` и `REDIS_URL`. `NEXT_PUBLIC_MAX_BOT_TOKEN` создавать нельзя.

Стартовые значения: очередь 20, video до 250 000 000 байт, file до 4 000 000 000 байт, spool 5 ГБ (но не ниже file-лимита), timeout 30 минут. Concurrency дополнительно ограничен `floor(spoolQuota/fileMax)`: для двух тяжёлых задач квота должна быть ≥8 ГБ. Production по умолчанию использует `/var/www/save-tube/data/max-bot-spool` (можно переопределить через `MAX_BOT_SPOOL_DIR`) вне полностью заменяемого CI каталога `/var/www/save-tube/data/savetube`; перед захватом задачи каталог автоматически пересоздаётся, если его удалили. После подтверждения полного upload и наличия attachment token локальный MP4 удаляется перед первой отправкой: для retry нужен только token. Аварийные файлы старше 24 часов удаляются при старте и ежеминутной maintenance, кроме файлов активных `downloading`/`uploading`; история updates/jobs — 7/30 дней.

`FFMPEG_BIN` и `FFPROBE_BIN` должны указывать на установленные бинарники; без этих переменных используется `PATH`. Проверка выполняется при старте worker, CI бинарники не устанавливает. На VPS установлен FFmpeg 8.1.4 в `/var/www/save-tube/data/opt/ffmpeg` (постоянный каталог, SHA-256 архива проверен); симлинки в `/var/www/save-tube/data/opt/node22/bin/` делают команды доступными по умолчанию. Можно вместо этого явно задать оба пути в GitHub Secret `ENV_FILE`. При смене каталога Node 22 симлинки пересоздать.

## PM2 и ограничения

`ecosystem.config.js`: `savetube` (Next, порт 3000) и `savetube-max-bot` (один fork, restart delay 5 секунд, kill timeout 30 секунд). Стандартный `pm2 startOrReload ecosystem.config.js --update-env` обновляет оба; `pm2 save` и `@reboot pm2 resurrect` покрывают worker.

- Inline video: MP4/MOV/MKV/WEBM до 250 МБ. File: MP4 до 4 ГБ без встроенного плеера; при video → file fallback пользователь видит пояснение. Свыше 4 ГБ — сообщение о лимите MAX и кнопка/ссылка на SaveTube, где ограничения размера нет.
- Воспроизведение зависит от кодеков исходника. Первый вариант использует packet-copy без перекодирования; AV1/не-H.264 и отсутствие AAC надо проверять на реальных роликах.
- Полный stream FFmpeg → MAX не используется: resumable upload требует размер файла и подтверждённые диапазоны.
- Production webhook только на HTTPS 443 с доверенной цепочкой. API MAX использует Russian Trusted Root CA: публичный корневой сертификат лежит в `certs/russian-trusted-root-ca.pem`, PM2 передаёт его worker через `NODE_EXTRA_CA_CERTS` (переменная должна быть задана до старта Node, поэтому не через `--env-file`). Источник: AIA `nuc-cdp.digital.gov.ru/cdp/rootca_ssl_rsa2022.crt`.
- До production должны быть выполнены модерация и письменное согласование с MAX сервисных сообщений (прогресс и одноразовые ссылки привязки), если это ещё не сделано. Обычная модерация не заменяет согласование.
