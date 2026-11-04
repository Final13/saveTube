import { createHash } from "crypto";
import { cacheGet, cacheSet } from "@/lib/cache";
import { completeTask, failTask } from "@/lib/tasks";
import {
  getSegments,
  getVideoInfo,
  RutubeApiError,
  selectPlaylistQuality,
  type VideoInfo,
} from "@/lib/rutube";

export interface PlaylistVideoDownload {
  title: string;
  qualityLabel: string;
  segments: string[];
}

const VIDEO_CACHE_TTL_MS = 55 * 60 * 1000;
const SEGMENTS_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const BACKOFF_MS = [0, 2_000, 4_000, 8_000, 16_000];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isNonRetriable(error: unknown): boolean {
  if (error instanceof RutubeApiError && !error.retriable) return true;
  const message = error instanceof Error ? error.message : "";
  return (
    message.includes("HTTP 404") ||
    message.includes("Недопустимый адрес") ||
    message.includes("не содержит сегментов")
  );
}

export async function runPlaylistVideoTask(
  taskId: string,
  videoId: string,
  requestedQuality: number,
): Promise<PlaylistVideoDownload> {
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(BACKOFF_MS[attempt]);
    try {
      let info = cacheGet<VideoInfo>(`video-info:${videoId}`);
      if (!info) {
        info = await getVideoInfo(videoId);
        cacheSet(`video-info:${videoId}`, info, VIDEO_CACHE_TTL_MS);
      }

      const quality = selectPlaylistQuality(info.qualities, requestedQuality);
      if (!quality) {
        throw new RutubeApiError("Нет доступных форматов для скачивания.", false);
      }

      const segmentsCacheKey = `segments:${createHash("md5").update(quality.url).digest("hex")}`;
      let segments = cacheGet<string[]>(segmentsCacheKey);
      if (!segments) {
        segments = (await getSegments(quality.url)).segments;
        cacheSet(segmentsCacheKey, segments, SEGMENTS_CACHE_TTL_MS);
      }

      const result: PlaylistVideoDownload = {
        title: info.metadata.title,
        qualityLabel: quality.qualityLabel,
        segments,
      };
      cacheSet(
        `playlist-video:${videoId}:${requestedQuality}`,
        result,
        SEGMENTS_CACHE_TTL_MS,
      );
      completeTask(taskId, result);
      return result;
    } catch (error) {
      lastError = error;
      if (isNonRetriable(error)) break;
    }
  }

  const message =
    lastError instanceof Error ? lastError.message : "Ошибка сервера, попробуйте позже.";
  failTask(taskId, message);
  throw lastError;
}
