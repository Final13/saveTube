import crypto from "node:crypto";
import type { VideoQuality } from "@/lib/rutube";
import { ensureMaxBotSchema, maxTables, requireMaxDb } from "@/lib/max/schema";
import type { MaxInboxUpdate } from "@/lib/max/update-store";

export const MAX_ACTIVE_JOB_STATUSES = [
  "new",
  "awaiting_quality",
  "awaiting_format",
  "queued",
  "downloading",
  "uploading",
  "ready_to_send",
  "sending",
  "send_unknown",
] as const;

export type MaxJobStatus =
  (typeof MAX_ACTIVE_JOB_STATUSES)[number] | "completed" | "failed" | "cancelled";

export type MaxDeliveryMode = "video" | "file";

export interface MaxJob {
  id: string;
  maxUserId: string;
  chatId: string;
  appUserId: string;
  videoId: string;
  sourceUrl: string;
  title: string | null;
  durationSec: number | null;
  qualities: VideoQuality[];
  selectedQuality: number | null;
  deliveryMode: MaxDeliveryMode;
  deliveryFallback: boolean;
  status: MaxJobStatus;
  progress: number;
  messageId: string | null;
  deliveryMessageId: string | null;
  deliveryDeleteAfter: number | null;
  deliveryDeletedAt: number | null;
  deliveryDeleteAttempts: number;
  filePath: string | null;
  fileSize: number | null;
  uploadUrl: string | null;
  uploadToken: string | null;
  uploadOffset: number;
  uploadCheckpointValid: boolean;
  attempts: number;
  lastError: string | null;
  leaseOwner: string | null;
  processingStartedAt: number | null;
  createdAt: number;
}

export class MaxJobActionError extends Error {}

export interface MaxQueueInfo {
  position: number;
  total: number;
}

type MaxQueueEntry = Pick<MaxJob, "id" | "status" | "createdAt">;

const MAX_QUEUE_STATUSES: MaxJobStatus[] = [
  "new",
  "queued",
  "downloading",
  "uploading",
  "ready_to_send",
  "sending",
];
const MAX_PRIORITY_STATUSES = new Set<MaxJobStatus>([
  "new",
  "uploading",
  "ready_to_send",
  "sending",
]);

export function calculateMaxQueueInfo(
  rows: MaxQueueEntry[],
  job: MaxQueueEntry,
): MaxQueueInfo | null {
  if (!MAX_QUEUE_STATUSES.includes(job.status) || !rows.some((row) => row.id === job.id)) {
    return null;
  }
  const targetIsPriority = MAX_PRIORITY_STATUSES.has(job.status);
  const ahead = rows.filter((row) => {
    if (row.id === job.id) return false;
    const earlier =
      row.createdAt < job.createdAt || (row.createdAt === job.createdAt && row.id < job.id);
    if (targetIsPriority) return MAX_PRIORITY_STATUSES.has(row.status) && earlier;
    if (MAX_PRIORITY_STATUSES.has(row.status)) return true;
    return earlier;
  }).length;
  return { position: ahead + 1, total: rows.length };
}

const JOB_SELECT = `id, max_user_id, chat_id, app_user_id, video_id, source_url, title,
  duration_sec, qualities_json, selected_quality, delivery_mode, delivery_fallback,
  status, progress, message_id, delivery_message_id, delivery_delete_attempts, file_path,
  file_size, upload_url, upload_token, upload_offset, upload_checkpoint_valid,
  attempts, last_error, lease_owner,
  UNIX_TIMESTAMP(delivery_delete_after) * 1000 AS delivery_delete_after_ms,
  UNIX_TIMESTAMP(delivery_deleted_at) * 1000 AS delivery_deleted_ms,
  UNIX_TIMESTAMP(processing_started_at) * 1000 AS processing_started_ms,
  UNIX_TIMESTAMP(created_at) * 1000 AS created_ms`;

function parseJob(row: Record<string, unknown>): MaxJob {
  let qualities: VideoQuality[] = [];
  try {
    const parsed = row.qualities_json ? JSON.parse(String(row.qualities_json)) : [];
    if (Array.isArray(parsed)) qualities = parsed;
  } catch {}
  return {
    id: String(row.id),
    maxUserId: String(row.max_user_id),
    chatId: String(row.chat_id),
    appUserId: String(row.app_user_id),
    videoId: String(row.video_id),
    sourceUrl: String(row.source_url),
    title: row.title ? String(row.title) : null,
    durationSec: row.duration_sec === null ? null : Number(row.duration_sec),
    qualities,
    selectedQuality: row.selected_quality === null ? null : Number(row.selected_quality),
    deliveryMode: row.delivery_mode === "file" ? "file" : "video",
    deliveryFallback: Boolean(row.delivery_fallback),
    status: String(row.status) as MaxJobStatus,
    progress: Number(row.progress),
    messageId: row.message_id ? String(row.message_id) : null,
    deliveryMessageId: row.delivery_message_id ? String(row.delivery_message_id) : null,
    deliveryDeleteAfter:
      row.delivery_delete_after_ms === null ? null : Number(row.delivery_delete_after_ms),
    deliveryDeletedAt: row.delivery_deleted_ms === null ? null : Number(row.delivery_deleted_ms),
    deliveryDeleteAttempts: Number(row.delivery_delete_attempts),
    filePath: row.file_path ? String(row.file_path) : null,
    fileSize: row.file_size === null ? null : Number(row.file_size),
    uploadUrl: row.upload_url ? String(row.upload_url) : null,
    uploadToken: row.upload_token ? String(row.upload_token) : null,
    uploadOffset: Number(row.upload_offset),
    uploadCheckpointValid: Boolean(row.upload_checkpoint_valid),
    attempts: Number(row.attempts),
    lastError: row.last_error ? String(row.last_error) : null,
    leaseOwner: row.lease_owner ? String(row.lease_owner) : null,
    processingStartedAt:
      row.processing_started_ms === null ? null : Number(row.processing_started_ms),
    createdAt: Number(row.created_ms),
  };
}

export async function getMaxJob(id: string): Promise<MaxJob | null> {
  await ensureMaxBotSchema();
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const rows = (await requireMaxDb().query(
    `SELECT ${JOB_SELECT} FROM ${maxTables().jobs} WHERE id = ? LIMIT 1`,
    [id],
  )) as Array<Record<string, unknown>>;
  return rows[0] ? parseJob(rows[0]) : null;
}

export async function findActiveMaxJob(maxUserId: string, videoId: string): Promise<MaxJob | null> {
  await ensureMaxBotSchema();
  const rows = (await requireMaxDb().query(
    `SELECT ${JOB_SELECT} FROM ${maxTables().jobs}
     WHERE max_user_id = ? AND video_id = ? AND status IN (?)
     ORDER BY created_at DESC LIMIT 1`,
    [maxUserId, videoId, MAX_ACTIVE_JOB_STATUSES],
  )) as Array<Record<string, unknown>>;
  return rows[0] ? parseJob(rows[0]) : null;
}

export async function countMaxQueuedJobs(): Promise<number> {
  await ensureMaxBotSchema();
  const rows = (await requireMaxDb().query(
    `SELECT COUNT(*) AS count FROM ${maxTables().jobs}
     WHERE status IN ('new', 'queued', 'downloading', 'uploading', 'ready_to_send', 'sending')`,
  )) as Array<{ count: number }>;
  return Number(rows[0]?.count ?? 0);
}

export async function getMaxJobQueueInfo(job: MaxJob): Promise<MaxQueueInfo | null> {
  await ensureMaxBotSchema();
  const rows = (await requireMaxDb().query(
    `SELECT id, status, UNIX_TIMESTAMP(created_at) * 1000 AS created_ms
     FROM ${maxTables().jobs} WHERE status IN (?)`,
    [MAX_QUEUE_STATUSES],
  )) as Array<Record<string, unknown>>;
  return calculateMaxQueueInfo(
    rows.map((row) => ({
      id: String(row.id),
      status: String(row.status) as MaxJobStatus,
      createdAt: Number(row.created_ms),
    })),
    job,
  );
}

export async function listMaxQueuedJobsWithMessages(): Promise<MaxJob[]> {
  await ensureMaxBotSchema();
  const rows = (await requireMaxDb().query(
    `SELECT ${JOB_SELECT} FROM ${maxTables().jobs}
     WHERE status = 'queued' AND message_id IS NOT NULL ORDER BY created_at LIMIT 100`,
  )) as Array<Record<string, unknown>>;
  return rows.map(parseJob);
}

export async function listMaxProcessingJobsWithMessages(): Promise<MaxJob[]> {
  await ensureMaxBotSchema();
  const rows = (await requireMaxDb().query(
    `SELECT ${JOB_SELECT} FROM ${maxTables().jobs}
     WHERE status = 'ready_to_send' AND message_id IS NOT NULL ORDER BY created_at LIMIT 100`,
  )) as Array<Record<string, unknown>>;
  return rows.map(parseJob);
}

export async function listMaxSpoolProtectedFiles(): Promise<Set<string>> {
  await ensureMaxBotSchema();
  const rows = (await requireMaxDb().query(
    `SELECT file_path FROM ${maxTables().jobs}
     WHERE status IN ('downloading', 'uploading') AND file_path IS NOT NULL`,
  )) as Array<{ file_path: string }>;
  return new Set(rows.map((row) => String(row.file_path)));
}

export async function createMaxJobAndCompleteUpdate(
  update: MaxInboxUpdate,
  input: {
    maxUserId: string;
    chatId: string;
    appUserId: string;
    videoId: string;
    sourceUrl: string;
  },
): Promise<MaxJob> {
  await ensureMaxBotSchema();
  const db = requireMaxDb();
  const tables = maxTables();
  const id = crypto.randomUUID();
  await db
    .transaction()
    .query(
      `UPDATE ${tables.updates} SET status = 'done', processed_at = NOW(3),
       lease_owner = NULL, lease_until = NULL, last_error = NULL
       WHERE update_key = ? AND lease_owner = ? AND status = 'processing'`,
      [update.key, update.leaseOwner],
    )
    .query((result: { affectedRows: number }) => {
      if (result.affectedRows === 0) throw new MaxJobActionError("Событие уже обработано.");
      return [
        `INSERT INTO ${tables.jobs}
         (id, max_user_id, chat_id, app_user_id, video_id, source_url)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, input.maxUserId, input.chatId, input.appUserId, input.videoId, input.sourceUrl],
      ];
    })
    .commit();
  const job = await getMaxJob(id);
  if (!job) throw new Error("Failed to create MAX job");
  return job;
}

export async function claimMaxJob(owner: string, includeDownloads = true): Promise<MaxJob | null> {
  await ensureMaxBotSchema();
  const db = requireMaxDb();
  const tables = maxTables();
  const statuses = includeDownloads
    ? ["new", "queued", "downloading", "uploading", "ready_to_send"]
    : ["new", "uploading", "ready_to_send"];
  const result = (await db.query(
    `UPDATE ${tables.jobs} AS target
     JOIN (
       SELECT id FROM ${tables.jobs}
       WHERE status IN (?)
         AND available_at <= NOW(3)
         AND (lease_owner IS NULL OR lease_until <= NOW(3))
       ORDER BY created_at LIMIT 1
     ) AS picked ON picked.id = target.id
     SET target.lease_owner = ?, target.lease_until = NOW(3) + INTERVAL 60 SECOND,
       target.attempts = target.attempts + 1`,
    [statuses, owner],
  )) as { affectedRows: number };
  if (result.affectedRows === 0) return null;
  const rows = (await db.query(
    `SELECT ${JOB_SELECT} FROM ${tables.jobs}
     WHERE lease_owner = ? AND status IN (?) LIMIT 1`,
    [owner, statuses],
  )) as Array<Record<string, unknown>>;
  return rows[0] ? parseJob(rows[0]) : null;
}

export async function heartbeatMaxJob(id: string, owner: string): Promise<boolean> {
  const result = (await requireMaxDb().query(
    `UPDATE ${maxTables().jobs} SET lease_until = NOW(3) + INTERVAL 60 SECOND
     WHERE id = ? AND lease_owner = ?`,
    [id, owner],
  )) as { affectedRows: number };
  return result.affectedRows > 0;
}

export async function releaseMaxJob(id: string, owner: string): Promise<void> {
  await requireMaxDb().query(
    `UPDATE ${maxTables().jobs} SET lease_owner = NULL, lease_until = NULL
     WHERE id = ? AND lease_owner = ?`,
    [id, owner],
  );
}

export interface MaxJobPatch {
  title?: string | null;
  durationSec?: number | null;
  qualities?: VideoQuality[];
  selectedQuality?: number | null;
  deliveryMode?: MaxDeliveryMode;
  deliveryFallback?: boolean;
  status?: MaxJobStatus;
  progress?: number;
  messageId?: string | null;
  deliveryMessageId?: string | null;
  deliveryDeleteAfter?: number | null;
  deliveryDeletedAt?: number | null;
  deliveryDeleteAttempts?: number;
  filePath?: string | null;
  fileSize?: number | null;
  uploadUrl?: string | null;
  uploadToken?: string | null;
  uploadOffset?: number;
  uploadCheckpointValid?: boolean;
  attempts?: number;
  availableAt?: number;
  processingStartedAt?: number | null;
  lastError?: string | null;
  completedAt?: number | null;
}

export async function updateMaxJob(id: string, patch: MaxJobPatch, owner?: string): Promise<void> {
  const columns: Record<string, unknown> = {
    title: patch.title,
    duration_sec: patch.durationSec,
    qualities_json: patch.qualities === undefined ? undefined : JSON.stringify(patch.qualities),
    selected_quality: patch.selectedQuality,
    delivery_mode: patch.deliveryMode,
    delivery_fallback: patch.deliveryFallback,
    status: patch.status,
    progress: patch.progress,
    message_id: patch.messageId,
    delivery_message_id: patch.deliveryMessageId,
    delivery_delete_attempts: patch.deliveryDeleteAttempts,
    file_path: patch.filePath,
    file_size: patch.fileSize,
    upload_url: patch.uploadUrl,
    upload_token: patch.uploadToken,
    upload_offset: patch.uploadOffset,
    upload_checkpoint_valid: patch.uploadCheckpointValid,
    attempts: patch.attempts,
    last_error: patch.lastError,
  };
  const assignments: string[] = [];
  const values: unknown[] = [];
  for (const [column, value] of Object.entries(columns)) {
    if (value === undefined) continue;
    assignments.push(`${column} = ?`);
    values.push(value);
  }
  if (patch.availableAt !== undefined) {
    assignments.push("available_at = FROM_UNIXTIME(? / 1000)");
    values.push(patch.availableAt);
  }
  if (patch.processingStartedAt !== undefined) {
    assignments.push("processing_started_at = FROM_UNIXTIME(? / 1000)");
    values.push(patch.processingStartedAt);
  }
  if (patch.deliveryDeleteAfter !== undefined) {
    assignments.push("delivery_delete_after = FROM_UNIXTIME(? / 1000)");
    values.push(patch.deliveryDeleteAfter);
  }
  if (patch.deliveryDeletedAt !== undefined) {
    assignments.push("delivery_deleted_at = FROM_UNIXTIME(? / 1000)");
    values.push(patch.deliveryDeletedAt);
  }
  if (patch.completedAt !== undefined) {
    assignments.push("completed_at = FROM_UNIXTIME(? / 1000)");
    values.push(patch.completedAt);
  }
  if (!assignments.length) return;
  values.push(id);
  let ownerWhere = "";
  if (owner) {
    ownerWhere = " AND lease_owner = ?";
    values.push(owner);
  }
  await requireMaxDb().query(
    `UPDATE ${maxTables().jobs} SET ${assignments.join(", ")} WHERE id = ?${ownerWhere}`,
    values,
  );
}

export async function retryMaxJob(
  job: MaxJob,
  error: unknown,
  options: { retryStatus: MaxJobStatus; permanent?: boolean; maxAttempts?: number },
): Promise<"retried" | "failed"> {
  const maxAttempts = options.maxAttempts ?? 3;
  const failed = options.permanent || job.attempts >= maxAttempts;
  const delay = Math.min(60_000, 2_000 * 2 ** Math.max(0, job.attempts - 1));
  await updateMaxJob(
    job.id,
    {
      status: failed ? "failed" : options.retryStatus,
      availableAt: Date.now() + (failed ? 0 : delay),
      lastError: String(error instanceof Error ? error.message : error).slice(0, 4000),
      completedAt: failed ? Date.now() : null,
    },
    job.leaseOwner ?? undefined,
  );
  if (job.leaseOwner) await releaseMaxJob(job.id, job.leaseOwner);
  return failed ? "failed" : "retried";
}

export async function selectMaxQualityAndCompleteUpdate(
  update: MaxInboxUpdate,
  jobId: string,
  qualityIndex: number,
): Promise<void> {
  const tables = maxTables();
  await requireMaxDb()
    .transaction()
    .query(
      `UPDATE ${tables.jobs} SET status = 'awaiting_format', selected_quality = ?, progress = 0,
       delivery_mode = 'video', delivery_fallback = 0,
       attempts = 0, available_at = NOW(3), lease_owner = NULL, lease_until = NULL,
       processing_started_at = NULL, last_error = NULL, completed_at = NULL
       WHERE id = ? AND status = 'awaiting_quality'`,
      [qualityIndex, jobId],
    )
    .query((result: { affectedRows: number }) => {
      if (result.affectedRows === 0) {
        throw new MaxJobActionError("Качество уже выбрано или задача завершена.");
      }
      return [
        `UPDATE ${tables.updates} SET status = 'done', processed_at = NOW(3),
         lease_owner = NULL, lease_until = NULL WHERE update_key = ? AND lease_owner = ?`,
        [update.key, update.leaseOwner],
      ];
    })
    .commit();
}

export async function selectMaxDeliveryAndCompleteUpdate(
  update: MaxInboxUpdate,
  jobId: string,
  deliveryMode: MaxDeliveryMode,
): Promise<void> {
  const tables = maxTables();
  await requireMaxDb()
    .transaction()
    .query(
      `UPDATE ${tables.jobs} SET status = 'queued', delivery_mode = ?, delivery_fallback = 0,
       progress = 0, attempts = 0, available_at = NOW(3), lease_owner = NULL, lease_until = NULL,
       processing_started_at = NULL, last_error = NULL, completed_at = NULL
       WHERE id = ? AND status = 'awaiting_format'`,
      [deliveryMode, jobId],
    )
    .query((result: { affectedRows: number }) => {
      if (result.affectedRows === 0) {
        throw new MaxJobActionError("Формат уже выбран или задача завершена.");
      }
      return [
        `UPDATE ${tables.updates} SET status = 'done', processed_at = NOW(3),
         lease_owner = NULL, lease_until = NULL WHERE update_key = ? AND lease_owner = ?`,
        [update.key, update.leaseOwner],
      ];
    })
    .commit();
}

export async function cancelMaxJobAndCompleteUpdate(
  update: MaxInboxUpdate,
  jobId: string,
): Promise<boolean> {
  const tables = maxTables();
  let cancelled = false;
  await requireMaxDb()
    .transaction()
    .query(
      `UPDATE ${tables.jobs} SET status = 'cancelled', lease_owner = NULL, lease_until = NULL,
       completed_at = NOW(3), last_error = NULL
       WHERE id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`,
      [jobId],
    )
    .query((result: { affectedRows: number }) => {
      cancelled = result.affectedRows > 0;
      return [
        `UPDATE ${tables.updates} SET status = 'done', processed_at = NOW(3),
         lease_owner = NULL, lease_until = NULL WHERE update_key = ? AND lease_owner = ?`,
        [update.key, update.leaseOwner],
      ];
    })
    .commit();
  return cancelled;
}

export async function retryMaxJobAndCompleteUpdate(
  update: MaxInboxUpdate,
  job: MaxJob,
): Promise<void> {
  const tables = maxTables();
  const uploadComplete = Boolean(
    job.uploadToken &&
    job.fileSize &&
    job.uploadOffset >= job.fileSize &&
    job.uploadCheckpointValid,
  );
  const nextStatus = uploadComplete
    ? "ready_to_send"
    : job.filePath && job.fileSize
      ? "uploading"
      : job.selectedQuality !== null
        ? "queued"
        : "new";
  const resetProcessingStartedAt =
    nextStatus === "ready_to_send" ? "" : ", processing_started_at = NULL";
  await requireMaxDb()
    .transaction()
    .query(
      `UPDATE ${tables.jobs} SET status = ?, progress = 0, attempts = 0,
       available_at = NOW(3), lease_owner = NULL, lease_until = NULL,
       last_error = NULL, completed_at = NULL${resetProcessingStartedAt}
       WHERE id = ? AND status IN ('failed', 'cancelled', 'send_unknown')`,
      [nextStatus, job.id],
    )
    .query((result: { affectedRows: number }) => {
      if (result.affectedRows === 0) throw new MaxJobActionError("Эту задачу нельзя повторить.");
      return [
        `UPDATE ${tables.updates} SET status = 'done', processed_at = NOW(3),
         lease_owner = NULL, lease_until = NULL WHERE update_key = ? AND lease_owner = ?`,
        [update.key, update.leaseOwner],
      ];
    })
    .commit();
}

export interface MaxDeliveryForDeletion {
  jobId: string;
  messageId: string;
  attempts: number;
}

export async function listMaxDeliveriesToDelete(): Promise<MaxDeliveryForDeletion[]> {
  await ensureMaxBotSchema();
  const rows = (await requireMaxDb().query(
    `SELECT id AS job_id, delivery_message_id AS message_id,
     delivery_delete_attempts AS attempts
     FROM ${maxTables().jobs}
     WHERE status = 'completed' AND delivery_message_id IS NOT NULL
       AND delivery_delete_after IS NOT NULL AND delivery_delete_after <= NOW(3)
       AND delivery_deleted_at IS NULL
     ORDER BY delivery_delete_after LIMIT 2`,
  )) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    jobId: String(row.job_id),
    messageId: String(row.message_id),
    attempts: Number(row.attempts),
  }));
}

export async function markMaxDeliveryDeleted(jobId: string, messageId: string): Promise<void> {
  await requireMaxDb().query(
    `UPDATE ${maxTables().jobs}
     SET delivery_deleted_at = NOW(3), delivery_delete_after = NULL
     WHERE id = ? AND delivery_message_id = ? AND delivery_deleted_at IS NULL`,
    [jobId, messageId],
  );
}

export async function deferMaxDeliveryDeletion(jobId: string, attempts: number): Promise<void> {
  const delayMs = Math.min(60 * 60 * 1000, 60_000 * 2 ** Math.min(Math.max(0, attempts), 6));
  await requireMaxDb().query(
    `UPDATE ${maxTables().jobs}
     SET delivery_delete_attempts = delivery_delete_attempts + 1,
       delivery_delete_after = FROM_UNIXTIME(? / 1000)
     WHERE id = ? AND delivery_deleted_at IS NULL`,
    [Date.now() + delayMs, jobId],
  );
}

export async function recoverUncertainMaxSends(): Promise<MaxJob[]> {
  await ensureMaxBotSchema();
  const db = requireMaxDb();
  const rows = (await db.query(
    `SELECT ${JOB_SELECT} FROM ${maxTables().jobs}
     WHERE status = 'sending' AND (lease_owner IS NULL OR lease_until <= NOW(3)) LIMIT 100`,
  )) as Array<Record<string, unknown>>;
  if (!rows.length) return [];
  await db.query(
    `UPDATE ${maxTables().jobs} SET status = 'send_unknown', lease_owner = NULL,
       lease_until = NULL, last_error = 'Связь оборвалась во время отправки; автоматический повтор отключён.'
     WHERE status = 'sending' AND (lease_owner IS NULL OR lease_until <= NOW(3))`,
  );
  return rows.map((row) => ({ ...parseJob(row), status: "send_unknown" }));
}
