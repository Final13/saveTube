import { trackRequest } from "@/lib/metrics";
import { consumeMaxPaymentTicket, MaxPaymentTicketError } from "@/lib/max/payment-tickets";
import { getMaxWebhookSecret } from "@/lib/max/config";

function htmlError(message: string, status = 500): Response {
  const escaped = message.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;",
    };
    return entities[character];
  });
  return new Response(
    `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Оплата SaveTube</title><body style="margin:0;background:#14161a;color:#f4f4f5;font:16px/1.6 system-ui;padding:32px"><main style="max-width:560px;margin:auto"><h1>❌ Не удалось открыть оплату</h1><p>${escaped}</p><p>Вернитесь в чат SaveTube и запросите тарифы командой /rates.</p></main></body></html>`,
    {
      status,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    },
  );
}

async function handleGet(request: Request): Promise<Response> {
  try {
    const ticket = new URL(request.url).searchParams.get("ticket") ?? "";
    const payment = await consumeMaxPaymentTicket(ticket);
    const paymentRequest = new URL("/api/payment", request.url);
    paymentRequest.searchParams.set("email", payment.email);
    paymentRequest.searchParams.set("rate", String(payment.rateIndex));
    const response = await fetch(paymentRequest, {
      headers: {
        "x-forwarded-for": `max-bot:${payment.maxUserId}`,
        "x-max-bot-api-secret": getMaxWebhookSecret(),
      },
      cache: "no-store",
    });
    const body = (await response.json().catch(() => null)) as { url?: string } | null;
    if (!response.ok || !body?.url) return htmlError("Платёжный сервис временно недоступен.");
    const target = new URL(body.url);
    if (target.protocol !== "https:") return htmlError("Платёжный сервис вернул небезопасную ссылку.");
    return Response.redirect(target.toString(), 303);
  } catch (error) {
    if (error instanceof MaxPaymentTicketError) return htmlError(error.message, 410);
    console.error("MAX payment start failed:", error);
    return htmlError("Платёжный сервис временно недоступен.");
  }
}

export async function GET(request: Request): Promise<Response> {
  return trackRequest("max-payment-start", request, () => handleGet(request));
}
