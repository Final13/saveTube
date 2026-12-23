import crypto from "node:crypto";
import { getRate } from "@/lib/rates";
import { ensureMaxBotSchema, maxTables, requireMaxDb } from "@/lib/max/schema";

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
