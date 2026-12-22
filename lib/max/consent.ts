import crypto from "node:crypto";
import { resolveMaxConsentIdentitiesQuery } from "@/lib/max/consent-links";
import { ensureMaxBotSchema, maxTables, requireMaxDb } from "@/lib/max/schema";
import {
  MAX_CONSENT_DOCUMENTS,
  MAX_CONSENT_TEXT,
  MAX_TERMS_VERSION,
} from "@/lib/max/terms";

export { MAX_ACCEPT_TERMS_CALLBACK, MAX_TERMS_VERSION } from "@/lib/max/terms";

export interface MaxConsentEvidence {
  source: "chat" | "webapp";
  eventKey: string;
  chatId: string | null;
  callbackId?: string | null;
  requestIp?: string | null;
  userAgent?: string | null;
  profile?: Record<string, unknown> | null;
  chat?: Record<string, unknown> | null;
  payload: Record<string, unknown>;
}

export async function hasAcceptedMaxTerms(maxUserId: string): Promise<boolean> {
  await ensureMaxBotSchema();
  const rows = (await requireMaxDb().query(
    `SELECT 1 FROM ${maxTables().consents}
     WHERE max_user_id = ? AND terms_version = ? LIMIT 1`,
    [maxUserId, MAX_TERMS_VERSION],
  )) as unknown[];
  return rows.length > 0;
}

export async function acceptMaxTerms(
  maxUserId: string,
  evidence: MaxConsentEvidence,
): Promise<void> {
  await ensureMaxBotSchema();
  const tables = maxTables();
  const db = requireMaxDb();
  const eventId = crypto.randomUUID();
  const eventKey = `${evidence.source}:${MAX_TERMS_VERSION}:${evidence.eventKey}`;
  let appUserId: string | null = null;
  let referrer: string | null = null;
  let chatId = evidence.chatId;
  await db.transaction()
    .query(`SELECT chat_id, app_user_id, referrer FROM ${tables.identities} WHERE max_user_id = ? LIMIT 1 FOR UPDATE`, [
      maxUserId,
    ])
    .query((rows: Array<Record<string, unknown>>) => {
      appUserId = rows[0]?.app_user_id ? String(rows[0].app_user_id) : null;
      referrer = rows[0]?.referrer ? String(rows[0].referrer) : null;
      chatId ??= rows[0]?.chat_id ? String(rows[0].chat_id) : null;
      return [
        `INSERT INTO ${tables.consents} (max_user_id, terms_version)
         VALUES (?, ?)
         ON DUPLICATE KEY UPDATE terms_version = VALUES(terms_version), accepted_at = NOW(3)`,
        [maxUserId, MAX_TERMS_VERSION],
      ];
    })
    .query(() => [
      `INSERT IGNORE INTO ${tables.consentEvents}
       (event_id, event_key, max_user_id, app_user_id, chat_id, terms_version, source, referrer,
        callback_id, request_ip, user_agent, profile_json, chat_json, consent_text, evidence_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        eventId,
        eventKey,
        maxUserId,
        appUserId,
        chatId,
        MAX_TERMS_VERSION,
        evidence.source,
        referrer,
        evidence.callbackId?.slice(0, 256) ?? null,
        evidence.requestIp?.slice(0, 45) ?? null,
        evidence.userAgent?.slice(0, 512) ?? null,
        evidence.profile ? JSON.stringify(evidence.profile) : null,
        evidence.chat ? JSON.stringify(evidence.chat) : null,
        MAX_CONSENT_TEXT,
        JSON.stringify({ documents: MAX_CONSENT_DOCUMENTS, data: evidence.payload }),
      ],
    ])
    .query(() => (appUserId ? resolveMaxConsentIdentitiesQuery(maxUserId, appUserId) : null))
    .commit();
}
