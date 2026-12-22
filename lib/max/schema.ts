import { getMysqlClient, tablePrefix, type MysqlClient } from "@/lib/mysql";

export function maxTables() {
  const prefix = tablePrefix();
  return {
    identities: `${prefix}max_identities`,
    consents: `${prefix}max_consents`,
    linkTickets: `${prefix}max_link_tickets`,
    updates: `${prefix}max_updates`,
    jobs: `${prefix}max_jobs`,
  };
}

export function requireMaxDb(): MysqlClient {
  const db = getMysqlClient();
  if (!db) throw new Error("MAX bot requires MySQL");
  return db;
}

let schemaPromise: Promise<void> | null = null;

export function ensureMaxBotSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const db = requireMaxDb();
      const tables = maxTables();
      await db.query(`
        CREATE TABLE IF NOT EXISTS ${tables.consents} (
          max_user_id VARCHAR(64) NOT NULL,
          terms_version VARCHAR(32) NOT NULL,
          accepted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
          PRIMARY KEY (max_user_id),
          KEY idx_max_consents_version (terms_version)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS ${tables.identities} (
          max_user_id VARCHAR(64) NOT NULL,
          chat_id VARCHAR(64) NOT NULL,
          app_user_id CHAR(36) NULL,
          created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
          updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
          PRIMARY KEY (max_user_id),
          UNIQUE KEY uq_max_identities_app_user (app_user_id),
          KEY idx_max_identities_chat (chat_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS ${tables.linkTickets} (
          ticket_hash CHAR(64) NOT NULL,
          max_user_id VARCHAR(64) NOT NULL,
          chat_id VARCHAR(64) NOT NULL,
          expires_at DATETIME(3) NOT NULL,
          consumed_at DATETIME(3) NULL,
          created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
          PRIMARY KEY (ticket_hash),
          KEY idx_max_link_tickets_user (max_user_id, consumed_at, expires_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS ${tables.updates} (
          update_key CHAR(64) NOT NULL,
          update_type VARCHAR(64) NOT NULL,
          payload_json MEDIUMTEXT NOT NULL,
          status VARCHAR(16) NOT NULL DEFAULT 'pending',
          attempts INT UNSIGNED NOT NULL DEFAULT 0,
          available_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
          lease_owner CHAR(36) NULL,
          lease_until DATETIME(3) NULL,
          last_error TEXT NULL,
          created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
          processed_at DATETIME(3) NULL,
          PRIMARY KEY (update_key),
          KEY idx_max_updates_queue (status, available_at, created_at),
          KEY idx_max_updates_lease (status, lease_until)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS ${tables.jobs} (
          id CHAR(36) NOT NULL,
          max_user_id VARCHAR(64) NOT NULL,
          chat_id VARCHAR(64) NOT NULL,
          app_user_id CHAR(36) NOT NULL,
          video_id CHAR(32) NOT NULL,
          source_url TEXT NOT NULL,
          title TEXT NULL,
          duration_sec INT UNSIGNED NULL,
          qualities_json MEDIUMTEXT NULL,
          selected_quality INT NULL,
          delivery_mode VARCHAR(8) NOT NULL DEFAULT 'video',
          delivery_fallback TINYINT(1) NOT NULL DEFAULT 0,
          status VARCHAR(24) NOT NULL DEFAULT 'new',
          progress TINYINT UNSIGNED NOT NULL DEFAULT 0,
          message_id VARCHAR(128) NULL,
          file_path TEXT NULL,
          file_size BIGINT UNSIGNED NULL,
          upload_url TEXT NULL,
          upload_token TEXT NULL,
          upload_offset BIGINT UNSIGNED NOT NULL DEFAULT 0,
          upload_checkpoint_valid TINYINT(1) NOT NULL DEFAULT 0,
          attempts INT UNSIGNED NOT NULL DEFAULT 0,
          available_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
          processing_started_at DATETIME(3) NULL,
          lease_owner CHAR(36) NULL,
          lease_until DATETIME(3) NULL,
          last_error TEXT NULL,
          created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
          updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
          completed_at DATETIME(3) NULL,
          PRIMARY KEY (id),
          KEY idx_max_jobs_queue (status, available_at, created_at),
          KEY idx_max_jobs_lease (lease_owner, lease_until),
          KEY idx_max_jobs_user (max_user_id, status, created_at),
          KEY idx_max_jobs_app_user (app_user_id, status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      const requiredJobColumns = [
        {
          name: "upload_checkpoint_valid",
          definition: "TINYINT(1) NOT NULL DEFAULT 0 AFTER upload_offset",
        },
        {
          name: "processing_started_at",
          definition: "DATETIME(3) NULL AFTER available_at",
        },
        {
          name: "delivery_mode",
          definition: "VARCHAR(8) NOT NULL DEFAULT 'video' AFTER selected_quality",
        },
        {
          name: "delivery_fallback",
          definition: "TINYINT(1) NOT NULL DEFAULT 0 AFTER delivery_mode",
        },
      ];
      for (const column of requiredJobColumns) {
        const existing = (await db.query(
          `SELECT 1 FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
          [tables.jobs, column.name],
        )) as unknown[];
        if (existing.length) continue;
        try {
          await db.query(
            `ALTER TABLE ${tables.jobs} ADD COLUMN ${column.name} ${column.definition}`,
          );
        } catch (error) {
          if ((error as { errno?: number }).errno !== 1060) throw error;
        }
      }
    })();
    schemaPromise.catch(() => {
      schemaPromise = null;
    });
  }
  return schemaPromise;
}
