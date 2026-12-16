import { findUserById } from "@/lib/auth/user-store";
import { hasActiveSubscription } from "@/lib/payments-store";
import { RATES } from "@/lib/rates";
import { getVideoInfo, parseRutubeUrl, RutubeApiError } from "@/lib/rutube";
import { SITE_URL } from "@/lib/site";
import { answerMaxCallback, editMaxMessage, sendMaxMessage, type MaxButton } from "@/lib/max/api";
import { getMaxBotConfig } from "@/lib/max/config";
import type { MaxProcessingEstimate } from "@/lib/max/estimate";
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
  releaseMaxJob,
  retryMaxJobAndCompleteUpdate,
  selectMaxQualityAndCompleteUpdate,
  updateMaxJob,
  MaxJobActionError,
  type MaxJob,
} from "@/lib/max/job-store";
import { parseMaxUpdate } from "@/lib/max/update";
import { completeMaxUpdate, type MaxInboxUpdate } from "@/lib/max/update-store";

export interface MaxWorkerControls {
  cancelJob(jobId: string): void;
  cancelUserJobs(maxUserId: string): void;
}

export class MaxAccessError extends Error {}

function ratesText(): string {
  return RATES.filter((rate) => !rate.hidden)
    .map((rate) => `• ${rate.title} — ${rate.priceRub} ₽`)
    .join("\n");
}

function payButton(): MaxButton[] {
  return [{ type: "link", text: "Оформить подписку", url: `${SITE_URL}/max/pay` }];
}

function helpText(): string {
  return [
    "Пришлите ссылку на видео RuTube — я предложу доступные качества, скачаю ролик и отправлю его здесь.",
    "",
    "Команды:",
    "/start — привязать аккаунт и проверить доступ",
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
      "Для скачивания нужна активная подписка SaveTube.",
      "Сначала привяжите аккаунт по одноразовой ссылке и подтвердите email кодом из письма.",
      "Ссылка действует 15 минут.",
    ].join("\n\n"),
    attachments: [
      {
        type: "inline_keyboard",
        payload: {
          buttons: [
            [
              {
                type: "link",
                text: "Привязать аккаунт SaveTube",
                url: `${SITE_URL}/max/connect?ticket=${encodeURIComponent(ticket)}`,
              },
            ],
            payButton(),
          ],
        },
      },
    ],
  });
}

async function handleStart(maxUserId: string, chatId: string): Promise<void> {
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
        ? "Подписка активна. Пришлите ссылку на видео RuTube."
        : `Активной подписки нет.\n${ratesText()}`,
    ].join("\n\n"),
    ...(access.active
      ? {}
      : {
          attachments: [{ type: "inline_keyboard" as const, payload: { buttons: [payButton()] } }],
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
      text: `Скачивание в боте доступно только по подписке.\n\n${ratesText()}`,
      attachments: [{ type: "inline_keyboard", payload: { buttons: [payButton()] } }],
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

function cancelButton(jobId: string): MaxButton[][] {
  return [[{ type: "callback", text: "Отменить", payload: `c:${jobId}` }]];
}

function retryButton(jobId: string): MaxButton[][] {
  return [[{ type: "callback", text: "Повторить", payload: `r:${jobId}` }]];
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

export function maxProgressText(job: MaxJob, phase: string, percent: number): string {
  const normalized = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.floor(normalized / 10);
  return `${job.title ?? "Видео RuTube"}\n\n${phase}\n[${"█".repeat(filled)}${"░".repeat(10 - filled)}] ${normalized}%`;
}

function maxUploadedStages(job: MaxJob): string {
  const size = job.fileSize === null ? "" : ` — ${Math.round(job.fileSize / 1_000_000)} МБ`;
  return `Скачивание и сборка MP4: 100%\nЗагрузка в MAX: 100%${size}`;
}

function maxMinutesText(minutes: number): string {
  if (minutes < 1) return "меньше минуты";
  const value = Math.floor(minutes);
  const lastTwo = value % 100;
  if (lastTwo >= 11 && lastTwo <= 14) return `${value} минут`;
  if (value % 10 === 1) return `${value} минуту`;
  if (value % 10 >= 2 && value % 10 <= 4) return `${value} минуты`;
  return `${value} минут`;
}

function maxRemainingText(waitingMinutes: number, estimate?: MaxProcessingEstimate): string | null {
  if (!estimate) return null;
  const fromMinutes = Math.max(0, Math.floor(estimate.fromMinutes - waitingMinutes));
  const toMinutes = Math.max(0, Math.ceil(estimate.toMinutes - waitingMinutes));
  if (toMinutes === 0) return "Обработка занимает больше времени, чем ожидалось.";
  if (fromMinutes === 0) return `Ориентировочно: ещё до ${maxMinutesText(toMinutes)}`;
  if (fromMinutes === toMinutes) return `Ориентировочно: ещё ${maxMinutesText(toMinutes)}`;
  return `Ориентировочно: ещё ${fromMinutes}–${maxMinutesText(toMinutes)}`;
}

export function maxProcessingText(
  job: MaxJob,
  waitingMinutes: number,
  estimate?: MaxProcessingEstimate,
): string {
  const remaining = maxRemainingText(waitingMinutes, estimate);
  return `${job.title ?? "Видео RuTube"}\n\n${maxUploadedStages(job)}\n\nMAX обрабатывает видео…\nОжидание: ${maxMinutesText(waitingMinutes)}${remaining ? `\n${remaining}` : ""}\nПроцент этой стадии MAX не предоставляет.`;
}

export function maxSendingText(job: MaxJob): string {
  return `${job.title ?? "Видео RuTube"}\n\n${maxUploadedStages(job)}\n\nОтправка видео в чат…`;
}

export async function prepareMaxJob(job: MaxJob): Promise<void> {
  await assertMaxJobAccess(job);
  const info = await getVideoInfo(job.videoId);
  const buttons: MaxButton[][] = info.qualities.map((quality, index) => [
    {
      type: "callback",
      text: `${quality.qualityLabel} — ${quality.description}`,
      payload: `q:${job.id}:${index}`,
    },
  ]);
  const messageId = await sendMaxMessage(job.maxUserId, {
    text: [
      info.metadata.title,
      info.metadata.duration
        ? `Длительность: ${Math.floor(info.metadata.duration / 60)}:${String(info.metadata.duration % 60).padStart(2, "0")}`
        : null,
      "Выберите качество. После сборки и загрузки видео появится в этом чате.",
    ]
      .filter(Boolean)
      .join("\n\n"),
    attachments: [{ type: "inline_keyboard", payload: { buttons } }],
  });
  await updateMaxJob(
    job.id,
    {
      title: info.metadata.title,
      durationSec: info.metadata.duration,
      qualities: info.qualities,
      status: "awaiting_quality",
      messageId,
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
}

async function handleCallback(update: MaxInboxUpdate, controls: MaxWorkerControls): Promise<void> {
  const context = parseMaxUpdate(update.payload);
  if (!context.callbackId) {
    await completeMaxUpdate(update.key, update.leaseOwner);
    return;
  }
  const match = context.callbackPayload.match(/^([qcr]):([0-9a-f-]{36})(?::(\d+))?$/i);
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

    const qualityIndex = Number(match[3]);
    if (!Number.isInteger(qualityIndex) || !job.qualities[qualityIndex]) {
      throw new MaxJobActionError("Это качество больше недоступно. Отправьте ссылку заново.");
    }
    await selectMaxQualityAndCompleteUpdate(update, job.id, qualityIndex);
    await answerMaxCallback(
      context.callbackId,
      `Выбрано ${job.qualities[qualityIndex].qualityLabel}.`,
    );
    await editMaxJobMessage(
      job,
      maxProgressText(job, "Ожидание в очереди", 0),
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
  else if (command === "/help") await sendMaxMessage(context.maxUserId, { text: helpText() });
  else if (command === "/rates") {
    await sendMaxMessage(context.maxUserId, {
      text: `Тарифы SaveTube — общие для сайта и бота:\n\n${ratesText()}`,
      attachments: [{ type: "inline_keyboard", payload: { buttons: [payButton()] } }],
    });
  } else if (command === "/status") await handleStart(context.maxUserId, chatId);
  else if (command === "/unlink") {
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
