import { recordDownloadMetric } from "@/lib/download-metrics";
import { trackRequest } from "@/lib/metrics";
import { getClientIp, rateLimit } from "@/lib/rate-limit";

async function handlePost(request: Request): Promise<Response> {
  if (!rateLimit(`download-event:${getClientIp(request)}`, 120, 60_000)) {
    return Response.json({ message: "Слишком много событий." }, { status: 429 });
  }
  let eventId: unknown;
  let mediaType: unknown;
  try {
    const body = await request.json();
    eventId = body.eventId;
    mediaType = body.mediaType;
  } catch {
    return Response.json({ message: "Некорректное событие." }, { status: 400 });
  }
  if (
    typeof eventId !== "string" ||
    (mediaType !== undefined && mediaType !== "video" && mediaType !== "audio")
  ) {
    return Response.json({ message: "Некорректное событие." }, { status: 400 });
  }
  await recordDownloadMetric(eventId, "site", mediaType ?? "legacy_start");
  return Response.json({ ok: true });
}

export async function POST(request: Request): Promise<Response> {
  return trackRequest("download-event", request, () => handlePost(request));
}
