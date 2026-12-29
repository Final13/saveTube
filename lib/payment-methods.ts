export const YOOKASSA_PAYMENT_METHODS = [
  "bank_card",
  "sbp",
  "tinkoff_bank",
  "sberbank",
  "yoo_money",
] as const;

export type YookassaPaymentMethod = (typeof YOOKASSA_PAYMENT_METHODS)[number];

export function isYookassaPaymentMethod(value: string): value is YookassaPaymentMethod {
  return (YOOKASSA_PAYMENT_METHODS as readonly string[]).includes(value);
}
