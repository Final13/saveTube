import crypto from "node:crypto";
import { getRate } from "@/lib/rates";
import { ensureMaxBotSchema, maxTables, requireMaxDb } from "@/lib/max/schema";
import { SITE_URL } from "@/lib/site";
import { getMaxWebhookSecret } from "@/lib/max/config";

const PAYMENT_TICKET_TTL_MS = 15 * 60 * 1000;

export interface MaxPaymentTicket {
  maxUserId: string;
  appUserId: string;
  email: string;
  rateIndex: number;
}

export class MaxPaymentTicketError extends Error {}

function hashTicket(ticket: string): string {
  return crypto.createHash("sha256").update(ticket).digest("hex");
}

export async function createMaxPaymentTicket(input: MaxPaymentTicket): Promise<string> {
  if (!getRate(input.rateIndex)) throw new Error("Некорректный тариф.");
  await ensureMaxBotSchema();
  const ticket = crypto.randomBytes(32).toString("base64url");
  await requireMaxDb().query(
    `INSERT INTO ${maxTables().paymentTickets}
     (ticket_hash, max_user_id, app_user_id, email, rate_index, expires_at)
     VALUES (?, ?, ?, ?, ?, FROM_UNIXTIME(? / 1000))`,
    [
      hashTicket(ticket),
      input.maxUserId,
      input.appUserId,
      input.email.toLowerCase(),
      input.rateIndex,
      Date.now() + PAYMENT_TICKET_TTL_MS,
    ],
  );
  return ticket;
}

export async function getOrCreateMaxPaymentUrl(input: MaxPaymentTicket): Promise<string> {
  if (!getRate(input.rateIndex)) throw new Error("Некорректный тариф.");
  await ensureMaxBotSchema();
  const tables = maxTables();
  const db = requireMaxDb();
  const existing = (await db.query(
    `SELECT payment_url FROM ${tables.paymentTickets}
     WHERE max_user_id = ? AND rate_index = ? AND payment_url IS NOT NULL
       AND consumed_at IS NULL AND expires_at > NOW(3)
     ORDER BY created_at DESC LIMIT 1`,
    [input.maxUserId, input.rateIndex],
  )) as Array<{ payment_url?: string }>;
  if (existing[0]?.payment_url) return existing[0].payment_url;

  const paymentRequest = new URL("/api/payment", SITE_URL);
  paymentRequest.searchParams.set("email", input.email.toLowerCase());
  paymentRequest.searchParams.set("rate", String(input.rateIndex));
  const response = await fetch(paymentRequest, {
    headers: {
      "x-forwarded-for": `max-bot:${input.maxUserId}`,
      "x-max-bot-api-secret": getMaxWebhookSecret(),
    },
    cache: "no-store",
  });
  const body = (await response.json().catch(() => null)) as {
    url?: string;
    payment_id?: number | string;
    message?: string;
  } | null;
  if (!response.ok || !body?.url || !body.payment_id) {
    throw new Error(body?.message || "Не удалось создать платёж.");
  }
  const paymentUrl = new URL(body.url);
  if (paymentUrl.protocol !== "https:") throw new Error("Платёжный сервис вернул небезопасную ссылку.");

  const ticket = crypto.randomBytes(32).toString("base64url");
  await db.query(
    `INSERT INTO ${tables.paymentTickets}
     (ticket_hash, max_user_id, app_user_id, email, rate_index, payment_id, payment_url, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, FROM_UNIXTIME(? / 1000))`,
    [
      hashTicket(ticket),
      input.maxUserId,
      input.appUserId,
      input.email.toLowerCase(),
      input.rateIndex,
      body.payment_id,
      paymentUrl.toString(),
      Date.now() + PAYMENT_TICKET_TTL_MS,
    ],
  );
  return paymentUrl.toString();
}

export async function consumeMaxPaymentTicket(ticket: string): Promise<MaxPaymentTicket> {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(ticket)) {
    throw new MaxPaymentTicketError("Ссылка оплаты недействительна. Запросите новую в боте.");
  }
  await ensureMaxBotSchema();
  const tables = maxTables();
  let result: MaxPaymentTicket | null = null;
  await requireMaxDb().transaction()
    .query(
      `SELECT max_user_id, app_user_id, email, rate_index,
       UNIX_TIMESTAMP(expires_at) * 1000 AS expires_ms, consumed_at
       FROM ${tables.paymentTickets} WHERE ticket_hash = ? FOR UPDATE`,
      [hashTicket(ticket)],
    )
    .query((rows: Array<Record<string, unknown>>) => {
      const row = rows[0];
      if (!row || row.consumed_at || Number(row.expires_ms) <= Date.now()) {
        throw new MaxPaymentTicketError("Ссылка оплаты истекла или уже использована. Запросите новую в боте.");
      }
      result = {
        maxUserId: String(row.max_user_id),
        appUserId: String(row.app_user_id),
        email: String(row.email),
        rateIndex: Number(row.rate_index),
      };
      return [
        `UPDATE ${tables.paymentTickets} SET consumed_at = NOW(3)
         WHERE ticket_hash = ? AND consumed_at IS NULL`,
        [hashTicket(ticket)],
      ];
    })
    .commit();
  if (!result) throw new MaxPaymentTicketError("Ссылка оплаты недействительна. Запросите новую в боте.");
  return result;
}
