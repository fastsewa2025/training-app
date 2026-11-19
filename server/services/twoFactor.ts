/**
 * Two-step sign-in for staff (an authenticator app). Required for Admin and Super Admin accounts (RBAC
 * key rule), available to Trainers and Support.
 *
 *  1. setup:   a new secret is kept as "pending" and shown once as a QR code (and as text);
 *  2. enable:  the first correct code turns it on, gives 10 one-time recovery codes, signs every other
 *              device out and opens a fresh session here;
 *  3. sign-in: password, then a code (POST /auth/login/2fa); a recovery code works once instead.
 *
 * A code is accepted once (time steps only move forward, recorded atomically). Lost phone: a recovery
 * code, a Super Admin's reset (Staff accounts), or `npm run create-admin -- --reset-2fa` on the server.
 */
import QRCode from "qrcode";
import { and, eq, inArray, isNull, or, lt, sql } from "drizzle-orm";
import { requiresTwoFactor } from "@shared/permissions";
import { twoFactorRecoveryCodes, users } from "@shared/schema";
import { db, type DbOrTx } from "../db";
import { err } from "../errors";
import { createSession, revokeAllSessions } from "../auth/sessions";
import { generateResetCode, hashRecoveryCode, normalizeRecoveryCode, recoveryCodeCandidates } from "../auth/tokens";
import { generateTotpSecret, matchTotp, openTotpSecret, otpauthUri, sealTotpSecret } from "../auth/totp";
import { invalidateAuthUser } from "../auth/userCache";
import { publicUser, type AuthResult, type SessionMeta } from "./accounts";
import { auditEvent } from "./audit";

type UserRow = typeof users.$inferSelect;

const RECOVERY_CODES = 10;
/** A secret shown for set-up must be confirmed within this time. */
const PENDING_TTL_MS = 15 * 60_000;

async function loadStaff(userId: string): Promise<UserRow> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user || user.deletedAt) throw err("UNAUTHORIZED");
  if (user.role === "worker") throw err("FORBIDDEN", { message: "Two-step sign-in with an authenticator app is for staff accounts" });
  return user;
}

export interface TwoFactorSetup {
  /** For typing into the app when the QR code cannot be scanned. */
  secret: string;
  otpauthUrl: string;
  /** The QR code as an SVG data: URL (the console's CSP allows data: images). */
  qrCode: string;
}

/**
 * Starts (or restarts) setting up an authenticator app. Someone who already has one must prove it with a
 * current code or a recovery code: this is how a staff member moves to a new phone.
 */
export async function beginTwoFactorSetup(userId: string, currentCode?: string): Promise<TwoFactorSetup> {
  const user = await loadStaff(userId);
  if (user.totpEnabledAt) {
    if (!currentCode || !(await checkSecondFactor(user, currentCode))) throw err("TWO_FACTOR_CODE_INVALID");
  }
  const secret = generateTotpSecret();
  await db
    .update(users)
    .set({ totpPendingSecret: sealTotpSecret(user.id, secret), totpPendingAt: new Date() })
    .where(eq(users.id, user.id));
  const otpauthUrl = otpauthUri(secret, user.username);
  const svg = await QRCode.toString(otpauthUrl, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return { secret, otpauthUrl, qrCode: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}` };
}

async function replaceRecoveryCodes(tx: DbOrTx, userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODES }, () => {
    const raw = generateResetCode(8);
    return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  });
  await tx.delete(twoFactorRecoveryCodes).where(eq(twoFactorRecoveryCodes.userId, userId));
  await tx.insert(twoFactorRecoveryCodes).values(codes.map((code) => ({ userId, codeHash: hashRecoveryCode(userId, code) })));
  return codes;
}

/** The first correct code from the newly scanned app turns two-step sign-in on. */
export async function enableTwoFactor(userId: string, code: string, meta: SessionMeta): Promise<AuthResult & { recoveryCodes: string[] }> {
  const user = await loadStaff(userId);
  if (!user.totpPendingSecret || !user.totpPendingAt || Date.now() - user.totpPendingAt.getTime() > PENDING_TTL_MS) {
    throw err("TWO_FACTOR_NOT_ENABLED", { message: "Start the set-up again: the QR code has expired" });
  }
  const opened = openTotpSecret(user.id, user.totpPendingSecret);
  const step = opened ? matchTotp(opened.secret, code) : null;
  if (!opened || step === null) throw err("TWO_FACTOR_CODE_INVALID");

  const replacing = user.totpEnabledAt !== null;
  const result = await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({
        totpSecret: sealTotpSecret(user.id, opened.secret),
        totpEnabledAt: new Date(),
        totpLastStep: step,
        totpPendingSecret: null,
        totpPendingAt: null,
        updatedAt: new Date(),
      })
      .where(eq(users.id, user.id));
    const recoveryCodes = await replaceRecoveryCodes(tx, user.id);
    // Sessions opened with the password alone end; this device continues with a fresh session.
    await revokeAllSessions(user.id, tx);
    const [fresh] = await tx.select().from(users).where(eq(users.id, user.id)).limit(1);
    const tokens = await createSession(fresh, meta, tx);
    return { user: publicUser(fresh), ...tokens, recoveryCodes };
  });
  invalidateAuthUser(user.id);
  await auditEvent({
    actor: { id: user.id, username: user.username },
    action: replacing ? "staff.two_factor_replaced" : "staff.two_factor_enabled",
    target: { type: "user", id: user.id },
    ip: meta.ip,
    requestId: meta.requestId,
  });
  return result;
}

/**
 * Checks a second factor: an authenticator code (never the same time step twice) or an unused
 * recovery code (used up by this call). Returns which one matched, or null.
 */
export async function checkSecondFactor(user: UserRow, code: string): Promise<"totp" | "recovery" | null> {
  if (!user.totpSecret) return null;
  const trimmed = code.trim();
  if (/^\d{6}$/.test(trimmed.replace(/\s/g, ""))) {
    const opened = openTotpSecret(user.id, user.totpSecret);
    if (!opened) return null;
    const step = matchTotp(opened.secret, trimmed, { afterStep: user.totpLastStep });
    if (step === null) return null;
    // Atomic: two requests with the same code cannot both pass.
    const [claimed] = await db
      .update(users)
      .set({ totpLastStep: step, ...(opened.stale ? { totpSecret: sealTotpSecret(user.id, opened.secret) } : {}) })
      .where(and(eq(users.id, user.id), or(isNull(users.totpLastStep), lt(users.totpLastStep, step))))
      .returning({ id: users.id });
    return claimed ? "totp" : null;
  }
  const normalized = normalizeRecoveryCode(trimmed);
  if (!/^[A-Z0-9]{8}$/.test(normalized)) return null;
  const [used] = await db
    .update(twoFactorRecoveryCodes)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(twoFactorRecoveryCodes.userId, user.id),
        isNull(twoFactorRecoveryCodes.usedAt),
        inArray(twoFactorRecoveryCodes.codeHash, recoveryCodeCandidates(user.id, normalized))
      )
    )
    .returning({ id: twoFactorRecoveryCodes.id });
  return used ? "recovery" : null;
}

export async function recoveryCodesLeft(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(twoFactorRecoveryCodes)
    .where(and(eq(twoFactorRecoveryCodes.userId, userId), isNull(twoFactorRecoveryCodes.usedAt)));
  return row?.n ?? 0;
}

/** New recovery codes (the old ones stop working); needs a current authenticator code. */
export async function regenerateRecoveryCodes(userId: string, code: string): Promise<string[]> {
  const user = await loadStaff(userId);
  if (!user.totpEnabledAt) throw err("TWO_FACTOR_NOT_ENABLED");
  if ((await checkSecondFactor(user, code)) !== "totp") throw err("TWO_FACTOR_CODE_INVALID");
  const codes = await db.transaction((tx) => replaceRecoveryCodes(tx, user.id));
  await auditEvent({ actor: { id: user.id, username: user.username }, action: "staff.recovery_codes_replaced", target: { type: "user", id: user.id } });
  return codes;
}

/** Trainers and Support may turn it off again (with a current code); Admin and Super Admin may not. */
export async function disableTwoFactor(userId: string, code: string): Promise<void> {
  const user = await loadStaff(userId);
  if (!user.totpEnabledAt) throw err("TWO_FACTOR_NOT_ENABLED");
  if (requiresTwoFactor(user.role)) throw err("TWO_FACTOR_REQUIRED_FOR_ROLE");
  if (!(await checkSecondFactor(user, code))) throw err("TWO_FACTOR_CODE_INVALID");
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, totpPendingSecret: null, totpPendingAt: null, updatedAt: new Date() })
      .where(eq(users.id, user.id));
    await tx.delete(twoFactorRecoveryCodes).where(eq(twoFactorRecoveryCodes.userId, user.id));
  });
  invalidateAuthUser(user.id);
  await auditEvent({ actor: { id: user.id, username: user.username }, action: "staff.two_factor_disabled", target: { type: "user", id: user.id } });
}
