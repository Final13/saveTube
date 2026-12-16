import { getSession } from "@/lib/auth/session";
import { findUserById } from "@/lib/auth/user-store";
import { getClientIp, rateLimit } from "@/lib/rate-limit";
import { trackRequest } from "@/lib/metrics";
import { consumeMaxLinkTicket, MaxLinkError } from "@/lib/max/identity-store";
import { hasActiveSubscription } from "@/lib/payments-store";

async function handlePost(request: Request) {
  const ip = getClientIp(request);
  if (!rateLimit(`max-link:${ip}`, 10, 60_000)) {
    return Response.json({ message: "Слишком много попыток, попробуйте через минуту." }, { status: 429 });
  }

  let ticket: string;
  try {
    ticket = String((await request.json())?.ticket ?? "").trim();
  } catch {
    return Response.json({ message: "Некорректный запрос." }, { status: 400 });
  }

  const session = await getSession();
  if (!session.userId || !session.email || session.auto) {
    return Response.json(
      { message: "Войдите в аккаунт SaveTube по одноразовому коду из письма." },
      { status: 401 },
    );
  }
  const user = await findUserById(session.userId);
  if (!user || user.email !== session.email.toLowerCase()) {
    return Response.json({ message: "Сессия недействительна, войдите заново." }, { status: 401 });
  }

  try {
    await consumeMaxLinkTicket(ticket, user);
    const active = await hasActiveSubscription(user.email);
    return Response.json({ ok: true, email: user.email, active });
  } catch (error) {
    if (error instanceof MaxLinkError) {
      return Response.json({ message: error.message }, { status: 409 });
    }
    throw error;
  }
}

export async function POST(request: Request) {
  return trackRequest("max-link", request, () => handlePost(request));
}
