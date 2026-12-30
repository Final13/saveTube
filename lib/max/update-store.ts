import crypto from "node:crypto";
import type { MaxReferrer } from "@/lib/max/referrer";
import { ensureMaxBotSchema, maxTables, requireMaxDb } from "@/lib/max/schema";

export interface MaxInboxUpdate {
  key: string;
  type: string;
  payload: Record<string, any>;
  attempts: number;
  leaseOwner: string;
}

export function makeMaxUpdateKey(rawBody: string, payload: Record<string, any>): string {
  const eventId =
    payload.callback?.callback_id ??
    payload.message?.body?.mid ??
    (payload.update_type === "bot_started"
      ? `started:${String(payload.user?.user_id)}:${String(payload.chat_id)}:${String(payload.timestamp)}`
      : null);
  return crypto
    .createHash("sha256")
    .update(eventId === null ? rawBody : `max-update:${String(eventId)}`)
    .digest("hex");
}

export async function enqueueMaxUpdate(input: {
  key: string;
  type: string;
  payload: Record<string, any>;
  identity?: { maxUserId: string; chatId: string; referrer?: MaxReferrer | null };
}): Promise<boolean> {
  await ensureMaxBotSchema();
  const tables = maxTables();
  let inserted = false;
  await requireMaxDb()
    .transaction()
    .query(
      `INSERT IGNORE INTO ${tables.updates} (update_key, update_type, payload_json)
       VALUES (?, ?, ?)`,
      [input.key, input.type.slice(0, 64), JSON.stringify(input.payload)],
    )
    .query((result: { affectedRows: number }) => {
      inserted = result.affectedRows === 1;
      if (!inserted || !input.identity) return null;
      return [
        `INSERT INTO ${tables.identities} (max_user_id, chat_id, referrer) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE chat_id = VALUES(chat_id), referrer = COALESCE(referrer, VALUES(referrer))`,
        [input.identity.maxUserId, input.identity.chatId, input.identity.referrer ?? null],
      ];
    })
    .commit();
  return inserted;
}

export async function claimMaxUpdate(owner: string): Promise<MaxInboxUpdate | null> {
  await ensureMaxBotSchema();
  const db = requireMaxDb();
  const tables = maxTables();
  const result = (await db.query(
    `UPDATE ${tables.updates} AS target
     JOIN (
       SELECT update_key FROM ${tables.updates}
       WHERE (status = 'pending' AND available_at <= NOW(3))
          OR (status = 'processing' AND lease_until <= NOW(3))
       ORDER BY created_at LIMIT 1
     ) AS picked ON picked.update_key = target.update_key
     SET target.status = 'processing', target.lease_owner = ?,
       target.lease_until = NOW(3) + INTERVAL 60 SECOND, target.attempts = target.attempts + 1`,
    [owner],
  )) as { affectedRows: number };
  if (result.affectedRows === 0) return null;
  const rows = (await db.query(
    `SELECT update_key, update_type, payload_json, attempts, lease_owner
     FROM ${tables.updates} WHERE lease_owner = ? AND status = 'processing' LIMIT 1`,
    [owner],
  )) as Array<Record<string, unknown>>;
  const row = rows[0];
  if (!row) return null;
  return {
    key: String(row.update_key),
    type: String(row.update_type),
    payload: JSON.parse(String(row.payload_json)),
    attempts: Number(row.attempts),
    leaseOwner: String(row.lease_owner),
  };
}

export async function heartbeatMaxUpdate(key: string, owner: string): Promise<void> {
  await requireMaxDb().query(
    `UPDATE ${maxTables().updates} SET lease_until = NOW(3) + INTERVAL 60 SECOND
     WHERE update_key = ? AND lease_owner = ? AND status = 'processing'`,
    [key, owner],
  );
}

export async function completeMaxUpdate(
  key: string,
  owner: string,
  sanitizedPayload?: Record<string, any>,
): Promise<void> {
  await requireMaxDb().query(
    `UPDATE ${maxTables().updates} SET status = 'done', processed_at = NOW(3),
       lease_owner = NULL, lease_until = NULL, last_error = NULL,
       payload_json = COALESCE(?, payload_json)
     WHERE update_key = ? AND lease_owner = ? AND status = 'processing'`,
    [sanitizedPayload ? JSON.stringify(sanitizedPayload) : null, key, owner],
  );
}

export async function retryMaxUpdate(
  update: MaxInboxUpdate,
  error: unknown,
  permanent = false,
): Promise<void> {
  const failed = permanent || update.attempts >= 5;
  const delayMs = Math.min(60_000, 2_000 * 2 ** Math.max(0, update.attempts - 1));
  await requireMaxDb().query(
    `UPDATE ${maxTables().updates}
     SET status = ?, available_at = FROM_UNIXTIME(? / 1000), lease_owner = NULL,
       lease_until = NULL, last_error = ?, processed_at = IF(? = 'failed', NOW(3), NULL)
     WHERE update_key = ? AND lease_owner = ? AND status = 'processing'`,
    [
      failed ? "failed" : "pending",
      Date.now() + (failed ? 0 : delayMs),
      String(error instanceof Error ? error.message : error).slice(0, 4000),
      failed ? "failed" : "pending",
      update.key,
      update.leaseOwner,
    ],
  );
}

export async function cleanupMaxHistory(): Promise<void> {
  await ensureMaxBotSchema();
  const db = requireMaxDb();
  const tables = maxTables();
  await db.query(
    `DELETE FROM ${tables.updates}
     WHERE status IN ('done', 'failed') AND created_at < NOW(3) - INTERVAL 7 DAY LIMIT 5000`,
  );
  await db.query(
    `DELETE FROM ${tables.linkTickets}
     WHERE created_at < NOW(3) - INTERVAL 2 DAY LIMIT 5000`,
  );
  await db.query(
    `DELETE FROM ${tables.paymentTickets}
     WHERE created_at < NOW(3) - INTERVAL 2 DAY LIMIT 5000`,
  );
  await db.query(
    `DELETE FROM ${tables.paymentNotifications}
     WHERE status IN ('sent', 'failed', 'cancelled')
       AND created_at < NOW(3) - INTERVAL 30 DAY LIMIT 1000`,
  );
  await db.query(
    `DELETE FROM ${tables.expiryNotifications}
     WHERE status IN ('sent', 'failed', 'cancelled')
       AND created_at < NOW(3) - INTERVAL 30 DAY LIMIT 1000`,
  );
  await db.query(
    `DELETE FROM ${tables.jobs}
     WHERE status IN ('completed', 'failed', 'cancelled')
       AND completed_at < NOW(3) - INTERVAL 30 DAY
       AND (delivery_delete_after IS NULL OR delivery_deleted_at IS NOT NULL) LIMIT 1000`,
  );
}
