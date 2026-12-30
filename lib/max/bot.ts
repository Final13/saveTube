import { findUserById } from "@/lib/auth/user-store";
import { hasActiveSubscription } from "@/lib/payments-store";
import { RATES } from "@/lib/rates";
import { getPaymentProvider } from "@/lib/settings-store";
import { getVideoInfo, parseRutubeUrl, RutubeApiError } from "@/lib/rutube";
import { SITE_URL } from "@/lib/site";
import { answerMaxCallback, editMaxMessage, sendMaxMessage, type MaxButton } from "@/lib/max/api";
import { getMaxBotConfig } from "@/lib/max/config";
import {
  clearMaxChatLoginSafe,
  handleMaxChatLoginText,
  redactMaxAuthPayload,
} from "@/lib/max/chat-auth";
import { acceptMaxTerms, hasAcceptedMaxTerms, MAX_ACCEPT_TERMS_CALLBACK } from "@/lib/max/consent";
import { createMaxPaymentTicket, getOrCreateMaxPaymentUrl } from "@/lib/max/payment-tickets";
import { MAX_CONSENT_TEXT } from "@/lib/max/terms";
import {
  createMaxLinkTicket,
  findMaxIdentity,
  getMaxAccess,
  unlinkMaxIdentity,
} from "@/lib/max/identity-store";
import {
  cancelMaxJobAndCompleteUpdate,
  countMaxQueuedJobs,
  createMaxJobAndCompleteUpdate,
  findActiveMaxJob,
  getMaxJob,
  getMaxJobQueueInfo,
  releaseMaxJob,
  retryMaxJobAndCompleteUpdate,
  selectMaxDeliveryAndCompleteUpdate,
  selectMaxQualityAndCompleteUpdate,
  updateMaxJob,
  MaxJobActionError,
  type MaxDeliveryMode,
  type MaxJob,
  type MaxJobStatus,
  type MaxQueueInfo,
} from "@/lib/max/job-store";
import { parseMaxUpdate } from "@/lib/max/update";
import { completeMaxUpdate, type MaxInboxUpdate } from "@/lib/max/update-store";

export interface MaxLiveProgress {
  percent: number;
  label: string;
}

export interface MaxWorkerControls {
  cancelJob(jobId: string): void;
  cancelUserJobs(maxUserId: string): void;
  getJobProgress(jobId: string): MaxLiveProgress | null;
}

export class MaxAccessError extends Error {}

const MAX_CHAT_LOGIN_CALLBACK = "login:max";

function chatLoginButton(): MaxButton {
  return { type: "callback", text: "Через Max", payload: MAX_CHAT_LOGIN_CALLBACK };
}

function rateEmoji(index: number): string {
  return ["⚡", "🔥", "👑"][index] ?? "💳";
}

async function ratesText(): Promise<string> {
  const rates = RATES.map((rate, index) =>
    rate.hidden ? null : `${rateEmoji(index)} ${rate.title} — ${rate.priceRub} ₽`,
  )
    .filter(Boolean)
    .join("\n");
  const renewalNotice =
    (await getPaymentProvider()) === "yookassa"
      ? "\n\nОплата оформляет подписку с автопродлением. Отключить его можно в любой момент в личном кабинете."
      : "";
  return `${rates}${renewalNotice}`;
}

function webAppName(): string {
  return (
    process.env.MAX_WEBAPP_NAME?.trim() ||
    process.env.MAX_LEGAL_WEBAPP_NAME?.trim() ||
    "id511004795744_2_bot"
  );
}

async function paymentButtonRows(maxUserId: string): Promise<MaxButton[][]> {
  const access = await getMaxAccess(maxUserId);
  if (!access.user) return [[chatLoginButton()]];
  const rows: MaxButton[][] = [];
  for (const [rateIndex, rate] of RATES.entries()) {
    if (rate.hidden) continue;
    let paymentUrl: string;
    try {
      paymentUrl = await getOrCreateMaxPaymentUrl({
        maxUserId,
        appUserId: access.user.id,
        email: access.user.email,
        rateIndex,
      });
    } catch (error) {
      console.error(`MAX direct payment link failed for rate ${rateIndex}:`, error);
      const ticket = await createMaxPaymentTicket({
        maxUserId,
        appUserId: access.user.id,
        email: access.user.email,
        rateIndex,
      });
      paymentUrl = `${SITE_URL}/max/pay/start?ticket=${encodeURIComponent(ticket)}`;
    }
    rows.push([
      {
        type: "link",
        text: `${rateEmoji(rateIndex)} ${rate.title} — ${rate.priceRub} ₽`,
        url: paymentUrl,
      },
    ]);
  }
  return rows;
}

function legalDocumentButton(documentId: "agreement" | "privacy"): MaxButton {
  const text = documentId === "agreement" ? "Соглашение" : "Конфиденциальность";
  return { type: "open_app", text, web_app: webAppName(), payload: documentId };
}

async function sendTermsPrompt(maxUserId: string): Promise<void> {
  await sendMaxMessage(maxUserId, {
    text: ["Добро пожаловать!", MAX_CONSENT_TEXT].join("\n\n"),
    attachments: [
      {
        type: "inline_keyboard",
        payload: {
          buttons: [
            [legalDocumentButton("agreement"), legalDocumentButton("privacy")],
            [{ type: "callback", text: "✅ Принять и начать", payload: MAX_ACCEPT_TERMS_CALLBACK }],
          ],
        },
      },
    ],
  });
}

function helpText(): string {
  return [
    "Пришлите ссылку на видео RuTube — я предложу качество, скачаю ролик и отправлю его здесь.",
    "До 250 МБ отправлю видео с плеером MAX, больше — автоматически файлом MP4 (до 4 ГБ). Для файлов больше 4 ГБ используйте SaveTube на сайте.",
    "Сообщения с видео и файлами удаляются через 24 часа — сохраните нужное заранее.",
    "",
    "Команды:",
    "/start — привязать аккаунт и проверить доступ",
    "/login — войти по email и коду из письма",
    "/rates — тарифы SaveTube",
    "/status — аккаунт и статус подписки",
    "/unlink — отвязать аккаунт MAX",
    "/help — помощь",
  ].join("\n");
}

async function sendLinkPrompt(maxUserId: string, chatId: string): Promise<void> {
  const ticket = await createMaxLinkTicket(maxUserId, chatId);
  await sendMaxMessage(maxUserId, {
    text: [
      "🔐 Для скачивания нужна активная подписка SaveTube. Привяжите аккаунт одним из двух способов:",
      "1. Через Max: нажмите кнопку «Через Max» — бот попросит email, затем 6-значный код из письма. Если аккаунта с таким email ещё нет, он будет создан автоматически после правильного кода.",
      "2. Через сайт: нажмите кнопку «Через сайт» и подтвердите email там. Одноразовая ссылка действует 15 минут.",
    ].join("\n\n"),
    attachments: [
      {
        type: "inline_keyboard",
        payload: {
          buttons: [
            [chatLoginButton()],
            [
              {
                type: "link",
                text: "Через сайт",
                url: `${SITE_URL}/max/connect?ticket=${encodeURIComponent(ticket)}`,
              },
            ],
          ],
        },
      },
    ],
  });
}

async function handleStart(maxUserId: string, chatId: string): Promise<void> {
  if (!(await hasAcceptedMaxTerms(maxUserId))) {
    await sendTermsPrompt(maxUserId);
    return;
  }
  let access = await getMaxAccess(maxUserId);
  if (access.identity?.appUserId && !access.user) {
    await unlinkMaxIdentity(maxUserId);
    access = { identity: null, user: null, active: false };
  }
  if (!access.identity?.appUserId || !access.user) {
    await sendLinkPrompt(maxUserId, chatId);
    return;
  }
  await sendMaxMessage(maxUserId, {
    text: [
      "SaveTube в MAX",
      `Аккаунт: ${access.user.email}`,
      access.active
        ? "✅ Подписка активна. Пришлите ссылку на видео RuTube."
        : `❌ Активной подписки нет.\nВыберите тариф:\n${await ratesText()}`,
    ].join("\n\n"),
    ...(access.active
      ? {}
      : {
          attachments: [
            {
              type: "inline_keyboard" as const,
              payload: { buttons: await paymentButtonRows(maxUserId) },
            },
          ],
        }),
  });
}

function extractRutubeLink(text: string): { videoId: string; sourceUrl: string } | null {
  const urls = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  for (const sourceUrl of urls) {
    const videoId = parseRutubeUrl(sourceUrl);
    if (videoId) return { videoId, sourceUrl };
  }
  return null;
}

export async function assertMaxJobAccess(job: MaxJob): Promise<void> {
  const identity = await findMaxIdentity(job.maxUserId);
  const user = await findUserById(job.appUserId);
  if (!identity || identity.appUserId !== job.appUserId || !user) {
    throw new MaxAccessError("Аккаунт MAX отвязан. Выполните /start и привяжите его заново.");
  }
  if (!(await hasActiveSubscription(user.email))) {
    throw new MaxAccessError(
      "Подписка закончилась. Продлите её на сайте SaveTube и повторите задачу.",
    );
  }
}

async function handleUrl(
  update: MaxInboxUpdate,
  maxUserId: string,
  chatId: string,
  text: string,
): Promise<void> {
  if (!(await hasAcceptedMaxTerms(maxUserId))) {
    await sendTermsPrompt(maxUserId);
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }

  const auth = await handleMaxChatLoginText({ maxUserId, chatId, text });
  if (auth.handled) {
    const sanitizedPayload = redactMaxAuthPayload(update.payload);
    try {
      let attachments;
      if (auth.kind === "linked") {
        attachments = auth.active
          ? undefined
          : [
              {
                type: "inline_keyboard" as const,
                payload: { buttons: await paymentButtonRows(maxUserId) },
              },
            ];
      } else if (auth.kind === "prompt") {
        const ticket = await createMaxLinkTicket(maxUserId, chatId);
        attachments = [
          {
            type: "inline_keyboard" as const,
            payload: {
              buttons: [
                [chatLoginButton()],
                [
                  {
                    type: "link" as const,
                    text: "Через сайт",
                    url: `${SITE_URL}/max/connect?ticket=${encodeURIComponent(ticket)}`,
                  },
                ],
              ],
            },
          },
        ];
      }
      const textBody =
        auth.kind === "linked"
          ? [
              auth.text,
              `Аккаунт: ${auth.email}`,
              auth.active
                ? "✅ Подписка активна. Пришлите ссылку на видео RuTube."
                : `❌ Активной подписки нет.\nВыберите тариф:\n${await ratesText()}`,
            ].join("\n\n")
          : auth.text;
      await sendMaxMessage(maxUserId, {
        text: textBody,
        ...(attachments ? { attachments } : {}),
      });
    } finally {
      await completeMaxUpdate(update.key, update.leaseOwner, sanitizedPayload);
    }
    return;
  }

  const link = extractRutubeLink(text);
  if (!link) {
    await sendMaxMessage(maxUserId, {
      text: "Не нашёл ссылку RuTube. Пришлите адрес вида https://rutube.ru/video/… или /help.",
    });
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }

  const access = await getMaxAccess(maxUserId);
  if (!access.identity?.appUserId || !access.user) {
    await sendLinkPrompt(maxUserId, chatId);
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }
  if (!access.active) {
    await sendMaxMessage(maxUserId, {
      text: `❌ Скачивание в боте доступно только по подписке.\n\nВыберите тариф:\n${await ratesText()}`,
      attachments: [
        { type: "inline_keyboard", payload: { buttons: await paymentButtonRows(maxUserId) } },
      ],
    });
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }

  const existing = await findActiveMaxJob(maxUserId, link.videoId);
  if (existing) {
    await sendMaxMessage(maxUserId, {
      text: "Это видео уже есть в текущей задаче. Используйте последнее сообщение с качествами и статусом.",
    });
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }
  if ((await countMaxQueuedJobs()) >= getMaxBotConfig().queueLimit) {
    await sendMaxMessage(maxUserId, {
      text: "Очередь скачивания заполнена. Попробуйте ещё раз через несколько минут.",
    });
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }

  await createMaxJobAndCompleteUpdate(update, {
    maxUserId,
    chatId,
    appUserId: access.user.id,
    videoId: link.videoId,
    sourceUrl: link.sourceUrl,
  });
}

export function cancelButton(jobId: string): MaxButton[][] {
  return [
    [
      { type: "callback", text: "⏳ Статус", payload: `s:${jobId}` },
      { type: "callback", text: "Отменить", payload: `c:${jobId}` },
    ],
  ];
}

function retryButton(jobId: string): MaxButton[][] {
  return [
    [
      { type: "callback", text: "⏳ Статус", payload: `s:${jobId}` },
      { type: "callback", text: "Повторить", payload: `r:${jobId}` },
    ],
  ];
}

export async function editMaxJobMessage(
  job: MaxJob,
  text: string,
  buttons?: MaxButton[][],
): Promise<void> {
  if (!job.messageId) return;
  try {
    await editMaxMessage(job.messageId, {
      text: text.slice(0, 4000),
      attachments: buttons ? [{ type: "inline_keyboard", payload: { buttons } }] : [],
      notify: false,
    });
  } catch (error) {
    console.error(`MAX edit failed for job ${job.id}:`, error);
  }
}

function maxDeliveryNotice(job: MaxJob): string {
  return job.deliveryFallback
    ? "\n\nФайл больше 250 МБ. Как видео MAX позволяет отправлять только до 250 МБ, поэтому отправляю файлом."
    : "";
}

function maxHeartbeatText(): string {
  const time = new Date().toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "Europe/Moscow",
  });
  return `⏳ Обновлено: ${time}`;
}

export function maxProgressText(
  job: MaxJob,
  phase: string,
  percent: number,
  queue?: MaxQueueInfo,
): string {
  const normalized = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.floor(normalized / 10);
  const queueText = queue ? `\nПозиция в очереди: ${queue.position} из ${queue.total}` : "";
  return `${job.title ?? "Видео RuTube"}${maxDeliveryNotice(job)}\n\n${phase}${queueText}\n[${"█".repeat(filled)}${"░".repeat(10 - filled)}] ${normalized}%\n${maxHeartbeatText()}`;
}

function maxUploadedStages(job: MaxJob): string {
  const size = job.fileSize === null ? "" : ` — ${Math.round(job.fileSize / 1_000_000)} МБ`;
  return `Скачивание и сборка MP4: 100%\nЗагрузка в MAX: 100%${size}`;
}

function maxProcessingSeconds(job: MaxJob): number {
  return job.processingStartedAt
    ? Math.max(0, Math.floor((Date.now() - job.processingStartedAt) / 1000))
    : 0;
}

function maxElapsedText(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return hours > 0
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

export function maxProcessingText(job: MaxJob): string {
  const processingLabel =
    job.deliveryMode === "file" ? "MAX обрабатывает файл…" : "MAX обрабатывает видео…";
  const position = Math.floor(Date.now() / 10_000) % 10;
  const activityBar = `[${"░".repeat(position)}█${"░".repeat(9 - position)}]`;
  return `${job.title ?? "Видео RuTube"}${maxDeliveryNotice(job)}\n\n${maxUploadedStages(job)}\n\n${processingLabel}\n${activityBar}\nОжидание: ${maxElapsedText(maxProcessingSeconds(job))}\nТочный процент этой стадии MAX не предоставляет.\n${maxHeartbeatText()}`;
}

export function maxSendingText(job: MaxJob): string {
  const label = job.deliveryMode === "file" ? "Отправка файла в чат…" : "Отправка видео в чат…";
  return `${job.title ?? "Видео RuTube"}${maxDeliveryNotice(job)}\n\n${maxUploadedStages(job)}\n\n${label}\n${maxHeartbeatText()}`;
}

export function maxDownloadName(job: MaxJob): string {
  const quality = job.selectedQuality === null ? null : job.qualities[job.selectedQuality];
  return `${job.title ?? "Видео RuTube"}${quality ? ` - ${quality.qualityLabel}` : ""}`;
}

export function maxAttachmentText(job: MaxJob): string {
  const title = job.title ?? "Видео RuTube";
  const retention = "\n\n⏰ Это сообщение будет удалено через 24 часа. Сохраните видео заранее.";
  if (job.deliveryFallback) {
    return `${title}\n\nФайл больше 250 МБ. Как видео MAX позволяет отправлять только до 250 МБ, поэтому вот файл.${retention}`;
  }
  return `${title}${retention}`;
}

export async function prepareMaxJob(job: MaxJob): Promise<void> {
  await assertMaxJobAccess(job);
  const messageId = await sendMaxMessage(job.maxUserId, { text: "Проверяю видео" });
  job.messageId = messageId;
  await updateMaxJob(job.id, { messageId }, job.leaseOwner ?? undefined);
  let dots = 0;
  let editChain: Promise<void> = Promise.resolve();
  const animation = setInterval(() => {
    dots = (dots % 3) + 1;
    const text = `Проверяю видео${".".repeat(dots)}`;
    editChain = editChain.then(async () => {
      await editMaxMessage(messageId, {
        text,
        notify: false,
      }).catch(() => {});
    });
  }, 1000);
  try {
    const info = await getVideoInfo(job.videoId);
    const buttons: MaxButton[][] = info.qualities.map((quality, index) => [
      {
        type: "callback",
        text: `${quality.qualityLabel} — ${quality.description}`,
        payload: `q:${job.id}:${index}`,
      },
    ]);
    await editMaxMessage(messageId, {
      text: [
        info.metadata.title,
        info.metadata.duration
          ? `Длительность: ${Math.floor(info.metadata.duration / 60)}:${String(info.metadata.duration % 60).padStart(2, "0")}`
          : null,
        "Выберите качество:",
      ]
        .filter(Boolean)
        .join("\n\n"),
      attachments: [{ type: "inline_keyboard", payload: { buttons } }],
      notify: true,
    });
    await updateMaxJob(
      job.id,
      {
        title: info.metadata.title,
        durationSec: info.metadata.duration,
        qualities: info.qualities,
        status: "awaiting_quality",
        attempts: 0,
        lastError: null,
      },
      job.leaseOwner ?? undefined,
    );
    if (job.leaseOwner) {
      await releaseMaxJob(job.id, job.leaseOwner).catch((error) => {
        console.error(`MAX job release failed for ${job.id}:`, error);
      });
    }
  } finally {
    clearInterval(animation);
    await editChain;
  }
}

export async function maxCurrentStatusText(
  job: MaxJob,
  liveProgress?: MaxLiveProgress | null,
): Promise<string> {
  if (liveProgress && (job.status === "downloading" || job.status === "uploading")) {
    return maxProgressText(job, liveProgress.label, liveProgress.percent);
  }
  if (job.status === "ready_to_send") return maxProcessingText(job);
  if (job.status === "sending") return maxSendingText(job);
  const phases: Record<MaxJobStatus, string> = {
    new: "Получаем информацию о видео…",
    awaiting_quality: "Ожидание выбора качества",
    awaiting_format: "Ожидание выбора формата",
    queued: "Ожидание в очереди",
    downloading: "Скачивание и сборка MP4",
    uploading: "Загрузка в MAX",
    ready_to_send: "MAX обрабатывает файл",
    sending: "Отправка в чат",
    send_unknown: "Отправка не подтверждена",
    completed: "Готово",
    failed: "Ошибка обработки",
    cancelled: "Задача отменена",
  };
  const queue = job.status === "queued" ? await getMaxJobQueueInfo(job) : null;
  return maxProgressText(job, phases[job.status], job.progress, queue ?? undefined);
}

async function handleCallback(update: MaxInboxUpdate, controls: MaxWorkerControls): Promise<void> {
  const context = parseMaxUpdate(update.payload);
  if (!context.callbackId) {
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }
  if (context.callbackPayload === MAX_ACCEPT_TERMS_CALLBACK) {
    await acceptMaxTerms(context.maxUserId, {
      source: "chat",
      eventKey: update.key,
      chatId: context.chatId,
      callbackId: context.callbackId,
      profile: update.payload.callback?.user ?? null,
      chat: update.payload.message?.recipient ?? null,
      payload: update.payload,
    });
    await answerMaxCallback(context.callbackId, "Условия приняты. Можно начинать!");
    const identity = await findMaxIdentity(context.maxUserId);
    const chatId = context.chatId ?? identity?.chatId;
    if (chatId) await handleStart(context.maxUserId, chatId);
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }
  if (context.callbackPayload === MAX_CHAT_LOGIN_CALLBACK) {
    if (!(await hasAcceptedMaxTerms(context.maxUserId))) {
      await answerMaxCallback(context.callbackId, "Сначала примите условия использования.");
      await sendTermsPrompt(context.maxUserId);
    } else {
      await clearMaxChatLoginSafe(context.maxUserId);
      await answerMaxCallback(context.callbackId, "Шаг 1 из 2: отправьте email в чат.");
      await sendMaxMessage(context.maxUserId, {
        text: [
          "Вход через MAX — 2 шага:",
          "Шаг 1 из 2: отправьте email от аккаунта SaveTube.",
          "Шаг 2 из 2: когда придёт письмо, отправьте сюда 6-значный код.",
        ].join("\n\n"),
      });
    }
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }
  const match = context.callbackPayload.match(/^([qcdrs]):([0-9a-f-]{36})(?::(\d+|video|file))?$/i);
  if (!match) {
    await answerMaxCallback(context.callbackId, "Неизвестное действие.");
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }
  const action = match[1].toLowerCase();
  const job = await getMaxJob(match[2]);
  if (!job || job.maxUserId !== context.maxUserId) {
    await answerMaxCallback(context.callbackId, "Задача недоступна.");
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }
  if (action !== "c" && !(await hasAcceptedMaxTerms(context.maxUserId))) {
    await answerMaxCallback(context.callbackId, "Сначала примите условия использования.");
    await sendTermsPrompt(context.maxUserId);
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }

  try {
    if (action === "c") {
      const cancelled = await cancelMaxJobAndCompleteUpdate(update, job.id);
      if (cancelled) controls.cancelJob(job.id);
      await answerMaxCallback(
        context.callbackId,
        cancelled ? "Задача отменена." : "Задача уже завершена.",
      );
      await editMaxJobMessage(
        job,
        `${job.title ?? "Видео"}\n\nЗадача отменена.`,
        retryButton(job.id),
      );
      return;
    }

    await assertMaxJobAccess(job);
    if (action === "s") {
      const liveProgress = controls.getJobProgress(job.id);
      const notification =
        liveProgress && (job.status === "downloading" || job.status === "uploading")
          ? `${liveProgress.label}: ${Math.round(liveProgress.percent)}%`
          : job.status === "ready_to_send"
            ? `MAX ещё обрабатывает файл. Ожидание: ${maxElapsedText(maxProcessingSeconds(job))}.`
            : "Статус обновлён.";
      await answerMaxCallback(context.callbackId, notification);
      await editMaxJobMessage(
        job,
        await maxCurrentStatusText(job, liveProgress),
        cancelButton(job.id),
      );
      await completeMaxUpdate(update.key, update.leaseOwner);
      return;
    }
    if (action === "r") {
      await retryMaxJobAndCompleteUpdate(update, job);
      await answerMaxCallback(context.callbackId, "Повторяю задачу.");
      await editMaxJobMessage(
        job,
        `${job.title ?? "Видео"}\n\nЗадача поставлена в очередь.`,
        cancelButton(job.id),
      );
      return;
    }

    if (action === "d") {
      const deliveryMode: MaxDeliveryMode | null =
        match[3] === "video" ? "video" : match[3] === "file" ? "file" : null;
      if (!deliveryMode) throw new MaxJobActionError("Неизвестный формат отправки.");
      await selectMaxDeliveryAndCompleteUpdate(update, job.id, deliveryMode);
      await answerMaxCallback(
        context.callbackId,
        deliveryMode === "video" ? "Отправлю видео с плеером MAX." : "Отправлю файл MP4.",
      );
      const queuedJob = (await getMaxJob(job.id)) ?? job;
      const queueInfo = await getMaxJobQueueInfo(queuedJob);
      await editMaxJobMessage(
        queuedJob,
        maxProgressText(
          queuedJob,
          deliveryMode === "video"
            ? "Ожидание в очереди — видео в MAX"
            : "Ожидание в очереди — файл MP4",
          0,
          queueInfo ?? undefined,
        ),
        cancelButton(job.id),
      );
      return;
    }

    const qualityIndex = Number(match[3]);
    if (!Number.isInteger(qualityIndex) || !job.qualities[qualityIndex]) {
      throw new MaxJobActionError("Это качество больше недоступно. Отправьте ссылку заново.");
    }
    await selectMaxQualityAndCompleteUpdate(update, job.id, qualityIndex);
    await answerMaxCallback(
      context.callbackId,
      `Выбрано ${job.qualities[qualityIndex].qualityLabel}.`,
    );
    const queuedJob = (await getMaxJob(job.id)) ?? job;
    const queueInfo = await getMaxJobQueueInfo(queuedJob);
    await editMaxJobMessage(
      queuedJob,
      maxProgressText(queuedJob, "Ожидание в очереди", 0, queueInfo ?? undefined),
      cancelButton(job.id),
    );
  } catch (error) {
    if (error instanceof MaxJobActionError || error instanceof MaxAccessError) {
      await answerMaxCallback(context.callbackId, error.message.slice(0, 200));
      await completeMaxUpdate(update.key, update.leaseOwner);
      return;
    }
    throw error;
  }
}

export async function handleMaxUpdate(
  update: MaxInboxUpdate,
  controls: MaxWorkerControls,
): Promise<void> {
  const context = parseMaxUpdate(update.payload);
  if (context.fromBot || context.chatType === "chat" || context.chatType === "channel") {
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }
  if (context.type === "message_callback") {
    await handleCallback(update, controls);
    return;
  }
  const identity = await findMaxIdentity(context.maxUserId);
  const chatId = context.chatId ?? identity?.chatId;
  if (!chatId) {
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }
  if (context.type === "bot_started") {
    await handleStart(context.maxUserId, chatId);
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }

  const text = context.text.trim();
  const command = text.split(/\s+/, 1)[0].toLowerCase().split("@", 1)[0];
  if (command === "/start") await handleStart(context.maxUserId, chatId);
  else if (command === "/login") {
    if (await hasAcceptedMaxTerms(context.maxUserId)) {
      await sendLinkPrompt(context.maxUserId, chatId);
    } else {
      await sendTermsPrompt(context.maxUserId);
    }
  } else if (command === "/help") await sendMaxMessage(context.maxUserId, { text: helpText() });
  else if (command === "/rates") {
    await sendMaxMessage(context.maxUserId, {
      text: `💳 Тарифы SaveTube — общие для сайта и бота:\n\n${await ratesText()}`,
      attachments: [
        {
          type: "inline_keyboard",
          payload: { buttons: await paymentButtonRows(context.maxUserId) },
        },
      ],
    });
  } else if (command === "/status") await handleStart(context.maxUserId, chatId);
  else if (command === "/unlink") {
    await clearMaxChatLoginSafe(context.maxUserId);
    const identity = await findMaxIdentity(context.maxUserId);
    if (identity?.appUserId) {
      await unlinkMaxIdentity(context.maxUserId);
      controls.cancelUserJobs(context.maxUserId);
    }
    await sendMaxMessage(context.maxUserId, {
      text: identity?.appUserId
        ? "Аккаунт отвязан, активные задачи отменены. /start — привязать другой аккаунт."
        : "Аккаунт MAX ещё не привязан.",
    });
  } else {
    await handleUrl(update, context.maxUserId, chatId, text);
    return;
  }
  await completeMaxUpdate(update.key, update.leaseOwner);
}

export function friendlyMaxJobError(error: unknown): string {
  if (error instanceof MaxAccessError || error instanceof RutubeApiError) return error.message;
  if (
    error instanceof Error &&
    (error.name === "MaxFileTooLargeError" || error.name === "MaxAttachmentTimeoutError")
  ) {
    return error.message;
  }
  return "Не удалось обработать видео. Попробуйте повторить или выбрать другое качество.";
}
