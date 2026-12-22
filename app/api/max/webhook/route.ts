import crypto from "node:crypto";
import JSONbig from "json-bigint";
import { getMaxWebhookSecret } from "@/lib/max/config";
import { parseMaxUpdate } from "@/lib/max/update";
import { enqueueMaxUpdate, makeMaxUpdateKey } from "@/lib/max/update-store";
import { trackRequest } from "@/lib/metrics";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 1024 * 1024;
const parseJson = (
  JSONbig as unknown as (options: {
    storeAsString: boolean;
    strict: boolean;
  }) => { parse: typeof JSON.parse }
)({ storeAsString: true, strict: true }).parse;

function secretMatches(actual: string, expected: string): boolean {
  const actualHash = crypto.createHash("sha256").update(actual).digest();
  const expectedHash = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(actualHash, expectedHash);
}

async function handlePost(request: Request) {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY_BYTES) {
    return Response.json({ message: "Payload too large" }, { status: 413 });
  }
  const secret = getMaxWebhookSecret();
  if (!secretMatches(request.headers.get("x-max-bot-api-secret") ?? "", secret)) {
    return Response.json({ message: "Unauthorized" }, { status: 401 });
  }

  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return Response.json({ message: "Payload too large" }, { status: 413 });
  }

  let payload: Record<string, any>;
  let context: ReturnType<typeof parseMaxUpdate>;
  try {
    payload = parseJson(rawBody) as Record<string, any>;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Invalid JSON");
    context = parseMaxUpdate(payload);
  } catch {
    return Response.json({ message: "Invalid update" }, { status: 400 });
  }

  await enqueueMaxUpdate({
    key: makeMaxUpdateKey(rawBody, payload),
    type: context.type,
    payload,
    identity:
      context.chatId && context.chatType !== "chat" && context.chatType !== "channel"
        ? { maxUserId: context.maxUserId, chatId: context.chatId, referrer: context.referrer }
        : undefined,
  });
  return Response.json({ ok: true });
}

export async function POST(request: Request) {
  return trackRequest("max-webhook", request, () => handlePost(request));
}
