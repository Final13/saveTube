import { getSession, setSession } from "@/lib/auth/session";
import { findUserById } from "@/lib/auth/user-store";
import { hasActiveSubscription } from "@/lib/payments-store";
import { trackRequest } from "@/lib/metrics";
import { hasAcceptedMaxTerms } from "@/lib/max/consent";
import {
  getMaxAccess,
  linkMaxWebAppIdentity,
  MaxLinkError,
  unlinkMaxIdentity,
} from "@/lib/max/identity-store";
import { validateMaxInitData, MaxWebAppValidationError } from "@/lib/max/webapp";

const MAX_LINK_OTP_AGE_MS = 10 * 60 * 1000;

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
    const sessionUser = session.userId && !session.auto ? await findUserById(session.userId) : null;
    const verifiedSessionUser =
      sessionUser && session.email && sessionUser.email === session.email.toLowerCase()
        ? sessionUser
        : null;
    const access = await getMaxAccess(launch.maxUserId);
    if (access.identity?.appUserId && !access.user) {
      await unlinkMaxIdentity(launch.maxUserId);
    }

    const verifiedAt = session.verifiedAt;
    const hasFreshOtp =
      typeof verifiedAt === "number" &&
      Number.isSafeInteger(verifiedAt) &&
      verifiedAt >= Date.now() - MAX_LINK_OTP_AGE_MS &&
      verifiedAt <= Date.now() + 300_000 &&
      (!access.identity?.unlinkedAt || verifiedAt >= access.identity.unlinkedAt);

    let user = access.user;
    if (user) {
      if (verifiedSessionUser?.id !== user.id || session.auto) {
        await setSession({ id: user.id, email: user.email });
      }
    } else if (verifiedSessionUser && hasFreshOtp) {
      await linkMaxWebAppIdentity({
        maxUserId: launch.maxUserId,
        chatId: launch.chatId,
        appUserId: verifiedSessionUser.id,
      });
      user = verifiedSessionUser;
    }

    const [active, accepted] = await Promise.all([
      user && user !== access.user
        ? hasActiveSubscription(user.email)
        : Promise.resolve(access.active),
      hasAcceptedMaxTerms(launch.maxUserId),
    ]);
    return Response.json({
      ok: true,
      linked: Boolean(user),
      email: user?.email ?? null,
      active: user ? active : false,
      accepted,
    });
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
