import { getRedisClient } from "@/lib/redis";
import {
  CODE_REGEX,
  EMAIL_REGEX,
  normalizeEmail,
  verifyOtpUser,
} from "@/lib/auth/otp";
import { setSession } from "@/lib/auth/session";
import { getClientIp, rateLimit } from "@/lib/rate-limit";
import { trackRequest } from "@/lib/metrics";

const RATE_LIMIT_PER_MINUTE = 5;

// Вход/регистрация по одноразовому коду: код верен — юзер есть? вход :
// создаём юзера; ставим сессию на год; код удаляем (одноразовый).
// Код неверен/просрочен — 400 с expired:true (фронт предлагает выслать код повторно).
// После 10 неверных попыток общий OTP аннулируется в lib/auth/otp.ts.
async function handlePost(request: Request) {
  const ip = getClientIp(request);
  if (!rateLimit(`auth-verify-code:${ip}`, RATE_LIMIT_PER_MINUTE, 60_000)) {
    return Response.json(
      { message: "Слишком много попыток, попробуйте через минуту." },
      { status: 429 },
    );
  }

  let email: string;
  let code: string;
  try {
    const body = await request.json();
    email = normalizeEmail(body?.email);
    code = String(body?.code ?? "").trim();
  } catch {
    return Response.json({ message: "Некорректный запрос." }, { status: 400 });
  }

  if (!EMAIL_REGEX.test(email) || !CODE_REGEX.test(code)) {
    return Response.json({ message: "Укажите E-Mail и код из письма." }, { status: 400 });
  }

  if (!getRedisClient()) {
    return Response.json({ message: "Сервис временно недоступен." }, { status: 503 });
  }

  const user = await verifyOtpUser(email, code);
  if (!user) {
    return Response.json(
      { message: "Код недействителен или просрочен.", expired: true },
      { status: 400 },
    );
  }

  await setSession({ id: user.id, email: user.email }, { verifiedAt: Date.now() });
  return Response.json({ ok: true, email: user.email });
}

export async function POST(request: Request) {
  return trackRequest("auth-verify-code", request, () => handlePost(request));
}
