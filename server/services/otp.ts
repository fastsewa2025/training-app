/**
 * One-time codes sent by SMS (6 digits, 5 minutes, 5 tries), for:
 *
 *  - sign_in       a learner signs in, or starts registering, with a mobile number;
 *  - verify_phone  a signed-in learner adds or changes their number (only a verified number signs in);
 *  - confirm       a signed-in learner confirms a sensitive action (deleting the account, setting a password).
 *
 * Every code costs money and a stranger can ask for codes to any number, so sending is limited per number
 * (one a minute, 5 an hour, 10 a day, counted from the table so several API containers agree), per address
 * (RATE_LIMIT_OTP_PER_HOUR, generous: a crew registers together) and in total (SMS_DAILY_LIMIT a day), and
 * only to the countries in SMS_ALLOWED_COUNTRY_CODES (India by default).
 */
import { randomInt, randomUUID } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { phoneOtps, type PhoneOtp, type PhoneOtpPurpose } from "@shared/schema";
import { normalizePhone } from "@shared/validation";
import { config } from "../config";
import { db } from "../db";
import { err } from "../errors";
import { logger } from "../logger";
import { hashOtpCode, safeEqualHex } from "../auth/tokens";
import { maskPhone, sendOtpSms, smsAvailable } from "./sms";

export const OTP_TTL_SECONDS = 5 * 60;
export const OTP_RESEND_SECONDS = 60;
const OTP_MAX_ATTEMPTS = 5;
const PER_NUMBER_PER_HOUR = 5;
const PER_NUMBER_PER_DAY = 10;

/** A mobile number codes may be sent to (E.164), or PHONE_INVALID. */
export function cleanOtpPhone(raw: string): string {
  const phone = normalizePhone(raw);
  if (!phone) throw err("PHONE_INVALID");
  if (!config.sms.allowedCountryCodes.some((cc) => phone.startsWith(`+${cc}`))) {
    throw err("PHONE_INVALID", { message: "Codes can only be sent to mobile numbers of the countries this service supports" });
  }
  return phone;
}

async function assertCanSend(phone: string): Promise<void> {
  const [counts] = await db
    .select({
      hour: sql<number>`count(*) FILTER (WHERE ${phoneOtps.createdAt} > now() - interval '1 hour')::int`,
      day: sql<number>`count(*)::int`,
      lastAgo: sql<number | null>`extract(epoch FROM now() - max(${phoneOtps.createdAt}))::int`,
    })
    .from(phoneOtps)
    .where(and(eq(phoneOtps.phone, phone), gt(phoneOtps.createdAt, sql`now() - interval '1 day'`)));
  const tooSoon = counts.lastAgo !== null && counts.lastAgo < OTP_RESEND_SECONDS;
  if (tooSoon || counts.hour >= PER_NUMBER_PER_HOUR || counts.day >= PER_NUMBER_PER_DAY) {
    const retryAfter = tooSoon ? OTP_RESEND_SECONDS - (counts.lastAgo ?? 0) : counts.hour >= PER_NUMBER_PER_HOUR ? 3600 : 86_400;
    throw err("OTP_TOO_MANY_REQUESTS", { headers: { "Retry-After": String(retryAfter) }, details: { retryAfterSeconds: retryAfter } });
  }
  const [total] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(phoneOtps)
    .where(gt(phoneOtps.createdAt, sql`now() - interval '1 day'`));
  if (total.n >= config.sms.dailyLimit) {
    logger.error({ limit: config.sms.dailyLimit }, "SMS_DAILY_LIMIT reached: no more codes are sent today (raise it if this is real demand)");
    throw err("OTP_UNAVAILABLE", { message: "Codes by SMS are not available right now. Use your username and password, or try again later." });
  }
}

export interface OtpTicket {
  /** Sent back with the code (POST …/verify). */
  requestId: string;
  maskedPhone: string;
  expiresInSeconds: number;
  resendInSeconds: number;
}

/** Creates a code for `phone`, sends it and returns the ticket. Nothing is stored if the SMS cannot be sent. */
export async function sendOtp(phone: string, purpose: PhoneOtpPurpose, opts: { userId?: string | null; ip?: string | null } = {}): Promise<OtpTicket> {
  if (!smsAvailable()) throw err("OTP_UNAVAILABLE");
  await assertCanSend(phone);
  const id = randomUUID();
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.insert(phoneOtps).values({
    id,
    phone,
    purpose,
    userId: opts.userId ?? null,
    codeHash: hashOtpCode(id, code),
    expiresAt: new Date(Date.now() + OTP_TTL_SECONDS * 1000),
    ip: opts.ip ?? null,
  });
  try {
    await sendOtpSms(phone, code);
  } catch (error) {
    await db.delete(phoneOtps).where(eq(phoneOtps.id, id)); // not delivered: does not count against the limits
    throw error;
  }
  return { requestId: id, maskedPhone: maskPhone(phone), expiresInSeconds: OTP_TTL_SECONDS, resendInSeconds: OTP_RESEND_SECONDS };
}

/**
 * Uses up a code. `expect` pins what the code was for (the purpose, and the account for codes sent to a
 * signed-in person). A wrong code counts a try; after 5 the code is burnt.
 */
export async function consumeOtp(requestId: string, code: string, expect: { purpose: PhoneOtpPurpose; userId?: string }): Promise<PhoneOtp> {
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw err("OTP_EXPIRED");
  // The outcome is decided inside the transaction and thrown after it commits: a wrong try must be counted.
  type Outcome = { ok: false; error: "OTP_EXPIRED" | "OTP_INVALID"; attemptsLeft: number } | { ok: true; used: PhoneOtp };
  const outcome = await db.transaction(async (tx): Promise<Outcome> => {
    const [row] = await tx.select().from(phoneOtps).where(eq(phoneOtps.id, requestId)).for("update").limit(1);
    const usable =
      row &&
      row.purpose === expect.purpose &&
      (expect.userId === undefined || row.userId === expect.userId) &&
      !row.consumedAt &&
      row.expiresAt > new Date() &&
      row.attempts < OTP_MAX_ATTEMPTS;
    if (!usable) return { ok: false, error: "OTP_EXPIRED", attemptsLeft: 0 };
    if (!/^\d{6}$/.test(code.trim()) || !safeEqualHex(row.codeHash, hashOtpCode(row.id, code))) {
      const attempts = row.attempts + 1;
      await tx
        .update(phoneOtps)
        .set({ attempts, ...(attempts >= OTP_MAX_ATTEMPTS ? { consumedAt: new Date() } : {}) })
        .where(eq(phoneOtps.id, row.id));
      return { ok: false, error: attempts >= OTP_MAX_ATTEMPTS ? "OTP_EXPIRED" : "OTP_INVALID", attemptsLeft: Math.max(0, OTP_MAX_ATTEMPTS - attempts) };
    }
    const [used] = await tx.update(phoneOtps).set({ consumedAt: new Date() }).where(eq(phoneOtps.id, row.id)).returning();
    return { ok: true, used };
  });
  if (!outcome.ok) throw err(outcome.error, { details: { attemptsLeft: outcome.attemptsLeft } });
  return outcome.used;
}

/** Housekeeping: codes are kept one day (they limit how often a number can receive one), then deleted. */
export async function purgeOldOtps(): Promise<number> {
  const removed = await db
    .delete(phoneOtps)
    .where(sql`${phoneOtps.createdAt} < now() - interval '1 day'`)
    .returning({ id: phoneOtps.id });
  return removed.length;
}
