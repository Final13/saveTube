import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { readdir, rename, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { MaxBotConfig } from "@/lib/max/config";
import type { VideoQuality } from "@/lib/rutube";
import { SITE_URL } from "@/lib/site";

const execFileAsync = promisify(execFile);
const SPOOL_FILE_TTL_MS = 24 * 60 * 60 * 1000;
const DISK_RESERVE_BYTES = 512_000_000;

export class MaxCancelledError extends Error {
  constructor() {
    super("Задача отменена.");
  }
}

interface FfmpegResult {
  filePath: string;
  fileSize: number;
  durationSec: number | null;
  codecs: string[];
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new MaxCancelledError();
}

async function removePartials(config: MaxBotConfig, jobId: string): Promise<void> {
  await Promise.all([
    rm(path.join(config.spoolDir, `${jobId}.part.mp4`), { force: true }),
    rm(path.join(config.spoolDir, `${jobId}.mp4`), { force: true }),
  ]);
}

async function runFfmpeg(input: {
  config: MaxBotConfig;
  playlistUrl: string;
  outputPath: string;
  durationSec: number | null;
  maxOutputBytes: number;
  signal: AbortSignal;
  onProgress: (ratio: number) => void;
}): Promise<void> {
  const { config, playlistUrl, outputPath, durationSec, maxOutputBytes, signal, onProgress } = input;
  const args = [
    "-hide_banner",
    "-nostdin",
    "-y",
    "-user_agent",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)",
    "-headers",
    "Referer: https://rutube.ru/\r\n",
    "-reconnect",
    "1",
    "-reconnect_streamed",
    "1",
    "-reconnect_delay_max",
    "5",
    "-protocol_whitelist",
    "file,http,https,tcp,tls,crypto",
    "-allowed_extensions",
    "ALL",
    "-i",
    playlistUrl,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-c",
    "copy",
    "-bsf:a",
    "aac_adtstoasc",
    "-max_muxing_queue_size",
    "1024",
    "-fs",
    String(maxOutputBytes + 1),
    "-progress",
    "pipe:1",
    "-nostats",
    outputPath,
  ];

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let stderr = "";
    let stdoutBuffer = "";
    let timedOut = false;
    const child = spawn(config.ffmpegBin, args, { stdio: ["ignore", "pipe", "pipe"] });
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, config.jobTimeoutMs);
    const onAbort = () => child.kill("SIGKILL");
    signal.addEventListener("abort", onAbort, { once: true });

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) {
        const match = line.match(/^out_time_ms=(\d+)$/);
        if (!match || !durationSec || durationSec <= 0) continue;
        const seconds = Number(match[1]) / 1_000_000;
        onProgress(Math.max(0, Math.min(1, seconds / durationSec)));
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-12_000);
    });
    child.once("error", (error) => finish(error));
    child.once("close", (code) => {
      if (signal.aborted) return finish(abortError(signal));
      if (timedOut) return finish(new Error("Превышено время обработки видео."));
      if (code !== 0) {
        return finish(new Error(`FFmpeg завершился с ошибкой (${code}): ${stderr.slice(-2000)}`));
      }
      finish();
    });
  });
}

export async function downloadVideoToMp4(input: {
  config: MaxBotConfig;
  jobId: string;
  quality: VideoQuality;
  durationSec: number | null;
  signal: AbortSignal;
  onProgress: (ratio: number) => void;
}): Promise<FfmpegResult> {
  const { config, jobId, quality, durationSec, signal, onProgress } = input;
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) throw new Error("Invalid MAX job id");
  const partialPath = path.join(config.spoolDir, `${jobId}.part.mp4`);
  const finalPath = path.join(config.spoolDir, `${jobId}.mp4`);
  const playlistUrls = [quality.url, quality.fallbackUrl].filter(
    (url, index, list): url is string => Boolean(url) && list.indexOf(url) === index,
  );
  const maxOutputBytes = await getMaxOutputBytes(config);
  if (maxOutputBytes === 0) {
    const error = new Error(`На сервере недостаточно свободного места для обработки видео. Скачать без ограничения размера можно на сайте: ${SITE_URL}`);
    error.name = "MaxFileTooLargeError";
    throw error;
  }
  let lastError: unknown;

  for (const playlistUrl of playlistUrls) {
    if (signal.aborted) throw abortError(signal);
    await rm(partialPath, { force: true });
    try {
      await runFfmpeg({
        config,
        playlistUrl,
        outputPath: partialPath,
        durationSec,
        maxOutputBytes,
        signal,
        onProgress,
      });
      await rename(partialPath, finalPath);
      const probe = await probeVideo(config, finalPath);
      if (probe.fileSize <= 0 || !probe.codecs.some((codec) => codec.startsWith("video:"))) {
        throw new Error("FFmpeg создал некорректный видеофайл.");
      }
      if (probe.fileSize > maxOutputBytes) {
        await rm(finalPath, { force: true });
        const error = new Error(
          maxOutputBytes < config.maxBytes
            ? `Свободного места на сервере недостаточно для этого файла. Выберите качество ниже или скачайте на сайте: ${SITE_URL}`
            : `Файл превысил допустимый лимит ${config.maxBytes / 1_000_000_000} ГБ. Через MAX скачать нельзя. Скачать без ограничения размера можно на сайте: ${SITE_URL}`,
        );
        error.name = "MaxFileTooLargeError";
        throw error;
      }
      return { filePath: finalPath, ...probe };
    } catch (error) {
      lastError = error;
      const partialStat = await stat(partialPath).catch(() => null);
      if (partialStat && partialStat.size >= maxOutputBytes) {
        const limitError = new Error(
          maxOutputBytes < config.maxBytes
            ? `Свободного места на сервере недостаточно для этого файла. Выберите качество ниже или скачайте на сайте: ${SITE_URL}`
            : `Файл превысил допустимый лимит ${config.maxBytes / 1_000_000_000} ГБ. Через MAX скачать нельзя. Скачать без ограничения размера можно на сайте: ${SITE_URL}`,
        );
        limitError.name = "MaxFileTooLargeError";
        lastError = limitError;
      }
      await rm(partialPath, { force: true });
      if (signal.aborted || (error instanceof Error && error.name === "MaxFileTooLargeError"))
        break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Не удалось собрать видео.");
}

export async function probeVideo(
  config: MaxBotConfig,
  filePath: string,
): Promise<{ fileSize: number; durationSec: number | null; codecs: string[] }> {
  const { stdout } = await execFileAsync(
    config.ffprobeBin,
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration,size:stream=codec_type,codec_name",
      "-of",
      "json",
      filePath,
    ],
    { timeout: 30_000, maxBuffer: 1024 * 1024 },
  );
  const data = JSON.parse(stdout) as {
    format?: { duration?: string; size?: string };
    streams?: Array<{ codec_type?: string; codec_name?: string }>;
  };
  const fileStat = await stat(filePath);
  return {
    fileSize: Number(data.format?.size ?? fileStat.size),
    durationSec: Number.isFinite(Number(data.format?.duration))
      ? Number(data.format?.duration)
      : null,
    codecs: (data.streams ?? []).map((stream) => `${stream.codec_type}:${stream.codec_name}`),
  };
}

export async function ensureMaxSpool(config: MaxBotConfig): Promise<void> {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(config.spoolDir, { recursive: true });
}

async function getMaxFreeBytes(config: MaxBotConfig): Promise<number> {
  const free = await statfs(config.spoolDir);
  return Number(free.bavail) * Number(free.bsize);
}

export async function getMaxConcurrency(config: MaxBotConfig): Promise<number> {
  const freeBytes = await getMaxFreeBytes(config);
  return freeBytes >= config.maxBytes * config.concurrency ? config.concurrency : 1;
}

export async function getMaxOutputBytes(config: MaxBotConfig): Promise<number> {
  const [freeBytes, concurrency] = await Promise.all([
    getMaxFreeBytes(config),
    getMaxConcurrency(config),
  ]);
  return Math.min(
    config.maxBytes,
    Math.max(0, Math.floor((freeBytes - DISK_RESERVE_BYTES) / concurrency)),
  );
}

export async function hasMaxSpoolCapacity(config: MaxBotConfig): Promise<boolean> {
  await ensureMaxSpool(config);
  const entries = await readdir(config.spoolDir, { withFileTypes: true });
  let used = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    used += (await stat(path.join(config.spoolDir, entry.name))).size;
  }
  const [concurrency, outputBytes] = await Promise.all([
    getMaxConcurrency(config),
    getMaxOutputBytes(config),
  ]);
  return outputBytes > 0 && used + outputBytes * concurrency <= config.spoolQuotaBytes;
}

export async function cleanupMaxSpool(
  config: MaxBotConfig,
  protectedPaths: ReadonlySet<string> = new Set(),
): Promise<void> {
  await ensureMaxSpool(config);
  const entries = await readdir(config.spoolDir, { withFileTypes: true });
  const threshold = Date.now() - SPOOL_FILE_TTL_MS;
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isFile()) return;
      const filePath = path.join(config.spoolDir, entry.name);
      if (protectedPaths.has(filePath)) return;
      const fileStat = await stat(filePath).catch((error) => {
        if ((error as { code?: string }).code === "ENOENT") return null;
        throw error;
      });
      if (fileStat && fileStat.mtimeMs < threshold) await rm(filePath, { force: true });
    }),
  );
}

export async function removeMaxJobFile(config: MaxBotConfig, jobId: string): Promise<void> {
  await removePartials(config, jobId);
}
