/**
 * Release 4.0: the RBAC specification (four staff roles, trainers scoped to their own courses, two-step
 * sign-in for Admins and the Super Admin), sign-in with SMS codes, and the policies (age 18+,
 * certificates with trade, level and 3-year validity, cancellation notices, keeping certificates on
 * deletion, promotional consent, organisation settings, the published policy documents, retention).
 */
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { and, eq } from "drizzle-orm";
import { auditLogs, certificates, courses, phoneOtps, pushDevices, users } from "@shared/schema";
import { ageInYears } from "@shared/validation";
import { currentStep, generateTotpSecret, hotp, matchTotp, openTotpSecret, sealTotpSecret, totpCode } from "../auth/totp";
import { config } from "../config";
import { db, pool } from "../db";
import { certificateValidUntil } from "../services/progress";
import { runRetention } from "../services/retention";
import { lastConsoleCode, sendOtpSms } from "../services/sms";
import { clearSettingsCache } from "../services/settings";
import { Api, completeLesson, createCourse, createUser, newSession, resetDatabase, shutdown, signIn, startServer, totpNow, uniq, type CourseFixture, type Session, type TestServer } from "./helpers";

const V1 = "/api/v1";
let server: TestServer;
let api: Api;
let owner: Session;
let admin: Session;

before(async () => {
  await resetDatabase();
  server = await startServer();
  api = server.api;
  owner = await newSession(api, "super_admin");
  admin = await newSession(api, "admin");
});
after(async () => {
  await server.close();
  await shutdown();
});

let phoneSeq = 0;
/** A valid Indian mobile number no other test uses. */
const freshPhone = () => `+919${String(Date.now() % 1e6).padStart(6, "0")}${String(phoneSeq++ % 1000).padStart(3, "0")}`;

async function finishCourse(learner: Session, fixture: CourseFixture) {
  await api.post(`${V1}/courses/${fixture.courseId}/enroll`, {}, learner.token);
  for (const id of fixture.modules[0].lessonIds) await completeLesson(api, learner, id);
  const res = await api.post(`${V1}/quiz/${fixture.modules[0].quizId}/submit`, { answers: fixture.modules[0].answers }, learner.token);
  assert.equal(res.status, 200, res.text);
  return res.body.newCertificate as { id: string; certificateNumber: string };
}

// ─── RBAC ────────────────────────────────────────────────────────────────────
describe("trainers (RBAC: own courses and the learners enrolled in them)", () => {
  it("see only the learners of their own courses, and their certificates", async () => {
    const trainer = await newSession(api, "trainer");
    const mine = await createCourse({ trainerId: trainer.user.id });
    const theirs = await createCourse();
    const inMine = await newSession(api);
    const elsewhere = await newSession(api);
    await api.post(`${V1}/courses/${mine.courseId}/enroll`, {}, inMine.token);
    await api.post(`${V1}/courses/${theirs.courseId}/enroll`, {}, elsewhere.token);

    const list = await api.get(`${V1}/admin/workers?pageSize=100`, trainer.token);
    const ids = list.body.items.map((w: { id: string }) => w.id);
    assert.ok(ids.includes(inMine.user.id));
    assert.ok(!ids.includes(elsewhere.user.id), "a learner of someone else's course is not listed");
    assert.equal((await api.get(`${V1}/admin/workers/${elsewhere.user.id}`, trainer.token)).status, 404);
    const detail = await api.get(`${V1}/admin/workers/${inMine.user.id}`, trainer.token);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.user.nominee, null, "the nominee is for learner managers only");

    const dash = await api.get(`${V1}/admin/dashboard`, trainer.token);
    assert.equal(dash.status, 200);
    assert.equal(dash.body.totalWorkers, 1, "their own learners only");
  });

  it("edit their drafts, submit them for review, cannot publish, and cannot change a live course", async () => {
    const trainer = await newSession(api, "trainer");
    const created = await api.post(`${V1}/admin/courses`, { slug: uniq("t-"), title: "Bar Bending Basics", description: "Tying a bar cage the safe way.", category: "basics", difficulty: "beginner", trade: "bar_bending", level: "helper" }, trainer.token);
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as string;
    assert.equal(created.body.trainerId, trainer.user.id);
    assert.equal(created.body.trade, "bar_bending");

    const mod = await api.post(`${V1}/admin/courses/${id}/modules`, { title: "Module one" }, trainer.token);
    assert.equal(mod.status, 201, mod.text);
    assert.equal((await api.post(`${V1}/admin/modules/${mod.body.id}/lessons`, { title: "Reading", contentType: "text", content: "Hello" }, trainer.token)).status, 201);

    assert.equal((await api.patch(`${V1}/admin/courses/${id}/publish`, { published: true }, trainer.token)).status, 403, "trainers do not publish");
    const review = await api.post(`${V1}/admin/courses/${id}/submit-review`, {}, trainer.token);
    assert.equal(review.status, 200);
    assert.ok(review.body.reviewRequestedAt);

    const published = await api.patch(`${V1}/admin/courses/${id}/publish`, { published: true }, admin.token);
    assert.equal(published.status, 200, published.text);
    assert.equal(published.body.reviewRequestedAt, null, "publishing closes the review request");

    const locked = await api.put(`${V1}/admin/courses/${id}`, { title: "Changed while live" }, trainer.token);
    assert.equal(locked.body.code, "COURSE_LIVE_LOCKED");
    assert.equal((await api.post(`${V1}/admin/courses/${id}/modules`, { title: "More" }, trainer.token)).body.code, "COURSE_LIVE_LOCKED");
    assert.equal((await api.put(`${V1}/admin/courses/${id}`, { trainerId: null }, trainer.token)).status, 409, "and the course stays theirs (locked first)");

    const other = await newSession(api, "trainer");
    assert.equal((await api.put(`${V1}/admin/courses/${id}`, { title: "Not mine" }, other.token)).status, 404, "another trainer's course does not exist for them");
    assert.ok((await auditActions()).includes("course.review_requested"));
  });

  it("issue certificates for their own courses and enrolled learners only; administrators for anyone (RPL)", async () => {
    const trainer = await newSession(api, "trainer");
    const mine = await createCourse({ trainerId: trainer.user.id });
    const theirs = await createCourse();
    const learner = await newSession(api);
    const stranger = await newSession(api);
    await api.post(`${V1}/courses/${mine.courseId}/enroll`, {}, learner.token);

    assert.equal((await api.post(`${V1}/admin/certificates`, { learnerId: learner.user.id, courseId: theirs.courseId, route: "training" }, trainer.token)).status, 404);
    assert.equal((await api.post(`${V1}/admin/certificates`, { learnerId: stranger.user.id, courseId: mine.courseId, route: "training" }, trainer.token)).status, 404, "not enrolled with them");
    const issued = await api.post(`${V1}/admin/certificates`, { learnerId: learner.user.id, courseId: mine.courseId, route: "training" }, trainer.token);
    assert.equal(issued.status, 201, issued.text);
    assert.equal(issued.body.route, "training");
    assert.equal(issued.body.status, "valid");
    assert.equal((await api.post(`${V1}/admin/certificates`, { learnerId: learner.user.id, courseId: mine.courseId, route: "training" }, trainer.token)).body.code, "CERTIFICATE_EXISTS");

    const rpl = await api.post(`${V1}/admin/certificates`, { learnerId: stranger.user.id, courseId: theirs.courseId, route: "rpl" }, admin.token);
    assert.equal(rpl.status, 201, rpl.text);
    assert.equal(rpl.body.route, "rpl");
    assert.equal((await api.get(`${V1}/verify/${rpl.body.certificateNumber}`)).body.route, "rpl");
    assert.ok((await auditActions()).includes("certificate.issued"));
  });
});

describe("Super Admin rules", () => {
  it("reset another person's two-step sign-in; nobody else can", async () => {
    const victim = await createUser({ role: "admin" });
    await signIn(api, victim);
    assert.equal((await api.post(`${V1}/admin/staff/${victim.id}/reset-2fa`, {}, admin.token)).status, 403);
    assert.equal((await api.post(`${V1}/admin/staff/${victim.id}/reset-2fa`, {}, owner.token)).status, 200);
    const [row] = await db.select({ enabled: users.totpEnabledAt, secret: users.totpSecret }).from(users).where(eq(users.id, victim.id));
    assert.equal(row.enabled, null);
    assert.equal(row.secret, null);
    const again = await api.post(`${V1}/auth/login`, { username: victim.username, password: victim.password });
    assert.equal(again.status, 200);
    assert.equal(again.body.user.twoFactorSetupRequired, true, "an Admin must set it up again");
    assert.ok((await auditActions()).includes("staff.two_factor_reset"));
  });
});

// ─── two-step sign-in ────────────────────────────────────────────────────────
describe("two-step sign-in (TOTP, RFC 6238)", () => {
  it("computes the RFC 6238 test vectors (SHA-1, 6 digits)", () => {
    const key = Buffer.from("12345678901234567890");
    for (const [time, code] of [
      [59, "287082"],
      [1111111109, "081804"],
      [1234567890, "005924"],
      [2000000000, "279037"],
    ] as const) {
      assert.equal(hotp(key, Math.floor(time / 30)), code, `T=${time}`);
    }
  });

  it("keeps the secret encrypted, bound to its account", () => {
    const secret = generateTotpSecret();
    const sealed = sealTotpSecret("user-a", secret);
    assert.ok(!sealed.includes(secret));
    assert.equal(openTotpSecret("user-a", sealed)?.secret, secret);
    assert.equal(openTotpSecret("user-b", sealed), null, "a sealed secret copied to another account opens nothing");
  });

  it("accepts the step before and after (clock drift), and never the same step twice", () => {
    const secret = generateTotpSecret();
    const now = Date.now();
    const step = currentStep(now);
    assert.equal(matchTotp(secret, totpCode(secret, step - 1), { nowMs: now }), step - 1);
    assert.equal(matchTotp(secret, totpCode(secret, step + 1), { nowMs: now }), step + 1);
    assert.equal(matchTotp(secret, totpCode(secret, step - 2), { nowMs: now }), null);
    assert.equal(matchTotp(secret, totpCode(secret, step), { nowMs: now, afterStep: step }), null, "already used");
  });

  it("is required for an Admin: until it is set up only the setup works; then sign-in needs the code", async () => {
    const fresh = await createUser({ role: "admin", twoFactor: false });
    const login = await api.post(`${V1}/auth/login`, { username: fresh.username, password: fresh.password });
    assert.equal(login.status, 200);
    assert.equal(login.body.user.twoFactorSetupRequired, true);
    const token = login.body.accessToken as string;
    assert.equal((await api.get(`${V1}/admin/dashboard`, token)).body.code, "TWO_FACTOR_SETUP_REQUIRED");
    assert.equal((await api.get(`${V1}/auth/me`, token)).status, 200, "the console can still ask who is signed in");

    const setup = await api.post(`${V1}/auth/2fa/setup`, {}, token);
    assert.equal(setup.status, 200, setup.text);
    assert.match(setup.body.otpauthUrl, /^otpauth:\/\/totp\//);
    assert.match(setup.body.qrCode, /^data:image\/svg\+xml/);
    assert.equal((await api.post(`${V1}/auth/2fa/enable`, { code: "000000" }, token)).body.code, "TWO_FACTOR_CODE_INVALID");
    const enabled = await api.post(`${V1}/auth/2fa/enable`, { code: totpCode(setup.body.secret, currentStep()) }, token);
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.body.recoveryCodes.length, 10);
    assert.equal(enabled.body.user.twoFactorEnabled, true);
    assert.equal((await api.get(`${V1}/admin/dashboard`, enabled.body.accessToken)).status, 200);
    assert.equal((await api.delete(`${V1}/auth/2fa`, { code: "123456" }, enabled.body.accessToken)).body.code, "TWO_FACTOR_REQUIRED_FOR_ROLE");

    // The password alone now opens nothing.
    const challenge = await api.post(`${V1}/auth/login`, { username: fresh.username, password: fresh.password });
    assert.equal(challenge.body.twoFactorRequired, true);
    assert.equal(challenge.body.accessToken, undefined);
    assert.equal((await api.post(`${V1}/auth/login/2fa`, { challengeToken: challenge.body.challengeToken, code: "000000" })).body.code, "TWO_FACTOR_CODE_INVALID");

    // A recovery code works once.
    const recovery = enabled.body.recoveryCodes[0] as string;
    const viaRecovery = await api.post(`${V1}/auth/login/2fa`, { challengeToken: challenge.body.challengeToken, code: recovery.toLowerCase() });
    assert.equal(viaRecovery.status, 200, viaRecovery.text);
    const challenge2 = await api.post(`${V1}/auth/login`, { username: fresh.username, password: fresh.password });
    assert.equal((await api.post(`${V1}/auth/login/2fa`, { challengeToken: challenge2.body.challengeToken, code: recovery })).body.code, "TWO_FACTOR_CODE_INVALID", "used up");
  });

  it("refuses a code that was already accepted (replay)", async () => {
    const staff = await createUser({ role: "super_admin" });
    const code = await totpNow(staff); // also forgets earlier steps
    const first = await api.post(`${V1}/auth/login`, { username: staff.username, password: staff.password });
    assert.equal((await api.post(`${V1}/auth/login/2fa`, { challengeToken: first.body.challengeToken, code })).status, 200);
    const second = await api.post(`${V1}/auth/login`, { username: staff.username, password: staff.password });
    const replay = await api.post(`${V1}/auth/login/2fa`, { challengeToken: second.body.challengeToken, code });
    assert.equal(replay.body.code, "TWO_FACTOR_CODE_INVALID");
    assert.ok((await auditActions()).includes("staff.two_factor_failed"));
  });

  it("is optional for Support and Trainers", async () => {
    const helper = await newSession(api, "support");
    const me = await api.get(`${V1}/auth/me`, helper.token);
    assert.equal(me.body.twoFactorSetupRequired, false);
    assert.equal((await api.get(`${V1}/admin/dashboard`, helper.token)).status, 200);
  });
});

// ─── SMS codes ───────────────────────────────────────────────────────────────
describe("sign-in with an SMS code", () => {
  it("rejects a wrong code five times, then the code is burnt", async () => {
    const phone = freshPhone();
    const ticket = await api.post(`${V1}/auth/otp/request`, { phone });
    assert.equal(ticket.status, 200, ticket.text);
    assert.equal("registered" in ticket.body, false, "whether a number has an account is told only after the code");
    const real = lastConsoleCode(phone)!;
    const wrong = real === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) assert.equal((await api.post(`${V1}/auth/otp/verify`, { requestId: ticket.body.requestId, code: wrong })).body.code, "OTP_INVALID");
    assert.equal((await api.post(`${V1}/auth/otp/verify`, { requestId: ticket.body.requestId, code: wrong })).body.code, "OTP_EXPIRED", "the fifth wrong try burns it");
    assert.equal((await api.post(`${V1}/auth/otp/verify`, { requestId: ticket.body.requestId, code: real })).body.code, "OTP_EXPIRED");
  });

  it("waits a minute between codes to one number, and counts them per hour", async () => {
    const phone = freshPhone();
    assert.equal((await api.post(`${V1}/auth/otp/request`, { phone })).status, 200);
    const tooSoon = await api.post(`${V1}/auth/otp/request`, { phone });
    assert.equal(tooSoon.status, 429);
    assert.equal(tooSoon.body.code, "OTP_TOO_MANY_REQUESTS");
    // Five in the last hour: the sixth waits even after the minute.
    await pool.query(`UPDATE phone_otps SET created_at = now() - interval '10 minutes' WHERE phone = $1`, [phone]);
    for (let i = 0; i < 4; i++) await db.insert(phoneOtps).values({ phone, purpose: "sign_in", codeHash: "x", expiresAt: new Date(), createdAt: new Date(Date.now() - 20 * 60_000) });
    assert.equal((await api.post(`${V1}/auth/otp/request`, { phone })).body.code, "OTP_TOO_MANY_REQUESTS");
  });

  it("refuses staff numbers, numbers outside India, and does not register anyone under 18", async () => {
    const staffPhone = freshPhone();
    await createUser({ role: "trainer", phoneNumber: staffPhone, phoneVerified: true });
    assert.equal((await api.post(`${V1}/auth/otp/request`, { phone: staffPhone })).body.code, "STAFF_PASSWORD_ONLY");
    assert.equal((await api.post(`${V1}/auth/otp/request`, { phone: "+447700900123" })).status, 400);

    const phone = freshPhone();
    const ticket = await api.post(`${V1}/auth/otp/request`, { phone });
    const verified = await api.post(`${V1}/auth/otp/verify`, { requestId: ticket.body.requestId, code: lastConsoleCode(phone) });
    assert.equal(verified.body.status, "register");
    const young = new Date(Date.now() - 17 * 365.25 * 86_400_000).toISOString().slice(0, 10);
    const refused = await api.post(`${V1}/auth/register/phone`, { registrationToken: verified.body.registrationToken, displayName: "Young Person", dateOfBirth: young, acceptTerms: true, confirmAdult: true });
    assert.equal(refused.body.code, "UNDER_18");
    assert.equal((await api.post(`${V1}/auth/register/phone`, { registrationToken: "x".repeat(40), displayName: "Someone Else", dateOfBirth: "1990-01-01", acceptTerms: true, confirmAdult: true })).body.code, "REGISTRATION_TOKEN_INVALID");
  });

  it("lets a learner add a number, and one number belongs to one account", async () => {
    const phone = freshPhone();
    const first = await newSession(api);
    const ticket = await api.post(`${V1}/auth/phone/request`, { phone }, first.token);
    assert.equal(ticket.status, 200, ticket.text);
    const done = await api.post(`${V1}/auth/phone/verify`, { requestId: ticket.body.requestId, code: lastConsoleCode(phone) }, first.token);
    assert.equal(done.status, 200, done.text);
    assert.equal(done.body.phoneVerified, true);

    const second = await newSession(api);
    assert.equal((await api.post(`${V1}/auth/phone/request`, { phone }, second.token)).body.code, "PHONE_TAKEN");
    const staff = await newSession(api, "support");
    assert.equal((await api.post(`${V1}/auth/phone/request`, { phone: freshPhone() }, staff.token)).body.code, "STAFF_PASSWORD_ONLY");
  });

  it("confirms deleting an account without a password, and keeps the certificates when asked", async () => {
    const phone = freshPhone();
    const ticket = await api.post(`${V1}/auth/otp/request`, { phone });
    const verified = await api.post(`${V1}/auth/otp/verify`, { requestId: ticket.body.requestId, code: lastConsoleCode(phone) });
    const reg = await api.post(`${V1}/auth/register/phone`, { registrationToken: verified.body.registrationToken, displayName: "Kept Certificate", dateOfBirth: "1990-05-05", acceptTerms: true, confirmAdult: true });
    assert.equal(reg.status, 201, reg.text);
    const learner: Session = { token: reg.body.accessToken, refreshToken: reg.body.refreshToken, user: { id: reg.body.user.id, username: reg.body.user.username, password: "", role: "worker", displayName: "Kept Certificate", totpSecret: null } };
    const cert = await finishCourse(learner, await createCourse({ modules: 1 }));

    assert.equal((await api.delete(`${V1}/auth/me`, { password: "anything-at-all" }, learner.token)).body.code, "PASSWORD_NOT_SET");
    await pool.query(`UPDATE phone_otps SET created_at = now() - interval '2 minutes' WHERE phone = $1`, [phone]);
    const confirm = await api.post(`${V1}/auth/otp/confirm/request`, {}, learner.token);
    assert.equal(confirm.status, 200, confirm.text);
    const token = await api.post(`${V1}/auth/otp/confirm`, { requestId: confirm.body.requestId, code: lastConsoleCode(phone) }, learner.token);
    assert.equal(token.status, 200, token.text);
    const erased = await api.delete(`${V1}/auth/me`, { confirmationToken: token.body.confirmationToken, keepCertificates: true }, learner.token);
    assert.equal(erased.status, 200, erased.text);
    assert.equal(erased.body.certificatesKept, 1);

    const verify = await api.get(`${V1}/verify/${cert.certificateNumber}`);
    assert.equal(verify.status, 200, "an employer can still check it");
    assert.equal(verify.body.holderName, "Kept Certificate");
    const [row] = await db.select().from(users).where(eq(users.id, learner.user.id));
    assert.equal(row.phoneNumber, null);
    assert.equal(row.dateOfBirth, null);
  });
});

describe("SMS providers", () => {
  const saved = { provider: config.sms.provider, msg91: config.sms.msg91, twilio: config.sms.twilio };
  const realFetch = globalThis.fetch;
  afterEach(() => {
    config.sms.provider = saved.provider;
    config.sms.msg91 = saved.msg91;
    config.sms.twilio = saved.twilio;
    globalThis.fetch = realFetch;
  });

  it("MSG91: the OTP API with the DLT template, the auth key in a header, and its answer checked", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ type: "success", request_id: "x" }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    config.sms.provider = "msg91";
    config.sms.msg91 = { authKey: "key-123", templateId: "tmpl-9" };
    await sendOtpSms("+919876543210", "123456");
    const url = new URL(calls[0].url);
    assert.equal(url.origin + url.pathname, "https://control.msg91.com/api/v5/otp");
    assert.equal(url.searchParams.get("template_id"), "tmpl-9");
    assert.equal(url.searchParams.get("mobile"), "919876543210");
    assert.equal(url.searchParams.get("otp"), "123456");
    assert.equal((calls[0].init.headers as Record<string, string>).authkey, "key-123");

    globalThis.fetch = (async () => new Response(JSON.stringify({ type: "error", message: "Invalid template" }), { status: 200 })) as unknown as typeof fetch;
    await assert.rejects(sendOtpSms("+919876543210", "123456"), (e: { code?: string }) => e.code === "OTP_SEND_FAILED");
  });

  it("Twilio: the Messages API with Basic auth and the text from SMS_OTP_MESSAGE", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      seen = { url: String(url), init: init ?? {} };
      return new Response(JSON.stringify({ sid: "SM1" }), { status: 201 });
    }) as typeof fetch;
    config.sms.provider = "twilio";
    config.sms.twilio = { accountSid: "AC123", authToken: "secret", from: "+15005550006", messagingServiceSid: null };
    await sendOtpSms("+919876543210", "654321");
    assert.equal(seen!.url, "https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json");
    assert.equal((seen!.init.headers as Record<string, string>).authorization, `Basic ${Buffer.from("AC123:secret").toString("base64")}`);
    const form = new URLSearchParams(String(seen!.init.body));
    assert.equal(form.get("To"), "+919876543210");
    assert.equal(form.get("From"), "+15005550006");
    assert.match(form.get("Body") ?? "", /654321/);
  });

  it("none: the app is told codes are unavailable", async () => {
    config.sms.provider = "none";
    assert.equal((await api.get(`${V1}/config`)).body.smsLogin, false);
    assert.equal((await api.post(`${V1}/auth/otp/request`, { phone: freshPhone() })).body.code, "OTP_UNAVAILABLE");
  });
});

// ─── certificates and the Certification Policy ───────────────────────────────
describe("certificates (Certification & Assessment Policy)", () => {
  it("carry the course's trade and level and are valid for 3 years, then show as Expired", async () => {
    const fixture = await createCourse({ modules: 1 });
    await db.update(courses).set({ trade: "masonry", level: "skilled" }).where(eq(courses.id, fixture.courseId));
    const learner = await newSession(api);
    const cert = await finishCourse(learner, fixture);
    const [row] = await db.select().from(certificates).where(eq(certificates.id, cert.id));
    assert.equal(row.trade, "masonry");
    assert.equal(row.level, "skilled");
    assert.equal(row.route, "training");
    const months = (row.validUntil.getUTCFullYear() - row.earnedAt.getUTCFullYear()) * 12 + (row.validUntil.getUTCMonth() - row.earnedAt.getUTCMonth());
    assert.equal(months, 36);

    const check = await api.get(`${V1}/verify/${cert.certificateNumber}`);
    assert.equal(check.body.status, "valid");
    assert.equal(check.body.tradeLabel.en, "Masonry");
    assert.equal(check.body.levelLabel.en, "Skilled");
    const page = await api.get(`/verify/${cert.certificateNumber}`);
    assert.match(page.text, /Valid until/);
    assert.match(page.text, /not a government qualification/);

    await db.update(certificates).set({ validUntil: new Date(Date.now() - 1000) }).where(eq(certificates.id, cert.id));
    assert.equal((await api.get(`${V1}/verify/${cert.certificateNumber}`)).body.status, "expired");
    assert.match((await api.get(`/verify/${cert.certificateNumber}`)).text, /Expired/);
    assert.equal((await api.get(`${V1}/certificates`, learner.token)).body[0].status, "expired");
  });

  it("end on the same day of the month PostgreSQL would choose (31 Jan + 1 month = 28/29 Feb)", () => {
    assert.equal(certificateValidUntil(new Date("2027-01-31T10:00:00Z"), 1).toISOString(), "2027-02-28T10:00:00.000Z");
    assert.equal(certificateValidUntil(new Date("2026-11-18T10:00:00Z"), 36).toISOString(), "2029-11-18T10:00:00.000Z");
  });

  it("are cancelled only after a notice and 7 days to explain, unless it is a serious case; a bar stops quizzes", async () => {
    const fixture = await createCourse({ modules: 1 });
    const learner = await newSession(api);
    const cert = await finishCourse(learner, fixture);

    assert.equal((await api.post(`${V1}/admin/certificates/${cert.id}/notice`, { reason: "short" }, admin.token)).status, 400, "the learner must be told clearly why");
    const notice = await api.post(`${V1}/admin/certificates/${cert.id}/notice`, { reason: "The practical video does not show your own work." }, admin.token);
    assert.equal(notice.status, 200, notice.text);
    const mine = (await api.get(`${V1}/certificates`, learner.token)).body[0];
    assert.equal(mine.status, "valid", "still valid during the notice");
    assert.match(mine.notice.reason, /practical video/);

    const answer = await api.post(`${V1}/certificates/${cert.id}/response`, { response: "It is my work; the supervisor can confirm." }, learner.token);
    assert.equal(answer.status, 200, answer.text);
    assert.equal((await api.post(`${V1}/certificates/${cert.id}/response`, { response: "Not mine to answer" }, (await newSession(api)).token)).status, 404);

    const early = await api.post(`${V1}/admin/certificates/${cert.id}/revoke`, { reason: "Not their own work" }, admin.token);
    assert.equal(early.body.code, "NOTICE_PERIOD_RUNNING");
    await db.update(certificates).set({ cancellationNoticeAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(certificates.id, cert.id));
    const revoked = await api.post(`${V1}/admin/certificates/${cert.id}/revoke`, { reason: "Not their own work", barMonths: 6 }, admin.token);
    assert.equal(revoked.status, 200, revoked.text);
    assert.equal(revoked.body.status, "invalid");
    assert.match((await api.get(`/verify/${cert.certificateNumber}`)).text, /Invalid/);

    const me = await api.get(`${V1}/auth/me`, learner.token);
    assert.ok(me.body.assessmentBarredUntil, "barred from assessments");
    const barredDays = (Date.parse(me.body.assessmentBarredUntil) - Date.now()) / 86_400_000;
    assert.ok(barredDays > 170 && barredDays < 190, `about six months (${barredDays.toFixed(0)} days)`);
    const other = await createCourse({ modules: 1 });
    await api.post(`${V1}/courses/${other.courseId}/enroll`, {}, learner.token);
    for (const id of other.modules[0].lessonIds) await completeLesson(api, learner, id);
    assert.equal((await api.post(`${V1}/quiz/${other.modules[0].quizId}/submit`, { answers: other.modules[0].answers }, learner.token)).body.code, "ASSESSMENT_BARRED");

    const actions = await auditActions();
    for (const a of ["certificate.notice_sent", "certificate.notice_answered", "certificate.revoked"]) assert.ok(actions.includes(a), a);
  });

  it("can be cancelled at once in a serious case, and reinstated", async () => {
    const learner = await newSession(api);
    const cert = await finishCourse(learner, await createCourse({ modules: 1 }));
    const now = await api.post(`${V1}/admin/certificates/${cert.id}/revoke`, { reason: "Someone else took the assessment", seriousCase: true }, admin.token);
    assert.equal(now.status, 200, now.text);
    assert.equal((await api.post(`${V1}/admin/certificates/${cert.id}/reinstate`, {}, admin.token)).body.status, "valid");
  });
});

// ─── policies: age, promotions, settings, documents, retention ──────────────
describe("the policies", () => {
  it("work out ages on the calendar (18 on the birthday, not the day after)", () => {
    assert.equal(ageInYears("2008-11-18", "2026-11-18"), 18);
    assert.equal(ageInYears("2008-11-19", "2026-11-18"), 17);
    assert.equal(ageInYears("2008-02-29", "2026-02-28"), 17);
    assert.equal(ageInYears("not-a-date", "2026-11-18"), null);
  });

  it("send promotions only to learners who agreed, and record when they change their mind", async () => {
    const yes = await newSession(api);
    const no = await newSession(api);
    assert.equal((await api.patch(`${V1}/auth/me`, { marketingConsent: true }, yes.token)).body.marketingConsent, true);
    await db.insert(pushDevices).values([
      { userId: yes.user.id, token: `ExponentPushToken[${uniq("y")}]` },
      { userId: no.user.id, token: `ExponentPushToken[${uniq("n")}]` },
    ]);
    const { workerTokensFor } = await import("../services/notification");
    const promo = await workerTokensFor("promotion");
    const update = await workerTokensFor("update");
    const tokenOf = async (id: string) => (await db.select({ t: pushDevices.token }).from(pushDevices).where(eq(pushDevices.userId, id)))[0].t;
    assert.ok(promo.includes(await tokenOf(yes.user.id)));
    assert.ok(!promo.includes(await tokenOf(no.user.id)), "no consent, no promotion");
    assert.ok(update.includes(await tokenOf(no.user.id)), "training updates go to everyone");
    assert.ok((await auditActions()).includes("consent.marketing_given"));
  });

  it("let the Super Admin keep the organisation details, which the app reads from /config", async () => {
    const before = await api.get(`${V1}/config`);
    assert.equal(before.body.organisation.legalName, "Jhaji Fastsewa E-Facilities Private Limited");
    assert.equal(before.body.organisation.grievanceOfficer.name, "Rahul Kumar Jha");
    assert.match(before.body.policies.privacy, /\/legal\/privacy$/);
    assert.equal(before.body.privacyPolicyUrl, before.body.policies.privacy, "apps before 4.0 still get their link");

    assert.equal((await api.put(`${V1}/admin/settings`, { supportEmail: "help@example.com" }, admin.token)).status, 403);
    const bad = await api.put(`${V1}/admin/settings`, { grievanceOfficer: { email: "not-an-email" } }, owner.token);
    assert.equal(bad.status, 400);
    assert.ok(bad.body.details.fields["grievanceOfficer.email"]);
    const saved = await api.put(`${V1}/admin/settings`, { supportEmail: "help@example.com", grievanceOfficer: { name: "Sita Devi" }, policyUrls: { terms: "https://example.com/terms" } }, owner.token);
    assert.equal(saved.status, 200, saved.text);
    clearSettingsCache();
    const after = await api.get(`${V1}/config`);
    assert.equal(after.body.organisation.supportEmail, "help@example.com");
    assert.equal(after.body.organisation.grievanceOfficer.name, "Sita Devi");
    assert.equal(after.body.organisation.grievanceOfficer.email, "rkumar060699@gmail.com", "fields not changed keep the default");
    assert.equal(after.body.policies.terms, "https://example.com/terms");
    const [entry] = await db.select().from(auditLogs).where(eq(auditLogs.action, "settings.updated"));
    assert.deepEqual((entry.metadata as { fields: string[] }).fields, ["grievanceOfficer.name", "policyUrls.terms", "supportEmail"]);

    await api.put(`${V1}/admin/settings`, {}, owner.token); // back to the defaults for the other tests
    clearSettingsCache();
  });

  it("publish the policy documents as pages (English and Hindi) and as Markdown for the app", async () => {
    const page = await api.get("/legal/privacy");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    assert.match(page.text, /Data Fiduciary/);
    assert.match(page.text, /<html lang="en">/);
    const hindi = await api.get("/legal/delete-account?lang=hi");
    assert.match(hindi.text, /<html lang="hi">/);
    assert.match(hindi.text, /खाता/);
    assert.equal((await api.get("/legal")).status, 200);
    assert.equal((await api.get("/legal/no-such-policy")).status, 404);
    const md = await api.get(`${V1}/legal/refund`);
    assert.match(md.body.markdown, /^# Fastsewa Skill App – Refund/);
    assert.equal(md.body.version, "2026-11-17");
    const list = await api.get(`${V1}/legal`);
    assert.deepEqual(list.body.documents.map((d: { doc: string }) => d.doc), ["terms", "privacy", "refund", "certification", "delete-account"]);
  });

  it("erase learners unused for the retention period, keeping certificates still valid", async () => {
    const stale = await createUser({ displayName: "Long Gone" });
    const staleCert = await finishCourse(await signIn(api, stale), await createCourse({ modules: 1 }));
    const expired = await finishCourse(await signIn(api, stale), await createCourse({ modules: 1 }));
    const recent = await createUser();
    // Make every trace of `stale` four years old; one of the two certificates is still valid, one is not.
    for (const table of ["refresh_tokens", "lesson_progress"]) {
      await pool.query(`UPDATE ${table} SET created_at = now() - interval '4 years'${table === "lesson_progress" ? ", updated_at = now() - interval '4 years'" : ", last_used_at = NULL"} WHERE user_id = $1`, [stale.id]);
    }
    await pool.query(`UPDATE quiz_attempts SET attempted_at = now() - interval '4 years' WHERE user_id = $1`, [stale.id]);
    await pool.query(`UPDATE users SET created_at = now() - interval '4 years', last_login_at = now() - interval '4 years' WHERE id = $1`, [stale.id]);
    await db.update(certificates).set({ validUntil: new Date(Date.now() + 86_400_000) }).where(eq(certificates.id, staleCert.id));
    await db.update(certificates).set({ validUntil: new Date(Date.now() - 86_400_000) }).where(eq(certificates.id, expired.id));

    const result = await runRetention(36);
    assert.ok(result.erased >= 1);
    const [gone] = await db.select().from(users).where(eq(users.id, stale.id));
    assert.ok(gone.deletedAt, "erased");
    assert.equal((await api.get(`${V1}/verify/${staleCert.certificateNumber}`)).body.holderName, "Long Gone", "a still-valid certificate stays verifiable");
    assert.equal((await api.get(`${V1}/verify/${expired.certificateNumber}`)).status, 404, "an expired one goes");
    const [kept] = await db.select().from(users).where(eq(users.id, recent.id));
    assert.equal(kept.deletedAt, null, "recent accounts are untouched");
    assert.ok((await db.select().from(auditLogs).where(and(eq(auditLogs.action, "account.erased_inactive"), eq(auditLogs.targetId, stale.id)))).length === 1);
    assert.deepEqual(await runRetention(0), { warned: 0, erased: 0 }, "0 turns it off");
  });
});

const auditActions = async () => (await db.select({ a: auditLogs.action }).from(auditLogs)).map((r) => r.a);
