import { ensureMaxBotSchema, maxTables, requireMaxDb } from "@/lib/max/schema";

export const MAX_TERMS_VERSION = "2026-12-22.2";
export const MAX_ACCEPT_TERMS_CALLBACK = "terms:accept";

export async function hasAcceptedMaxTerms(maxUserId: string): Promise<boolean> {
  await ensureMaxBotSchema();
  const rows = (await requireMaxDb().query(
    `SELECT 1 FROM ${maxTables().consents}
     WHERE max_user_id = ? AND terms_version = ? LIMIT 1`,
    [maxUserId, MAX_TERMS_VERSION],
  )) as unknown[];
  return rows.length > 0;
}

export async function acceptMaxTerms(maxUserId: string): Promise<void> {
  await ensureMaxBotSchema();
  await requireMaxDb().query(
    `INSERT INTO ${maxTables().consents} (max_user_id, terms_version)
     VALUES (?, ?)
     ON DUPLICATE KEY UPDATE terms_version = VALUES(terms_version), accepted_at = NOW(3)`,
    [maxUserId, MAX_TERMS_VERSION],
  );
}
