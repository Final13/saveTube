import crypto from "node:crypto";
import JSONbig from "json-bigint";
import { getMaxBotToken } from "@/lib/max/config";

const parseJson = (
  JSONbig as unknown as (options: {
    storeAsString: boolean;
    strict: boolean;
  }) => { parse: typeof JSON.parse }
)({ storeAsString: true, strict: true }).parse;

export interface MaxWebAppLaunch {
  maxUserId: string;
  chatId: string | null;
  startParam: string | null;
  authDate: number;
  user: Record<string, unknown>;
  chat: Record<string, unknown> | null;
  parameters: Record<string, string>;
  initDataHash: string;
}

export class MaxWebAppValidationError extends Error {}

function decodeValue(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, "%20"));
  } catch {
    throw new MaxWebAppValidationError("Некорректные данные запуска MAX.");
  }
}

function parseUser(value: string): Record<string, unknown> {
  try {
    const user = parseJson(value) as Record<string, unknown>;
    if (!user || typeof user !== "object") throw new Error("invalid");
    return user;
  } catch {
    throw new MaxWebAppValidationError("Некорректный пользователь запуска MAX.");
  }
}

export function validateMaxInitData(initData: string): MaxWebAppLaunch {
  if (!initData || initData.length > 16_384) {
    throw new MaxWebAppValidationError("Данные запуска MAX отсутствуют или слишком большие.");
  }

  const params = new Map<string, string>();
  let originalHash: string | null = null;
  for (const pair of initData.split("&")) {
    const separator = pair.indexOf("=");
    if (separator <= 0) throw new MaxWebAppValidationError("Некорректные параметры запуска MAX.");
    const key = pair.slice(0, separator);
    const value = decodeValue(pair.slice(separator + 1));
    if (params.has(key)) throw new MaxWebAppValidationError("Дублирование параметров запуска MAX.");
    params.set(key, value);
    if (key === "hash") originalHash = value;
  }

  if (!originalHash || !/^[a-f0-9]{64}$/i.test(originalHash)) {
    throw new MaxWebAppValidationError("Подпись запуска MAX отсутствует.");
  }

  const launchParams = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secretKey = crypto
    .createHmac("sha256", "WebAppData")
    .update(getMaxBotToken())
    .digest();
  const expectedHash = crypto
    .createHmac("sha256", secretKey)
    .update(launchParams)
    .digest("hex");
  const actual = Buffer.from(originalHash, "utf8");
  const expected = Buffer.from(expectedHash, "utf8");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw new MaxWebAppValidationError("Подпись запуска MAX не совпадает.");
  }

  const authDate = Number(params.get("auth_date"));
  const ageSeconds = Math.floor(Date.now() / 1000) - authDate;
  if (!Number.isSafeInteger(authDate) || ageSeconds < -300 || ageSeconds > 3600) {
    throw new MaxWebAppValidationError("Срок действия запуска MAX истёк.");
  }

  const user = parseUser(params.get("user") ?? "");
  const maxUserId = typeof user.id === "number" ? String(user.id) : String(user.id ?? "");
  if (!/^\d{1,20}$/.test(maxUserId)) {
    throw new MaxWebAppValidationError("Некорректный идентификатор пользователя MAX.");
  }

  let chatId: string | null = null;
  let chat: Record<string, unknown> | null = null;
  if (params.has("chat")) {
    chat = parseUser(params.get("chat") ?? "");
    chatId = typeof chat.id === "number" ? String(chat.id) : String(chat.id ?? "");
    if (!/^\d{1,20}$/.test(chatId)) {
      throw new MaxWebAppValidationError("Некорректный идентификатор чата MAX.");
    }
  }

  const startParam = params.get("start_param") ?? null;
  if (startParam && startParam.length > 512) {
    throw new MaxWebAppValidationError("Слишком длинный стартовый параметр MAX.");
  }
  return {
    maxUserId,
    chatId,
    startParam,
    authDate,
    user,
    chat,
    parameters: Object.fromEntries([...params].filter(([key]) => key !== "hash")),
    initDataHash: crypto.createHash("sha256").update(initData).digest("hex"),
  };
}
