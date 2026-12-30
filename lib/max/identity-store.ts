import crypto from "node:crypto";
import { findUserById, type AppUser } from "@/lib/auth/user-store";
import { hasActiveSubscription } from "@/lib/payments-store";
import { resolveMaxConsentIdentitiesQuery } from "@/lib/max/consent-links";
import { ensureMaxBotSchema, maxTables, requireMaxDb } from "@/lib/max/schema";

const LINK_TICKET_TTL_MS = 15 * 60 * 1000;

export interface MaxIdentity {
  maxUserId: string;
  chatId: string;
  appUserId: string | null;
  unlinkedAt: number | null;
}

export class MaxLinkError extends Error {}

function hashTicket(ticket: string): string {
  return crypto.createHash("sha256").update(ticket).digest("hex");
}

function parseIdentity(row: Record<string, unknown>): MaxIdentity {
  return {
    maxUserId: String(row.max_user_id),
    chatId: String(row.chat_id),
    appUserId: row.app_user_id ? String(row.app_user_id) : null,
    unlinkedAt:
      row.unlinked_ms === null || row.unlinked_ms === undefined ? null : Number(row.unlinked_ms),
  };
}

export async function touchMaxIdentity(maxUserId: string, chatId: string): Promise<void> {
  await ensureMaxBotSchema();
  await requireMaxDb().query(
    `INSERT INTO ${maxTables().identities} (max_user_id, chat_id) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE chat_id = VALUES(chat_id)`,
    [maxUserId, chatId],
  );
}

export async function findMaxIdentity(maxUserId: string): Promise<MaxIdentity | null> {
  await ensureMaxBotSchema();
  const rows = (await requireMaxDb().query(
    `SELECT max_user_id, chat_id, app_user_id, UNIX_TIMESTAMP(unlinked_at) * 1000 AS unlinked_ms
     FROM ${maxTables().identities} WHERE max_user_id = ? LIMIT 1`,
    [maxUserId],
  )) as Array<Record<string, unknown>>;
  return rows[0] ? parseIdentity(rows[0]) : null;
}

export async function findMaxIdentityByAppUser(appUserId: string): Promise<MaxIdentity | null> {
  await ensureMaxBotSchema();
  const rows = (await requireMaxDb().query(
    `SELECT max_user_id, chat_id, app_user_id, UNIX_TIMESTAMP(unlinked_at) * 1000 AS unlinked_ms
     FROM ${maxTables().identities} WHERE app_user_id = ? LIMIT 1`,
    [appUserId],
  )) as Array<Record<string, unknown>>;
  return rows[0] ? parseIdentity(rows[0]) : null;
}

export async function createMaxLinkTicket(maxUserId: string, chatId: string): Promise<string> {
  await ensureMaxBotSchema();
  const db = requireMaxDb();
  const ticket = crypto.randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + LINK_TICKET_TTL_MS;
  await db
    .transaction()
    .query(
      `UPDATE ${maxTables().linkTickets} SET consumed_at = NOW(3)
       WHERE max_user_id = ? AND consumed_at IS NULL`,
      [maxUserId],
    )
    .query(
      `INSERT INTO ${maxTables().linkTickets} (ticket_hash, max_user_id, chat_id, expires_at)
       VALUES (?, ?, ?, FROM_UNIXTIME(? / 1000))`,
      [hashTicket(ticket), maxUserId, chatId, expiresAt],
    )
    .commit();
  return ticket;
}

export async function getMaxLinkTicket(ticket: string): Promise<MaxIdentity | null> {
  await ensureMaxBotSchema();
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(ticket)) return null;
  const rows = (await requireMaxDb().query(
    `SELECT max_user_id, chat_id, UNIX_TIMESTAMP(expires_at) * 1000 AS expires_ms, consumed_at
     FROM ${maxTables().linkTickets} WHERE ticket_hash = ? LIMIT 1`,
    [hashTicket(ticket)],
  )) as Array<Record<string, unknown>>;
  const row = rows[0];
  if (!row || row.consumed_at || Number(row.expires_ms) <= Date.now()) return null;
  return {
    maxUserId: String(row.max_user_id),
    chatId: String(row.chat_id),
    appUserId: null,
    unlinkedAt: null,
  };
}

export async function consumeMaxLinkTicket(
  ticket: string,
  user: { id: string },
): Promise<MaxIdentity> {
  await ensureMaxBotSchema();
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(ticket)) {
    throw new MaxLinkError(
      "Ссылка привязки недействительна. Запросите новую командой /start в MAX.",
    );
  }
  const db = requireMaxDb();
  let result: MaxIdentity | null = null;
  await db
    .transaction()
    .query(
      `SELECT max_user_id, chat_id, UNIX_TIMESTAMP(expires_at) * 1000 AS expires_ms, consumed_at
       FROM ${maxTables().linkTickets} WHERE ticket_hash = ? FOR UPDATE`,
      [hashTicket(ticket)],
    )
    .query((rows: Array<Record<string, unknown>>) => {
      const row = rows[0];
      if (!row || row.consumed_at || Number(row.expires_ms) <= Date.now()) {
        throw new MaxLinkError("Ссылка привязки истекла. Запросите новую командой /start в MAX.");
      }
      result = {
        maxUserId: String(row.max_user_id),
        chatId: String(row.chat_id),
        appUserId: user.id,
        unlinkedAt: null,
      };
      return [
        `SELECT max_user_id, chat_id, app_user_id FROM ${maxTables().identities}
         WHERE max_user_id = ? OR app_user_id = ? FOR UPDATE`,
        [result.maxUserId, user.id],
      ];
    })
    .query((rows: Array<Record<string, unknown>>) => {
      if (!result) throw new MaxLinkError("Ссылка привязки недействительна.");
      for (const row of rows) {
        const identity = parseIdentity(row);
        if (
          identity.maxUserId === result.maxUserId &&
          identity.appUserId &&
          identity.appUserId !== user.id
        ) {
          throw new MaxLinkError("Этот аккаунт MAX уже привязан. Сначала выполните /unlink в MAX.");
        }
        if (identity.appUserId === user.id && identity.maxUserId !== result.maxUserId) {
          throw new MaxLinkError("Этот аккаунт SaveTube уже привязан к другому пользователю MAX.");
        }
      }
      return [
        `INSERT INTO ${maxTables().identities} (max_user_id, chat_id, app_user_id)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE chat_id = VALUES(chat_id), app_user_id = VALUES(app_user_id), unlinked_at = NULL`,
        [result.maxUserId, result.chatId, user.id],
      ];
    })
    .query(() => {
      if (!result) throw new MaxLinkError("Ссылка привязки недействительна.");
      return resolveMaxConsentIdentitiesQuery(result.maxUserId, user.id);
    })
    .query(`UPDATE ${maxTables().linkTickets} SET consumed_at = NOW(3) WHERE ticket_hash = ?`, [
      hashTicket(ticket),
    ])
    .commit();
  if (!result) throw new MaxLinkError("Ссылка привязки недействительна.");
  return result;
}

export async function linkMaxVerifiedIdentity(input: {
  maxUserId: string;
  chatId: string | null;
  appUserId: string;
}): Promise<MaxIdentity> {
  await ensureMaxBotSchema();
  const db = requireMaxDb();
  let result: MaxIdentity | null = null;
  await db
    .transaction()
    .query(
      `SELECT max_user_id, chat_id, app_user_id FROM ${maxTables().identities}
       WHERE max_user_id = ? OR app_user_id = ? FOR UPDATE`,
      [input.maxUserId, input.appUserId],
    )
    .query((rows: Array<Record<string, unknown>>) => {
      let chatId = input.chatId;
      for (const row of rows) {
        const identity = parseIdentity(row);
        if (
          identity.maxUserId === input.maxUserId &&
          identity.appUserId &&
          identity.appUserId !== input.appUserId
        ) {
          throw new MaxLinkError("Этот аккаунт MAX уже привязан. Сначала выполните /unlink в MAX.");
        }
        if (identity.appUserId === input.appUserId && identity.maxUserId !== input.maxUserId) {
          throw new MaxLinkError("Этот аккаунт SaveTube уже привязан к другому пользователю MAX.");
        }
        if (identity.maxUserId === input.maxUserId && !chatId) chatId = identity.chatId;
      }
      if (!chatId) throw new MaxLinkError("Не удалось определить чат MAX.");
      result = { maxUserId: input.maxUserId, chatId, appUserId: input.appUserId, unlinkedAt: null };
      return [
        `INSERT INTO ${maxTables().identities} (max_user_id, chat_id, app_user_id)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE chat_id = VALUES(chat_id), app_user_id = VALUES(app_user_id), unlinked_at = NULL`,
        [input.maxUserId, chatId, input.appUserId],
      ];
    })
    .query(() => {
      if (!result) throw new MaxLinkError("Не удалось привязать аккаунт MAX.");
      return resolveMaxConsentIdentitiesQuery(result.maxUserId, input.appUserId);
    })
    .commit();
  if (!result) throw new MaxLinkError("Не удалось привязать аккаунт MAX.");
  return result;
}

export const linkMaxWebAppIdentity = linkMaxVerifiedIdentity;

export async function unlinkMaxIdentity(maxUserId: string): Promise<void> {
  await ensureMaxBotSchema();
  const tables = maxTables();
  await requireMaxDb()
    .transaction()
    .query(
      `UPDATE ${tables.identities} SET app_user_id = NULL, unlinked_at = NOW(3) WHERE max_user_id = ?`,
      [maxUserId],
    )
    .query(
      `UPDATE ${tables.paymentNotifications} SET status = 'cancelled', lease_owner = NULL, lease_until = NULL,
       processed_at = NOW(3), last_error = 'Аккаунт MAX отвязан.'
       WHERE max_user_id = ? AND status IN ('pending', 'sending')`,
      [maxUserId],
    )
    .query(
      `UPDATE ${tables.expiryNotifications} SET status = 'cancelled', lease_owner = NULL, lease_until = NULL,
       processed_at = NOW(3), last_error = 'Аккаунт MAX отвязан.'
       WHERE max_user_id = ? AND status IN ('pending', 'sending')`,
      [maxUserId],
    )
    .query(
      `UPDATE ${tables.jobs} SET status = 'cancelled', lease_owner = NULL, lease_until = NULL,
       completed_at = NOW(3), last_error = 'Аккаунт MAX отвязан.'
       WHERE max_user_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`,
      [maxUserId],
    )
    .commit();
}

export async function getMaxAccess(maxUserId: string): Promise<{
  identity: MaxIdentity | null;
  user: AppUser | null;
  active: boolean;
}> {
  const identity = await findMaxIdentity(maxUserId);
  const user = identity?.appUserId ? await findUserById(identity.appUserId) : null;
  return {
    identity,
    user,
    active: user ? await hasActiveSubscription(user.email) : false,
  };
}
