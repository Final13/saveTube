import { cacheSet } from "@/lib/cache";
import { completeTask, failTask } from "@/lib/tasks";
import { getPlaylistInfo, RutubeApiError, type PlaylistInfo } from "@/lib/rutube";

const PLAYLIST_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const BACKOFF_MS = [0, 2_000, 4_000, 8_000, 16_000];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runPlaylistInfoTask(
  taskId: string,
  playlistId: string,
): Promise<PlaylistInfo> {
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(BACKOFF_MS[attempt]);
    try {
      const info = await getPlaylistInfo(playlistId);
      cacheSet(`playlist-info:${playlistId}`, info, PLAYLIST_CACHE_TTL_MS);
      completeTask(taskId, info);
      return info;
    } catch (error) {
      lastError = error;
      if (error instanceof RutubeApiError && !error.retriable) break;
    }
  }

  const message =
    lastError instanceof Error ? lastError.message : "Ошибка сервера, попробуйте позже.";
  failTask(taskId, message);
  throw lastError;
}
