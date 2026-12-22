import { tablePrefix } from "@/lib/mysql";
import { maxTables } from "@/lib/max/schema";

export function resolveMaxConsentIdentitiesQuery(
  maxUserId: string,
  appUserId: string,
): [string, unknown[]] {
  const tables = maxTables();
  const users = `${tablePrefix()}app_users`;
  return [
    `INSERT IGNORE INTO ${tables.consentIdentityLinks}
     (event_id, max_user_id, app_user_id, email)
     SELECT consent.event_id, consent.max_user_id, users.id, users.email
     FROM ${tables.consentEvents} AS consent
     JOIN ${users} AS users ON users.id = COALESCE(consent.app_user_id, ?)
     WHERE consent.max_user_id = ?`,
    [appUserId, maxUserId],
  ];
}
