import { getMysqlClient, tablePrefix } from "@/lib/mysql";

export type DownloadSource = "site" | "max";
export type DownloadMediaType = "video" | "audio" | "legacy_start";

export interface DownloadMetricBucket {
  bucket: number;
  site: number;
  max: number;
}

const RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const globalState = globalThis as unknown as { __savetubeDownloadsLastSweep?: number };

function downloadsTable(): string {
  return `${tablePrefix()}download_metrics`;
}

let schemaPromise: Promise<void> | null = null;

function ensureDownloadsSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const db = getMysqlClient();
      if (!db) return;
      await db.query(`
        CREATE TABLE IF NOT EXISTS ${downloadsTable()} (
          event_id CHAR(36) NOT NULL,
          source VARCHAR(8) NOT NULL,
          media_type VARCHAR(16) NOT NULL DEFAULT 'legacy_start',
          created_at BIGINT NOT NULL,
          PRIMARY KEY (event_id),
          INDEX idx_download_metrics_created (created_at),
          INDEX idx_download_metrics_source (source, created_at),
          INDEX idx_download_metrics_media_created (media_type, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      const columns = (await db.query(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'media_type'`,
        [downloadsTable()],
      )) as unknown[];
      if (columns.length === 0) {
        await db.query(
          `ALTER TABLE ${downloadsTable()}
           ADD COLUMN media_type VARCHAR(16) NOT NULL DEFAULT 'legacy_start' AFTER source,
           ADD INDEX idx_download_metrics_media_created (media_type, created_at)`,
        );
      }
    })();
    schemaPromise.catch(() => {
      schemaPromise = null;
    });
  }
  return schemaPromise;
}

export async function recordDownloadMetric(
  eventId: string,
  source: DownloadSource,
  mediaType: DownloadMediaType = "legacy_start",
): Promise<void> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId)) {
    return;
  }
  try {
    await ensureDownloadsSchema();
    const db = getMysqlClient();
    if (!db) return;
    const now = Date.now();
    await db.query(
      `INSERT IGNORE INTO ${downloadsTable()} (event_id, source, media_type, created_at) VALUES (?, ?, ?, ?)`,
      [eventId, source, mediaType, now],
    );
    const lastSweep = globalState.__savetubeDownloadsLastSweep ?? 0;
    if (now - lastSweep > SWEEP_INTERVAL_MS) {
      globalState.__savetubeDownloadsLastSweep = now;
      await db.query(`DELETE FROM ${downloadsTable()} WHERE created_at < ?`, [
        now - RETENTION_MS,
      ]);
    }
  } catch {}
}

export async function getDownloadMetrics(
  sinceMs: number,
  bucketMs: number,
): Promise<{
  summary: { total: number; site: number; max: number };
  timeseries: DownloadMetricBucket[];
}> {
  await ensureDownloadsSchema();
  const db = getMysqlClient();
  if (!db) return { summary: { total: 0, site: 0, max: 0 }, timeseries: [] };
  const bucket = Math.max(1, Math.round(bucketMs));
  const rows = (await db.query(
    `SELECT (created_at DIV ?) * ? AS bucket,
      SUM(CASE WHEN source = 'site' THEN 1 ELSE 0 END) AS site,
      SUM(CASE WHEN source = 'max' THEN 1 ELSE 0 END) AS max
    FROM ${downloadsTable()} WHERE created_at > ? AND media_type = 'video'
    GROUP BY bucket ORDER BY bucket`,
    [bucket, bucket, sinceMs],
  )) as DownloadMetricBucket[];
  const timeseries = rows.map((row) => ({
    bucket: Number(row.bucket),
    site: Number(row.site),
    max: Number(row.max),
  }));
  const summary = timeseries.reduce(
    (totals, row) => ({
      site: totals.site + row.site,
      max: totals.max + row.max,
      total: totals.total + row.site + row.max,
    }),
    { total: 0, site: 0, max: 0 },
  );
  return { summary, timeseries };
}
