import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  getMaxMe,
  deleteMaxMessage,
  sendMaxFile,
  sendMaxMessage,
  sendMaxVideo,
  setMaxCommands,
  subscribeMaxWebhook,
  MaxApiError,
  MaxNetworkError,
} from "@/lib/max/api";
import {
  assertMaxJobAccess,
  editMaxJobMessage,
  friendlyMaxJobError,
  handleMaxUpdate,
  cancelButton,
  maxAttachmentText,
  maxDownloadName,
  maxProcessingText,
  maxProgressText,
  maxSendingText,
  prepareMaxJob,
  MaxAccessError,
  type MaxLiveProgress,
} from "@/lib/max/bot";
import {
  MAX_BOT_COMMANDS,
  getMaxBotConfig,
  getMaxBotToken,
  getMaxWebhookSecret,
  getMaxWebhookUrl,
  type MaxBotConfig,
} from "@/lib/max/config";
import {
  cleanupMaxSpool,
  downloadVideoToMp4,
  ensureMaxSpool,
  getMaxConcurrency,
  hasMaxSpoolCapacity,
  MaxCancelledError,
  removeMaxJobFile,
} from "@/lib/max/ffmpeg";
import {
  claimMaxJob,
  getMaxJob,
  getMaxJobQueueInfo,
  heartbeatMaxJob,
  listMaxQueuedJobsWithMessages,
  listMaxProcessingJobsWithMessages,
  listMaxSpoolProtectedFiles,
  listMaxDeliveriesToDelete,
  markMaxDeliveryDeleted,
  deferMaxDeliveryDeletion,
  recoverUncertainMaxSends,
  releaseMaxJob,
  retryMaxJob,
  updateMaxJob,
  type MaxJob,
  type MaxJobPatch,
  type MaxJobStatus,
} from "@/lib/max/job-store";
import { recordDownloadMetric } from "@/lib/download-metrics";
import { hasActiveSubscription } from "@/lib/payments-store";
import {
  claimMaxExpiryNotification,
  completeMaxExpiryNotification,
  enqueueMaxExpiryNotifications,
  maxExpiryNotificationText,
  retryMaxExpiryNotification,
} from "@/lib/max/expiry-notifications";
import {
  claimMaxPaymentNotification,
  completeMaxPaymentNotification,
  maxPaymentNotificationText,
  retryMaxPaymentNotification,
} from "@/lib/max/payment-notifications";
import { ensureMaxBotSchema, requireMaxDb } from "@/lib/max/schema";
import { uploadMaxResumable } from "@/lib/max/upload";
import { SITE_URL } from "@/lib/site";
import {
  claimMaxUpdate,
  cleanupMaxHistory,
  heartbeatMaxUpdate,
  retryMaxUpdate,
} from "@/lib/max/update-store";

const execFileAsync = promisify(execFile);
const DELIVERY_MESSAGE_TTL_MS = 24 * 60 * 60 * 1000;
const DELIVERY_DELETE_SPACING_MS = 600;
let deliveryCleanupRunning = false;
const queueMessageKeys = new Map<string, string>();
let queueMessagesRunning = false;

class ProgressReporter {
  private phase: "download" | "upload" | "process" | "send" = "download";
  private ratio = 0;
  private lastPublished = "";
  private chain: Promise<void> = Promise.resolve();
  private stopped = false;
  private timer: ReturnType<typeof setInterval>;

  constructor(private job: MaxJob) {
    this.timer = setInterval(() => this.publish(), 2000);
  }

  setJob(job: MaxJob): void {
    this.job = job;
  }

  set(phase: "download" | "upload" | "process" | "send", ratio: number): void {
    this.phase = phase;
    this.ratio = Math.max(0, Math.min(1, ratio));
  }

  snapshot(): MaxLiveProgress {
    if (this.phase === "upload") return { percent: this.ratio * 100, label: "Загрузка в MAX" };
    if (this.phase === "process") return { percent: 100, label: "MAX обрабатывает видео" };
    if (this.phase === "send") return { percent: 100, label: "Отправка видео в чат" };
    return { percent: this.ratio * 100, label: "Скачивание и сборка MP4" };
  }

  private publish(): void {
    if (this.stopped || this.job.status === "new") return;
    const phase = this.phase;
    const job = this.job;
    const { percent, label } = this.snapshot();
    const rounded = Math.round(percent);
    const key = `${label}:${rounded}:${Math.floor(Date.now() / 10_000)}`;
    if (key === this.lastPublished) return;
    this.lastPublished = key;
    this.chain = this.chain.then(async () => {
      const text =
        phase === "process"
          ? maxProcessingText(job)
          : phase === "send"
            ? maxSendingText(job)
            : maxProgressText(job, label, rounded);
      await updateMaxJob(job.id, { progress: rounded }, job.leaseOwner ?? undefined).catch(
        (error) => {
          console.error(`MAX progress save failed for ${job.id}:`, error);
        },
      );
      await editMaxJobMessage(job, text, cancelButton(job.id));
    });
  }

  async flush(): Promise<void> {
    this.publish();
    await this.chain;
  }

  async stop(): Promise<void> {
    if (this.stopped) {
      await this.chain;
      return;
    }
    this.stopped = true;
    clearInterval(this.timer);
    await this.chain;
  }
}

const activeReporters = new Map<string, ProgressReporter>();

async function notifyFailedJob(job: MaxJob, error: unknown): Promise<void> {
  const text = `${job.title ?? "Видео RuTube"}\n\n${friendlyMaxJobError(error)}`;
  const retry = [{ type: "callback" as const, text: "Повторить", payload: `r:${job.id}` }];
  const buttons =
    error instanceof Error && error.name === "MaxFileTooLargeError"
      ? [[{ type: "link" as const, text: "Скачать на сайте", url: SITE_URL }], retry]
      : [retry];
  if (job.messageId) {
    await editMaxJobMessage(job, text, buttons);
    return;
  }
  try {
    const messageId = await sendMaxMessage(job.maxUserId, {
      text,
      attachments: [{ type: "inline_keyboard", payload: { buttons } }],
    });
    await updateMaxJob(job.id, { messageId });
  } catch (sendError) {
    console.error(`MAX failure notification failed for ${job.id}:`, sendError);
  }
}

async function runClaimedJob(
  claimed: MaxJob,
  config: MaxBotConfig,
  controller: AbortController,
): Promise<void> {
  let job = claimed;
  let stage: MaxJobStatus = claimed.status;
  const owner = claimed.leaseOwner;
  if (!owner) throw new Error("MAX job lease is missing");
  const reporter = new ProgressReporter(job);
  activeReporters.set(job.id, reporter);
  let heartbeatFailures = 0;
  const heartbeat = setInterval(() => {
    void heartbeatMaxJob(job.id, owner)
      .then((alive) => {
        heartbeatFailures = alive ? 0 : heartbeatFailures + 1;
        if (!alive) controller.abort(new MaxCancelledError());
      })
      .catch((error) => {
        heartbeatFailures += 1;
        console.error(`MAX heartbeat failed for ${job.id}:`, error);
        if (heartbeatFailures >= 3) controller.abort(new Error("Потеряна связь с базой данных."));
      });
  }, 15_000);
  const timeout = setTimeout(() => {
    controller.abort(new Error("Превышено время выполнения задачи."));
  }, config.jobTimeoutMs);

  const setStage = async (status: MaxJobStatus, progress: number, patch: MaxJobPatch = {}) => {
    await updateMaxJob(job.id, { ...patch, status, progress }, owner);
    job = { ...job, ...patch, status, progress };
    reporter.setJob(job);
    stage = status;
  };

  const sendReadyAttachment = async (): Promise<void> => {
    if (!job.uploadToken) throw new Error("MAX upload token is missing");
    await assertMaxJobAccess(job);
    if (job.fileSize && job.uploadOffset >= job.fileSize && job.uploadCheckpointValid) {
      await removeMaxJobFile(config, job.id).catch((error) => {
        console.error(`MAX uploaded file cleanup failed for ${job.id}:`, error);
      });
    }
    if (!job.processingStartedAt) {
      await setStage("ready_to_send", 100, { processingStartedAt: Date.now() });
    }
    const processingError =
      job.deliveryMode === "file" ? "MAX ещё обрабатывает файл." : "MAX ещё обрабатывает видео.";
    const alreadyWaiting = job.lastError === processingError;
    reporter.set(alreadyWaiting ? "process" : "send", 1);
    await reporter.flush();
    await setStage("sending", 100);
    let deliveryMessageId: string | null = null;
    try {
      const send = job.deliveryMode === "file" ? sendMaxFile : sendMaxVideo;
      deliveryMessageId = await send(
        job.maxUserId,
        job.uploadToken,
        maxAttachmentText(job),
        controller.signal,
      );
    } catch (error) {
      if (controller.signal.aborted && controller.signal.reason instanceof MaxCancelledError) {
        throw controller.signal.reason;
      }
      if (error instanceof MaxApiError && error.code === "attachment.not.ready") {
        const maxProcessingAttempts = Math.max(20, Math.ceil(config.jobTimeoutMs / 30_000));
        if (job.attempts >= maxProcessingAttempts) {
          await setStage("ready_to_send", 100, {
            lastError:
              job.deliveryMode === "file"
                ? "MAX не завершил обработку файла вовремя."
                : "MAX не завершил обработку видео вовремя.",
          });
          const timeoutError = new Error(
            `MAX обрабатывает ${job.deliveryMode === "file" ? "файл" : "видео"} дольше обычного. Нажмите «Повторить» через несколько минут — скачивать ролик заново не потребуется.`,
          );
          timeoutError.name = "MaxAttachmentTimeoutError";
          throw timeoutError;
        }
        await setStage("ready_to_send", 100, {
          availableAt: Date.now() + 30_000,
          lastError: processingError,
        });
        await releaseMaxJob(job.id, owner);
        reporter.set("process", 1);
        await reporter.flush();
        return;
      }
      if (error instanceof MaxNetworkError) {
        await setStage("send_unknown", 100, {
          lastError: "Не удалось подтвердить отправку видео.",
        });
        await releaseMaxJob(job.id, owner).catch(() => {});
        await reporter.stop();
        await editMaxJobMessage(
          job,
          `${job.title ?? "Видео"}\n\nСвязь оборвалась после отправки. Проверьте чат; если видео не появилось, повторите вручную.`,
          [[{ type: "callback", text: "Повторить отправку", payload: `r:${job.id}` }]],
        );
        return;
      }
      throw error;
    }
    if (!deliveryMessageId) throw new Error("MAX не вернул id отправленного сообщения.");
    await setStage("completed", 100, {
      completedAt: Date.now(),
      deliveryMessageId,
      deliveryDeleteAfter: Date.now() + DELIVERY_MESSAGE_TTL_MS,
      deliveryDeletedAt: null,
      deliveryDeleteAttempts: 0,
      lastError: null,
    });
    void recordDownloadMetric(job.id, "max", "video");
    await releaseMaxJob(job.id, owner).catch(() => {});
    await reporter.stop();
    await removeMaxJobFile(config, job.id).catch((error) => {
      console.error(`MAX file cleanup failed for ${job.id}:`, error);
    });
    await editMaxJobMessage(
      job,
      `${job.title ?? "Видео"}\n\nГотово — ${job.deliveryMode === "file" ? "файл отправлен" : "видео отправлено"} выше.\n⏰ Сообщение с файлом будет удалено через 24 часа.`,
    );
  };

  try {
    if (stage === "new") {
      await prepareMaxJob(job);
      return;
    }

    if (stage === "downloading") {
      await setStage("queued", 0, { lastError: null });
    }

    if (stage === "queued") {
      await assertMaxJobAccess(job);
      const quality = job.selectedQuality === null ? null : job.qualities[job.selectedQuality];
      if (!quality) throw new MaxAccessError("Качество не выбрано. Отправьте ссылку заново.");
      await removeMaxJobFile(config, job.id);
      await setStage("downloading", 0, {
        filePath: null,
        fileSize: null,
        uploadUrl: null,
        uploadToken: null,
        uploadOffset: 0,
        uploadCheckpointValid: false,
        processingStartedAt: null,
        lastError: null,
      });
      reporter.set("download", 0);
      const result = await downloadVideoToMp4({
        config,
        jobId: job.id,
        quality,
        durationSec: job.durationSec,
        signal: controller.signal,
        onProgress: (ratio) => reporter.set("download", ratio),
      });
      const deliveryFallback =
        job.deliveryFallback ||
        (job.deliveryMode === "video" && result.fileSize > config.videoMaxBytes);
      reporter.set("download", 1);
      await reporter.flush();
      await setStage("uploading", 0, {
        filePath: result.filePath,
        fileSize: result.fileSize,
        durationSec: result.durationSec ?? job.durationSec,
        deliveryMode: deliveryFallback ? "file" : job.deliveryMode,
        deliveryFallback,
        uploadOffset: 0,
        attempts: 0,
        lastError: null,
      });
    }

    if (stage === "uploading") {
      await assertMaxJobAccess(job);
      if (!job.filePath || !job.fileSize)
        throw new Error("Собранный файл не найден, требуется повторная сборка.");
      reporter.set("upload", job.fileSize ? job.uploadOffset / job.fileSize : 0);
      const token = await uploadMaxResumable({
        filePath: job.filePath,
        fileSize: job.fileSize,
        downloadName: maxDownloadName(job),
        type: job.deliveryMode,
        existing: {
          url: job.uploadUrl,
          token: job.uploadToken,
          offset: job.uploadOffset,
          checkpointValid: job.uploadCheckpointValid,
        },
        signal: controller.signal,
        onSession: async (session) => {
          await updateMaxJob(
            job.id,
            {
              uploadUrl: session.url,
              uploadToken: session.token,
              uploadOffset: session.offset,
              uploadCheckpointValid: false,
            },
            owner,
          );
          job = {
            ...job,
            uploadUrl: session.url,
            uploadToken: session.token,
            uploadOffset: session.offset,
            uploadCheckpointValid: false,
          };
        },
        onToken: async (token) => {
          await updateMaxJob(job.id, { uploadToken: token }, owner);
          job.uploadToken = token;
        },
        onOffset: async (offset, checkpointValid) => {
          await updateMaxJob(
            job.id,
            { uploadOffset: offset, uploadCheckpointValid: checkpointValid },
            owner,
          );
          job.uploadOffset = offset;
          job.uploadCheckpointValid = checkpointValid;
        },
        onProgress: (ratio) => reporter.set("upload", ratio),
      });
      reporter.set("upload", 1);
      await reporter.flush();
      await setStage("ready_to_send", 100, {
        uploadToken: token,
        attempts: 0,
        processingStartedAt: job.processingStartedAt ?? Date.now(),
        lastError: null,
      });
    }

    if (stage === "ready_to_send") await sendReadyAttachment();
  } catch (error) {
    if (stage === "completed" || stage === "send_unknown") return;
    if (
      error instanceof MaxCancelledError ||
      (controller.signal.aborted && controller.signal.reason instanceof MaxCancelledError)
    ) {
      await reporter.stop();
      const current = await getMaxJob(job.id).catch(() => null);
      if (current?.status === "cancelled") {
        await editMaxJobMessage(current, `${current.title ?? "Видео"}\n\nЗадача отменена.`, [
          [{ type: "callback", text: "Повторить", payload: `r:${current.id}` }],
        ]);
      }
      return;
    }
    if (stage === "sending") {
      await setStage("send_unknown", 100, {
        lastError: "Не удалось подтвердить результат отправки.",
      });
      await releaseMaxJob(job.id, owner).catch(() => {});
      await reporter.stop();
      await editMaxJobMessage(
        job,
        `${job.title ?? "Видео"}\n\nРезультат отправки неизвестен. Проверьте чат перед повтором.`,
        [[{ type: "callback", text: "Повторить отправку", payload: `r:${job.id}` }]],
      );
      return;
    }

    const retryStatus: MaxJobStatus =
      stage === "new"
        ? "new"
        : stage === "uploading"
          ? "uploading"
          : stage === "ready_to_send"
            ? "ready_to_send"
            : "queued";
    const permanent =
      error instanceof MaxAccessError ||
      (error instanceof Error && error.name === "MaxFileTooLargeError") ||
      (error instanceof MaxApiError && !error.retriable);
    const outcome = await retryMaxJob(job, error, {
      retryStatus,
      permanent,
      maxAttempts: stage === "new" ? 5 : 3,
    });
    await reporter.stop();
    if (outcome === "failed") {
      await notifyFailedJob(job, error);
    } else if (job.messageId) {
      await editMaxJobMessage(
        job,
        `${job.title ?? "Видео"}\n\nВременная ошибка, повторяю автоматически…`,
        [[{ type: "callback", text: "Отменить", payload: `c:${job.id}` }]],
      );
    }
  } finally {
    clearInterval(heartbeat);
    clearTimeout(timeout);
    await reporter.stop();
    activeReporters.delete(job.id);
  }
}

async function refreshMaxQueuedMessages(): Promise<void> {
  if (queueMessagesRunning) return;
  queueMessagesRunning = true;
  try {
    const jobs = await listMaxQueuedJobsWithMessages();
    const seen = new Set(jobs.map((job) => job.id));
    for (const jobId of queueMessageKeys.keys()) {
      if (!seen.has(jobId)) queueMessageKeys.delete(jobId);
    }
    for (const queued of jobs) {
      const job = await getMaxJob(queued.id);
      if (!job || job.status !== "queued") {
        queueMessageKeys.delete(queued.id);
        continue;
      }
      const queue = await getMaxJobQueueInfo(job);
      if (!queue) continue;
      const phase = job.lastError
        ? "Временная ошибка, повторяю автоматически…"
        : job.deliveryMode === "file"
          ? "Ожидание в очереди — файл MP4"
          : "Ожидание в очереди — видео в MAX";
      const key = `${phase}:${queue.position}:${queue.total}:${Math.floor(Date.now() / 10_000)}`;
      if (queueMessageKeys.get(job.id) === key) continue;
      queueMessageKeys.set(job.id, key);
      await editMaxJobMessage(job, maxProgressText(job, phase, 0, queue), cancelButton(job.id));
    }
    const processingJobs = await listMaxProcessingJobsWithMessages();
    for (const job of processingJobs) {
      if (activeReporters.has(job.id)) continue;
      await editMaxJobMessage(job, maxProcessingText(job), cancelButton(job.id));
    }
  } finally {
    queueMessagesRunning = false;
  }
}

export async function cleanupMaxDeliveredMessages(): Promise<void> {
  if (deliveryCleanupRunning) return;
  deliveryCleanupRunning = true;
  try {
    const deliveries = await listMaxDeliveriesToDelete();
    for (const [index, delivery] of deliveries.entries()) {
      if (index > 0) {
        await new Promise((resolve) => setTimeout(resolve, DELIVERY_DELETE_SPACING_MS));
      }
      try {
        await deleteMaxMessage(delivery.messageId);
      } catch (error) {
        const alreadyDeleted =
          error instanceof MaxApiError &&
          (error.status === 404 || error.code === "message.not.found");
        if (!alreadyDeleted) {
          await deferMaxDeliveryDeletion(delivery.jobId, delivery.attempts);
          console.error(`MAX delivery deletion failed for job ${delivery.jobId}:`, error);
          continue;
        }
      }
      await markMaxDeliveryDeleted(delivery.jobId, delivery.messageId);
      const job = await getMaxJob(delivery.jobId);
      if (job) {
        await editMaxJobMessage(
          job,
          `${job.title ?? "Видео"}\n\n⏰ 24 часа прошло — сообщение с файлом удалено. Для повторной загрузки отправьте ссылку ещё раз.`,
        );
      }
    }
  } catch (error) {
    console.error("MAX delivery cleanup failed:", error);
  } finally {
    deliveryCleanupRunning = false;
  }
}

export async function runMaxBotWorker(): Promise<void> {
  const config = getMaxBotConfig();
  getMaxBotToken();
  const webhookSecret = getMaxWebhookSecret();
  const webhookUrl = getMaxWebhookUrl();
  requireMaxDb();
  await ensureMaxBotSchema();
  await enqueueMaxExpiryNotifications();
  await ensureMaxSpool(config);
  await Promise.all([
    execFileAsync(config.ffmpegBin, ["-version"], { timeout: 15_000 }),
    execFileAsync(config.ffprobeBin, ["-version"], { timeout: 15_000 }),
  ]);
  const me = await getMaxMe();
  await setMaxCommands(MAX_BOT_COMMANDS).catch((error) => {
    console.error("MAX command registration failed:", error);
  });
  await subscribeMaxWebhook({ url: webhookUrl, secret: webhookSecret });
  await cleanupMaxSpool(config, await listMaxSpoolProtectedFiles());
  await cleanupMaxDeliveredMessages();
  await cleanupMaxHistory();
  const recovered = await recoverUncertainMaxSends();
  for (const job of recovered) {
    await editMaxJobMessage(
      job,
      `${job.title ?? "Видео"}\n\nСервер перезапустился во время отправки. Проверьте чат перед повтором.`,
      [[{ type: "callback", text: "Повторить отправку", payload: `r:${job.id}` }]],
    );
  }

  const active = new Map<string, AbortController>();
  let stopping = false;
  let updatesRunning = false;
  let jobsRunning = false;
  let paymentNotificationsRunning = false;
  let resolveStopped: () => void = () => {};
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });

  const controls = {
    cancelJob(jobId: string) {
      active.get(jobId)?.abort(new MaxCancelledError());
    },
    cancelUserJobs(maxUserId: string) {
      for (const [jobId, controller] of active) {
        void getMaxJob(jobId).then((job) => {
          if (job?.maxUserId === maxUserId) controller.abort(new MaxCancelledError());
        });
      }
    },
    getJobProgress(jobId: string): MaxLiveProgress | null {
      return activeReporters.get(jobId)?.snapshot() ?? null;
    },
  };

  const pumpUpdates = async () => {
    if (updatesRunning || stopping) return;
    updatesRunning = true;
    try {
      for (let count = 0; count < 20 && !stopping; count++) {
        const owner = crypto.randomUUID();
        const update = await claimMaxUpdate(owner);
        if (!update) break;
        const heartbeat = setInterval(() => {
          void heartbeatMaxUpdate(update.key, owner).catch(() => {});
        }, 15_000);
        try {
          await handleMaxUpdate(update, controls);
        } catch (error) {
          await retryMaxUpdate(update, error);
          console.error(`MAX update ${update.type} failed:`, error);
        } finally {
          clearInterval(heartbeat);
        }
      }
    } catch (error) {
      console.error("MAX update pump failed:", error);
    } finally {
      updatesRunning = false;
    }
  };

  const pumpJobs = async () => {
    if (jobsRunning || stopping) return;
    jobsRunning = true;
    try {
      const concurrency = await getMaxConcurrency(config);
      while (active.size < concurrency && !stopping) {
        const owner = crypto.randomUUID();
        let job = await claimMaxJob(owner, false);
        if (!job) {
          if (!(await hasMaxSpoolCapacity(config))) break;
          job = await claimMaxJob(owner, true);
        }
        if (!job) break;
        const controller = new AbortController();
        active.set(job.id, controller);
        void runClaimedJob(job, config, controller)
          .catch((error) => console.error(`MAX job ${job.id} crashed:`, error))
          .finally(() => active.delete(job.id));
      }
    } catch (error) {
      console.error("MAX job pump failed:", error);
    } finally {
      jobsRunning = false;
    }
  };

  const pumpPaymentNotifications = async () => {
    if (paymentNotificationsRunning || stopping) return;
    paymentNotificationsRunning = true;
    try {
      for (let count = 0; count < 10 && !stopping; count++) {
        const owner = crypto.randomUUID();
        const notification = await claimMaxPaymentNotification(owner);
        if (!notification) break;
        let sent = false;
        try {
          await sendMaxMessage(notification.maxUserId, {
            text: maxPaymentNotificationText(notification),
          });
          sent = true;
          await completeMaxPaymentNotification(notification.paymentId, owner);
        } catch (error) {
          await retryMaxPaymentNotification(
            notification,
            error,
            sent || error instanceof MaxNetworkError,
          );
          console.error(`MAX payment notification ${notification.paymentId} failed:`, error);
        }
      }
      for (let count = 0; count < 5 && !stopping; count++) {
        const owner = crypto.randomUUID();
        const notification = await claimMaxExpiryNotification(owner);
        if (!notification) break;
        let sent = false;
        try {
          if (await hasActiveSubscription(notification.email)) {
            await completeMaxExpiryNotification(notification.email, owner);
            continue;
          }
          await sendMaxMessage(notification.maxUserId, {
            text: maxExpiryNotificationText(),
          });
          sent = true;
          await completeMaxExpiryNotification(notification.email, owner);
        } catch (error) {
          await retryMaxExpiryNotification(
            notification,
            error,
            sent || error instanceof MaxNetworkError,
          );
          console.error(`MAX expiry notification ${notification.email} failed:`, error);
        }
      }
    } catch (error) {
      console.error("MAX payment notification pump failed:", error);
    } finally {
      paymentNotificationsRunning = false;
    }
  };

  const poll = setInterval(() => {
    void pumpUpdates();
    void pumpJobs();
    void pumpPaymentNotifications();
  }, 1_000);
  const maintenance = setInterval(() => {
    void enqueueMaxExpiryNotifications().catch((error) => {
      console.error("MAX expiry notifications enqueue failed:", error);
    });
    void cleanupMaxDeliveredMessages();
    void cleanupMaxHistory().catch(() => {});
    void recoverUncertainMaxSends().catch(() => {});
    void listMaxSpoolProtectedFiles()
      .then((protectedPaths) => cleanupMaxSpool(config, protectedPaths))
      .catch((error) => console.error("MAX spool cleanup failed:", error));
  }, 60_000);
  const queueMessages = setInterval(() => {
    void refreshMaxQueuedMessages().catch((error) => {
      console.error("MAX queue messages refresh failed:", error);
    });
  }, 10_000);
  void pumpUpdates();
  void pumpJobs();
  void pumpPaymentNotifications();
  void refreshMaxQueuedMessages().catch(() => {});

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(poll);
    clearInterval(maintenance);
    clearInterval(queueMessages);
    for (const controller of active.values()) controller.abort(new MaxCancelledError());
    while (
      updatesRunning ||
      jobsRunning ||
      paymentNotificationsRunning ||
      queueMessagesRunning ||
      deliveryCleanupRunning ||
      active.size > 0
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await requireMaxDb().end();
    resolveStopped();
  };
  process.once("SIGTERM", () => void stop());
  process.once("SIGINT", () => void stop());

  console.log(
    `MAX bot worker started as ${String(me.first_name ?? me.username ?? me.user_id ?? "bot")}; concurrency=${config.concurrency}`,
  );
  await stopped;
}
