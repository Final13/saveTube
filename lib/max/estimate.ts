import type { VideoQuality } from "@/lib/rutube";
import type { MaxDeliveryMode, MaxJob } from "@/lib/max/job-store";
import { ensureMaxBotSchema, maxTables, requireMaxDb } from "@/lib/max/schema";

export interface MaxProcessingEstimate {
  fromMinutes: number;
  toMinutes: number;
}

interface ProcessingSample {
  durationSec: number | null;
  fileSize: number | null;
  qualityKey: string;
  deliveryMode: MaxDeliveryMode;
  waitMinutes: number;
}

function selectedQuality(job: MaxJob): VideoQuality | null {
  return job.selectedQuality === null ? null : (job.qualities[job.selectedQuality] ?? null);
}

function qualityKey(quality: VideoQuality | null): string {
  return quality?.resolution || quality?.qualityLabel || "";
}

function qualityHeight(quality: VideoQuality | null): number {
  const resolutionHeight = Number(quality?.resolution.split("x")[1]);
  if (Number.isFinite(resolutionHeight)) return resolutionHeight;
  if (quality?.qualityLabel.toLowerCase().includes("4k")) return 2160;
  return Number(quality?.qualityLabel.match(/\d{3,4}/)?.[0] ?? 0);
}

function qualityFactor(quality: VideoQuality | null): number {
  const height = qualityHeight(quality);
  if (height >= 2160) return 3;
  if (height >= 1080) return 2;
  if (height >= 720) return 1.5;
  if (height >= 480) return 1.25;
  return 1;
}

export function fallbackMaxProcessingEstimate(job: MaxJob): MaxProcessingEstimate {
  if (job.deliveryMode === "file") {
    const expectedMinutes = Math.max(1, Math.ceil((job.fileSize ?? 500_000_000) / 1_000_000_000));
    return { fromMinutes: 1, toMinutes: Math.max(3, expectedMinutes * 2) };
  }
  const durationMinutes =
    job.durationSec && job.durationSec > 0
      ? job.durationSec / 60
      : job.fileSize
        ? Math.max(1, job.fileSize / 1_000_000 / 5)
        : 10;
  const expectedMinutes = Math.max(
    2,
    Math.round(durationMinutes * 0.25 * qualityFactor(selectedQuality(job))),
  );
  return {
    fromMinutes: Math.max(1, Math.floor(expectedMinutes * 0.5)),
    toMinutes: Math.max(2, Math.ceil(expectedMinutes * 1.5)),
  };
}

function percentile(sorted: number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function similarEnough(actual: number | null, sample: number | null): boolean {
  if (!actual || !sample || actual <= 0 || sample <= 0) return false;
  const ratio = actual / sample;
  return ratio >= 0.5 && ratio <= 2;
}

export async function estimateMaxProcessingTime(job: MaxJob): Promise<MaxProcessingEstimate> {
  const fallback = fallbackMaxProcessingEstimate(job);
  try {
    await ensureMaxBotSchema();
    const rows = (await requireMaxDb().query(
      `SELECT duration_sec, file_size, qualities_json, selected_quality, delivery_mode,
       UNIX_TIMESTAMP(processing_started_at) * 1000 AS processing_started_ms,
       UNIX_TIMESTAMP(completed_at) * 1000 AS completed_ms
       FROM ${maxTables().jobs}
       WHERE status = 'completed' AND processing_started_at IS NOT NULL
         AND completed_at IS NOT NULL AND completed_at > processing_started_at
       ORDER BY id DESC LIMIT 200`,
    )) as Array<Record<string, unknown>>;

    let samples: ProcessingSample[] = [];
    for (const row of rows) {
      const started = Number(row.processing_started_ms);
      const completed = Number(row.completed_ms);
      const waitMinutes = (completed - started) / 60_000;
      if (!Number.isFinite(waitMinutes) || waitMinutes <= 0 || waitMinutes > 24 * 60) continue;
      let qualities: VideoQuality[] = [];
      try {
        const parsed = row.qualities_json ? JSON.parse(String(row.qualities_json)) : [];
        if (Array.isArray(parsed)) qualities = parsed;
      } catch {}
      const selected = row.selected_quality === null ? null : Number(row.selected_quality);
      const quality = selected === null ? null : (qualities[selected] ?? null);
      samples.push({
        durationSec: row.duration_sec === null ? null : Number(row.duration_sec),
        fileSize: row.file_size === null ? null : Number(row.file_size),
        qualityKey: qualityKey(quality),
        deliveryMode: row.delivery_mode === "file" ? "file" : "video",
        waitMinutes,
      });
    }

    const sameDeliveryMode = samples.filter((sample) => sample.deliveryMode === job.deliveryMode);
    if (sameDeliveryMode.length < 3) return fallback;
    samples = sameDeliveryMode;
    const currentQualityKey = qualityKey(selectedQuality(job));
    const sameQuality = samples.filter((sample) => sample.qualityKey === currentQualityKey);
    if (job.deliveryMode === "video" && sameQuality.length >= 3) samples = sameQuality;
    if (job.deliveryMode === "video" && job.durationSec) {
      const similarDuration = samples.filter((sample) =>
        similarEnough(job.durationSec, sample.durationSec),
      );
      if (similarDuration.length >= 3) samples = similarDuration;
    }
    if (job.fileSize) {
      const similarSize = samples.filter((sample) => similarEnough(job.fileSize, sample.fileSize));
      if (similarSize.length >= 3) samples = similarSize;
    }
    if (samples.length < 3) return fallback;

    const waits = samples.map((sample) => sample.waitMinutes).sort((a, b) => a - b);
    const fromMinutes = Math.max(1, Math.floor(percentile(waits, 0.25)));
    return {
      fromMinutes,
      toMinutes: Math.max(fromMinutes + 1, Math.ceil(percentile(waits, 0.9))),
    };
  } catch {
    return fallback;
  }
}
