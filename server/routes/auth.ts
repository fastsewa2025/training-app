import { Router, type Request } from "express";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { users } from "@shared/schema";
import { config } from "../config";
import { db } from "../db";
import { err, isPgUniqueViolation } from "../errors";
import { revokeAllSessions, revokeSessionByToken, rotateSession } from "../auth/sessions";
import { signStepToken } from "../auth/tokens";
import { invalidateAuthUser } from "../auth/userCache";
import { requireAuth } from "../middleware/auth";
import { applyLimiter, type Limiters } from "../middleware/rateLimit";
import {
  acceptConsent,
  assertIdentityProof,
  changePassword,
  completeTwoFactorLogin,
  eraseAccount,
  exportAccount,
  getAccount,
  issueConfirmationToken,
  loginWithPassword,
  loginWithVerifiedPhone,
  publicUser,
  registerWithPhone,
  registerWorker,
  requestPasswordReset,
  resetPasswordWithCode,
  updateProfile,
} from "../services/accounts";
import { audit } from "../services/audit";
import { registerPushToken, unregisterPushToken } from "../services/notification";
import { cleanOtpPhone, consumeOtp, sendOtp } from "../services/otp";
import { maskPhone } from "../services/sms";
import { beginTwoFactorSetup, checkSecondFactor, disableTwoFactor, enableTwoFactor, recoveryCodesLeft, regenerateRecoveryCodes } from "../services/twoFactor";
import { parse } from "../utils/validate";
import {
  changePasswordBody,
  consentBody,
  deleteAccountBody,
  forgotPasswordBody,
  loginBody,
  loginTwoFactorBody,
  logoutBody,
  otpRequestBody,
  otpVerifyBody,
  phoneRegisterBody,
  pushTokenBody,
  refreshBody,
  registerBody,
  resetPasswordBody,
  twoFactorCodeBody,
  twoFactorSetupBody,
  updateProfileBody,
} from "../validators";

const meta = (req: Request) => ({ userAgent: req.get("user-agent"), ip: req.ip ?? null, requestId: req.id });

/** The live account behind a verified mobile number (one per number: users_verified_phone_key). */
async function accountByVerifiedPhone(phone: string) {
  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.phoneNumber, phone), isNotNull(users.phoneVerifiedAt), isNull(users.deletedAt)))
    .limit(1);
  return user ?? null;
}

const REGISTRATION_TOKEN_SECONDS = 15 * 60;
/** What an app from before 4.0 shows when it tries to register (it cannot send a date of birth). */
export const OLD_APP_REGISTER = "Update the FastSewa app from the Play Store to register: this version cannot record your date of birth.";

export function authRoutes(l: Limiters): Router {
  const r = Router();

  // ─── anonymous ─────────────────────────────────────────────────────────────
  r.post("/register", l.anonymous, l.register, async (req, res) => {
    const body = parse(registerBody, req.body);
    // Apps before 4.0 have no date-of-birth field (Terms 2.1), so they never send the key. They show a
    // server field message under the field it names: put "update the app" under "I am 18 or older"
    // instead of an "Enter your date of birth" the learner has nowhere to type.
    if (body.dateOfBirth === undefined) throw err("VALIDATION_ERROR", { message: OLD_APP_REGISTER, details: { fields: { confirmAdult: [OLD_APP_REGISTER] } } });
    res.status(201).json(await registerWorker(body, meta(req)));
  });

  /**
   * Username and password. Learners and staff without an authenticator app get a session; staff with
   * one get `{ twoFactorRequired, challengeToken }` and finish at /login/2fa.
   */
  r.post("/login", l.anonymous, l.loginByIp, l.loginByUser, async (req, res) => {
    const body = parse(loginBody, req.body);
    res.json(await loginWithPassword(body, meta(req)));
  });

  r.post("/login/2fa", l.anonymous, l.twoFactor, async (req, res) => {
    const body = parse(loginTwoFactorBody, req.body);
    res.json(await completeTwoFactorLogin(body, meta(req), checkSecondFactor));
  });

  /**
   * "Continue with your mobile number": sends a code for signing in, or for registering when no account
   * uses the number. Staff accounts are refused (they sign in with password and authenticator).
   */
  r.post("/otp/request", l.anonymous, l.otpRequest, async (req, res) => {
    const phone = cleanOtpPhone(parse(otpRequestBody, req.body).phone);
    const existing = await accountByVerifiedPhone(phone);
    if (existing && existing.role !== "worker") throw err("STAFF_PASSWORD_ONLY");
    if (existing && !existing.isActive) throw err("ACCOUNT_DISABLED");
    if (!existing && config.registration.mode === "closed") throw err("PHONE_NOT_REGISTERED");
    // Whether the number has an account is only told after the code proves the person holds the number.
    res.json(await sendOtp(phone, "sign_in", { ip: req.ip ?? null }));
  });

  /** The code was right: a session for the account using the number, or a token to register with it. */
  r.post("/otp/verify", l.anonymous, l.otpVerify, async (req, res) => {
    const body = parse(otpVerifyBody, req.body);
    const otp = await consumeOtp(body.requestId, body.code, { purpose: "sign_in" });
    const existing = await accountByVerifiedPhone(otp.phone);
    if (existing) {
      res.json({ status: "signed_in", ...(await loginWithVerifiedPhone(existing, meta(req))) });
      return;
    }
    if (config.registration.mode === "closed") throw err("REGISTRATION_CLOSED");
    // An account may carry this number without having verified it (typed in at registration or by staff):
    // the app then offers to sign in to that account instead of opening a second one.
    const [unverified] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.phoneNumber, otp.phone), eq(users.role, "worker"), isNull(users.phoneVerifiedAt), isNull(users.deletedAt)))
      .limit(1);
    res.json({
      status: "register",
      registrationToken: signStepToken("phone_reg", otp.phone, {}, REGISTRATION_TOKEN_SECONDS),
      expiresInSeconds: REGISTRATION_TOKEN_SECONDS,
      maskedPhone: maskPhone(otp.phone),
      accountWithUnverifiedNumber: unverified !== undefined,
      registrationCodeRequired: config.registration.mode === "code",
    });
  });

  r.post("/register/phone", l.anonymous, l.register, async (req, res) => {
    const body = parse(phoneRegisterBody, req.body);
    res.status(201).json(await registerWithPhone(body, meta(req)));
  });

  // Only its own budget: a site's phones all refresh at shift start, and the general anonymous budget
  // (sized for sign-in screens) used to refuse the 241st phone behind one address within a minute.
  r.post("/refresh", l.refresh, async (req, res) => {
    const body = parse(refreshBody, req.body);
    const { tokens } = await rotateSession(body.refreshToken, meta(req));
    res.json(tokens);
  });

  /**
   * Works without a valid access token on purpose: a client whose access token
   * has expired must still be able to end its session. Possession of the
   * refresh token is the credential. Always answers 200 (idempotent).
   */
  r.post("/logout", l.anonymous, async (req, res) => {
    const body = parse(logoutBody, req.body ?? {});
    await revokeSessionByToken(body.refreshToken);
    res.json({ message: "Logged out" });
  });

  r.post("/forgot-password", l.anonymous, l.forgotByIp, l.forgotByEmail, async (req, res) => {
    const body = parse(forgotPasswordBody, req.body);
    await requestPasswordReset(body.email);
    // Identical answer whether or not the address is registered.
    res.json({ message: "If that email is registered, a reset code has been sent." });
  });

  r.post("/reset-password", l.anonymous, l.resetByIp, async (req, res) => {
    const body = parse(resetPasswordBody, req.body);
    await resetPasswordWithCode(body);
    res.json({ message: "Password reset successful. Please log in again." });
  });

  // ─── signed in ─────────────────────────────────────────────────────────────
  r.use(requireAuth, l.authenticated);

  r.get("/me", async (req, res) => {
    res.json(await getAccount(req.user!.id));
  });

  r.patch("/me", async (req, res) => {
    const body = parse(updateProfileBody, req.body);
    // A request that carries a proof of identity is a password check: the same small budget as changing it.
    if (body.currentPassword !== undefined || body.confirmationToken !== undefined) await applyLimiter(l.sensitiveAccount, req, res);
    res.json(await updateProfile(req.user!.id, body));
  });

  /** The learner accepts the privacy notice and terms the deployment currently shows (CONSENT_VERSION). */
  r.post("/consent", async (req, res) => {
    const body = parse(consentBody, req.body);
    res.json(await acceptConsent(req.user!.id, body, { ip: req.ip ?? null, requestId: req.id }));
  });

  r.post("/change-password", l.sensitiveAccount, async (req, res) => {
    const body = parse(changePasswordBody, req.body);
    // Every other device is signed out; this one receives a fresh session so the user is not kicked out.
    res.json(await changePassword(req.user!.id, body, meta(req)));
  });

  r.post("/logout-all", async (req, res) => {
    await revokeAllSessions(req.user!.id);
    res.json({ message: "Signed out on all devices" });
  });

  r.post("/push-token", async (req, res) => {
    const body = parse(pushTokenBody, req.body);
    await registerPushToken(req.user!.id, body.token, body.platform);
    res.json({ message: "Registered" });
  });

  r.delete("/push-token", async (req, res) => {
    const body = parse(pushTokenBody.pick({ token: true }), { token: req.body?.token ?? req.query.token });
    await unregisterPushToken(req.user!.id, body.token);
    res.json({ message: "Removed" });
  });

  // ─── two-step sign-in (staff) ──────────────────────────────────────────────
  r.get("/2fa", async (req, res) => {
    const me = await getAccount(req.user!.id);
    res.json({ enabled: me.twoFactorEnabled, required: me.twoFactorSetupRequired || (me.twoFactorEnabled && ["super_admin", "admin"].includes(me.role)), recoveryCodesLeft: me.twoFactorEnabled ? await recoveryCodesLeft(me.id) : 0 });
  });

  r.post("/2fa/setup", l.sensitiveAccount, async (req, res) => {
    const body = parse(twoFactorSetupBody, req.body ?? {});
    res.json(await beginTwoFactorSetup(req.user!.id, body.currentCode));
  });

  /** Turns it on: answers with a fresh session for this device and the recovery codes (shown once). */
  r.post("/2fa/enable", l.sensitiveAccount, async (req, res) => {
    const body = parse(twoFactorCodeBody, req.body);
    res.json(await enableTwoFactor(req.user!.id, body.code, meta(req)));
  });

  r.post("/2fa/recovery-codes", l.sensitiveAccount, async (req, res) => {
    const body = parse(twoFactorCodeBody, req.body);
    res.json({ recoveryCodes: await regenerateRecoveryCodes(req.user!.id, body.code) });
  });

  r.delete("/2fa", l.sensitiveAccount, async (req, res) => {
    const body = parse(twoFactorCodeBody, req.body);
    await disableTwoFactor(req.user!.id, body.code);
    res.json({ message: "Two-step sign-in is off" });
  });

  // ─── mobile number (learners) ──────────────────────────────────────────────
  const learnerOnly = (req: Request) => {
    if (req.user!.role !== "worker") throw err("STAFF_PASSWORD_ONLY");
  };

  /** Adds or changes the learner's mobile number: a code goes to the new number. */
  r.post("/phone/request", l.sensitiveAccount, l.otpRequest, async (req, res) => {
    learnerOnly(req);
    const phone = cleanOtpPhone(parse(otpRequestBody, req.body).phone);
    const owner = await accountByVerifiedPhone(phone);
    if (owner && owner.id !== req.user!.id) throw err("PHONE_TAKEN");
    res.json(await sendOtp(phone, "verify_phone", { userId: req.user!.id, ip: req.ip ?? null }));
  });

  r.post("/phone/verify", l.otpVerify, async (req, res) => {
    learnerOnly(req);
    const body = parse(otpVerifyBody, req.body);
    const otp = await consumeOtp(body.requestId, body.code, { purpose: "verify_phone", userId: req.user!.id });
    try {
      const [updated] = await db
        .update(users)
        .set({ phoneNumber: otp.phone, phoneVerifiedAt: new Date(), updatedAt: new Date() })
        .where(eq(users.id, req.user!.id))
        .returning();
      invalidateAuthUser(req.user!.id);
      res.json(publicUser(updated));
    } catch (error) {
      if (isPgUniqueViolation(error, "users_verified_phone_key")) throw err("PHONE_TAKEN");
      throw error;
    }
  });

  /** A code to the learner's own verified number, to confirm a sensitive step (deleting the account, setting a password). */
  r.post("/otp/confirm/request", l.sensitiveAccount, async (req, res) => {
    learnerOnly(req);
    const [me] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
    if (!me?.phoneNumber || !me.phoneVerifiedAt) throw err("PHONE_NOT_VERIFIED");
    res.json(await sendOtp(me.phoneNumber, "confirm", { userId: me.id, ip: req.ip ?? null }));
  });

  r.post("/otp/confirm", l.otpVerify, async (req, res) => {
    learnerOnly(req);
    const body = parse(otpVerifyBody, req.body);
    await consumeOtp(body.requestId, body.code, { purpose: "confirm", userId: req.user!.id });
    const [me] = await db.select({ id: users.id, tokenVersion: users.tokenVersion }).from(users).where(eq(users.id, req.user!.id)).limit(1);
    res.json({ confirmationToken: issueConfirmationToken(me), expiresInSeconds: 300 });
  });

  // ─── rights over one's data (DPDP) ─────────────────────────────────────────
  /** Right of access: everything the app holds about the signed-in person, and who receives it. */
  r.get("/me/export", l.sensitiveAccount, async (req, res) => {
    const data = await exportAccount(req.user!.id);
    res.set("Content-Disposition", 'attachment; filename="fastsewa-my-data.json"');
    res.json(data);
  });

  /**
   * Right to erasure. Needs the password, or a confirmation from an SMS code (the Delete Account policy:
   * "confirm with the OTP sent to your registered mobile number"), so a stolen unlocked phone cannot wipe
   * an account. The learner chooses whether their certificates stay verifiable.
   */
  r.delete("/me", l.sensitiveAccount, async (req, res) => {
    const body = parse(deleteAccountBody, req.body ?? {});
    const [row] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
    if (!row) throw err("UNAUTHORIZED");
    await assertIdentityProof(row, { password: body.password, confirmationToken: body.confirmationToken }, "password");

    const userId = req.user!.id;
    const { certificatesKept } = await eraseAccount(userId, undefined, { keepCertificates: body.keepCertificates === true });
    // No username in the entry: the person asked to be forgotten.
    await audit(null, "account.erased", { type: "user", id: userId }, { by: "self", certificatesKept });
    res.json({ message: "Your account and learning records have been deleted.", certificatesKept });
  });

  return r;
}
