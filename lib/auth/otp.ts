import crypto from "node:crypto";
import { createUser, findUserByEmail, type AppUser } from "@/lib/auth/user-store";
import { getRedisClient } from "@/lib/redis";

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const CODE_REGEX = /^\d{6}$/;
export const OTP_TTL_SECONDS = 300;
export const RESEND_COOLDOWN_SECONDS = 60;

const MAX_FAILED_ATTEMPTS = 10;

function keys(email: string): [string, string, string] {
  return [`otp:${email}`, `otp-sent:${email}`, `otp-attempts:${email}`];
}

function requireRedis() {
  const redis = getRedisClient();
  if (!redis) throw new Error("Redis is not configured for OTP");
  return redis;
}

export function normalizeEmail(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

export async function issueOtpCode(email: string): Promise<string | null> {
  const normalized = normalizeEmail(email);
  const redis = requireRedis();
  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  const issued = await redis.eval(
    `if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
     redis.call('SET', KEYS[2], '1', 'EX', ARGV[2])
     redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3])
     redis.call('DEL', KEYS[3])
     return 1`,
    3,
    ...keys(normalized),
    code,
    RESEND_COOLDOWN_SECONDS,
    OTP_TTL_SECONDS,
  );
  return Number(issued) === 1 ? code : null;
}

export async function cancelIssuedOtpCode(email: string, code: string): Promise<void> {
  const redis = requireRedis();
  await redis.eval(
    `if redis.call('GET', KEYS[1]) == ARGV[1] then
       redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
       return 1
     end
     return 0`,
    3,
    ...keys(email),
    code,
  );
}

export async function verifyOtpCode(email: string, code: string): Promise<boolean> {
  if (!CODE_REGEX.test(code)) return false;
  const redis = requireRedis();
  const result = await redis.eval(
    `local stored = redis.call('GET', KEYS[1])
     if not stored then return 0 end
     if stored == ARGV[1] then
       redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
       return 1
     end
     local attempts = redis.call('INCR', KEYS[3])
     if attempts == 1 then redis.call('EXPIRE', KEYS[3], ARGV[2]) end
     if attempts >= tonumber(ARGV[3]) then
       redis.call('DEL', KEYS[1], KEYS[3])
     end
     return 0`,
    3,
    ...keys(email),
    code,
    OTP_TTL_SECONDS,
    MAX_FAILED_ATTEMPTS,
  );
  return Number(result) === 1;
}

export async function verifyOtpUser(email: string, code: string): Promise<AppUser | null> {
  const normalized = normalizeEmail(email);
  if (!EMAIL_REGEX.test(normalized) || !(await verifyOtpCode(normalized, code))) return null;

  let user = await findUserByEmail(normalized);
  if (!user) {
    const id = await createUser({ email: normalized });
    user = { id, email: normalized, created_at: Date.now() };
  }
  return user;
}
