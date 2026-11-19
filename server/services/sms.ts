/**
 * Sends one-time codes by SMS. One function, four providers (SMS_PROVIDER):
 *
 *  - none     no SMS: the app offers usernames and passwords only (the default);
 *  - console  development and tests: the code goes to the log (and to `lastConsoleCode` for tests).
 *             Refused in production, where it would let anybody read sign-in codes from the log;
 *  - msg91    MSG91 "Send OTP" API v5 with our own code and a DLT-approved OTP template (MSG91_TEMPLATE_ID);
 *  - twilio   Twilio Messages API (the text must match the DLT template registered for India).
 *
 * Indian SMS needs the sender, the entity and every template registered on a DLT platform (TRAI rules)
 * before anything is delivered; the provider's console walks through it. The code itself is never logged
 * outside development, and the number only in masked form.
 */
import { config } from "../config";
import { err } from "../errors";
import { logger } from "../logger";

const TIMEOUT_MS = 8_000;

export const smsAvailable = (): boolean => config.sms.provider !== "none";

/** "+91XXXXXX3210": enough for a person to recognise their number, not enough to reveal it in a log or on screen. */
export function maskPhone(phone: string): string {
  return phone.length > 6 ? `${phone.slice(0, 3)}${"X".repeat(Math.max(0, phone.length - 7))}${phone.slice(-4)}` : "XXXX";
}

const consoleOutbox = new Map<string, string>();
/** Tests (and a developer's terminal) read the last code "sent" to a number by the console provider. */
export const lastConsoleCode = (phone: string): string | undefined => consoleOutbox.get(phone);

async function sendMsg91(phone: string, code: string): Promise<void> {
  const { authKey, templateId } = config.sms.msg91!;
  const url = new URL("https://control.msg91.com/api/v5/otp");
  url.searchParams.set("template_id", templateId);
  url.searchParams.set("mobile", phone.replace(/^\+/, "")); // international format without "+": 919876543210
  url.searchParams.set("otp", code);
  const res = await fetch(url, {
    method: "POST",
    headers: { authkey: authKey, "content-type": "application/json", accept: "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await res.json().catch(() => null)) as { type?: string; message?: string } | null;
  if (!res.ok || body?.type !== "success") {
    logger.error({ status: res.status, provider: "msg91", reply: body?.message, to: maskPhone(phone) }, "SMS provider refused the code");
    throw err("OTP_SEND_FAILED");
  }
}

async function sendTwilio(phone: string, text: string): Promise<void> {
  const { accountSid, authToken, from, messagingServiceSid } = config.sms.twilio!;
  const form = new URLSearchParams({ To: phone, Body: text });
  if (messagingServiceSid) form.set("MessagingServiceSid", messagingServiceSid);
  else form.set("From", from!);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: form.toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { code?: number; message?: string } | null;
    logger.error({ status: res.status, provider: "twilio", code: body?.code, reply: body?.message, to: maskPhone(phone) }, "SMS provider refused the code");
    throw err("OTP_SEND_FAILED");
  }
}

/** Sends `code` to `phone` (E.164). Throws OTP_UNAVAILABLE when SMS is off, OTP_SEND_FAILED when the provider refuses. */
export async function sendOtpSms(phone: string, code: string): Promise<void> {
  const text = config.sms.message.replaceAll("{code}", code);
  try {
    switch (config.sms.provider) {
      case "none":
        throw err("OTP_UNAVAILABLE");
      case "console":
        consoleOutbox.set(phone, code);
        if (!config.isTest) logger.warn({ to: phone, code }, "SMS code (SMS_PROVIDER=console: development only, nothing was sent)");
        return;
      case "msg91":
        return await sendMsg91(phone, code);
      case "twilio":
        return await sendTwilio(phone, text);
    }
  } catch (error) {
    if ((error as { code?: string }).code === "OTP_SEND_FAILED" || (error as { code?: string }).code === "OTP_UNAVAILABLE") throw error;
    // Network failure or timeout reaching the provider.
    logger.error({ err: error, provider: config.sms.provider, to: maskPhone(phone) }, "could not reach the SMS provider");
    throw err("OTP_SEND_FAILED", { cause: error });
  }
}
