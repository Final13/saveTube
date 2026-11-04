import { getSession } from "@/lib/auth/session";
import { cacheGet } from "@/lib/cache";
import { trackRequest } from "@/lib/metrics";
import { hasActiveSubscription } from "@/lib/payments-store";
import { issueProxyToken } from "@/lib/proxy-token";
import { getClientIp, rateLimit } from "@/lib/rate-limit";
import { parseRutubeUrl } from "@/lib/rutube";
import { runPlaylistVideoTask, type PlaylistVideoDownload } from "@/lib/playlist-video-task";
import { createTask, failTask, findActiveTaskByKey, getTask } from "@/lib/tasks";
import { enqueueTask, QueueFullError } from "@/lib/task-queue";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_QUALITIES = new Set([360, 480, 720, 1080, 1440, 2160]);
const RATE_LIMIT_PER_MINUTE = 120;
const POLL_RATE_LIMIT_PER_MINUTE = 120;
const POLL_RUN_BUDGET_MS = 50_000;
const IS_SERVERLESS = () => Boolean(process.env.VERCEL);
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function hasPlaylistAccess(requestedEmail?: string): Promise<boolean> {
  const session = await getSession();
  const identityEmail = (session.email ?? "").trim();
  if (!session.userId || !EMAIL_REGEX.test(identityEmail)) return false;
  if (requestedEmail && identityEmail.toLowerCase() !== requestedEmail.toLowerCase()) return false;
  return hasActiveSubscription(identityEmail);
}

async function handlePost(request: Request) {
  const ip = getClientIp(request);
  if (!rateLimit(`playlist-video:${ip}`, RATE_LIMIT_PER_MINUTE, 60_000)) {
    return Response.json(
      { message: "Слишком много запросов, попробуйте через минуту." },
      { status: 429 },
    );
  }

  let url: string;
  let email: string;
  let quality: number;
  try {
    const body = await request.json();
    url = String(body?.url ?? "");
    email = String(body?.email ?? "").trim();
    quality = Number(body?.quality);
  } catch {
    return Response.json({ message: "Некорректный запрос." }, { status: 400 });
  }

  const videoId = parseRutubeUrl(url);
  if (!videoId) {
    return Response.json(
      { message: "Введите корректную ссылку на видео RuTube." },
      { status: 400 },
    );
  }
  if (!EMAIL_REGEX.test(email)) {
    return Response.json({ message: "E-Mail указан неверно." }, { status: 400 });
  }
  if (!ALLOWED_QUALITIES.has(quality)) {
    return Response.json({ message: "Недопустимое качество видео." }, { status: 400 });
  }

  let active: boolean;
  try {
    active = await hasPlaylistAccess(email);
  } catch {
    return Response.json(
      { message: "Не удалось проверить подписку, попробуйте позже." },
      { status: 503 },
    );
  }
  if (!active) {
    return Response.json(
      { message: "Скачивание плейлистов доступно после входа в аккаунт с активной подпиской." },
      { status: 403 },
    );
  }

  const taskKey = `${videoId}:${quality}`;
  const cached = cacheGet<PlaylistVideoDownload>(`playlist-video:${taskKey}`);
  if (cached) {
    return Response.json({ status: "completed", ...cached, token: issueProxyToken() });
  }

  const existing = findActiveTaskByKey("get_playlist_video", taskKey);
  if (existing) {
    return Response.json({ task_id: existing.task_id, status: "pending" }, { status: 202 });
  }

  const task = createTask("get_playlist_video", taskKey, taskKey);
  if (IS_SERVERLESS()) {
    return Response.json({ task_id: task.task_id, status: "pending" }, { status: 202 });
  }

  try {
    void enqueueTask(() =>
      runPlaylistVideoTask(task.task_id, videoId, quality).then(
        () => {},
        () => {},
      ),
    );
  } catch (error) {
    if (error instanceof QueueFullError) {
      failTask(task.task_id, "Сервер перегружен, попробуйте через минуту.");
      return Response.json(
        { message: "Сервер перегружен, попробуйте через минуту." },
        { status: 429 },
      );
    }
    throw error;
  }

  return Response.json({ task_id: task.task_id, status: "pending" }, { status: 202 });
}

async function handleGet(request: Request) {
  const ip = getClientIp(request);
  if (!rateLimit(`playlist-video-poll:${ip}`, POLL_RATE_LIMIT_PER_MINUTE, 60_000)) {
    return Response.json(
      { message: "Слишком много запросов, попробуйте через минуту." },
      { status: 429 },
    );
  }

  const taskId = new URL(request.url).searchParams.get("task_id") ?? "";
  if (!UUID_V4.test(taskId)) {
    return Response.json({ message: "Неверный формат номера задания." }, { status: 400 });
  }

  const task = getTask(taskId);
  if (!task || task.type !== "get_playlist_video") {
    return Response.json(
      { message: "Задание не найдено, попробуйте заново." },
      { status: 404 },
    );
  }

  let active: boolean;
  try {
    active = await hasPlaylistAccess();
  } catch {
    return Response.json(
      { message: "Не удалось проверить подписку, попробуйте позже." },
      { status: 503 },
    );
  }
  if (!active) {
    return Response.json(
      { message: "Скачивание плейлистов доступно после входа в аккаунт с активной подпиской." },
      { status: 403 },
    );
  }

  if (IS_SERVERLESS() && task.status === "pending" && !task.processing) {
    const payload = typeof task.payload === "string" ? task.payload.split(":") : [];
    const [videoId, qualityRaw] = payload;
    const quality = Number(qualityRaw);
    if (!videoId || !ALLOWED_QUALITIES.has(quality)) {
      return Response.json({ message: "Задание повреждено, попробуйте заново." }, { status: 404 });
    }
    task.processing = true;
    try {
      await Promise.race([
        runPlaylistVideoTask(task.task_id, videoId, quality).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, POLL_RUN_BUDGET_MS)),
      ]);
    } finally {
      task.processing = false;
    }
  }

  return Response.json({
    task_id: task.task_id,
    status: task.status,
    ...(task.status === "completed"
      ? { ...(task.data as PlaylistVideoDownload), token: issueProxyToken() }
      : {}),
    ...(task.status === "failed" ? { message: task.message } : {}),
  });
}

export async function POST(request: Request) {
  return trackRequest("get-playlist-video", request, () => handlePost(request));
}

export async function GET(request: Request) {
  return trackRequest("get-playlist-video-poll", request, () => handleGet(request));
}
