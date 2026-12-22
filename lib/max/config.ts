import path from "node:path";

export const MAX_API_BASE_URL = "https://platform-api2.max.ru";

export const MAX_BOT_COMMANDS = [
  { name: "start", description: "Привязать аккаунт и проверить доступ" },
  { name: "login", description: "Войти по email и коду из письма" },
  { name: "rates", description: "Тарифы и оформление подписки" },
  { name: "status", description: "Аккаунт и статус подписки" },
  { name: "help", description: "Как скачать видео RuTube" },
  { name: "unlink", description: "Отвязать аккаунт SaveTube" },
] as const;

function integerEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function getMaxBotToken(): string {
  const token = process.env.MAX_BOT_TOKEN?.trim();
  if (!token) throw new Error("MAX_BOT_TOKEN is not set");
  return token;
}

export function getMaxWebhookSecret(): string {
  const secret = process.env.MAX_WEBHOOK_SECRET?.trim();
  if (!secret) throw new Error("MAX_WEBHOOK_SECRET is not set");
  if (!/^[A-Za-z0-9_-]{5,256}$/.test(secret)) {
    throw new Error("MAX_WEBHOOK_SECRET must match [A-Za-z0-9_-]{5,256}");
  }
  return secret;
}

export function getMaxWebhookUrl(): string {
  const value = process.env.MAX_WEBHOOK_URL?.trim();
  if (!value) throw new Error("MAX_WEBHOOK_URL is not set");
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    (url.port && url.port !== "443") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("MAX_WEBHOOK_URL must be a clean HTTPS URL on port 443");
  }
  return url.toString();
}

export function getMaxBotConfig() {
  const videoMaxBytes = integerEnv(
    "MAX_BOT_VIDEO_MAX_BYTES",
    Math.min(250_000_000, integerEnv("MAX_BOT_MAX_BYTES", 250_000_000, 1_000_000, 4_000_000_000)),
    1_000_000,
    250_000_000,
  );
  const maxBytes = integerEnv("MAX_BOT_FILE_MAX_BYTES", 4_000_000_000, 1_000_000, 4_000_000_000);
  const spoolQuotaBytes = Math.max(
    maxBytes,
    integerEnv("MAX_BOT_SPOOL_QUOTA_BYTES", 5_000_000_000, 1_000_000_000, 100_000_000_000),
  );
  const concurrency = Math.min(
    integerEnv("MAX_BOT_CONCURRENCY", 1, 1, 4),
    Math.max(1, Math.floor(spoolQuotaBytes / maxBytes)),
  );
  return {
    concurrency,
    queueLimit: integerEnv("MAX_BOT_QUEUE_LIMIT", 20, 1, 100),
    videoMaxBytes,
    maxBytes,
    spoolDir: path.resolve(
      /*turbopackIgnore: true*/
      process.env.MAX_BOT_SPOOL_DIR?.trim() ||
        (process.env.NODE_ENV === "production"
          ? "/var/www/save-tube/data/max-bot-spool"
          : path.join(process.cwd(), ".tmp-max-bot")),
    ),
    spoolQuotaBytes,
    jobTimeoutMs: integerEnv("MAX_BOT_JOB_TIMEOUT_MS", 1_800_000, 60_000, 7_200_000),
    ffmpegBin: process.env.FFMPEG_BIN?.trim() || "ffmpeg",
    ffprobeBin: process.env.FFPROBE_BIN?.trim() || "ffprobe",
  };
}

export type MaxBotConfig = ReturnType<typeof getMaxBotConfig>;
