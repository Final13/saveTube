import { getRate } from "@/lib/rates";
import { tablePrefix } from "@/lib/mysql";
import { ensureMaxBotSchema, maxTables, requireMaxDb } from "@/lib/max/schema";

export interface MaxPaymentNotification {
  paymentId: number;
  maxUserId: string;
  chatId: string;
  appUserId: string;
  rateIndex: number;
  subscriptionUntil: number;
  attempts: number;
  leaseOwner: string;
}

export async function enqueueMaxPaymentNotification(
  paymentId: number,
  subscriptionUntil: number,
): Promise<void> {
  await ensureMaxBotSchema();
  const tables = maxTables();
  const payments = `${tablePrefix()}payments`;
  const users = `${tablePrefix()}app_users`;
  await requireMaxDb().query(
    `INSERT IGNORE INTO ${tables.paymentNotifications}
     (payment_id, max_user_id, chat_id, app_user_id, rate_index, subscription_until)
     SELECT ?, identity.max_user_id, identity.chat_id, identity.app_user_id,
       payment.payment_rate_index, FROM_UNIXTIME(? / 1000)
     FROM ${payments} AS payment
     JOIN ${users} AS user ON user.email = payment.payment_email
     JOIN ${tables.identities} AS identity ON identity.app_user_id = user.id
     WHERE payment.payment_id = ? AND payment.payment_status = 1`,
    [paymentId, subscriptionUntil, paymentId],
  );
}

export async function claimMaxPaymentNotification(
  owner: string,
): Promise<MaxPaymentNotification | null> {
  await ensureMaxBotSchema();
  const tables = maxTables();
  const result = (await requireMaxDb().query(
    `UPDATE ${tables.paymentNotifications} AS target
     JOIN (
       SELECT payment_id FROM ${tables.paymentNotifications}
       WHERE (status = 'pending' AND available_at <= NOW(3))
          OR (status = 'sending' AND lease_until <= NOW(3))
       ORDER BY created_at LIMIT 1
     ) AS picked ON picked.payment_id = target.payment_id
     SET target.status = 'sending', target.lease_owner = ?,
       target.lease_until = NOW(3) + INTERVAL 60 SECOND, target.attempts = target.attempts + 1`,
    [owner],
  )) as { affectedRows: number };
  if (result.affectedRows === 0) return null;
  const rows = (await requireMaxDb().query(
    `SELECT payment_id, max_user_id, chat_id, app_user_id, rate_index,
      UNIX_TIMESTAMP(subscription_until) * 1000 AS subscription_until_ms, attempts, lease_owner
     FROM ${tables.paymentNotifications} WHERE lease_owner = ? AND status = 'sending' LIMIT 1`,
    [owner],
  )) as Array<Record<string, unknown>>;
  const row = rows[0];
  if (!row) return null;
  return {
    paymentId: Number(row.payment_id),
    maxUserId: String(row.max_user_id),
    chatId: String(row.chat_id),
    appUserId: String(row.app_user_id),
    rateIndex: Number(row.rate_index),
    subscriptionUntil: Number(row.subscription_until_ms),
    attempts: Number(row.attempts),
    leaseOwner: String(row.lease_owner),
  };
}

export async function completeMaxPaymentNotification(
  paymentId: number,
  owner: string,
): Promise<void> {
  await requireMaxDb().query(
    `UPDATE ${maxTables().paymentNotifications}
     SET status = 'sent', processed_at = NOW(3), lease_owner = NULL, lease_until = NULL, last_error = NULL
     WHERE payment_id = ? AND lease_owner = ? AND status = 'sending'`,
    [paymentId, owner],
  );
}

export async function retryMaxPaymentNotification(
  notification: MaxPaymentNotification,
  error: unknown,
  permanent = false,
): Promise<void> {
  const failed = permanent || notification.attempts >= 5;
  const delayMs = Math.min(60_000, 2_000 * 2 ** Math.max(0, notification.attempts - 1));
  await requireMaxDb().query(
    `UPDATE ${maxTables().paymentNotifications}
     SET status = ?, available_at = FROM_UNIXTIME(? / 1000), lease_owner = NULL,
       lease_until = NULL, last_error = ?, processed_at = IF(? = 'failed', NOW(3), NULL)
     WHERE payment_id = ? AND lease_owner = ? AND status = 'sending'`,
    [
      failed ? "failed" : "pending",
      Date.now() + (failed ? 0 : delayMs),
      String(error instanceof Error ? error.message : error).slice(0, 2000),
      failed ? "failed" : "pending",
      notification.paymentId,
      notification.leaseOwner,
    ],
  );
}

export function maxPaymentNotificationText(notification: MaxPaymentNotification): string {
  const rate = getRate(notification.rateIndex);
  const until = new Date(notification.subscriptionUntil).toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  return [
    "✅ Оплата прошла!",
    `💳 Тариф: ${rate?.title ?? "подписка SaveTube"}`,
    `📅 Подписка действует до ${until}.`,
    "Теперь можно скачивать видео в MAX — просто отправьте ссылку на RuTube в этот чат.",
  ].join("\n\n");
}
