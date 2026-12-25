"use client";

import { useEffect, useRef, useState } from "react";
import { trackSiteDownload } from "@/lib/download-tracking";
import {
  BadgeCheck,
  CircleAlert,
  Download,
  FileAudio,
  Loader2,
  Lock,
  Minus,
  Pause,
  Plus,
  X,
} from "lucide-react";
import PremiumModal from "@/components/premium-modal";
import SpeedoIcon from "@/components/speedo-icon";
import { extractAudio, type AudioFormat } from "@/lib/extract-audio";
import { buildProxyUrl } from "@/lib/proxy-nodes";
import type { PaymentProvider } from "@/lib/settings-store";

interface VideoMetadata {
  title: string;
  author: string;
  thumbnail: string;
  duration: number;
}

interface VideoQuality {
  qualityLabel: string;
  resolution: string;
  description: string;
  url: string;
  fallbackUrl?: string;
}

interface VideoInfo {
  metadata: VideoMetadata;
  qualities: VideoQuality[];
}

const MIN_THREADS = 2;
const MAX_THREADS = 16;
const MAX_RETRIES = 4;

const FORMATS: Array<{
  key: AudioFormat;
  name: string;
  description: string;
  detail: string;
  recommended?: boolean;
}> = [
  {
    key: "m4a",
    name: "M4A",
    description: "AAC · исходное качество",
    detail: "Быстро и без перекодирования",
    recommended: true,
  },
  {
    key: "mp3",
    name: "MP3",
    description: "Для старых устройств и программ",
    detail: "Битрейт подбирается по исходной дорожке",
  },
];

type PremiumScreen = "default" | "success" | "error";
type SlotState = "idle" | "active" | "retry";

async function fetchWithRetry(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 700));
    return fetch(input, init);
  }
}

async function pollVideoInfoTask(initialTaskId: string, url: string): Promise<VideoInfo> {
  let taskId = initialTaskId;
  let recreations = 0;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const res = await fetchWithRetry(`/api/get-video-info?task_id=${encodeURIComponent(taskId)}`);
    const data = await res.json();
    if (res.status === 404 && recreations < 2) {
      recreations += 1;
      const recreate = await fetchWithRetry("/api/get-video-info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const recreated = await recreate.json();
      if (recreate.ok || recreate.status === 202) {
        if (recreated.status === "completed") return recreated.data;
        taskId = recreated.task_id;
        continue;
      }
    }
    if (!res.ok) throw new Error(data.message || "Задание не найдено, попробуйте заново.");
    if (data.status === "completed") return data.data;
    if (data.status === "failed") {
      throw new Error(data.message || "Не удалось обработать видео, попробуйте позже.");
    }
  }
  throw new Error("RuTube отвечает слишком долго, попробуйте позже.");
}

async function pollSegmentsTask(
  initialTaskId: string,
  playlistUrl: string,
): Promise<{ segments: string[]; token: string }> {
  let taskId = initialTaskId;
  let recreations = 0;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const res = await fetchWithRetry(`/api/get-segments?task_id=${encodeURIComponent(taskId)}`);
    const data = await res.json();
    if (res.status === 404 && recreations < 2) {
      recreations += 1;
      const recreate = await fetchWithRetry("/api/get-segments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: playlistUrl }),
      });
      const recreated = await recreate.json();
      if (recreate.ok || recreate.status === 202) {
        if (recreated.segments) {
          return { segments: recreated.segments as string[], token: recreated.token as string };
        }
        taskId = recreated.task_id;
        continue;
      }
    }
    if (!res.ok) throw new Error(data.message || "Задание не найдено, попробуйте заново.");
    if (data.status === "completed") {
      return { segments: data.segments as string[], token: data.token as string };
    }
    if (data.status === "failed") {
      throw new Error(data.message || "Не удалось получить список сегментов, попробуйте позже.");
    }
  }
  throw new Error("RuTube отвечает слишком долго, попробуйте позже.");
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof TypeError) {
    return "Проверьте интернет-соединение и попробуйте ещё раз.";
  }
  return error instanceof Error ? error.message : fallback;
}

export default function AudioDownloadForm({
  sessionEmail,
  provider,
}: {
  sessionEmail: string | null;
  provider: PaymentProvider | null;
}) {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<VideoInfo | null>(null);
  const [preparing, setPreparing] = useState<AudioFormat | null>(null);

  const [downloading, setDownloading] = useState(false);
  const [downloaded, setDownloaded] = useState(0);
  const [total, setTotal] = useState(0);
  const [slotStates, setSlotStates] = useState<SlotState[]>([]);
  const busySlotsRef = useRef<Set<number>>(new Set());
  const [processing, setProcessing] = useState(false);
  const [processingProgress, setProcessingProgress] = useState(0);
  const [activeFormat, setActiveFormat] = useState<AudioFormat>("m4a");
  const [done, setDone] = useState(false);

  const [threads, setThreads] = useState(MIN_THREADS);
  const threadsRef = useRef(MIN_THREADS);
  const proxyTokenRef = useRef<string | null>(null);

  const [premium, setPremium] = useState(false);
  const [premiumOpen, setPremiumOpen] = useState(false);
  const [premiumScreen, setPremiumScreen] = useState<PremiumScreen>("default");
  const [whyFormat, setWhyFormat] = useState<AudioFormat | null>(null);

  useEffect(() => {
    const checkStatus = (email: string) =>
      fetchWithRetry(`/api/payment/status?email=${encodeURIComponent(email)}`)
        .then((response) => response.json())
        .then((data) => data.status && setPremium(true))
        .catch(() => {});
    const savedEmail = document.cookie
      .split("; ")
      .find((row) => row.startsWith("user_email="))
      ?.split("=")[1];
    if (savedEmail) {
      checkStatus(decodeURIComponent(savedEmail));
    } else if (sessionEmail) {
      checkStatus(sessionEmail);
    } else {
      fetchWithRetry("/api/auth/me")
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => data?.email && checkStatus(data.email))
        .catch(() => {});
    }

    const onActivated = () => setPremium(true);
    window.addEventListener("premium-activated", onActivated);
    const params = new URLSearchParams(window.location.search);
    if (params.has("success") || params.has("error")) {
      const screen = params.has("success") ? "success" : "error";
      setTimeout(() => {
        setPremiumScreen(screen);
        setPremiumOpen(true);
      }, 400);
    }
    return () => window.removeEventListener("premium-activated", onActivated);
  }, [sessionEmail]);

  const reset = () => {
    setInfo(null);
    setDownloading(false);
    setProcessing(false);
    setDone(false);
    setDownloaded(0);
    setTotal(0);
    setError(null);
    setUrl("");
  };

  const handleConvert = async () => {
    setError(null);
    setInfo(null);
    setDone(false);
    setLoading(true);
    try {
      const res = await fetchWithRetry("/api/get-video-info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (!res.ok && res.status !== 202) {
        throw new Error(data.message || "Ошибка сервера, попробуйте позже.");
      }
      const result =
        data.status === "completed" ? data.data : await pollVideoInfoTask(data.task_id, url);
      setInfo(result);
    } catch (caught) {
      setError(getErrorMessage(caught, "Ошибка сервера, попробуйте позже."));
    } finally {
      setLoading(false);
    }
  };

  const fetchSegment = async (
    segmentUrl: string,
    signal: AbortSignal,
    onState?: (state: "active" | "retry") => void,
  ): Promise<Blob> => {
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      if (signal.aborted) throw new Error("Загрузка остановлена.");
      try {
        onState?.(attempt === 1 ? "active" : "retry");
        const res = await fetch(buildProxyUrl(segmentUrl, proxyTokenRef.current, attempt - 1), {
          signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.blob();
      } catch (caught) {
        if (signal.aborted) throw new Error("Загрузка остановлена.");
        lastError = caught instanceof Error ? caught : new Error("Ошибка сети");
        if (attempt < MAX_RETRIES) {
          await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
        }
      }
    }
    throw lastError ?? new Error("Не удалось скачать сегмент.");
  };

  const handleDownload = async (format: AudioFormat) => {
    if (!premium) {
      setPremiumScreen("default");
      setPremiumOpen(true);
      return;
    }
    const quality = info?.qualities.at(-1);
    if (!quality) {
      setError("Нет доступного потока для извлечения звука.");
      return;
    }

    setError(null);
    setPreparing(format);
    setActiveFormat(format);
    try {
      const res = await fetchWithRetry("/api/get-segments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: quality.url }),
      });
      const data = await res.json();
      if (!res.ok && res.status !== 202) {
        throw new Error(data.message || "Ошибка сервера, попробуйте позже.");
      }
      const { segments, token } =
        res.status === 202
          ? await pollSegmentsTask(data.task_id, quality.url)
          : { segments: data.segments as string[], token: data.token as string };
      proxyTokenRef.current = token;
      await downloadSegments(segments, format, info?.metadata ?? { title: "audio", author: "" });
    } catch (caught) {
      setError(getErrorMessage(caught, "Ошибка загрузки, попробуйте позже."));
    } finally {
      setPreparing(null);
    }
  };

  const downloadSegments = async (
    segments: string[],
    format: AudioFormat,
    metadata: Pick<VideoMetadata, "title" | "author">,
  ): Promise<void> => {
    setDownloading(true);
    setDone(false);
    setDownloaded(0);
    setTotal(segments.length);
    setProcessing(false);
    setProcessingProgress(0);
    window.dispatchEvent(new Event("savetube-download-started"));
    setSlotStates(Array.from({ length: threadsRef.current }, () => "idle"));
    busySlotsRef.current = new Set();

    const setSlot = (slot: number | null, state: SlotState) => {
      if (slot === null) return;
      setSlotStates((previous) => {
        if (slot >= previous.length || previous[slot] === state) return previous;
        const next = [...previous];
        next[slot] = state;
        return next;
      });
    };
    const acquireSlot = (): number | null => {
      for (let i = 0; i < threadsRef.current; i++) {
        if (!busySlotsRef.current.has(i)) {
          busySlotsRef.current.add(i);
          return i;
        }
      }
      return null;
    };

    try {
      const chunks: Blob[] = new Array(segments.length);
      let cursor = 0;
      let finished = 0;
      const controller = new AbortController();
      let poolError: Error | null = null;

      const runSegment = async () => {
        const slot = acquireSlot();
        const index = cursor++;
        try {
          chunks[index] = await fetchSegment(segments[index], controller.signal, (state) =>
            setSlot(slot, state),
          );
          finished++;
          setDownloaded(finished);
          setSlot(slot, "idle");
          await new Promise((resolve) => setTimeout(resolve, 150));
        } finally {
          setSlot(slot, "idle");
          if (slot !== null) busySlotsRef.current.delete(slot);
        }
      };

      const workers = new Set<Promise<void>>();
      while ((cursor < segments.length || workers.size > 0) && !poolError) {
        while (workers.size < threadsRef.current && cursor < segments.length && !poolError) {
          const worker = runSegment().catch((caught: Error) => {
            if (!poolError) {
              poolError = caught;
              controller.abort();
            }
          });
          workers.add(worker);
          worker.finally(() => workers.delete(worker));
        }
        await Promise.race(workers);
      }
      if (poolError) throw poolError;

      setProcessing(true);
      const blob = await extractAudio({
        chunks,
        format,
        title: metadata.title,
        artist: metadata.author,
        onProgress: (progress) => setProcessingProgress(Math.round(progress * 100)),
      });
      const objectUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `${sanitizeFilename(metadata.title)}.${format}`;
      document.body.appendChild(anchor);
      anchor.click();
      trackSiteDownload("audio");
      anchor.remove();
      window.URL.revokeObjectURL(objectUrl);
      setDone(true);
    } catch (caught) {
      setError(getErrorMessage(caught, "Ошибка загрузки, попробуйте позже."));
    } finally {
      setDownloading(false);
      setProcessing(false);
      setSlotStates([]);
      busySlotsRef.current = new Set();
    }
  };

  const changeThreads = (delta: number) => {
    if (!premium) {
      setPremiumScreen("default");
      setPremiumOpen(true);
      return;
    }
    const next = Math.min(MAX_THREADS, Math.max(MIN_THREADS, threads + delta));
    setThreads(next);
    threadsRef.current = next;
    setSlotStates((previous) => {
      if (previous.length === 0 || previous.length === next) return previous;
      if (previous.length < next) {
        return [...previous, ...Array.from({ length: next - previous.length }, () => "idle" as const)];
      }
      return previous.slice(0, next);
    });
  };

  const progress = total > 0 ? Math.round((downloaded / total) * 100) : 0;

  return (
    <div className="w-full">
      <div className="form-download space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && !loading && handleConvert()}
            placeholder="https://rutube.ru/video/..."
            disabled={loading || downloading}
            className="h-12 w-full sm:flex-1 rounded-lg border border-zinc-300 bg-white px-4 text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-200 dark:focus:ring-sky-800 disabled:opacity-60"
          />
          <button
            onClick={handleConvert}
            disabled={loading || downloading || !url.trim()}
            className="flex h-12 items-center justify-center gap-2 rounded-lg bg-sky-600 px-6 font-semibold text-white transition hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? <Loader2 className="size-5 animate-spin" /> : <FileAudio className="size-5" />}
            Скачать звук
          </button>
        </div>

        {error && (
          <div className="flex items-start justify-between gap-3 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950 p-3 text-red-700 dark:text-red-400">
            <div className="flex items-start gap-2">
              <CircleAlert className="mt-0.5 size-5 shrink-0" />
              <p>{error}</p>
            </div>
            <button onClick={() => setError(null)} aria-label="Закрыть">
              <X className="size-5" />
            </button>
          </div>
        )}
      </div>

      {info && !downloading && (
        <div className="mt-6 space-y-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 p-4 text-left">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <p className="text-sm text-zinc-500 dark:text-zinc-400">Автор видео</p>
              <p className="font-medium">{info.metadata.author}</p>
              <p className="pt-2 text-sm text-zinc-500 dark:text-zinc-400">Заголовок видео</p>
              <p className="font-medium">{info.metadata.title}</p>
            </div>
            <button
              onClick={reset}
              aria-label="Сбросить"
              className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
            >
              <X className="size-5" />
            </button>
          </div>

          <p className="text-sm text-zinc-500 dark:text-zinc-400">Выберите формат аудио</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {FORMATS.map((format) => (
              <div
                key={format.key}
                className="relative flex flex-col justify-between space-y-3 rounded-lg bg-white p-4 shadow-sm dark:bg-zinc-800"
              >
                {format.recommended && (
                  <span className="absolute right-3 top-3 flex items-center gap-1 rounded-full bg-sky-50 px-2 py-1 text-xs font-medium text-sky-700 dark:bg-sky-950 dark:text-sky-300">
                    <BadgeCheck className="size-3.5" /> Рекомендуем
                  </span>
                )}
                <div className="space-y-1 pr-2 text-sm">
                  <p className="text-xl font-bold">{format.name}</p>
                  <p className="font-medium">{format.description}</p>
                  <p className="text-zinc-500 dark:text-zinc-400">{format.detail}</p>
                </div>
                {!premium ? (
                  <div className="space-y-2">
                    <button
                      onClick={() => {
                        setPremiumScreen("default");
                        setPremiumOpen(true);
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-orange-600"
                    >
                      <Lock className="size-4" /> Разблокировать
                    </button>
                    <div className="group relative">
                      <button
                        onClick={() => setWhyFormat(whyFormat === format.key ? null : format.key)}
                        className="w-full text-center text-xs text-zinc-500 underline decoration-dotted underline-offset-2 transition hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-200"
                      >
                        Почему?
                      </button>
                      <p
                        className={`pointer-events-none absolute left-1/2 top-full z-10 mt-1 w-56 -translate-x-1/2 rounded-lg bg-orange-50 p-2 text-left text-xs leading-relaxed text-orange-900 shadow-md transition-opacity dark:bg-orange-950 dark:text-orange-200 ${
                          whyFormat === format.key
                            ? "opacity-100"
                            : "opacity-0 group-hover:opacity-100"
                        }`}
                      >
                        Скачивание звука в M4A и MP3 доступно только по активной подписке.
                      </p>
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() => handleDownload(format.key)}
                    disabled={preparing !== null}
                    className="flex items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-700 disabled:opacity-60"
                  >
                    {preparing === format.key ? (
                      <>
                        <Loader2 className="size-4 animate-spin" /> Подождите
                      </>
                    ) : (
                      <>
                        <Download className="size-4" /> Скачать {format.name}
                      </>
                    )}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {(downloading || done) && (
        <div className="mt-6 space-y-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 p-4">
          <p className="font-medium">
            {done
              ? "Загрузка завершена!"
              : processing
                ? activeFormat === "mp3"
                  ? `Создаём MP3: ${processingProgress}%`
                  : `Извлекаем звук: ${processingProgress}%`
                : `Скачано ${progress}% (${downloaded} / ${total})`}
          </p>
          <div className="h-3 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700">
            <div
              className="h-full rounded-full bg-sky-600 transition-all duration-300"
              style={{ width: `${processing ? processingProgress : progress}%` }}
            />
          </div>

          <div className="flex items-center gap-3">
            <span className="text-sm text-zinc-500 dark:text-zinc-400">Потоки загрузки:</span>
            {premium && (
              <button
                onClick={() => changeThreads(-1)}
                aria-label="Убавить поток"
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 p-1.5 text-zinc-600 dark:text-zinc-400 transition hover:bg-zinc-200 dark:hover:bg-zinc-800"
              >
                <Minus className="size-4" />
              </button>
            )}
            <div className="flex items-center gap-1">
              {(downloading ? slotStates : Array.from({ length: threads }, () => "idle" as const)).map(
                (state, index) => (
                  <span
                    key={index}
                    className={`flex size-6 items-center justify-center rounded-full transition-colors ${
                      state === "active" ? "bg-green-600" : "bg-zinc-400 dark:bg-zinc-600"
                    }`}
                  >
                    {state === "active" ? (
                      <Loader2 className="size-4 animate-spin text-white" />
                    ) : (
                      <Pause className="size-4 fill-white text-white" />
                    )}
                  </span>
                ),
              )}
            </div>
            {premium && (
              <button
                onClick={() => changeThreads(1)}
                aria-label="Добавить поток"
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 p-1.5 text-zinc-600 dark:text-zinc-400 transition hover:bg-zinc-200 dark:hover:bg-zinc-800"
              >
                <Plus className="size-4" />
              </button>
            )}
            {!premium && (
              <button
                onClick={() => {
                  setPremiumScreen("default");
                  setPremiumOpen(true);
                }}
                className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-sky-700"
              >
                <SpeedoIcon className="size-6 text-amber-400" /> Ускорить
              </button>
            )}
          </div>

          {done && (
            <button
              onClick={reset}
              className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-4 py-2 text-sm font-medium text-zinc-700 dark:text-zinc-300 transition hover:bg-zinc-200 dark:hover:bg-zinc-800"
            >
              Скачать другой ролик
            </button>
          )}
        </div>
      )}

      <PremiumModal
        key={`${premiumOpen}-${premiumScreen}`}
        open={premiumOpen}
        initialScreen={premiumScreen}
        sessionEmail={sessionEmail}
        provider={provider}
        onClose={() => setPremiumOpen(false)}
        onActivated={() => setPremium(true)}
      />
    </div>
  );
}

function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "audio";
}
