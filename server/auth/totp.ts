/**
 * Time-based one-time passwords (RFC 6238: HMAC-SHA1, 30-second steps, 6 digits), the codes shown by
 * Google Authenticator, Microsoft Authenticator and similar apps. Written out here (it is short) so the
 * second factor of every admin account does not depend on another package.
 *
 * The shared secret is stored encrypted (AES-256-GCM) with a key derived from JWT_SECRET and bound to
 * the user's id, so a copy of the database alone neither reveals it nor lets one account's secret be
 * moved to another. After a JWT_SECRET rotation the previous secrets (JWT_SECRET_PREVIOUS) still open
 * it, and it is re-sealed with the new key the next time the person signs in.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "../config";
import { subKey } from "./tokens";

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const index = BASE32.indexOf(ch);
    if (index < 0) throw new Error("not base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 160 random bits, as authenticator apps expect. */
export const generateTotpSecret = (): string => base32Encode(randomBytes(20));

export const currentStep = (nowMs = Date.now()): number => Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);

/** RFC 4226 HOTP value for one counter. */
export function hotp(key: Buffer, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", key).update(message).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

export const totpCode = (secretBase32: string, step: number): string => hotp(base32Decode(secretBase32), step);

/**
 * The time step the code belongs to (the current one, or one either side for a phone clock that is a
 * little off), or null. A step at or before `afterStep` is refused: a code is never accepted twice.
 */
export function matchTotp(secretBase32: string, code: string, opts: { nowMs?: number; afterStep?: number | null; window?: number } = {}): number | null {
  const digits = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(digits)) return null;
  const key = base32Decode(secretBase32);
  const now = currentStep(opts.nowMs);
  const window = opts.window ?? 1;
  const given = Buffer.from(digits);
  for (let step = now - window; step <= now + window; step++) {
    if (opts.afterStep !== undefined && opts.afterStep !== null && step <= opts.afterStep) continue;
    if (timingSafeEqual(Buffer.from(hotp(key, step)), given)) return step;
  }
  return null;
}

/** The address an authenticator app reads from the QR code. */
export function otpauthUri(secretBase32: string, account: string, issuer = "FastSewa"): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({ secret: secretBase32, issuer, algorithm: "SHA1", digits: String(TOTP_DIGITS), period: String(TOTP_STEP_SECONDS) });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ─── storage ─────────────────────────────────────────────────────────────────
const PREFIX = "v1";

export function sealTotpSecret(userId: string, secretBase32: string, jwtSecret = config.auth.jwtSecret): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", subKey("totp-secret", jwtSecret), iv);
  cipher.setAAD(Buffer.from(userId));
  const body = Buffer.concat([cipher.update(secretBase32, "utf8"), cipher.final()]);
  return [PREFIX, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/** The secret, and whether it was sealed with an older JWT secret (then the caller re-seals it). Null if it cannot be opened. */
export function openTotpSecret(userId: string, sealed: string): { secret: string; stale: boolean } | null {
  const [prefix, iv, tag, body] = sealed.split(".");
  if (prefix !== PREFIX || !iv || !tag || !body) return null;
  const secrets = [config.auth.jwtSecret, ...config.auth.jwtSecretsPrevious];
  for (const [index, jwtSecret] of secrets.entries()) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", subKey("totp-secret", jwtSecret), Buffer.from(iv, "base64url"));
      decipher.setAAD(Buffer.from(userId));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      const secret = Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
      return { secret, stale: index > 0 };
    } catch {
      // wrong key: try the previous JWT secret
    }
  }
  return null;
}
