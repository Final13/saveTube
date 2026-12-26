import { MAX_API_BASE_URL, getMaxBotToken } from "@/lib/max/config";

export type MaxButton =
  | { type: "callback"; text: string; payload: string }
  | { type: "link"; text: string; url: string }
  | { type: "open_app"; text: string; web_app: string; payload?: string };

export type MaxAttachment =
  | { type: "inline_keyboard"; payload: { buttons: MaxButton[][] } }
  | { type: "video" | "file"; payload: { token: string } };

export interface MaxMessageBody {
  text?: string;
  attachments?: MaxAttachment[] | null;
  notify?: boolean;
  format?: "markdown" | "html";
}

export class MaxNetworkError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
  }
}

export class MaxApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
  }

  get retriable(): boolean {
    return this.status === 408 || this.status === 409 || this.status === 429 || this.status >= 500;
  }
}

async function maxRequest(
  pathname: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    query?: Record<string, string | number | undefined>;
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<any> {
  const url = new URL(pathname, MAX_API_BASE_URL);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? "GET",
      headers: {
        Authorization: getMaxBotToken(),
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store",
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? 15_000)])
        : AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
  } catch (error) {
    throw new MaxNetworkError("MAX API не ответил.", error);
  }
  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  const code = typeof data?.code === "string" ? data.code : null;
  if (!response.ok || data?.success === false) {
    throw new MaxApiError(
      typeof data?.message === "string" ? data.message : `MAX API HTTP ${response.status}`,
      response.status,
      code,
    );
  }
  return data;
}

export async function getMaxMe(signal?: AbortSignal): Promise<Record<string, any>> {
  return maxRequest("/me", { signal });
}

export async function setMaxCommands(
  commands: readonly { name: string; description: string }[],
  signal?: AbortSignal,
): Promise<void> {
  await maxRequest("/me/commands", {
    method: "PATCH",
    body: { commands },
    signal,
  });
}

export async function subscribeMaxWebhook(input: {
  url: string;
  secret: string;
  signal?: AbortSignal;
}): Promise<void> {
  await maxRequest("/subscriptions", {
    method: "POST",
    body: {
      url: input.url,
      update_types: ["message_created", "message_callback", "bot_started"],
      secret: input.secret,
    },
    signal: input.signal,
  });
}

export async function sendMaxMessage(
  userId: string,
  body: MaxMessageBody,
  signal?: AbortSignal,
): Promise<string> {
  const result = await maxRequest("/messages", {
    method: "POST",
    query: { user_id: userId },
    body,
    signal,
    timeoutMs: 20_000,
  });
  const mid = result?.message?.body?.mid;
  if (typeof mid !== "string" || !mid) throw new Error("MAX не вернул id сообщения.");
  return mid;
}

export async function editMaxMessage(
  messageId: string,
  body: MaxMessageBody,
  signal?: AbortSignal,
): Promise<void> {
  await maxRequest("/messages", {
    method: "PUT",
    query: { message_id: messageId },
    body: { ...body, notify: body.notify ?? false },
    signal,
  });
}

export async function deleteMaxMessage(messageId: string, signal?: AbortSignal): Promise<void> {
  await maxRequest("/messages", {
    method: "DELETE",
    query: { message_id: messageId },
    signal,
  });
}

export async function answerMaxCallback(
  callbackId: string,
  notification?: string,
  signal?: AbortSignal,
): Promise<void> {
  await maxRequest("/answers", {
    method: "POST",
    query: { callback_id: callbackId },
    body: notification ? { notification } : {},
    signal,
  });
}

export async function createMaxUploadSession(
  signal?: AbortSignal,
  type: "video" | "file" = "video",
): Promise<{
  url: string;
  token: string | null;
}> {
  const result = await maxRequest("/uploads", {
    method: "POST",
    query: { type },
    signal,
    timeoutMs: 20_000,
  });
  if (
    typeof result?.url !== "string" ||
    (type === "video" && typeof result?.token !== "string") ||
    (result?.token !== undefined && result.token !== null && typeof result.token !== "string")
  ) {
    throw new Error("MAX не вернул параметры загрузки файла.");
  }
  const uploadUrl = new URL(result.url);
  if (uploadUrl.protocol !== "https:") throw new Error("MAX вернул небезопасный upload URL.");
  return { url: result.url, token: typeof result.token === "string" ? result.token : null };
}

export async function sendMaxVideo(
  userId: string,
  token: string,
  text: string,
  signal?: AbortSignal,
): Promise<string> {
  return sendMaxMessage(
    userId,
    { text, attachments: [{ type: "video", payload: { token } }] },
    signal,
  );
}

export async function sendMaxFile(
  userId: string,
  token: string,
  text: string,
  signal?: AbortSignal,
): Promise<string> {
  return sendMaxMessage(
    userId,
    { text, attachments: [{ type: "file", payload: { token } }] },
    signal,
  );
}
