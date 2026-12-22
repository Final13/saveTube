import { parseMaxReferrer, type MaxReferrer } from "@/lib/max/referrer";

export type MaxUpdateType = "message_created" | "message_callback" | "bot_started";

export interface MaxUpdateContext {
  type: MaxUpdateType;
  maxUserId: string;
  chatId: string | null;
  chatType: string | null;
  text: string;
  messageId: string | null;
  callbackId: string | null;
  callbackPayload: string;
  fromBot: boolean;
  referrer: MaxReferrer | null;
}

export class MaxUpdateFormatError extends Error {}

function id(value: unknown, field: string): string {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (typeof value === "string" && /^-?\d{1,20}$/.test(value)) return value;
  throw new MaxUpdateFormatError(`Invalid ${field}`);
}

function stringId(value: unknown, field: string): string {
  if (typeof value === "string" && value.length > 0 && value.length <= 256) return value;
  throw new MaxUpdateFormatError(`Invalid ${field}`);
}

export function parseMaxUpdate(payload: Record<string, any>): MaxUpdateContext {
  const type = payload.update_type;
  if (type === "bot_started") {
    return {
      type,
      maxUserId: id(payload.user?.user_id, "user_id"),
      chatId: id(payload.chat_id, "chat_id"),
      chatType: "dialog",
      text: "/start",
      messageId: null,
      callbackId: null,
      callbackPayload: "",
      fromBot: payload.user?.is_bot === true,
      referrer: parseMaxReferrer(payload.payload),
    };
  }

  if (type === "message_created") {
    const message = payload.message;
    return {
      type,
      maxUserId: id(message?.sender?.user_id, "user_id"),
      chatId: id(message?.recipient?.chat_id, "chat_id"),
      chatType: typeof message?.recipient?.chat_type === "string" ? message.recipient.chat_type : null,
      text: typeof message?.body?.text === "string" ? message.body.text : "",
      messageId: stringId(message?.body?.mid, "mid"),
      callbackId: null,
      callbackPayload: "",
      fromBot: message?.sender?.is_bot === true,
      referrer: null,
    };
  }

  if (type === "message_callback") {
    const callback = payload.callback;
    return {
      type,
      maxUserId: id(callback?.user?.user_id, "user_id"),
      chatId:
        payload.message?.recipient?.chat_id === undefined
          ? null
          : id(payload.message.recipient.chat_id, "chat_id"),
      chatType:
        typeof payload.message?.recipient?.chat_type === "string"
          ? payload.message.recipient.chat_type
          : null,
      text: "",
      messageId:
        typeof payload.message?.body?.mid === "string" ? payload.message.body.mid : null,
      callbackId: stringId(callback?.callback_id, "callback_id"),
      callbackPayload: typeof callback?.payload === "string" ? callback.payload : "",
      fromBot: callback?.user?.is_bot === true,
      referrer: null,
    };
  }

  throw new MaxUpdateFormatError("Unsupported update_type");
}
