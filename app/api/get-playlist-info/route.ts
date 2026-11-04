import { cacheGet } from "@/lib/cache";
import { getClientIp, rateLimit } from "@/lib/rate-limit";
import { parseRutubePlaylistUrl, type PlaylistInfo } from "@/lib/rutube";
import { createTask, failTask, findActiveTaskByKey, getTask } from "@/lib/tasks";
import { enqueueTask, QueueFullError } from "@/lib/task-queue";
import { runPlaylistInfoTask } from "@/lib/playlist-info-task";
import { trackRequest } from "@/lib/metrics";

const RATE_LIMIT_PER_MINUTE = 5;
const POLL_RATE_LIMIT_PER_MINUTE = 120;
const POLL_RUN_BUDGET_MS = 50_000;
const IS_SERVERLESS = () => Boolean(process.env.VERCEL);
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function handlePost(request: Request) {
  const ip = getClientIp(request);
  if (!rateLimit(`playlist-info:${ip}`, RATE_LIMIT_PER_MINUTE, 60_000)) {
    return Response.json(
      { message: "Слишком много запросов, попробуйте через минуту." },
      { status: 429 },
    );
  }

  let url: string;
  try {
    const body = await request.json();
    url = String(body?.url ?? "");
  } catch {
    return Response.json({ message: "Некорректный запрос." }, { status: 400 });
  }

  const playlistId = parseRutubePlaylistUrl(url);
  if (!playlistId) {
    return Response.json(
      { message: "Введите корректную ссылку на плейлист RuTube (rutube.ru/plst/...)." },
      { status: 400 },
    );
  }

  const cached = cacheGet<PlaylistInfo>(`playlist-info:${playlistId}`);
  if (cached) {
    const task = createTask("get_playlist_info");
    task.status = "completed";
    task.data = cached;
    return Response.json({ task_id: task.task_id, status: "completed", data: cached });
  }

  const existing = findActiveTaskByKey("get_playlist_info", playlistId);
  if (existing) {
    return Response.json({ task_id: existing.task_id, status: "pending" }, { status: 202 });
  }

  const task = createTask("get_playlist_info", playlistId, playlistId);
  if (IS_SERVERLESS()) {
    return Response.json({ task_id: task.task_id, status: "pending" }, { status: 202 });
  }

  try {
    void enqueueTask(() =>
      runPlaylistInfoTask(task.task_id, playlistId).then(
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
  if (!rateLimit(`playlist-info-poll:${ip}`, POLL_RATE_LIMIT_PER_MINUTE, 60_000)) {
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
  if (!task || task.type !== "get_playlist_info") {
    return Response.json(
      { message: "Задание не найдено, попробуйте заново." },
      { status: 404 },
    );
  }

  if (IS_SERVERLESS() && task.status === "pending" && !task.processing) {
    const playlistId = typeof task.payload === "string" ? task.payload : null;
    if (!playlistId) {
      return Response.json({ message: "Задание повреждено, попробуйте заново." }, { status: 404 });
    }
    task.processing = true;
    try {
      await Promise.race([
        runPlaylistInfoTask(task.task_id, playlistId).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, POLL_RUN_BUDGET_MS)),
      ]);
    } finally {
      task.processing = false;
    }
  }

  return Response.json({
    task_id: task.task_id,
    status: task.status,
    ...(task.status === "completed" ? { data: task.data } : {}),
    ...(task.status === "failed" ? { message: task.message } : {}),
  });
}

export async function POST(request: Request) {
  return trackRequest("get-playlist-info", request, () => handlePost(request));
}

export async function GET(request: Request) {
  return trackRequest("get-playlist-info-poll", request, () => handleGet(request));
}
