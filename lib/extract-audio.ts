export type AudioFormat = "m4a" | "mp3";

interface ExtractAudioOptions {
  chunks: Blob[];
  format: AudioFormat;
  title: string;
  artist: string;
  onProgress?: (progress: number) => void;
}

export async function extractAudio({
  chunks,
  format,
  title,
  artist,
  onProgress,
}: ExtractAudioOptions): Promise<Blob> {
  const media = await import("mediabunny");

  if (format === "mp3" && !(await media.canEncodeAudio("mp3"))) {
    const { registerMp3Encoder } = await import("@mediabunny/mp3-encoder");
    registerMp3Encoder();
  }

  const input = new media.Input({
    source: new media.BlobSource(new Blob(chunks, { type: "video/mp2t" })),
    formats: [media.MPEG_TS],
  });
  const audioTrack = await input.getPrimaryAudioTrack();
  if (!audioTrack) {
    throw new Error("В этом ролике не найдена аудиодорожка.");
  }

  let mp3Bitrate = 128_000;
  if (format === "mp3") {
    const { averageBitrate } = await audioTrack.computePacketStats();
    if (Number.isFinite(averageBitrate) && averageBitrate > 0) {
      const sourceKbps = Math.round(averageBitrate / 1000);
      const supportedKbps = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
      mp3Bitrate = (supportedKbps.find((rate) => rate >= sourceKbps) ?? 320) * 1000;
    }
  }

  const target = new media.BufferTarget();
  const output = new media.Output({
    format:
      format === "m4a"
        ? new media.Mp4OutputFormat({ fastStart: "in-memory" })
        : new media.Mp3OutputFormat(),
    target,
  });
  const conversion = await media.Conversion.init({
    input,
    output,
    tracks: "primary",
    video: { discard: true },
    ...(format === "m4a"
      ? { copy: { mode: "forced" as const } }
      : {
          copy: false,
          audio: { codec: "mp3" as const, quality: new media.Quality({ bitrate: mp3Bitrate }) },
        }),
    tags: { title, artist },
    showWarnings: false,
  });

  if (!conversion.isValid) {
    throw new Error(
      format === "m4a"
        ? "Не удалось извлечь звук без перекодирования. Попробуйте формат MP3."
        : "Браузер не смог создать MP3. Попробуйте формат M4A или другой браузер.",
    );
  }

  conversion.onProgress = (progress) => onProgress?.(progress);
  try {
    await conversion.execute();
  } catch {
    throw new Error(
      format === "m4a"
        ? "Не удалось создать M4A. Попробуйте формат MP3."
        : "Не удалось создать MP3. Попробуйте формат M4A или другой браузер.",
    );
  }

  if (!target.buffer) throw new Error("Не удалось подготовить аудиофайл, попробуйте ещё раз.");
  return new Blob([target.buffer], { type: format === "m4a" ? "audio/mp4" : "audio/mpeg" });
}
