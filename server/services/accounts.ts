/**
 * Account lifecycle: register, login, password change/reset, erasure, export.
 * Routes stay thin; every rule lives here so it can be tested without HTTP.
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { permissionsOf, requiresTwoFactor, type Grant, type Permission } from "@shared/permissions";
import {
  auditLogs,
  certificates,
  courseEnrollments,
  lessonProgress,
  moduleProgress,
  phoneOtps,
  pushDevices,
  quizAttempts,
  refreshTokens,
  twoFactorRecoveryCodes,
  users,
  type Role,
  type Trade,
} from "@shared/schema";
import {
  ageInYears,
  checkPassword,
  isValidEmail,
  isValidUsername,
  normalizeEmail,
  normalizePhone,
  normalizeUsername,
  PASSWORD_MIN_STAFF,
} from "@shared/validation";
import { config } from "../config";
import { db, type DbOrTx } from "../db";
import { AppError, err, isPgUniqueViolation } from "../errors";
import { logger } from "../logger";
import { hashPassword, verifyAgainstDummy, verifyPassword } from "../auth/password";
import { consentOutdated } from "../auth/consent";
import { createSession, revokeAllSessions, type SessionTokens } from "../auth/sessions";
import { generateResetCode, hashResetCode, safeEqualHex, signStepToken, verifyStepToken } from "../auth/tokens";
import { invalidateAuthUser } from "../auth/userCache";
import { auditEvent } from "./audit";
import { issueDay } from "./certificate";
import { isEmailConfigured, sendPasswordResetEmail } from "./email";

type UserRow = typeof users.$inferSelect;

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  preferredLang: "en" | "hi";
  avatarUrl: string | null;
  email: string | null;
  phoneNumber: string | null;
  /** The mobile number was confirmed with an SMS code: the person can sign in with codes sent to it. */
  phoneVerified: boolean;
  /** False for a learner who registered with a mobile number and has not chosen a password. */
  hasPassword: boolean;
  dateOfBirth: string | null;
  trade: Trade | null;
  experienceYears: number | null;
  city: string | null;
  district: string | null;
  /** Agreed to promotional messages (separately from training updates; can be withdrawn at any time). */
  marketingConsent: boolean;
  nominee: { name: string; relation: string | null; phone: string | null } | null;
  /** After a certificate was cancelled for malpractice: no assessments until then. */
  assessmentBarredUntil: Date | null;
  mustChangePassword: boolean;
  /** The learner has not accepted the current privacy notice and terms (CONSENT_VERSION) yet. */
  consentRequired: boolean;
  /** Staff: an authenticator app is set up. */
  twoFactorEnabled: boolean;
  /** Admin or Super Admin without an authenticator app: only setting one up is possible. */
  twoFactorSetupRequired: boolean;
  /** Staff: what the admin console may show (shared/permissions.ts). Empty for learners. */
  permissions: Partial<Record<Permission, Grant>>;
  createdAt: Date;
}

export function publicUser(u: UserRow): PublicUser {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    preferredLang: u.preferredLang,
    avatarUrl: u.avatarUrl,
    email: u.email,
    phoneNumber: u.phoneNumber,
    phoneVerified: u.phoneVerifiedAt !== null && u.phoneNumber !== null,
    hasPassword: u.passwordHash !== null,
    dateOfBirth: u.dateOfBirth,
    trade: (u.trade as Trade | null) ?? null,
    experienceYears: u.experienceYears,
    city: u.city,
    district: u.district,
    marketingConsent: u.marketingConsentAt !== null,
    nominee: u.nomineeName ? { name: u.nomineeName, relation: u.nomineeRelation, phone: u.nomineePhone } : null,
    assessmentBarredUntil: u.assessmentBarredUntil && u.assessmentBarredUntil > new Date() ? u.assessmentBarredUntil : null,
    mustChangePassword: u.mustChangePassword,
    consentRequired: consentOutdated(u),
    twoFactorEnabled: u.totpEnabledAt !== null,
    twoFactorSetupRequired: requiresTwoFactor(u.role) && u.totpEnabledAt === null,
    permissions: permissionsOf(u.role),
    createdAt: u.createdAt,
  };
}

/** When a one-time password issued now stops working. */
export function temporaryPasswordExpiry(from = Date.now()): Date {
  return new Date(from + config.auth.tempPasswordTtlHours * 3600_000);
}

const validationError = (field: string, message: string) =>
  new AppError("VALIDATION_ERROR", { details: { fields: { [field]: [message] } } });

const sha = (s: string) => createHash("sha256").update(s).digest();
const safeEqualText = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

export interface SessionMeta {
  userAgent?: string | null;
  /** For the audit entries of staff sign-ins. */
  ip?: string | null;
  requestId?: string | null;
}

export interface AuthResult extends SessionTokens {
  user: PublicUser;
}

/** The password was right, but the account also needs its authenticator code (POST /auth/login/2fa). */
export interface TwoFactorChallenge {
  twoFactorRequired: true;
  challengeToken: string;
  expiresInSeconds: number;
}

export const isChallenge = (r: AuthResult | TwoFactorChallenge): r is TwoFactorChallenge => "twoFactorRequired" in r;

// ─── fields shared by register / profile / admin ─────────────────────────────
export const blankToNull = (v: string | null | undefined): string | null => {
  if (v === undefined || v === null) return null;
  const t = v.trim();
  return t === "" ? null : t;
};

export function cleanUsername(raw: string): string {
  const username = normalizeUsername(raw);
  if (!isValidUsername(username)) {
    throw validationError("username", "Use 3–30 letters, numbers or underscores");
  }
  return username;
}

export function cleanEmail(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  const email = normalizeEmail(raw);
  if (!isValidEmail(email)) throw validationError("email", "Enter a valid email address");
  return email;
}

export function cleanPhone(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  const phone = normalizePhone(raw);
  if (!phone) throw err("PHONE_INVALID");
  return phone;
}

/**
 * A date of birth as YYYY-MM-DD. The Terms of Use (2.1) and the Privacy Policy allow only people aged 18
 * or more, so an age under 18 on today's date in India is refused (UNDER_18).
 */
export function cleanDateOfBirth(raw: string | null | undefined, opts: { required: boolean }): string | null {
  if (raw === undefined || raw === null || raw.trim() === "") {
    if (opts.required) throw err("DATE_OF_BIRTH_REQUIRED");
    return null;
  }
  const value = raw.trim();
  const age = ageInYears(value, issueDay(new Date()));
  if (age === null || age < 0 || age > 100) throw err("DATE_OF_BIRTH_INVALID");
  if (age < 18) throw err("UNDER_18");
  return value;
}

/** `role` is given for existing accounts: staff need a longer password than learners. */
export function assertPasswordAllowed(password: string, username?: string, role?: string): void {
  const staff = role !== undefined && role !== "worker";
  const problem = checkPassword(password, { username, staff });
  if (!problem) return;
  if (problem === "PASSWORD_TOO_SHORT" && staff) throw err(problem, { message: `Staff passwords need at least ${PASSWORD_MIN_STAFF} characters` });
  throw err(problem);
}

/** A short-lived proof that the signed-in person just confirmed it is them with an SMS code (POST /auth/otp/confirm). */
export function issueConfirmationToken(user: { id: string; tokenVersion: number }): string {
  return signStepToken("confirm", user.id, { tv: user.tokenVersion }, 300);
}

function confirmationValid(token: string | undefined, user: { id: string; tokenVersion: number }): boolean {
  if (!token) return false;
  const claims = verifyStepToken(token, "confirm");
  return !!claims && claims.sub === user.id && claims.tv === user.tokenVersion;
}

/**
 * The person proves it is them before a sensitive change: with their password, or (accounts that have a
 * verified mobile number, including those without a password) with a confirmation from an SMS code.
 */
export async function assertIdentityProof(
  user: Pick<UserRow, "id" | "tokenVersion" | "passwordHash">,
  proof: { password?: string; confirmationToken?: string },
  field = "currentPassword"
): Promise<void> {
  if (proof.confirmationToken !== undefined) {
    if (!confirmationValid(proof.confirmationToken, user)) throw err("CONFIRMATION_REQUIRED", { message: "Your confirmation has expired. Ask for a new SMS code." });
    return;
  }
  if (proof.password !== undefined) {
    if (!user.passwordHash) throw err("PASSWORD_NOT_SET");
    const { valid } = await verifyPassword(proof.password, user.passwordHash);
    if (!valid) throw err("CURRENT_PASSWORD_INCORRECT");
    return;
  }
  if (!user.passwordHash) throw err("CONFIRMATION_REQUIRED");
  throw validationError(field, "Enter your current password");
}

// ─── profile ─────────────────────────────────────────────────────────────────
export async function getAccount(userId: string): Promise<PublicUser> {
  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, userId), sql`${users.deletedAt} IS NULL`))
    .limit(1);
  if (!user) throw err("UNAUTHORIZED");
  return publicUser(user);
}

export interface ProfilePatch {
  displayName?: string;
  preferredLang?: "en" | "hi";
  /** `null` clears the value, `undefined` leaves it alone. A changed number is unverified until confirmed by SMS. */
  phoneNumber?: string | null;
  email?: string | null;
  dateOfBirth?: string | null;
  trade?: Trade | null;
  experienceYears?: number | null;
  city?: string | null;
  district?: string | null;
  marketingConsent?: boolean;
  nominee?: { name: string; relation?: string | null; phone?: string | null } | null;
  /** Required to set a new e-mail address (that address receives the password-reset codes): the password or an SMS confirmation. */
  currentPassword?: string;
  confirmationToken?: string;
}

export async function updateProfile(userId: string, patch: ProfilePatch): Promise<PublicUser> {
  const [current] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!current || current.deletedAt) throw err("UNAUTHORIZED");

  const set: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
  if (patch.displayName !== undefined) set.displayName = patch.displayName.trim();
  if (patch.preferredLang !== undefined) set.preferredLang = patch.preferredLang;
  if (patch.phoneNumber !== undefined) {
    set.phoneNumber = cleanPhone(patch.phoneNumber);
    // A number changed without an SMS code is not proved: it cannot be used to sign in until verified.
    if (set.phoneNumber !== current.phoneNumber) set.phoneVerifiedAt = null;
  }
  if (patch.email !== undefined) {
    const email = cleanEmail(patch.email);
    // Whoever controls the e-mail address can reset the password. Someone holding an unlocked
    // (often shared) phone must not be able to point it at their own address and take the account.
    if (email !== null && email !== current.email) {
      await assertIdentityProof(current, { password: patch.currentPassword, confirmationToken: patch.confirmationToken });
    }
    set.email = email;
  }
  if (patch.dateOfBirth !== undefined) set.dateOfBirth = cleanDateOfBirth(patch.dateOfBirth, { required: false });
  if (patch.trade !== undefined) set.trade = patch.trade;
  if (patch.experienceYears !== undefined) set.experienceYears = patch.experienceYears;
  if (patch.city !== undefined) set.city = blankToNull(patch.city);
  if (patch.district !== undefined) set.district = blankToNull(patch.district);
  if (patch.marketingConsent !== undefined) {
    set.marketingConsentAt = patch.marketingConsent ? (current.marketingConsentAt ?? new Date()) : null;
  }
  if (patch.nominee !== undefined) {
    set.nomineeName = patch.nominee ? patch.nominee.name.trim() : null;
    set.nomineeRelation = patch.nominee ? blankToNull(patch.nominee.relation) : null;
    set.nomineePhone = patch.nominee ? cleanPhone(patch.nominee.phone) : null;
  }

  let updated: UserRow | undefined;
  try {
    [updated] = await db.update(users).set(set).where(eq(users.id, userId)).returning();
  } catch (error) {
    if (isPgUniqueViolation(error, "email")) throw err("EMAIL_TAKEN");
    throw error;
  }
  if (!updated) throw err("UNAUTHORIZED");
  invalidateAuthUser(userId); // the cached display name is stale now
  if (patch.marketingConsent !== undefined && (current.marketingConsentAt !== null) !== patch.marketingConsent) {
    await auditEvent({ actor: { id: updated.id, username: updated.username }, action: patch.marketingConsent ? "consent.marketing_given" : "consent.marketing_withdrawn", target: { type: "user", id: updated.id } });
  }
  return publicUser(updated);
}

// ─── consent (privacy notice and terms) ──────────────────────────────────────
export async function acceptConsent(
  userId: string,
  input: { acceptTerms?: boolean; confirmAdult?: boolean; dateOfBirth?: string | null },
  context: { ip?: string | null; requestId?: string | null } = {}
): Promise<PublicUser> {
  if (!input.acceptTerms) throw err("CONSENT_REQUIRED");
  if (!input.confirmAdult) throw err("ADULT_CONFIRMATION_REQUIRED");
  const dateOfBirth = cleanDateOfBirth(input.dateOfBirth, { required: false });
  const [updated] = await db
    .update(users)
    .set({
      consentVersion: config.legal.consentVersion,
      consentAcceptedAt: new Date(),
      updatedAt: new Date(),
      ...(dateOfBirth ? { dateOfBirth } : {}),
    })
    .where(and(eq(users.id, userId), sql`${users.deletedAt} IS NULL`))
    .returning();
  if (!updated) throw err("UNAUTHORIZED");
  invalidateAuthUser(userId);
  // The users row keeps only the latest acceptance; the audit log keeps the history of versions accepted.
  await auditEvent({
    actor: { id: updated.id, username: updated.username },
    action: "consent.accepted",
    target: { type: "user", id: updated.id },
    metadata: { version: config.legal.consentVersion },
    ip: context.ip,
    requestId: context.requestId,
  });
  return publicUser(updated);
}

// ─── register ────────────────────────────────────────────────────────────────
export interface ProfileFields {
  dateOfBirth?: string | null;
  trade?: Trade | null;
  experienceYears?: number | null;
  city?: string | null;
  district?: string | null;
  marketingConsent?: boolean;
}

export interface RegisterInput extends ProfileFields {
  username: string;
  password: string;
  displayName: string;
  email?: string | null;
  phoneNumber?: string | null;
  preferredLang?: "en" | "hi";
  registrationCode?: string;
  acceptTerms?: boolean;
  confirmAdult?: boolean;
}

function assertRegistrationAllowed(input: { registrationCode?: string; acceptTerms?: boolean; confirmAdult?: boolean }): void {
  const { mode, code } = config.registration;
  if (mode === "closed") throw err("REGISTRATION_CLOSED");
  if (mode === "code" && !(input.registrationCode && code && safeEqualText(input.registrationCode, code))) {
    throw err("REGISTRATION_CODE_INVALID");
  }
  if (!input.acceptTerms) throw err("CONSENT_REQUIRED");
  if (!input.confirmAdult) throw err("ADULT_CONFIRMATION_REQUIRED");
}

function profileValues(input: ProfileFields) {
  const now = new Date();
  return {
    dateOfBirth: cleanDateOfBirth(input.dateOfBirth, { required: true }),
    trade: input.trade ?? null,
    experienceYears: input.experienceYears ?? null,
    city: blankToNull(input.city),
    district: blankToNull(input.district),
    marketingConsentAt: input.marketingConsent ? now : null,
    consentVersion: config.legal.consentVersion,
    consentAcceptedAt: now,
    lastLoginAt: now,
  };
}

async function recordRegistrationConsent(user: UserRow, meta: SessionMeta): Promise<void> {
  await auditEvent({
    actor: { id: user.id, username: user.username },
    action: "consent.accepted",
    target: { type: "user", id: user.id },
    metadata: { version: config.legal.consentVersion, at: "registration", marketing: user.marketingConsentAt !== null },
    ip: meta.ip,
    requestId: meta.requestId,
  });
}

export async function registerWorker(input: RegisterInput, meta: SessionMeta): Promise<AuthResult> {
  assertRegistrationAllowed(input);
  const username = cleanUsername(input.username);
  assertPasswordAllowed(input.password, username);
  const email = cleanEmail(input.email);
  const phone = cleanPhone(input.phoneNumber);
  const profile = profileValues(input);

  // Cheap uniqueness pre-check so a taken name does not cost a password hash;
  // the unique indexes remain the real guarantee (a lost race maps to the same errors).
  const [taken] = await db
    .select({ username: users.username, email: users.email })
    .from(users)
    .where(email ? sql`${users.username} = ${username} OR ${users.email} = ${email}` : eq(users.username, username))
    .limit(1);
  if (taken) throw err(taken.username === username ? "USERNAME_TAKEN" : "EMAIL_TAKEN");

  const passwordHash = await hashPassword(input.password);
  const [user] = await db
    .insert(users)
    .values({
      username,
      passwordHash,
      displayName: input.displayName.trim(),
      email,
      phoneNumber: phone,
      preferredLang: input.preferredLang ?? "en",
      role: "worker",
      ...profile,
    })
    .returning();

  await recordRegistrationConsent(user, meta);
  const tokens = await createSession(user, meta);
  return { user: publicUser(user), ...tokens };
}

/** A username for someone who registered with a mobile number and did not choose one (they can sign in with codes). */
async function freeUsername(dbc: DbOrTx = db): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const candidate = `fs_${generateResetCode(8).toLowerCase()}`;
    const [taken] = await dbc.select({ id: users.id }).from(users).where(eq(users.username, candidate)).limit(1);
    if (!taken) return candidate;
  }
  throw err("INTERNAL", { message: "Could not choose a username" });
}

export interface PhoneRegisterInput extends ProfileFields {
  registrationToken: string;
  displayName: string;
  preferredLang?: "en" | "hi";
  username?: string;
  password?: string;
  email?: string | null;
  registrationCode?: string;
  acceptTerms?: boolean;
  confirmAdult?: boolean;
}

/**
 * Registration with a mobile number that was just verified with an SMS code (the registration token
 * from POST /auth/otp/verify). Username and password are optional: such a learner signs in with codes.
 */
export async function registerWithPhone(input: PhoneRegisterInput, meta: SessionMeta): Promise<AuthResult> {
  const claims = verifyStepToken(input.registrationToken, "phone_reg");
  if (!claims) throw err("REGISTRATION_TOKEN_INVALID");
  const phone = claims.sub;
  assertRegistrationAllowed(input);
  const profile = profileValues(input);
  const email = cleanEmail(input.email);
  let username = input.username ? cleanUsername(input.username) : null;
  if (input.password !== undefined) assertPasswordAllowed(input.password, username ?? undefined);

  if (username) {
    const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.username, username)).limit(1);
    if (taken) throw err("USERNAME_TAKEN");
  }
  username ??= await freeUsername();
  const passwordHash = input.password !== undefined ? await hashPassword(input.password) : null;

  let user: UserRow;
  try {
    [user] = await db
      .insert(users)
      .values({
        username,
        passwordHash,
        displayName: input.displayName.trim(),
        email,
        phoneNumber: phone,
        phoneVerifiedAt: new Date(),
        preferredLang: input.preferredLang ?? "en",
        role: "worker",
        ...profile,
      })
      .returning();
  } catch (error) {
    if (isPgUniqueViolation(error, "users_verified_phone_key")) throw err("PHONE_TAKEN");
    if (isPgUniqueViolation(error, "email")) throw err("EMAIL_TAKEN");
    if (isPgUniqueViolation(error, "username")) throw err("USERNAME_TAKEN");
    throw error;
  }

  await recordRegistrationConsent(user, meta);
  const tokens = await createSession(user, meta);
  return { user: publicUser(user), ...tokens };
}

// ─── login ───────────────────────────────────────────────────────────────────
const CHALLENGE_TTL_SECONDS = 300;

async function finishSignIn(user: UserRow, meta: SessionMeta, extra: Partial<typeof users.$inferInsert> = {}, method = "password"): Promise<AuthResult> {
  const [updated] = await db
    .update(users)
    .set({ lastLoginAt: new Date(), ...extra })
    .where(eq(users.id, user.id))
    .returning();
  invalidateAuthUser(user.id);
  const tokens = await createSession(updated, meta);
  if (updated.role !== "worker") {
    await auditEvent({ actor: { id: updated.id, username: updated.username }, action: "staff.signed_in", target: { type: "user", id: updated.id }, metadata: { method }, ip: meta.ip, requestId: meta.requestId });
  }
  return { user: publicUser(updated), ...tokens };
}

export async function loginWithPassword(input: { username: string; password: string }, meta: SessionMeta): Promise<AuthResult | TwoFactorChallenge> {
  const username = normalizeUsername(input.username);
  const [user] = await db.select().from(users).where(eq(users.username, username)).limit(1);

  if (!user || user.deletedAt || !user.passwordHash) {
    await verifyAgainstDummy(input.password); // same cost as a real check: no username enumeration by timing
    throw err("INVALID_CREDENTIALS");
  }
  const staff = user.role !== "worker";
  const { valid, needsRehash } = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    // Guessing at a staff account is worth a line an administrator can see (Audit page).
    // Not awaited: the answer must not take longer for staff accounts than for learners.
    if (staff) {
      void auditEvent({ action: "staff.sign_in_failed", target: { type: "user", id: user.id }, metadata: { username: user.username }, ip: meta.ip, requestId: meta.requestId });
    }
    throw err("INVALID_CREDENTIALS");
  }
  // Only someone who knows the password learns that the account is disabled, or that the one-time password ran out.
  if (!user.isActive) throw err("ACCOUNT_DISABLED");
  const now = new Date();
  if (user.mustChangePassword && user.tempPasswordExpiresAt && user.tempPasswordExpiresAt <= now) throw err("TEMPORARY_PASSWORD_EXPIRED");

  const updates: Partial<typeof users.$inferInsert> = {};
  if (needsRehash) updates.passwordHash = await hashPassword(input.password);
  // A password that does not meet today's rule for this account (a shipped default, a very common one, the
  // username, or one shorter than the minimum — accounts from older versions, staff below 12 characters)
  // still works once, and must be replaced right away.
  const problem = checkPassword(input.password, { username, staff });
  if (problem && problem !== "PASSWORD_TOO_LONG") updates.mustChangePassword = true;

  // Staff with an authenticator app: the password alone opens nothing. The challenge proves the password
  // step for 5 minutes and dies with any password change or role change (token version).
  if (user.totpEnabledAt) {
    if (Object.keys(updates).length > 0) {
      await db.update(users).set(updates).where(eq(users.id, user.id));
      invalidateAuthUser(user.id);
    }
    return {
      twoFactorRequired: true,
      challengeToken: signStepToken("mfa", user.id, { tv: user.tokenVersion }, CHALLENGE_TTL_SECONDS),
      expiresInSeconds: CHALLENGE_TTL_SECONDS,
    };
  }
  // An Admin or Super Admin without one gets a session that can only set one up (middleware/auth.ts).
  return finishSignIn(user, meta, updates);
}

/** Second step of a staff sign-in: the challenge from the password step and an authenticator (or recovery) code. */
export async function completeTwoFactorLogin(
  input: { challengeToken: string; code: string },
  meta: SessionMeta,
  check: (user: UserRow, code: string) => Promise<"totp" | "recovery" | null>
): Promise<AuthResult> {
  const claims = verifyStepToken(input.challengeToken, "mfa");
  if (!claims) throw err("UNAUTHORIZED", { message: "This sign-in has expired. Enter your password again." });
  const [user] = await db.select().from(users).where(eq(users.id, claims.sub)).limit(1);
  if (!user || user.deletedAt || !user.isActive || user.tokenVersion !== claims.tv || !user.totpEnabledAt) {
    throw err("UNAUTHORIZED", { message: "This sign-in has expired. Enter your password again." });
  }
  const method = await check(user, input.code);
  if (!method) {
    void auditEvent({ action: "staff.two_factor_failed", target: { type: "user", id: user.id }, metadata: { username: user.username }, ip: meta.ip, requestId: meta.requestId });
    throw err("TWO_FACTOR_CODE_INVALID");
  }
  return finishSignIn(user, meta, {}, method === "recovery" ? "recovery_code" : "authenticator");
}

/**
 * Sign-in with a mobile number verified by an SMS code. Learners only (staff use password and
 * authenticator). An unused admin-issued one-time password is cancelled: the code proved the person.
 */
export async function loginWithVerifiedPhone(user: UserRow, meta: SessionMeta): Promise<AuthResult> {
  if (user.role !== "worker") throw err("STAFF_PASSWORD_ONLY");
  if (!user.isActive) throw err("ACCOUNT_DISABLED");
  const extra: Partial<typeof users.$inferInsert> = {};
  if (user.mustChangePassword) {
    Object.assign(extra, { mustChangePassword: false, tempPasswordExpiresAt: null, passwordHash: null });
  }
  return finishSignIn(user, meta, extra, "sms_code");
}

// ─── change password (knows the current one, or confirmed by SMS) ───────────
export async function changePassword(
  userId: string,
  input: { currentPassword?: string; confirmationToken?: string; newPassword: string },
  meta: SessionMeta
): Promise<AuthResult> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw err("UNAUTHORIZED");
  await assertIdentityProof(user, { password: input.currentPassword, confirmationToken: input.confirmationToken });
  assertPasswordAllowed(input.newPassword, user.username, user.role);
  if (input.currentPassword !== undefined && input.newPassword === input.currentPassword) {
    throw validationError("newPassword", "The new password must be different from the current one");
  }

  const passwordHash = await hashPassword(input.newPassword);
  const result = await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({
        passwordHash,
        mustChangePassword: false,
        tempPasswordExpiresAt: null,
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
        passwordResetAttempts: 0,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));
    // Every other device is signed out and every old access token dies; this device gets a fresh session.
    await revokeAllSessions(userId, tx);
    const [fresh] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
    const tokens = await createSession(fresh, meta, tx);
    return { user: publicUser(fresh), ...tokens };
  });
  // Again after the commit: a request in between could have cached the old token version.
  invalidateAuthUser(userId);
  return result;
}

// ─── forgot / reset (by e-mail code) ─────────────────────────────────────────
const RESET_TTL_MS = 30 * 60 * 1000;
const RESET_MAX_ATTEMPTS = 5;

export async function requestPasswordReset(rawEmail: string): Promise<void> {
  if (!isEmailConfigured()) throw err("EMAIL_RESET_UNAVAILABLE");
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) throw validationError("email", "Enter a valid email address");

  const [user] = await db
    .select({ id: users.id, displayName: users.displayName, isActive: users.isActive, deletedAt: users.deletedAt })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  // Same response whether or not the address is registered (no account enumeration).
  if (!user || !user.isActive || user.deletedAt) return;

  const code = generateResetCode();
  await db
    .update(users)
    .set({
      passwordResetTokenHash: hashResetCode(email, code),
      passwordResetExpiresAt: new Date(Date.now() + RESET_TTL_MS),
      passwordResetAttempts: 0,
    })
    .where(eq(users.id, user.id));

  // Not awaited: sending takes longer than "no such account", and the difference must not be observable.
  void sendPasswordResetEmail(email, code, user.displayName).catch((error) =>
    logger.error({ err: error }, "failed to send password reset email")
  );
}

export async function resetPasswordWithCode(input: { email: string; code: string; newPassword: string }): Promise<void> {
  const email = normalizeEmail(input.email);
  assertPasswordAllowed(input.newPassword); // policy errors are independent of the account

  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  const now = new Date();
  const usable =
    !!user &&
    user.isActive &&
    !user.deletedAt &&
    !!user.passwordResetTokenHash &&
    !!user.passwordResetExpiresAt &&
    user.passwordResetExpiresAt > now &&
    user.passwordResetAttempts < RESET_MAX_ATTEMPTS;
  if (!usable) throw err("RESET_CODE_INVALID");

  if (!safeEqualHex(user.passwordResetTokenHash!, hashResetCode(email, input.code))) {
    const [bumped] = await db
      .update(users)
      .set({ passwordResetAttempts: sql`${users.passwordResetAttempts} + 1` })
      .where(eq(users.id, user.id))
      .returning({ attempts: users.passwordResetAttempts });
    if (bumped && bumped.attempts >= RESET_MAX_ATTEMPTS) {
      // Too many wrong guesses: this code is burnt, a new one must be requested.
      await db.update(users).set({ passwordResetTokenHash: null, passwordResetExpiresAt: null }).where(eq(users.id, user.id));
    }
    throw err("RESET_CODE_INVALID");
  }
  // The code was right, so it is safe to apply the account-specific rule (staff need a longer password).
  assertPasswordAllowed(input.newPassword, user.username, user.role);

  const passwordHash = await hashPassword(input.newPassword);
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({
        passwordHash,
        mustChangePassword: false,
        tempPasswordExpiresAt: null,
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
        passwordResetAttempts: 0,
        updatedAt: now,
      })
      .where(eq(users.id, user.id));
    await revokeAllSessions(user.id, tx);
  });
  invalidateAuthUser(user.id); // after the commit (see changePassword)
}

// ─── admin-issued temporary passwords ────────────────────────────────────────
const TEMP_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";

/** Learners get a short one (it is read out in person or over the phone); staff accounts hold admin powers, so theirs is longer. */
export const LEARNER_TEMP_PASSWORD_LENGTH = 10;
export const STAFF_TEMP_PASSWORD_LENGTH = 16;

export function generateTemporaryPassword(length = LEARNER_TEMP_PASSWORD_LENGTH): string {
  return Array.from({ length }, () => TEMP_ALPHABET[randomInt(TEMP_ALPHABET.length)]).join("");
}

/**
 * Sets a one-time password, signs the user out everywhere and forces a change at next login. The
 * one-time password stops working after TEMP_PASSWORD_TTL_HOURS (default 72): one that was written
 * down or sent and never used must not stay a way into the account forever.
 */
export async function setTemporaryPassword(userId: string, dbc: DbOrTx = db, length = LEARNER_TEMP_PASSWORD_LENGTH): Promise<{ temporaryPassword: string; expiresAt: Date }> {
  const temporary = generateTemporaryPassword(length);
  const passwordHash = await hashPassword(temporary);
  const expiresAt = temporaryPasswordExpiry();
  await dbc
    .update(users)
    .set({
      passwordHash,
      mustChangePassword: true,
      tempPasswordExpiresAt: expiresAt,
      passwordResetTokenHash: null,
      passwordResetExpiresAt: null,
      passwordResetAttempts: 0,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
  await revokeAllSessions(userId, dbc);
  if (dbc === db) invalidateAuthUser(userId);
  return { temporaryPassword: temporary, expiresAt };
}

// ─── erasure and export (DPDP: right to erasure / access) ────────────────────
export async function countOtherActiveSuperAdmins(dbc: DbOrTx, exceptUserId: string): Promise<number> {
  const [row] = await dbc
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(and(eq(users.role, "super_admin"), eq(users.isActive, true), sql`${users.deletedAt} IS NULL`, ne(users.id, exceptUserId)));
  return row?.n ?? 0;
}

/** Serialises changes that could remove the last active Super Admin (demote, deactivate, erase). */
export async function lockAdmins(tx: DbOrTx): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('fastsewa:admins', 0))`);
}

export interface EraseOptions {
  /**
   * Keep the certificate records (name, course, trade, level, number, dates) so employers can still
   * verify them (Delete Your Account policy, section 3). Otherwise they are deleted and show "not found".
   */
  keepCertificates?: boolean;
}

/**
 * Erases a person: learning records, sessions, devices, codes and every profile detail are deleted; the
 * user row stays as an anonymous tombstone ("Deleted user") so audit-log entries and foreign keys remain
 * consistent. Callers decide whether the actor may do this (the user themself, or a Super Admin).
 */
export async function eraseAccount(userId: string, dbc: DbOrTx = db, options: EraseOptions = {}): Promise<{ certificatesKept: number }> {
  let certificatesKept = 0;
  const run = async (tx: DbOrTx) => {
    await lockAdmins(tx);
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw err("NOT_FOUND", { message: "User not found" });
    if (user.role === "super_admin" && user.isActive && (await countOtherActiveSuperAdmins(tx, userId)) === 0) throw err("LAST_ADMIN");

    await tx.delete(lessonProgress).where(eq(lessonProgress.userId, userId));
    await tx.delete(moduleProgress).where(eq(moduleProgress.userId, userId));
    await tx.delete(quizAttempts).where(eq(quizAttempts.userId, userId));
    await tx.delete(courseEnrollments).where(eq(courseEnrollments.userId, userId));
    if (options.keepCertificates) {
      // What the certificate states stays; the person's explanation in a cancellation notice does not.
      // Certificates from before names were copied onto them (3.0) would otherwise show "Deleted user".
      const kept = await tx
        .update(certificates)
        .set({
          learnerResponse: null,
          issuedName: sql`coalesce(${certificates.issuedName}, ${user.displayName})`,
          issuedCourseTitle: sql`coalesce(${certificates.issuedCourseTitle}, (SELECT c.title FROM courses c WHERE c.id = ${certificates.courseId}))`,
        })
        .where(eq(certificates.userId, userId))
        .returning({ id: certificates.id });
      certificatesKept = kept.length;
    } else {
      await tx.delete(certificates).where(eq(certificates.userId, userId));
    }
    await tx.delete(refreshTokens).where(eq(refreshTokens.userId, userId));
    await tx.delete(pushDevices).where(eq(pushDevices.userId, userId));
    await tx.delete(phoneOtps).where(eq(phoneOtps.userId, userId));
    await tx.delete(twoFactorRecoveryCodes).where(eq(twoFactorRecoveryCodes.userId, userId));
    // Audit entries stay (they describe what staff did), but the erased person's name and the
    // addresses they acted from (consent records, their own sign-ins as staff) must not.
    await tx.update(auditLogs).set({ actorUsername: null, ip: null }).where(eq(auditLogs.actorId, userId));

    await tx
      .update(users)
      .set({
        username: `deleted_${userId.replace(/-/g, "").slice(0, 16)}`,
        displayName: "Deleted user",
        email: null,
        phoneNumber: null,
        phoneVerifiedAt: null,
        avatarUrl: null,
        expoPushToken: null,
        passwordHash: null,
        dateOfBirth: null,
        trade: null,
        experienceYears: null,
        city: null,
        district: null,
        marketingConsentAt: null,
        nomineeName: null,
        nomineeRelation: null,
        nomineePhone: null,
        assessmentBarredUntil: null,
        totpSecret: null,
        totpEnabledAt: null,
        totpLastStep: null,
        totpPendingSecret: null,
        totpPendingAt: null,
        isActive: false,
        mustChangePassword: false,
        tempPasswordExpiresAt: null,
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
        consentVersion: null,
        consentAcceptedAt: null,
        deletedAt: new Date(),
        updatedAt: new Date(),
        tokenVersion: sql`${users.tokenVersion} + 1`,
      })
      .where(eq(users.id, userId));
  };

  if (dbc === db) await db.transaction(run);
  else await run(dbc);
  invalidateAuthUser(userId);
  return { certificatesKept };
}

/**
 * Who receives personal data, for the access request (Privacy Policy 5: "who we shared it with").
 * Only the services this deployment actually uses for this person are listed.
 */
function sharedWith(user: UserRow, hasPushDevice: boolean) {
  const list: { recipient: string; what: string; why: string }[] = [
    { recipient: "Hosting and database provider (data processor)", what: "Everything in this file", why: "To run the App" },
    { recipient: "Trainers and administrators of FastSewa", what: "Profile, learning records, certificates", why: "To train and certify you" },
    { recipient: "Anyone who has one of your certificate numbers", what: "Name, course, trade, level, issue date, validity", why: "So employers can check the certificate is genuine" },
  ];
  if (user.phoneVerifiedAt && config.sms.provider !== "none") list.push({ recipient: "SMS provider (data processor)", what: "Mobile number, one-time codes", why: "To sign you in and confirm requests" });
  if (hasPushDevice) list.push({ recipient: "Expo push service, then Google or Apple", what: "This phone's push address, notification text", why: "To send training notifications" });
  if (user.email && config.smtp) list.push({ recipient: "E-mail provider (data processor)", what: "E-mail address, password-reset codes", why: "To reset your password" });
  return list;
}

export async function exportAccount(userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw err("NOT_FOUND", { message: "User not found" });
  const [enrollments, lessons, modulesDone, attempts, certs, consents, devices, sessions] = await Promise.all([
    db.select().from(courseEnrollments).where(eq(courseEnrollments.userId, userId)),
    db.select().from(lessonProgress).where(eq(lessonProgress.userId, userId)),
    db.select().from(moduleProgress).where(eq(moduleProgress.userId, userId)),
    db.select().from(quizAttempts).where(eq(quizAttempts.userId, userId)),
    db
      .select({
        certificateNumber: certificates.certificateNumber,
        courseId: certificates.courseId,
        issuedName: certificates.issuedName,
        issuedCourseTitle: certificates.issuedCourseTitle,
        trade: certificates.trade,
        level: certificates.level,
        route: certificates.route,
        earnedAt: certificates.earnedAt,
        validUntil: certificates.validUntil,
        revokedAt: certificates.revokedAt,
        revokedReason: certificates.revokedReason,
        cancellationNoticeAt: certificates.cancellationNoticeAt,
        cancellationNoticeReason: certificates.cancellationNoticeReason,
        learnerResponse: certificates.learnerResponse,
      })
      .from(certificates)
      .where(eq(certificates.userId, userId)),
    // Every notice version accepted, not only the latest one kept on the account; marketing consent changes too.
    db
      .select({ action: auditLogs.action, version: sql<string | null>`${auditLogs.metadata}->>'version'`, at: auditLogs.createdAt })
      .from(auditLogs)
      .where(and(eq(auditLogs.actorId, userId), sql`${auditLogs.action} LIKE 'consent.%'`))
      .orderBy(auditLogs.createdAt),
    db
      .select({ platform: pushDevices.platform, registeredAt: pushDevices.createdAt, lastSeenAt: pushDevices.lastSeenAt, disabledAt: pushDevices.disabledAt })
      .from(pushDevices)
      .where(eq(pushDevices.userId, userId)),
    // Sign-ins that can still be used (never the token itself).
    db
      .select({ startedAt: refreshTokens.sessionStartedAt, lastUsedAt: refreshTokens.lastUsedAt, expiresAt: refreshTokens.expiresAt, device: refreshTokens.userAgent })
      .from(refreshTokens)
      .where(and(eq(refreshTokens.userId, userId), sql`${refreshTokens.revokedAt} IS NULL`, sql`${refreshTokens.rotatedAt} IS NULL`, sql`${refreshTokens.expiresAt} > now()`)),
  ]);
  return {
    exportedAt: new Date().toISOString(),
    profile: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      email: user.email,
      phoneNumber: user.phoneNumber,
      phoneVerified: user.phoneVerifiedAt !== null,
      role: user.role,
      preferredLanguage: user.preferredLang,
      dateOfBirth: user.dateOfBirth,
      trade: user.trade,
      experienceYears: user.experienceYears,
      city: user.city,
      district: user.district,
      nominee: user.nomineeName ? { name: user.nomineeName, relation: user.nomineeRelation, phone: user.nomineePhone } : null,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
      consent: { version: user.consentVersion, acceptedAt: user.consentAcceptedAt },
      marketingConsent: { given: user.marketingConsentAt !== null, at: user.marketingConsentAt },
      assessmentBarredUntil: user.assessmentBarredUntil,
    },
    sharedWith: sharedWith(user, devices.some((d) => !d.disabledAt)),
    consentHistory: consents,
    devices,
    sessions,
    enrollments,
    lessonProgress: lessons,
    moduleProgress: modulesDone,
    quizAttempts: attempts,
    certificates: certs,
  };
}
