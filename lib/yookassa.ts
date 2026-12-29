import { after } from "next/server";
import { getRate } from "@/lib/rates";
import type { YookassaPaymentMethod } from "@/lib/payment-methods";
import { getPayment, markPaid } from "@/lib/payments-store";
import { bumpRecurrentStreak, isRecurrentUnlinked, upsertRecurrent } from "@/lib/recurrent-store";
import { sendPaymentSuccessEmail } from "@/lib/email";
import { isAdminEmail } from "@/lib/admin-auth";
import { SITE_URL } from "@/lib/site";

// Клиент ЮKassa API v3 на голом fetch (Basic shopId:secret, Idempotence-Key на создание).
// Первый платёж — redirect с save_payment_method; продления — payment_method_id без подтверждения.

const API_URL = "https://api.yookassa.ru/v3";

type YookassaShop = "prod" | "test";

function creds(
  email?: string | null,
  forceShop?: YookassaShop,
): { shopId: string; secretKey: string } {
  // Два магазина: боевой (YOOKASSA_*) и тестовый (YOOKASSA_TEST_*), как в CanvasKit.
  // Тестовый — на Vercel (VERCEL=1), на dev (NODE_ENV !== production) и для плательщиков
  // из ADMIN_EMAILS даже на проде; остальные на проде (VPS) — боевой.
  // forceShop — принудительный выбор магазина (перепроверка по id, когда email неизвестен).
  const useTest =
    forceShop === "test" ||
    (forceShop !== "prod" &&
      (process.env.VERCEL === "1" || process.env.NODE_ENV !== "production" || isAdminEmail(email)));
  const shopId =
    (useTest ? process.env.YOOKASSA_TEST_SHOP_ID : "") || process.env.YOOKASSA_SHOP_ID || "";
  const secretKey =
    (useTest ? process.env.YOOKASSA_TEST_SECRET_KEY : "") || process.env.YOOKASSA_SECRET_KEY || "";
  if (!shopId || !secretKey) {
    throw new Error("Платёжный сервис временно недоступен.");
  }
  return { shopId, secretKey };
}

async function ykRequest<T>(
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
  idempotenceKey?: string,
  opts?: { email?: string | null; forceShop?: YookassaShop },
): Promise<T> {
  const { shopId, secretKey } = creds(opts?.email, opts?.forceShop);
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${shopId}:${secretKey}`).toString("base64")}`,
      "Content-Type": "application/json",
      ...(idempotenceKey ? { "Idempotence-Key": idempotenceKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const description =
      typeof data.description === "string" ? data.description : `HTTP ${res.status}`;
    throw new Error(`ЮKassa (HTTP ${res.status}): ${description}`);
  }
  return data as T;
}

export interface YookassaPayment {
  id: string;
  status: "pending" | "waiting_for_capture" | "succeeded" | "canceled";
  paid: boolean;
  cancellation_details?: { reason?: string; party?: string; description?: string };
  confirmation?: { type: string; confirmation_url?: string };
  payment_method?: {
    id: string;
    type?: string;
    saved?: boolean;
    card?: { last4?: string; card_type?: string };
  };
  metadata?: Record<string, string>;
}

/** Чек 54-ФЗ (УСН доход, без НДС) — как в T-Bank интеграции. */
function buildReceipt(email: string, title: string, amountRub: number): Record<string, unknown> {
  const value = amountRub.toFixed(2);
  return {
    customer: { email },
    tax_system_code: 1, // УСН доход
    items: [
      {
        description: title,
        quantity: "1",
        amount: { value, currency: "RUB" },
        vat_code: 1, // НДС не облагается
        payment_subject: "service",
        payment_method: "full_payment",
      },
    ],
  };
}

/** Первый платёж пользователя: редирект на страницу ЮKassa.
 *  saveMethod=true — карта сохраняется для автопродления (требует включённого
 *  рекуррента в магазине); false — обычный разовый платёж. */
export async function createRedirectPayment(
  input: {
    paymentId: number;
    amountRub: number;
    title: string;
    email: string;
    paymentMethod?: YookassaPaymentMethod;
  },
  opts?: { saveMethod?: boolean; idempotenceKey?: string; accountEmail?: string },
): Promise<YookassaPayment> {
  const saveMethod = opts?.saveMethod ?? true;
  return ykRequest<YookassaPayment>(
    "POST",
    "/payments",
    {
      amount: { value: input.amountRub.toFixed(2), currency: "RUB" },
      capture: true,
      ...(input.paymentMethod ? { payment_method_data: { type: input.paymentMethod } } : {}),
      confirmation: { type: "redirect", return_url: `${SITE_URL}/?success` },
      ...(saveMethod ? { save_payment_method: true } : {}),
      description: input.title,
      // email в metadata — внешняя копия привязки платёж↔плательщик (читается через API всегда,
      // в отличие от чека); урок инцидента 10.09 (docs/incident-2026-09-10.md)
      metadata: { payment_id: String(input.paymentId), email: input.email },
      receipt: buildReceipt(input.email, input.title, input.amountRub),
    },
    opts?.idempotenceKey ?? `create-${input.paymentId}`,
    // Магазин выбираем по email плательщика (аккаунт/параметр), не по email чека.
    { email: opts?.accountEmail ?? input.email },
  );
}

/** Автопродление: списание по сохранённому методу без участия пользователя. */
export async function createRecurrentCharge(input: {
  paymentId: number;
  amountRub: number;
  title: string;
  email: string;
  paymentMethodId: string;
  idempotenceKey: string;
}): Promise<YookassaPayment> {
  return ykRequest<YookassaPayment>(
    "POST",
    "/payments",
    {
      amount: { value: input.amountRub.toFixed(2), currency: "RUB" },
      capture: true,
      payment_method_id: input.paymentMethodId,
      description: input.title,
      metadata: { payment_id: String(input.paymentId), renewal: "true", email: input.email },
      receipt: buildReceipt(input.email, input.title, input.amountRub),
    },
    input.idempotenceKey,
    { email: input.email },
  );
}

/** Перепроверка статуса напрямую у ЮKassa (вебхуку не доверяем).
 *  email известен — магазин по нему; нет (вебхук) — сначала боевой, при 404 — тестовый. */
export async function getYookassaPayment(
  id: string,
  email?: string | null,
): Promise<YookassaPayment> {
  if (email) {
    return ykRequest<YookassaPayment>(
      "GET",
      `/payments/${encodeURIComponent(id)}`,
      undefined,
      undefined,
      {
        email,
      },
    );
  }
  try {
    return await ykRequest<YookassaPayment>(
      "GET",
      `/payments/${encodeURIComponent(id)}`,
      undefined,
      undefined,
      {
        forceShop: "prod",
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("404") && !message.includes("doesn't exist")) throw error;
    return ykRequest<YookassaPayment>(
      "GET",
      `/payments/${encodeURIComponent(id)}`,
      undefined,
      undefined,
      {
        forceShop: "test",
      },
    );
  }
}

/** Читаемая метка способа оплаты для админки: "Visa •• 1234" для карт, "SberPay"/"ЮMoney"... для прочих. */
const METHOD_LABELS: Record<string, string> = {
  bank_card: "Банковская карта",
  sberbank: "SberPay",
  yoo_money: "ЮMoney",
  sbp: "СБП",
  tinkoff_bank: "T-Pay",
  alfa_pay: "Alfa Pay",
  mir_pay: "Mir Pay",
};

export function paymentMethodLabel(pm?: YookassaPayment["payment_method"]): string | null {
  if (!pm) return null;
  if (pm.card?.card_type) {
    return pm.card.card_type + (pm.card.last4 ? ` •• ${pm.card.last4}` : "");
  }
  return (pm.type && METHOD_LABELS[pm.type]) || pm.type || null;
}

/**
 * Активация оплаченного платежа ЮKassa: продлевает подписку в общей таблице платежей
 * (от текущей даты окончания, если она в будущем) и сохраняет метод для автопродления.
 * Идемпотентно (markPaid сработает только на pending). true — активировано.
 */
export async function activateYookassaPayment(yk: YookassaPayment): Promise<number | null> {
  if (yk.status !== "succeeded" || !yk.paid) return null;

  const paymentId = Number(yk.metadata?.payment_id);
  if (!Number.isFinite(paymentId)) return null;

  const payment = await getPayment(paymentId);
  if (!payment) return null;

  const rate = getRate(payment.rate_index);
  if (!rate) return null;

  const base = Math.max(Date.now(), payment.subscription_until ?? 0);
  const until = base + rate.days * 24 * 60 * 60 * 1000;
  const activated = await markPaid(payment.id, until, paymentMethodLabel(yk.payment_method));

  if (activated) {
    // Письмо об оплате — только при реальной активации (повторы вебхука не дублируют),
    // после ответа, ошибки SMTP глушим
    after(async () => {
      try {
        await sendPaymentSuccessEmail({ to: payment.email, title: rate.title, until });
      } catch (error) {
        console.error("Failed to send payment success email:", error);
      }
    });

    // Метод для автопродления сохраняем ТОЛЬКО при первичной активации платежа.
    // Вне этого guard'а повторный вебхук по давно обработанному платежу (ЮKassa
    // переотправляет их неделями) пересоздавал рекуррент после отвязки карты в ЛК,
    // а крон списывал снова — инцидент 25.09.2026 (3 списания после 3 отвязок).
    // Отвязка абсолютна: продление, инициированное кроном ДО отвязки (платёж уже
    // летел), активирует оплаченные дни, но автосписания не возобновляет — иначе
    // «отвязал карту» не отменяло бы подписку (инцидент 25.09.2026).
    const skipForUnlink =
      yk.metadata?.renewal === "true" && (await isRecurrentUnlinked(payment.email));
    if (!skipForUnlink && yk.payment_method?.saved && yk.payment_method.id) {
      await upsertRecurrent({
        email: payment.email,
        rateIndex: payment.rate_index,
        paymentMethodId: yk.payment_method.id,
        // Для карт — тип карты ("Mir", "Visa"), для прочих методов (SberPay, ЮMoney,
        // СБП...) — код метода из payment_method.type; в ЛК мапится в читаемый вид.
        cardType: yk.payment_method.card?.card_type ?? yk.payment_method.type ?? null,
        cardLast4: yk.payment_method.card?.last4 ?? null,
        nextBillingAt: until,
      });
    }
  }

  // Серия успешных автосписаний: +1 только при реальной активации продления
  // (activated — markPaid идемпотентен, повторные вебхуки/самолечение не накручивают).
  // Продление помечено metadata.renewal у createRecurrentCharge.
  if (activated && yk.metadata?.renewal === "true") {
    await bumpRecurrentStreak(payment.email);
  }

  return payment.id;
}

/**
 * Отвязка сохранённого способа оплаты в ЮKassa (best-effort):
 * 404 — метода уже нет, считаем отвязанным; остальные ошибки пробрасываем.
 */
export async function deletePaymentMethod(
  paymentMethodId: string,
  email?: string | null,
): Promise<void> {
  const { shopId, secretKey } = creds(email);
  const res = await fetch(`${API_URL}/payment_methods/${encodeURIComponent(paymentMethodId)}`, {
    method: "DELETE",
    headers: {
      Authorization: `Basic ${Buffer.from(`${shopId}:${secretKey}`).toString("base64")}`,
    },
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`ЮKassa: не удалось отвязать способ оплаты (HTTP ${res.status}).`);
  }
}
