import { after } from "next/server";
import {
  EMAIL_REGEX,
  issueOtpCode,
  normalizeEmail,
} from "@/lib/auth/otp";
import { getRedisClient } from "@/lib/redis";
import { sendOtpEmail } from "@/lib/email";
import { getClientIp, rateLimit } from "@/lib/rate-limit";
import { trackRequest } from "@/lib/metrics";

const RATE_LIMIT_PER_MINUTE = 5;

// Запрос одноразового кода для входа/регистрации: 6 цифр в Redis (otp:{email},
// EX 300), письмо с кодом. Ответ ВСЕГДА {ok:true} — по ответу нельзя перебрать
// зарегистрированные email. Антиспам по email: не чаще 1 кода в 60 сек
// (otp-sent:{email}, атомарная выдача в lib/auth/otp.ts).
async function handlePost(request: Request) {
  const ip = getClientIp(request);
  if (!rateLimit(`auth-request-code:${ip}`, RATE_LIMIT_PER_MINUTE, 60_000)) {
    return Response.json(
      { message: "Слишком много запросов, попробуйте через минуту." },
      { status: 429 },
    );
  }

  let email: string;
  try {
    const body = await request.json();
    email = normalizeEmail(body?.email);
  } catch {
    return Response.json({ message: "Некорректный запрос." }, { status: 400 });
  }
  if (!EMAIL_REGEX.test(email)) {
    return Response.json({ message: "E-Mail указан неверно!" }, { status: 400 });
  }

  if (!getRedisClient()) {
    return Response.json({ message: "Сервис временно недоступен." }, { status: 503 });
  }

  const code = await issueOtpCode(email);
  if (!code) {
    return Response.json(
      { message: "Код уже отправлен, проверьте почту.", alreadySent: true },
      { status: 429 },
    );
  }

  // Письмо после ответа: медленный/упавший SMTP не ломает запрос кода
  after(async () => {
    try {
      await sendOtpEmail({ to: email, code });
    } catch (error) {
      console.error("Failed to send OTP email:", error);
    }
  });

  return Response.json({ ok: true });
}

export async function POST(request: Request) {
  return trackRequest("auth-request-code", request, () => handlePost(request));
}
