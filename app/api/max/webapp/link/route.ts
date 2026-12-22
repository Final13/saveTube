import { getSession } from "@/lib/auth/session";
import { findUserById } from "@/lib/auth/user-store";
import { hasActiveSubscription } from "@/lib/payments-store";
import { trackRequest } from "@/lib/metrics";
import { hasAcceptedMaxTerms } from "@/lib/max/consent";
import { linkMaxWebAppIdentity, MaxLinkError } from "@/lib/max/identity-store";
import { validateMaxInitData, MaxWebAppValidationError } from "@/lib/max/webapp";

async function handlePost(request: Request): Promise<Response> {
  try {
    const body = (await request.json()) as { initData?: unknown };
    if (typeof body.initData !== "string") {
      return Response.json({ message: "Данные запуска MAX отсутствуют." }, { status: 400 });
    }

    const [session, launch] = await Promise.all([
      getSession(),
      Promise.resolve().then(() => validateMaxInitData(body.initData as string)),
    ]);
    const user = session.userId && !session.auto ? await findUserById(session.userId) : null;
    if (!user || !session.email || user.email !== session.email.toLowerCase()) {
      return Response.json({ message: "Сначала войдите по коду из письма." }, { status: 401 });
    }

    await linkMaxWebAppIdentity({
      maxUserId: launch.maxUserId,
      chatId: launch.chatId,
      appUserId: user.id,
    });
    const [active, accepted] = await Promise.all([
      hasActiveSubscription(user.email),
      hasAcceptedMaxTerms(launch.maxUserId),
    ]);
    return Response.json({ ok: true, email: user.email, active, accepted });
  } catch (error) {
    if (error instanceof MaxWebAppValidationError) {
      return Response.json({ message: error.message }, { status: 401 });
    }
    if (error instanceof MaxLinkError) {
      return Response.json({ message: error.message }, { status: 409 });
    }
    console.error("MAX WebApp link failed:", error);
    return Response.json({ message: "Не удалось привязать аккаунт MAX." }, { status: 500 });
  }
}

export async function POST(request: Request): Promise<Response> {
  return trackRequest("max-webapp-link", request, () => handlePost(request));
}
