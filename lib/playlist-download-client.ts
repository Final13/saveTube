import { buildProxyUrl } from "@/lib/proxy-nodes";
import type { PlaylistInfo } from "@/lib/rutube";

export interface PreparedPlaylistVideo {
  title: string;
  qualityLabel: string;
  segments: string[];
  token: string;
}

export type SlotState = "idle" | "active" | "retry";

export class SubscriptionRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SubscriptionRequiredError";
  }
}

const MAX_RETRIES = 4;

export async function fetchWithRetry(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    if (!(error instanceof TypeError) || init?.signal?.aborted) throw error;
    await abortableSleep(700, init?.signal ?? undefined);
    return fetch(input, init);
  }
}

export function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof TypeError) {
    return "Проверьте интернет-соединение и попробуйте ещё раз.";
  }
  return error instanceof Error ? error.message : fallback;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error("Загрузка остановлена."));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("Загрузка остановлена."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function responseJson(response: Response): Promise<any> {
  const data = await response.json().catch(() => null);
  if (!data) throw new Error("Ошибка сервера, попробуйте позже.");
  return data;
}

export async function requestPlaylistInfo(url: string): Promise<PlaylistInfo> {
  const create = async () => {
    const response = await fetchWithRetry("/api/get-playlist-info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    const data = await responseJson(response);
    if (!response.ok && response.status !== 202) {
      throw new Error(data.message || "Ошибка сервера, попробуйте позже.");
    }
    return data;
  };

  let data = await create();
  if (data.status === "completed") return data.data as PlaylistInfo;
  let taskId = String(data.task_id ?? "");
  let recreations = 0;
  const deadline = Date.now() + 180_000;

  while (Date.now() < deadline) {
    await abortableSleep(1500);
    const response = await fetchWithRetry(
      `/api/get-playlist-info?task_id=${encodeURIComponent(taskId)}`,
    );
    data = await responseJson(response);
    if (response.status === 404 && recreations < 2) {
      recreations += 1;
      data = await create();
      if (data.status === "completed") return data.data as PlaylistInfo;
      taskId = String(data.task_id ?? "");
      continue;
    }
    if (!response.ok) throw new Error(data.message || "Задание не найдено, попробуйте заново.");
    if (data.status === "completed") return data.data as PlaylistInfo;
    if (data.status === "failed") {
      throw new Error(data.message || "Не удалось загрузить плейлист, попробуйте позже.");
    }
  }
  throw new Error("RuTube отвечает слишком долго, попробуйте позже.");
}

export async function requestPlaylistVideo(
  url: string,
  quality: number,
  email: string,
  signal?: AbortSignal,
): Promise<PreparedPlaylistVideo> {
  const create = async () => {
    const response = await fetchWithRetry("/api/get-playlist-video", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, quality, email }),
      signal,
    });
    const data = await responseJson(response);
    if (response.status === 403) {
      throw new SubscriptionRequiredError(
        data.message || "Скачивание плейлистов доступно после входа в аккаунт с активной подпиской.",
      );
    }
    if (!response.ok && response.status !== 202) {
      throw new Error(data.message || "Ошибка сервера, попробуйте позже.");
    }
    return data;
  };

  let data = await create();
  if (data.segments) return data as PreparedPlaylistVideo;
  let taskId = String(data.task_id ?? "");
  let recreations = 0;
  const deadline = Date.now() + 90_000;

  while (Date.now() < deadline) {
    await abortableSleep(1500, signal);
    const response = await fetchWithRetry(
      `/api/get-playlist-video?task_id=${encodeURIComponent(taskId)}`,
      { signal },
    );
    data = await responseJson(response);
    if (response.status === 403) {
      throw new SubscriptionRequiredError(
        data.message || "Скачивание плейлистов доступно после входа в аккаунт с активной подпиской.",
      );
    }
    if (response.status === 404 && recreations < 2) {
      recreations += 1;
      data = await create();
      if (data.segments) return data as PreparedPlaylistVideo;
      taskId = String(data.task_id ?? "");
      continue;
    }
    if (!response.ok) throw new Error(data.message || "Задание не найдено, попробуйте заново.");
    if (data.status === "completed") return data as PreparedPlaylistVideo;
    if (data.status === "failed") {
      throw new Error(data.message || "Не удалось подготовить видео, попробуйте позже.");
    }
  }
  throw new Error("RuTube отвечает слишком долго, попробуйте позже.");
}

async function fetchSegment(
  segmentUrl: string,
  token: string,
  signal: AbortSignal,
  onState: (state: "active" | "retry") => void,
): Promise<Blob> {
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    if (signal.aborted) throw new Error("Загрузка остановлена.");
    try {
      onState(attempt === 1 ? "active" : "retry");
      const response = await fetch(buildProxyUrl(segmentUrl, token, attempt - 1), { signal });
      if (!response.ok) throw new Error(`Ошибка сегмента (HTTP ${response.status}).`);
      return await response.blob();
    } catch (error) {
      if (signal.aborted) throw new Error("Загрузка остановлена.");
      lastError = error instanceof Error ? error : new Error("Ошибка сети");
      if (attempt < MAX_RETRIES) await abortableSleep(1000 * attempt, signal);
    }
  }
  throw lastError ?? new Error("Не удалось скачать сегмент.");
}

export async function downloadSegments({
  segments,
  token,
  signal,
  getThreads,
  onProgress,
  onSlotStates,
}: {
  segments: string[];
  token: string;
  signal: AbortSignal;
  getThreads: () => number;
  onProgress: (downloaded: number, total: number) => void;
  onSlotStates: (states: SlotState[]) => void;
}): Promise<Blob> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) controller.abort();
  signal.addEventListener("abort", abort, { once: true });

  const chunks: Blob[] = new Array(segments.length);
  const busySlots = new Set<number>();
  let slotStates: SlotState[] = Array.from({ length: getThreads() }, () => "idle");
  let cursor = 0;
  let finished = 0;
  let poolError: Error | null = null;
  onProgress(0, segments.length);
  onSlotStates([...slotStates]);

  const emitSlots = () => {
    const threadCount = getThreads();
    if (slotStates.length > threadCount) slotStates = slotStates.slice(0, threadCount);
    onSlotStates([...slotStates]);
  };
  const setSlot = (slot: number | null, state: SlotState) => {
    if (slot === null || slot >= getThreads()) return;
    if (slot >= slotStates.length) {
      slotStates = [
        ...slotStates,
        ...Array.from({ length: slot + 1 - slotStates.length }, () => "idle" as const),
      ];
    }
    if (slotStates[slot] === state) return;
    slotStates[slot] = state;
    emitSlots();
  };
  const acquireSlot = (): number | null => {
    for (let index = 0; index < getThreads(); index++) {
      if (!busySlots.has(index)) {
        busySlots.add(index);
        return index;
      }
    }
    return null;
  };

  try {
    const runSegment = async () => {
      const slot = acquireSlot();
      const index = cursor++;
      try {
        chunks[index] = await fetchSegment(segments[index], token, controller.signal, (state) =>
          setSlot(slot, state),
        );
        finished += 1;
        onProgress(finished, segments.length);
        setSlot(slot, "idle");
        await abortableSleep(150, controller.signal);
      } finally {
        setSlot(slot, "idle");
        if (slot !== null) busySlots.delete(slot);
      }
    };

    const workers = new Set<Promise<void>>();
    while ((cursor < segments.length || workers.size > 0) && !poolError) {
      while (workers.size < getThreads() && cursor < segments.length && !poolError) {
        const worker = runSegment().catch((error: Error) => {
          if (!poolError) {
            poolError = error;
            controller.abort();
          }
        });
        workers.add(worker);
        worker.finally(() => workers.delete(worker));
      }
      await Promise.race(workers);
    }
    if (poolError) throw poolError;
    return new Blob(chunks, { type: "video/mp4" });
  } finally {
    signal.removeEventListener("abort", abort);
    onSlotStates([]);
  }
}
