import { trackRequest } from "@/lib/metrics";
import { acceptMaxTerms } from "@/lib/max/consent";
import { getClientIp } from "@/lib/rate-limit";
import { validateMaxInitData, MaxWebAppValidationError } from "@/lib/max/webapp";

async function handlePost(request: Request): Promise<Response> {
  try {
    const body = (await request.json()) as { initData?: unknown };
    if (typeof body.initData !== "string") {
      return Response.json({ message: "Данные запуска MAX отсутствуют." }, { status: 400 });
    }
    const launch = validateMaxInitData(body.initData);
    await acceptMaxTerms(launch.maxUserId, {
      source: "webapp",
      eventKey: launch.initDataHash,
      chatId: launch.chatId,
      requestIp: getClientIp(request),
      userAgent: request.headers.get("user-agent"),
      profile: launch.user,
      chat: launch.chat,
      payload: {
        launch: {
          authDate: launch.authDate,
          startParam: launch.startParam,
          parameters: launch.parameters,
        },
      },
    });
    return Response.json({ ok: true, accepted: true });
  } catch (error) {
    if (error instanceof MaxWebAppValidationError) {
      return Response.json({ message: error.message }, { status: 401 });
    }
    console.error("MAX WebApp consent failed:", error);
    return Response.json({ message: "Не удалось сохранить согласие." }, { status: 500 });
  }
}

export async function POST(request: Request): Promise<Response> {
  return trackRequest("max-webapp-consent", request, () => handlePost(request));
}
