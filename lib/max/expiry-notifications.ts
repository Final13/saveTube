import { tablePrefix } from "@/lib/mysql";
import { ensureMaxBotSchema, maxTables, requireMaxDb } from "@/lib/max/schema";

export interface MaxExpiryNotification {
  email: string;
  maxUserId: string;
  chatId: string;
  appUserId: string;
  subscriptionUntil: number;
  attempts: number;
  leaseOwner: string;
}

export async function enqueueMaxExpiryNotifications(): Promise<void> {
  await ensureMaxBotSchema();
  const tables = maxTables();
  const payments = `${tablePrefix()}payments`;
  const users = `${tablePrefix()}app_users`;
  await requireMaxDb().query(
    `INSERT IGNORE INTO ${tables.expiryNotifications}
     (email, max_user_id, chat_id, app_user_id, subscription_until)
     SELECT user.email, identity.max_user_id, identity.chat_id, identity.app_user_id,
       subscription.subscription_until
     FROM (
       SELECT payment_email, MAX(payment_untiled_at) AS subscription_until
       FROM ${payments}
       WHERE payment_status = 1 AND payment_untiled_at IS NOT NULL
       GROUP BY payment_email
       HAVING subscription_until <= NOW(3)
         AND subscription_until >= NOW(3) - INTERVAL 1 HOUR
     ) AS subscription
     JOIN ${users} AS user ON user.email = subscription.payment_email
     JOIN ${tables.identities} AS identity ON identity.app_user_id = user.id`,
  );
}

export async function claimMaxExpiryNotification(
  owner: string,
): Promise<MaxExpiryNotification | null> {
  await ensureMaxBotSchema();
  const tables = maxTables();
  const result = (await requireMaxDb().query(
    `UPDATE ${tables.expiryNotifications} AS target
     JOIN (
       SELECT email FROM ${tables.expiryNotifications}
       WHERE (status = 'pending' AND available_at <= NOW(3))
          OR (status = 'sending' AND lease_until <= NOW(3))
       ORDER BY created_at LIMIT 1
     ) AS picked ON picked.email = target.email
     SET target.status = 'sending', target.lease_owner = ?,
       target.lease_until = NOW(3) + INTERVAL 60 SECOND, target.attempts = target.attempts + 1`,
    [owner],
  )) as { affectedRows: number };
  if (result.affectedRows === 0) return null;
  const rows = (await requireMaxDb().query(
    `SELECT email, max_user_id, chat_id, app_user_id,
      UNIX_TIMESTAMP(subscription_until) * 1000 AS subscription_until_ms, attempts, lease_owner
     FROM ${tables.expiryNotifications} WHERE lease_owner = ? AND status = 'sending' LIMIT 1`,
    [owner],
  )) as Array<Record<string, unknown>>;
  const row = rows[0];
  if (!row) return null;
  return {
    email: String(row.email),
    maxUserId: String(row.max_user_id),
    chatId: String(row.chat_id),
    appUserId: String(row.app_user_id),
    subscriptionUntil: Number(row.subscription_until_ms),
    attempts: Number(row.attempts),
    leaseOwner: String(row.lease_owner),
  };
}

export async function completeMaxExpiryNotification(email: string, owner: string): Promise<void> {
  await requireMaxDb().query(
    `UPDATE ${maxTables().expiryNotifications}
     SET status = 'sent', processed_at = NOW(3), lease_owner = NULL, lease_until = NULL, last_error = NULL
     WHERE email = ? AND lease_owner = ? AND status = 'sending'`,
    [email, owner],
  );
}

export async function retryMaxExpiryNotification(
  notification: MaxExpiryNotification,
  error: unknown,
  permanent = false,
): Promise<void> {
  const failed = permanent || notification.attempts >= 5;
  const delayMs = Math.min(60_000, 2_000 * 2 ** Math.max(0, notification.attempts - 1));
  await requireMaxDb().query(
    `UPDATE ${maxTables().expiryNotifications}
     SET status = ?, available_at = FROM_UNIXTIME(? / 1000), lease_owner = NULL,
       lease_until = NULL, last_error = ?, processed_at = IF(? = 'failed', NOW(3), NULL)
     WHERE email = ? AND lease_owner = ? AND status = 'sending'`,
    [
      failed ? "failed" : "pending",
      Date.now() + (failed ? 0 : delayMs),
      String(error instanceof Error ? error.message : error).slice(0, 2000),
      failed ? "failed" : "pending",
      notification.email,
      notification.leaseOwner,
    ],
  );
}

export function maxExpiryNotificationText(): string {
  return "⏰ Подписка закончилась. Продлите её, чтобы продолжить скачивать видео в MAX. Отправьте /rates и выберите тариф.";
}
