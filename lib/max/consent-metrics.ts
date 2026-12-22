import { getMysqlClient } from "@/lib/mysql";
import { ensureMaxBotSchema, maxTables, requireMaxDb } from "@/lib/max/schema";

export interface MaxConsentMetricBucket {
  bucket: number;
  chat: number;
  webapp: number;
  savetube: number;
  rutster: number;
  unattributed: number;
}

function emptyMetrics() {
  return {
    summary: { total: 0, chat: 0, webapp: 0, savetube: 0, rutster: 0, unattributed: 0 },
    timeseries: [] as MaxConsentMetricBucket[],
  };
}

export async function getMaxConsentMetrics(sinceMs: number, bucketMs: number) {
  if (!getMysqlClient()) return emptyMetrics();
  await ensureMaxBotSchema();
  const bucket = Math.max(1, Math.round(bucketMs));
  const rows = (await requireMaxDb().query(
    `SELECT (UNIX_TIMESTAMP(accepted_at) * 1000 DIV ?) * ? AS bucket,
      SUM(CASE WHEN source = 'chat' THEN 1 ELSE 0 END) AS chat,
      SUM(CASE WHEN source = 'webapp' THEN 1 ELSE 0 END) AS webapp,
      SUM(CASE WHEN referrer = 'savetube' THEN 1 ELSE 0 END) AS savetube,
      SUM(CASE WHEN referrer = 'rutster' THEN 1 ELSE 0 END) AS rutster,
      SUM(CASE WHEN referrer IS NULL OR referrer NOT IN ('savetube', 'rutster') THEN 1 ELSE 0 END) AS unattributed
    FROM ${maxTables().consentEvents} WHERE UNIX_TIMESTAMP(accepted_at) * 1000 > ?
    GROUP BY bucket ORDER BY bucket`,
    [bucket, bucket, sinceMs],
  )) as MaxConsentMetricBucket[];
  const timeseries = rows.map((row) => ({
    bucket: Number(row.bucket),
    chat: Number(row.chat),
    webapp: Number(row.webapp),
    savetube: Number(row.savetube),
    rutster: Number(row.rutster),
    unattributed: Number(row.unattributed),
  }));
  const summary = timeseries.reduce(
    (totals, row) => ({
      total: totals.total + row.chat + row.webapp,
      chat: totals.chat + row.chat,
      webapp: totals.webapp + row.webapp,
      savetube: totals.savetube + row.savetube,
      rutster: totals.rutster + row.rutster,
      unattributed: totals.unattributed + row.unattributed,
    }),
    emptyMetrics().summary,
  );
  return { summary, timeseries };
}
