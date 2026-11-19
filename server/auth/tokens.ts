/**
 * Token primitives.
 *
 *  - Access token: short-lived HS256 JWT. Pinned algorithm, issuer, audience
 *    and an explicit `typ` so a refresh/other token can never be replayed as
 *    one. `tv` is the user's token_version: bumping it in the database
 *    (password change, deactivation, role change) kills every outstanding
 *    access token immediately.
 *  - Refresh token: 256 random bits, opaque. Only its SHA-256 is stored.
 *  - Reset codes and signed download links use HMAC keys derived (HKDF) from
 *    the JWT secret, so a database leak alone does not allow offline guessing.
 */
import { createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { ROLES, type Role } from "@shared/schema";
import { config } from "../config";
import { err } from "../errors";

const ISSUER = "fastsewa-api";
const AUDIENCE = "fastsewa-app";

export interface AccessClaims {
  userId: string;
  role: Role;
  tokenVersion: number;
}

export function signAccessToken(user: { id: string; role: Role; tokenVersion: number }): {
  token: string;
  expiresInSeconds: number;
} {
  const token = jwt.sign({ typ: "access", role: user.role, tv: user.tokenVersion }, config.auth.jwtSecret, {
    algorithm: "HS256",
    subject: user.id,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: config.auth.accessTtlSeconds,
  });
  return { token, expiresInSeconds: config.auth.accessTtlSeconds };
}

export function verifyAccessToken(token: string): AccessClaims {
  // Current secret first, then any previous ones (secret rotation without logging everyone out).
  const secrets = [config.auth.jwtSecret, ...config.auth.jwtSecretsPrevious];
  let payload: JwtPayload | undefined;
  for (const secret of secrets) {
    try {
      const decoded = jwt.verify(token, secret, {
        algorithms: ["HS256"],
        issuer: ISSUER,
        audience: AUDIENCE,
      });
      if (typeof decoded === "string") throw err("UNAUTHORIZED");
      payload = decoded;
      break;
    } catch (error) {
      if ((error as Error).name === "TokenExpiredError") throw err("TOKEN_EXPIRED");
      // wrong signature / malformed / wrong issuer: try the next secret
    }
  }
  if (!payload) throw err("UNAUTHORIZED");

  const { sub, typ, role, tv } = payload as JwtPayload & { typ?: string; role?: string; tv?: number };
  if (typ !== "access" || typeof sub !== "string" || typeof tv !== "number" || !ROLES.includes(role as Role)) {
    throw err("UNAUTHORIZED");
  }
  return { userId: sub, role: role as Role, tokenVersion: tv };
}

// ─── Refresh tokens ──────────────────────────────────────────────────────────
export function generateRefreshToken(): string {
  return randomBytes(32).toString("base64url");
}

/** SHA-256 hex. Suitable for high-entropy random tokens (not for passwords). */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// ─── Derived HMAC keys ───────────────────────────────────────────────────────
const keyCache = new Map<string, Buffer>();
/** A 32-byte key for one purpose, derived (HKDF) from a JWT secret: the current one unless another is given. */
export function subKey(purpose: string, secret = config.auth.jwtSecret): Buffer {
  const cacheKey = `${purpose}\u0000${secret}`;
  let key = keyCache.get(cacheKey);
  if (!key) {
    key = Buffer.from(hkdfSync("sha256", secret, "fastsewa-api", `fastsewa:${purpose}`, 32));
    keyCache.set(cacheKey, key);
  }
  return key;
}

function hmacHex(purpose: string, data: string, secret?: string): string {
  return createHmac("sha256", subKey(purpose, secret)).update(data).digest("hex");
}

/** The HMAC under the current secret and every previous one: for long-lived hashes that must survive a secret rotation. */
function hmacHexAll(purpose: string, data: string): string[] {
  return [config.auth.jwtSecret, ...config.auth.jwtSecretsPrevious].map((secret) => hmacHex(purpose, data, secret));
}

export function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}

// ─── Password-reset codes ────────────────────────────────────────────────────
// No 0/O, 1/I/L: easy to read off a screen and type correctly.
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generateResetCode(length = 8): string {
  let code = "";
  for (let i = 0; i < length; i++) code += CODE_CHARS[randomInt(CODE_CHARS.length)];
  return code;
}

export function hashResetCode(email: string, code: string): string {
  return hmacHex("reset-code", `${email.toLowerCase()}:${code.trim().toUpperCase()}`);
}

// ─── Signed, expiring links (certificate PDF download from a browser) ────────
export function signLink(resource: string, ttlSeconds: number): { exp: number; sig: string } {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return { exp, sig: hmacHex("signed-link", `${resource}:${exp}`) };
}

export function verifyLink(resource: string, exp: unknown, sig: unknown): boolean {
  const expNum = Number(exp);
  if (!Number.isInteger(expNum) || typeof sig !== "string" || !/^[0-9a-f]{64}$/.test(sig)) return false;
  if (expNum < Math.floor(Date.now() / 1000)) return false;
  return safeEqualHex(hmacHex("signed-link", `${resource}:${expNum}`), sig);
}

// ─── One-time SMS codes and two-factor recovery codes ────────────────────────
/** HMAC of an SMS code, bound to its row: a database copy alone does not reveal or allow replaying codes. */
export function hashOtpCode(otpId: string, code: string): string {
  return hmacHex("sms-otp", `${otpId}:${code.trim()}`);
}

export const normalizeRecoveryCode = (code: string): string => code.replace(/[\s-]/g, "").toUpperCase();

export function hashRecoveryCode(userId: string, code: string): string {
  return hmacHex("2fa-recovery", `${userId}:${normalizeRecoveryCode(code)}`);
}

/** Every hash a stored recovery code may have been made with (current and previous JWT secrets). */
export function recoveryCodeCandidates(userId: string, code: string): string[] {
  return hmacHexAll("2fa-recovery", `${userId}:${normalizeRecoveryCode(code)}`);
}

// ─── Short-lived step tokens ─────────────────────────────────────────────────
/**
 * Signed proofs that one step of a longer flow happened, carried by the client to the next step:
 *  - "mfa": the password was right; the authenticator code is still needed (5 minutes);
 *  - "phone_reg": this mobile number was verified with an SMS code; registration may continue (15 minutes);
 *  - "confirm": the signed-in person confirmed it is them with an SMS code (5 minutes; account deletion and the like).
 * Their own audience, so none of them can ever be used as an access token (or as one another: `typ` is checked).
 */
export type StepTokenType = "mfa" | "phone_reg" | "confirm";
const STEP_AUDIENCE = "fastsewa-step";

export function signStepToken(typ: StepTokenType, subject: string, claims: Record<string, string | number>, ttlSeconds: number): string {
  return jwt.sign({ ...claims, typ }, config.auth.jwtSecret, {
    algorithm: "HS256",
    subject,
    issuer: ISSUER,
    audience: STEP_AUDIENCE,
    expiresIn: ttlSeconds,
    jwtid: randomBytes(9).toString("base64url"),
  });
}

/** The token's claims, or null when it is not a valid, unexpired token of that type. */
export function verifyStepToken(token: string, typ: StepTokenType): (JwtPayload & { sub: string }) | null {
  for (const secret of [config.auth.jwtSecret, ...config.auth.jwtSecretsPrevious]) {
    try {
      const decoded = jwt.verify(token, secret, { algorithms: ["HS256"], issuer: ISSUER, audience: STEP_AUDIENCE });
      if (typeof decoded === "string" || decoded.typ !== typ || typeof decoded.sub !== "string") return null;
      return decoded as JwtPayload & { sub: string };
    } catch (error) {
      if ((error as Error).name === "TokenExpiredError") return null;
    }
  }
  return null;
}
