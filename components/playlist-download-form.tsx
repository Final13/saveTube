"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CircleAlert,
  Download,
  ExternalLink,
  ListVideo,
  Loader2,
  Lock,
  Minus,
  Pause,
  Plus,
  Square,
  X,
} from "lucide-react";
import AuthModal from "@/components/auth-modal";
import PremiumModal from "@/components/premium-modal";
import {
  downloadSegments,
  fetchWithRetry,
  getErrorMessage,
  requestPlaylistInfo,
  requestPlaylistVideo,
  SubscriptionRequiredError,
  type SlotState,
} from "@/lib/playlist-download-client";
import type { PaymentProvider } from "@/lib/settings-store";
import type { PlaylistInfo, PlaylistVideo } from "@/lib/rutube";

const MIN_THREADS = 2;
const MAX_THREADS = 16;
const QUALITIES = [2160, 1440, 1080, 720, 480, 360];

type PremiumScreen = "default" | "success" | "error";
type ItemStatus = "idle" | "preparing" | "downloading" | "done" | "error";

interface ItemState {
  status: ItemStatus;
  progress: number;
  qualityLabel?: string;
  error?: string;
}

interface BatchSummary {
  done: number;
  failed: number;
  stopped: boolean;
}

function videoKey(video: PlaylistVideo, index: number): string {
  return `${video.id || "unavailable"}-${index}`;
}

function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
    : `${minutes}:${String(rest).padStart(2, "0")}`;
}

function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "video";
}

export default function PlaylistDownloadForm({
  sessionEmail,
  provider,
}: {
  sessionEmail: string | null;
  provider: PaymentProvider | null;
}) {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<PlaylistInfo | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [quality, setQuality] = useState(1080);
  const [itemStates, setItemStates] = useState<Record<string, ItemState>>({});

  const [batchRunning, setBatchRunning] = useState(false);
  const [summary, setSummary] = useState<BatchSummary | null>(null);
  const [currentPosition, setCurrentPosition] = useState(0);
  const [queueTotal, setQueueTotal] = useState(0);
  const [downloaded, setDownloaded] = useState(0);
  const [total, setTotal] = useState(0);
  const [slotStates, setSlotStates] = useState<SlotState[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const [threads, setThreads] = useState(MIN_THREADS);
  const threadsRef = useRef(MIN_THREADS);
  const [premium, setPremium] = useState(false);
  const [premiumEmail, setPremiumEmail] = useState("");
  const [authenticated, setAuthenticated] = useState(Boolean(sessionEmail));
  const [premiumOpen, setPremiumOpen] = useState(false);
  const [premiumScreen, setPremiumScreen] = useState<PremiumScreen>("default");
  const [authOpen, setAuthOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let accessRevision = 0;
    const clearPremium = () => {
      if (cancelled) return;
      accessRevision += 1;
      setAuthenticated(false);
      setPremium(false);
      setPremiumEmail("");
      abortRef.current?.abort();
    };
    const checkStatus = async (email: string, revision: number): Promise<boolean> => {
      try {
        const response = await fetchWithRetry(
          `/api/payment/status?email=${encodeURIComponent(email)}`,
        );
        const data = await response.json();
        if (cancelled || revision !== accessRevision) return false;
        if (data.status) {
          setPremium(true);
          setPremiumEmail(email);
          return true;
        }
      } catch {}
      return false;
    };
    const syncPremium = async () => {
      const revision = accessRevision;
      let authEmail = "";
      try {
        const response = await fetchWithRetry("/api/auth/me", { cache: "no-store" });
        const data = response.ok ? await response.json() : null;
        if (cancelled || revision !== accessRevision) return;
        authEmail = String(data?.email ?? "");
      } catch {}
      if (cancelled || revision !== accessRevision) return;
      setAuthenticated(Boolean(authEmail));
      if (!authEmail) {
        clearPremium();
        return;
      }
      if (!(await checkStatus(authEmail, revision))) clearPremium();
    };

    void syncPremium();
    const onFocus = () => void syncPremium();
    const onVisibility = () => {
      if (document.visibilityState === "visible") void syncPremium();
    };
    const onLogout = () => clearPremium();
    const onStorage = (event: StorageEvent) => {
      if (event.key === "savetube-auth-logout") clearPremium();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("savetube-logout", onLogout);
    window.addEventListener("storage", onStorage);

    const onActivated = () => {
      accessRevision += 1;
      void syncPremium();
    };
    window.addEventListener("premium-activated", onActivated);
    const params = new URLSearchParams(window.location.search);
    if (params.has("success") || params.has("error")) {
      const screen = params.has("success") ? "success" : "error";
      setTimeout(() => {
        setPremiumScreen(screen);
        setPremiumOpen(true);
      }, 400);
    }
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pageshow", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("savetube-logout", onLogout);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("premium-activated", onActivated);
    };
  }, [sessionEmail]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const openPremium = () => {
    if (!authenticated) {
      setAuthOpen(true);
      return;
    }
    setPremiumScreen("default");
    setPremiumOpen(true);
  };

  const activatePremium = () => {
    router.refresh();
  };

  const reset = () => {
    abortRef.current?.abort();
    setInfo(null);
    setSelected(new Set());
    setItemStates({});
    setBatchRunning(false);
    setSummary(null);
    setError(null);
    setUrl("");
    setSlotStates([]);
  };

  const handleConvert = async () => {
    setError(null);
    setInfo(null);
    setSummary(null);
    setItemStates({});
    setLoading(true);
    try {
      const result = await requestPlaylistInfo(url);
      setInfo(result);
      setSelected(
        new Set(
          result.videos
            .map((video, index) => ({ video, index }))
            .filter(({ video }) => video.available)
            .map(({ video, index }) => videoKey(video, index)),
        ),
      );
    } catch (caught) {
      setError(getErrorMessage(caught, "Не удалось загрузить плейлист, попробуйте позже."));
    } finally {
      setLoading(false);
    }
  };

  const updateItem = (key: string, patch: Partial<ItemState>) => {
    setItemStates((previous) => {
      const current = previous[key] ?? { status: "idle" as const, progress: 0 };
      return { ...previous, [key]: { ...current, ...patch } };
    });
  };

  const startDownload = async (keys: string[]) => {
    if (!premium || !premiumEmail) {
      openPremium();
      return;
    }
    if (!info || keys.length === 0 || batchRunning) return;

    const entries = info.videos
      .map((video, index) => ({ video, index, key: videoKey(video, index) }))
      .filter(({ key, video }) => keys.includes(key) && video.available);
    if (entries.length === 0) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setBatchRunning(true);
    setSummary(null);
    setError(null);
    setQueueTotal(entries.length);
    setCurrentPosition(0);
    window.dispatchEvent(new Event("savetube-download-started"));
    let done = 0;
    let failed = 0;

    for (let position = 0; position < entries.length; position++) {
      if (controller.signal.aborted) break;
      const { video, index, key } = entries[position];
      setCurrentPosition(position + 1);
      setDownloaded(0);
      setTotal(0);
      updateItem(key, { status: "preparing", progress: 0, error: undefined });

      try {
        const prepared = await requestPlaylistVideo(
          video.videoUrl,
          quality,
          premiumEmail,
          controller.signal,
        );
        updateItem(key, {
          status: "downloading",
          qualityLabel: prepared.qualityLabel,
          progress: 0,
        });
        const blob = await downloadSegments({
          segments: prepared.segments,
          token: prepared.token,
          signal: controller.signal,
          getThreads: () => threadsRef.current,
          onProgress: (finished, segmentTotal) => {
            setDownloaded(finished);
            setTotal(segmentTotal);
            updateItem(key, {
              status: "downloading",
              progress: segmentTotal > 0 ? Math.round((finished / segmentTotal) * 100) : 0,
            });
          },
          onSlotStates: setSlotStates,
        });
        if (controller.signal.aborted) {
          updateItem(key, { status: "idle", progress: 0 });
          break;
        }

        const objectUrl = window.URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = `${String(index + 1).padStart(2, "0")}-${sanitizeFilename(prepared.title)}-${prepared.qualityLabel}.mp4`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => window.URL.revokeObjectURL(objectUrl), 1000);
        done += 1;
        updateItem(key, { status: "done", progress: 100, error: undefined });
      } catch (caught) {
        if (controller.signal.aborted) {
          updateItem(key, { status: "idle", progress: 0 });
          break;
        }
        if (caught instanceof SubscriptionRequiredError) {
          setPremium(false);
          setPremiumEmail("");
          updateItem(key, { status: "idle", progress: 0 });
          openPremium();
          break;
        }
        failed += 1;
        updateItem(key, {
          status: "error",
          error: getErrorMessage(caught, "Не удалось скачать видео."),
        });
      } finally {
        setSlotStates([]);
      }
    }

    abortRef.current = null;
    setBatchRunning(false);
    setCurrentPosition(0);
    setQueueTotal(0);
    setDownloaded(0);
    setTotal(0);
    setSummary({ done, failed, stopped: controller.signal.aborted });
  };

  const changeThreads = (delta: number) => {
    const next = Math.min(MAX_THREADS, Math.max(MIN_THREADS, threads + delta));
    setThreads(next);
    threadsRef.current = next;
  };

  const toggleVideo = (key: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedCount = info
    ? info.videos.filter((video, index) => selected.has(videoKey(video, index))).length
    : 0;
  const renderDownloadAction = (className: string) =>
    !premium ? (
      <button
        onClick={openPremium}
        className={`${className} items-center justify-center gap-2 rounded-lg bg-orange-500 px-4 text-sm font-semibold text-white transition hover:bg-orange-600`}
      >
        <Lock className="size-4" /> Разблокировать скачивание
      </button>
    ) : (
      <button
        onClick={() => startDownload([...selected])}
        disabled={selectedCount === 0 || batchRunning}
        className={`${className} items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 text-sm font-semibold text-white transition hover:bg-sky-700 disabled:opacity-60`}
      >
        {batchRunning ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <Download className="size-4" />
        )}
        Скачать выбранные ({selectedCount})
      </button>
    );
  const segmentProgress = total > 0 ? downloaded / total : 0;
  const overallProgress =
    batchRunning && queueTotal > 0
      ? Math.round(((Math.max(1, currentPosition) - 1 + segmentProgress) / queueTotal) * 100)
      : 0;

  return (
    <div className="w-full">
      <div className="form-download space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && url.trim() && !loading && !batchRunning) {
                void handleConvert();
              }
            }}
            placeholder="https://rutube.ru/plst/..."
            disabled={loading || batchRunning}
            className="h-12 w-full rounded-lg border border-zinc-300 bg-white px-4 text-zinc-900 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-200 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:ring-sky-800 sm:flex-1"
          />
          <button
            onClick={handleConvert}
            disabled={loading || batchRunning || !url.trim()}
            className="flex h-12 items-center justify-center gap-2 rounded-lg bg-sky-600 px-6 font-semibold text-white transition hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? <Loader2 className="size-5 animate-spin" /> : <ListVideo className="size-5" />}
            Показать плейлист
          </button>
        </div>

        {error && (
          <div className="flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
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

      {info && (
        <div className="mt-6 space-y-4 text-left">
          <section className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-start gap-4">
              {info.thumbnail && (
                <img
                  src={info.thumbnail}
                  alt=""
                  className="hidden w-32 rounded-lg object-cover sm:block"
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm text-zinc-500 dark:text-zinc-400">Плейлист</p>
                    <h2 className="mt-1 text-xl font-bold">{info.title}</h2>
                  </div>
                  <button
                    onClick={reset}
                    disabled={batchRunning}
                    aria-label="Сбросить"
                    className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-200 hover:text-zinc-700 disabled:opacity-50 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
                  >
                    <X className="size-5" />
                  </button>
                </div>
                <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
                  {info.author} · {info.videosCount} видео · {info.totalViews.toLocaleString("ru-RU")} просмотров
                </p>
                {info.description && (
                  <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {info.description}
                  </p>
                )}
              </div>
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900 sm:sticky sm:top-20 sm:z-30 sm:shadow-lg">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <label className="flex-1 text-sm font-medium">
                Качество для скачивания
                <select
                  value={quality}
                  onChange={(event) => setQuality(Number(event.target.value))}
                  disabled={batchRunning}
                  className="mt-1 h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 dark:border-zinc-700 dark:bg-zinc-800"
                >
                  {QUALITIES.map((value) => (
                    <option key={value} value={value}>
                      {value}p{value === 2160 ? " (4K)" : value === 1440 ? " (2K)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              {renderDownloadAction("hidden h-11 sm:flex")}
            </div>
            <p className="hidden text-xs leading-relaxed text-zinc-500 dark:text-zinc-400 sm:block">
              Если выбранного качества у ролика нет, сохраним ближайшее доступное ниже. Видео скачиваются по одному — разрешите несколько скачиваний в браузере.
            </p>
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <button
                onClick={() =>
                  setSelected(
                    new Set(
                      info.videos
                        .map((video, index) => ({ video, index }))
                        .filter(({ video }) => video.available)
                        .map(({ video, index }) => videoKey(video, index)),
                    ),
                  )
                }
                disabled={batchRunning}
                className="text-sky-700 hover:underline disabled:opacity-50 dark:text-sky-400"
              >
                Выбрать все
              </button>
              <button
                onClick={() => setSelected(new Set())}
                disabled={batchRunning}
                className="text-zinc-500 hover:underline disabled:opacity-50 dark:text-zinc-400"
              >
                Снять выбор
              </button>
              <span className="text-zinc-500 dark:text-zinc-400">Выбрано: {selectedCount}</span>
            </div>
          </section>
          {renderDownloadAction("sticky top-20 z-30 flex h-12 w-full shadow-lg sm:hidden")}

          {(batchRunning || summary) && (
            <section className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-medium">
                    {batchRunning
                      ? `Видео ${currentPosition} из ${queueTotal}`
                      : summary?.stopped
                        ? "Загрузка остановлена"
                        : "Очередь обработана"}
                  </p>
                  <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                    {batchRunning
                      ? total > 0
                        ? `Сегменты: ${downloaded} / ${total}`
                        : "Получаем данные видео…"
                      : `Скачано: ${summary?.done ?? 0} · Ошибок: ${summary?.failed ?? 0}`}
                  </p>
                </div>
                {batchRunning && (
                  <button
                    onClick={() => abortRef.current?.abort()}
                    className="flex items-center gap-1.5 rounded-lg border border-red-300 px-3 py-2 text-sm text-red-700 transition hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950"
                  >
                    <Square className="size-4" /> Остановить
                  </button>
                )}
              </div>
              {batchRunning && (
                <div className="h-3 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700">
                  <div
                    className="h-full rounded-full bg-sky-600 transition-all duration-300"
                    style={{ width: `${overallProgress}%` }}
                  />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm text-zinc-500 dark:text-zinc-400">Потоки загрузки:</span>
                <button
                  onClick={() => changeThreads(-1)}
                  disabled={threads <= MIN_THREADS}
                  aria-label="Убавить поток"
                  className="rounded-lg border border-zinc-300 p-1.5 text-zinc-600 transition hover:bg-zinc-200 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  <Minus className="size-4" />
                </button>
                <div className="flex items-center gap-1">
                  {Array.from({ length: threads }, (_, index) => slotStates[index] ?? "idle").map(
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
                <button
                  onClick={() => changeThreads(1)}
                  disabled={threads >= MAX_THREADS}
                  aria-label="Добавить поток"
                  className="rounded-lg border border-zinc-300 p-1.5 text-zinc-600 transition hover:bg-zinc-200 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  <Plus className="size-4" />
                </button>
              </div>
            </section>
          )}

          <div className="space-y-3">
            {info.videos.map((video, index) => {
              const key = videoKey(video, index);
              const state = itemStates[key] ?? { status: "idle" as const, progress: 0 };
              return (
                <article
                  key={key}
                  className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
                >
                  <div className="flex flex-col gap-4 sm:flex-row">
                    <div className="relative shrink-0 overflow-hidden rounded-lg bg-zinc-200 dark:bg-zinc-800 sm:w-44">
                      {video.thumbnail ? (
                        <img
                          src={video.thumbnail}
                          alt=""
                          loading="lazy"
                          className="aspect-video size-full object-cover"
                        />
                      ) : (
                        <div className="flex aspect-video items-center justify-center text-sm text-zinc-500">
                          Нет превью
                        </div>
                      )}
                      <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 text-xs text-white">
                        {formatDuration(video.duration)}
                      </span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={selected.has(key)}
                          onChange={() => toggleVideo(key)}
                          disabled={!video.available || batchRunning}
                          aria-label={`Выбрать видео «${video.title}»`}
                          className="size-6 shrink-0 accent-sky-600"
                        />
                        <div className="min-w-0">
                          <p className="text-xs text-zinc-500 dark:text-zinc-400">Видео {index + 1}</p>
                          <h3 className="mt-0.5 whitespace-pre-line font-semibold">{video.title}</h3>
                        </div>
                      </div>
                      <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
                        {video.author} · {video.views.toLocaleString("ru-RU")} просмотров
                      </p>
                      {video.description && (
                        <details className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
                          <summary className="cursor-pointer text-sky-700 dark:text-sky-400">
                            Описание
                          </summary>
                          <p className="mt-2 max-h-48 overflow-y-auto whitespace-pre-line leading-relaxed">
                            {video.description}
                          </p>
                        </details>
                      )}
                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        {!video.available ? (
                          <span className="text-sm text-zinc-500 dark:text-zinc-400">
                            Видео недоступно для скачивания
                          </span>
                        ) : !premium ? (
                          <button
                            onClick={openPremium}
                            className="flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-orange-600"
                          >
                            <Lock className="size-4" /> Разблокировать
                          </button>
                        ) : (
                          <button
                            onClick={() => startDownload([key])}
                            disabled={batchRunning}
                            className="flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-700 disabled:opacity-60"
                          >
                            {state.status === "preparing" || state.status === "downloading" ? (
                              <Loader2 className="size-4 animate-spin" />
                            ) : (
                              <Download className="size-4" />
                            )}
                            {state.status === "done" ? "Скачать снова" : "Скачать"}
                          </button>
                        )}
                        {video.videoUrl && (
                          <a
                            href={video.videoUrl}
                            target="_blank"
                            rel="noreferrer"
                            aria-label="Открыть видео на RuTube"
                            className="flex items-center gap-1 text-sm text-zinc-500 transition hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                          >
                            <ExternalLink className="size-4" /> RuTube
                          </a>
                        )}
                      </div>
                      {(state.status === "preparing" || state.status === "downloading") && (
                        <div className="mt-3">
                          <p className="text-sm text-zinc-500 dark:text-zinc-400">
                            {state.status === "preparing"
                              ? "Подготовка видео…"
                              : `Скачивание ${state.qualityLabel ?? ""}: ${state.progress}%`}
                          </p>
                          <div className="mt-1 h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700">
                            <div
                              className="h-full rounded-full bg-sky-600 transition-all"
                              style={{ width: `${state.progress}%` }}
                            />
                          </div>
                        </div>
                      )}
                      {state.status === "done" && (
                        <p className="mt-3 text-sm font-medium text-green-700 dark:text-green-400">
                          Скачано в {state.qualityLabel}
                        </p>
                      )}
                      {state.status === "error" && (
                        <p className="mt-3 text-sm text-red-600 dark:text-red-400">{state.error}</p>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onSuccess={() => {
          setAuthenticated(true);
          router.refresh();
        }}
      />
      <PremiumModal
        key={`${premiumOpen}-${premiumScreen}`}
        open={premiumOpen}
        initialScreen={premiumScreen}
        sessionEmail={sessionEmail}
        provider={provider}
        onClose={() => setPremiumOpen(false)}
        onActivated={activatePremium}
      />
    </div>
  );
}
