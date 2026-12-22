import {
  cancelIssuedOtpCode,
  CODE_REGEX,
  EMAIL_REGEX,
  issueOtpCode,
  normalizeEmail,
  verifyOtpUser,
} from "@/lib/auth/otp";
import { isEmailConfigured, sendOtpEmail } from "@/lib/email";
import { getRedisClient } from "@/lib/redis";
import { rateLimit } from "@/lib/rate-limit";
import {
  getMaxAccess,
  linkMaxVerifiedIdentity,
  unlinkMaxIdentity,
  MaxLinkError,
} from "@/lib/max/identity-store";

const LOGIN_STATE_TTL_SECONDS = 600;

type LoginResult =
  | { handled: false }
  | {
      handled: true;
      kind: "prompt" | "sent" | "linked" | "message";
      text: string;
      email?: string;
      active?: boolean;
    };

function stateKey(maxUserId: string): string {
  return `max:chat-login:${maxUserId}`;
}

function requireRedis() {
  const redis = getRedisClient();
  if (!redis) throw new Error("Redis is not configured for MAX login");
  return redis;
}

export async function clearMaxChatLogin(maxUserId: string): Promise<void> {
  await requireRedis().del(stateKey(maxUserId));
}

export async function clearMaxChatLoginSafe(maxUserId: string): Promise<void> {
  try {
    await clearMaxChatLogin(maxUserId);
  } catch {}
}

export function redactMaxAuthPayload(payload: Record<string, any>): Record<string, any> {
  const sanitized = structuredClone(payload);
  if (sanitized?.message?.body) sanitized.message.body.text = "";
  return sanitized;
}

export async function handleMaxChatLoginText(input: {
  maxUserId: string;
  chatId: string;
  text: string;
}): Promise<LoginResult> {
  try {
    const access = await getMaxAccess(input.maxUserId);
    if (access.identity?.appUserId && access.user) {
      await clearMaxChatLoginSafe(input.maxUserId);
      return { handled: false };
    }
    if (access.identity?.appUserId && !access.user) {
      await unlinkMaxIdentity(input.maxUserId);
    }

    const redis = requireRedis();
    const pendingEmail = await redis.get(stateKey(input.maxUserId));
    const text = input.text.trim();
    const code = CODE_REGEX.test(text) ? text : null;
    const email = EMAIL_REGEX.test(text.toLowerCase()) ? normalizeEmail(text) : null;

    if (code) {
      if (!pendingEmail || !EMAIL_REGEX.test(pendingEmail)) {
        return {
          handled: true,
          kind: "prompt",
          text: "Сначала отправьте email от аккаунта SaveTube — я пришлю новый код. Код действует 5 минут.",
        };
      }
      if (!rateLimit(`max-login-verify:${input.maxUserId}`, 10, 60_000)) {
        return {
          handled: true,
          kind: "message",
          text: "Слишком много попыток. Подождите минуту и введите код ещё раз.",
        };
      }

      const user = await verifyOtpUser(pendingEmail, code);
      if (!user) {
        return {
          handled: true,
          kind: "message",
          text: "Код недействителен, уже использован или истёк. Проверьте 6 цифр или отправьте email ещё раз, чтобы запросить новый код.",
        };
      }

      await linkMaxVerifiedIdentity({
        maxUserId: input.maxUserId,
        chatId: input.chatId,
        appUserId: user.id,
      });
      await clearMaxChatLoginSafe(input.maxUserId);
      const updated = await getMaxAccess(input.maxUserId);
      return {
        handled: true,
        kind: "linked",
        text: "Аккаунт подтверждён и привязан к MAX.",
        email: user.email,
        active: updated.active,
      };
    }

    if (email) {
      if (!rateLimit(`max-login-code:${input.maxUserId}`, 5, 10 * 60_000)) {
        return {
          handled: true,
          kind: "message",
          text: "Слишком частые запросы кода. Подождите 10 минут или используйте вход через сайт.",
        };
      }
      if (!isEmailConfigured()) {
        return {
          handled: true,
          kind: "message",
          text: "Отправка почты сейчас недоступна. Попробуйте позже или используйте вход через сайт.",
        };
      }

      const issued = await issueOtpCode(email);
      if (!issued) {
        await redis.set(stateKey(input.maxUserId), email, "EX", LOGIN_STATE_TTL_SECONDS);
        return {
          handled: true,
          kind: "sent",
          text: `Код для ${email} уже отправлен. Проверьте почту и отправьте 6-значный код сюда. Если письмо не пришло, повторите запрос через минуту.`,
          email,
        };
      }

      try {
        const delivered = await sendOtpEmail({ to: email, code: issued });
        if (!delivered) throw new Error("OTP email was not delivered");
      } catch {
        await cancelIssuedOtpCode(email, issued).catch(() => {});
        return {
          handled: true,
          kind: "message",
          text: "Не удалось отправить письмо. Проверьте email и попробуйте ещё раз чуть позже или войдите через сайт.",
        };
      }

      await redis.set(stateKey(input.maxUserId), email, "EX", LOGIN_STATE_TTL_SECONDS);
      return {
        handled: true,
        kind: "sent",
        text: `Код отправлен на ${email}. Он действует 5 минут — отправьте его сюда одним сообщением.`,
        email,
      };
    }

    if (pendingEmail) {
      return {
        handled: true,
        kind: "message",
        text: `Жду 6-значный код, отправленный на ${pendingEmail}. Чтобы сменить email, просто отправьте новый адрес.`,
      };
    }

    return { handled: false };
  } catch (error) {
    if (error instanceof MaxLinkError) {
      return { handled: true, kind: "message", text: error.message };
    }
    console.error("MAX chat login error:", error instanceof Error ? error.name : "UnknownError");
    return {
      handled: true,
      kind: "message",
      text: "Вход временно недоступен. Попробуйте через минуту или используйте кнопку входа через сайт.",
    };
  }
}
