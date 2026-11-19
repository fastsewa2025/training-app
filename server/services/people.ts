/**
 * People management for the admin console: learners ("workers") and staff
 * (Super Admin, Admin, Trainer, Support).
 */
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import { DEFAULT_STAFF_ROLE } from "@shared/permissions";
import { certificates, courseEnrollments, courses, moduleProgress, modules, STAFF_ROLES, twoFactorRecoveryCodes, users } from "@shared/schema";
import { db } from "../db";
import { err, notFound } from "../errors";
import { hashPassword } from "../auth/password";
import { bumpTokenVersion, revokeAllSessions } from "../auth/sessions";
import { invalidateAuthUser } from "../auth/userCache";
import { escapeLike } from "../utils/params";
import { certificateStatus } from "./certificate";
import {
  blankToNull,
  cleanDateOfBirth,
  cleanEmail,
  cleanPhone,
  cleanUsername,
  generateTemporaryPassword,
  LEARNER_TEMP_PASSWORD_LENGTH,
  lockAdmins,
  publicUser,
  setTemporaryPassword,
  STAFF_TEMP_PASSWORD_LENGTH,
  temporaryPasswordExpiry,
} from "./accounts";
import type { staffCreateBody, staffUpdateBody, workerCreateBody, workerListQuery, workerUpdateBody } from "../validators";

type WorkerQuery = z.infer<typeof workerListQuery>;
type WorkerPatch = z.infer<typeof workerUpdateBody>;
type WorkerCreate = z.infer<typeof workerCreateBody>;
type StaffCreate = z.infer<typeof staffCreateBody>;
type StaffPatch = z.infer<typeof staffUpdateBody>;

/** What the console is told once, when it creates an account or resets a password. */
export interface OneTimePassword {
  username: string;
  temporaryPassword: string;
  /** The one-time password stops working at this moment if it has not been used. */
  expiresAt: Date;
}

// ─── Workers ─────────────────────────────────────────────────────────────────
/** `scope` narrows the list (a trainer sees the learners enrolled in their own courses: services/access.learnerScope). */
function workerFilter(q: { q?: string; status: "all" | "active" | "inactive" }, scope?: SQL): SQL {
  const conditions: SQL[] = [eq(users.role, "worker"), isNull(users.deletedAt)];
  if (scope) conditions.push(scope);
  if (q.status === "active") conditions.push(eq(users.isActive, true));
  if (q.status === "inactive") conditions.push(eq(users.isActive, false));
  if (q.q) {
    const pattern = `%${escapeLike(q.q)}%`;
    conditions.push(
      or(ilike(users.username, pattern), ilike(users.displayName, pattern), ilike(users.phoneNumber, pattern), ilike(users.email, pattern))!
    );
  }
  return and(...conditions)!;
}

const workerColumns = {
  id: users.id,
  username: users.username,
  displayName: users.displayName,
  phoneNumber: users.phoneNumber,
  phoneVerified: sql<boolean>`${users.phoneVerifiedAt} IS NOT NULL`,
  email: users.email,
  preferredLang: users.preferredLang,
  trade: users.trade,
  district: users.district,
  isActive: users.isActive,
  mustChangePassword: users.mustChangePassword,
  createdAt: users.createdAt,
  lastLoginAt: users.lastLoginAt,
  // `"users"."id"` is written out on purpose: drizzle prints a bare "id" for a column used inside
  // a single-table select, which a correlated subquery would resolve to its OWN id column
  // (every count would silently be 0).
  coursesEnrolled: sql<number>`(SELECT count(*)::int FROM course_enrollments e WHERE e.user_id = "users"."id")`,
  coursesCompleted: sql<number>`(SELECT count(*)::int FROM course_enrollments e WHERE e.user_id = "users"."id" AND e.completed_at IS NOT NULL)`,
  certificates: sql<number>`(SELECT count(*)::int FROM certificates c WHERE c.user_id = "users"."id" AND c.revoked_at IS NULL)`,
};

export async function listWorkers(q: WorkerQuery, scope?: SQL) {
  const where = workerFilter(q, scope);
  const order =
    q.sort === "name"
      ? [asc(sql`lower(${users.displayName})`), asc(users.id)]
      : q.sort === "lastLogin"
        ? [sql`${users.lastLoginAt} DESC NULLS LAST`, asc(users.id)]
        : [desc(users.createdAt), asc(users.id)];

  const [items, [total]] = await Promise.all([
    db
      .select(workerColumns)
      .from(users)
      .where(where)
      .orderBy(...order)
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize),
    db.select({ n: count() }).from(users).where(where),
  ]);
  return { items, total: total.n, page: q.page, pageSize: q.pageSize };
}

/**
 * Streams every matching worker in stable pages, so exporting 50 000 people never holds them all
 * in memory. The cursor keeps the timestamp as Postgres prints it (microseconds): a JS Date only
 * has milliseconds, so round-tripping through one would select the last row of every page again.
 */
export async function* iterateWorkers(q: { q?: string; status: "all" | "active" | "inactive" }, pageSize = 1000) {
  const base = workerFilter(q);
  let cursor: { ts: string; id: string } | null = null;
  for (;;) {
    const where: SQL = cursor ? and(base, sql`(${users.createdAt}, ${users.id}) > (${cursor.ts}::timestamptz, ${cursor.id})`)! : base;
    const rows = await db
      .select({ ...workerColumns, cursorTs: sql<string>`"users"."created_at"::text` })
      .from(users)
      .where(where)
      .orderBy(asc(users.createdAt), asc(users.id))
      .limit(pageSize);
    if (rows.length === 0) return;
    yield rows;
    const last = rows[rows.length - 1];
    cursor = { ts: last.cursorTs, id: last.id };
    if (rows.length < pageSize) return;
  }
}

async function findWorker(id: string) {
  const [worker] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, id), eq(users.role, "worker"), isNull(users.deletedAt)))
    .limit(1);
  if (!worker) throw notFound("Worker");
  return worker;
}

/**
 * A learner's record. `courseIds` limits enrolments, progress and certificates to those courses (a
 * trainer sees what happens in their own courses); `private` adds what only learner managers see
 * (the nominee).
 */
export async function getWorkerDetail(id: string, opts: { courseIds?: string[]; private?: boolean } = {}) {
  const worker = await findWorker(id);
  const only = opts.courseIds;
  const none = only !== undefined && only.length === 0;
  const [enrollments, moduleRows, certs] = await Promise.all([
    db
      .select({
        courseId: courseEnrollments.courseId,
        courseTitle: courses.title,
        enrolledAt: courseEnrollments.enrolledAt,
        completedAt: courseEnrollments.completedAt,
        completionPercent: courseEnrollments.completionPercent,
      })
      .from(courseEnrollments)
      .innerJoin(courses, eq(courses.id, courseEnrollments.courseId))
      .where(and(eq(courseEnrollments.userId, id), only && !none ? inArray(courseEnrollments.courseId, only) : undefined, none ? sql`FALSE` : undefined))
      .orderBy(desc(courseEnrollments.enrolledAt)),
    db
      .select({
        moduleId: moduleProgress.moduleId,
        moduleTitle: modules.title,
        courseId: modules.courseId,
        startedAt: moduleProgress.startedAt,
        completedAt: moduleProgress.completedAt,
        quizScore: moduleProgress.quizScore,
        quizPassed: moduleProgress.quizPassed,
      })
      .from(moduleProgress)
      .innerJoin(modules, eq(modules.id, moduleProgress.moduleId))
      .where(and(eq(moduleProgress.userId, id), only && !none ? inArray(modules.courseId, only) : undefined, none ? sql`FALSE` : undefined))
      .orderBy(desc(moduleProgress.startedAt)),
    db
      .select({
        id: certificates.id,
        certificateNumber: certificates.certificateNumber,
        earnedAt: certificates.earnedAt,
        validUntil: certificates.validUntil,
        trade: certificates.trade,
        level: certificates.level,
        route: certificates.route,
        revokedAt: certificates.revokedAt,
        revokedReason: certificates.revokedReason,
        cancellationNoticeAt: certificates.cancellationNoticeAt,
        cancellationNoticeReason: certificates.cancellationNoticeReason,
        learnerResponse: certificates.learnerResponse,
        learnerResponseAt: certificates.learnerResponseAt,
        courseId: certificates.courseId,
        courseTitle: courses.title,
      })
      .from(certificates)
      .innerJoin(courses, eq(courses.id, certificates.courseId))
      .where(and(eq(certificates.userId, id), only && !none ? inArray(certificates.courseId, only) : undefined, none ? sql`FALSE` : undefined))
      .orderBy(desc(certificates.earnedAt)),
  ]);

  return {
    user: {
      id: worker.id,
      username: worker.username,
      displayName: worker.displayName,
      phoneNumber: worker.phoneNumber,
      phoneVerified: worker.phoneVerifiedAt !== null,
      email: worker.email,
      preferredLang: worker.preferredLang,
      dateOfBirth: worker.dateOfBirth,
      trade: worker.trade,
      experienceYears: worker.experienceYears,
      city: worker.city,
      district: worker.district,
      isActive: worker.isActive,
      mustChangePassword: worker.mustChangePassword,
      createdAt: worker.createdAt,
      lastLoginAt: worker.lastLoginAt,
      consentVersion: worker.consentVersion,
      consentAcceptedAt: worker.consentAcceptedAt,
      marketingConsent: worker.marketingConsentAt !== null,
      assessmentBarredUntil: worker.assessmentBarredUntil,
      nominee: opts.private && worker.nomineeName ? { name: worker.nomineeName, relation: worker.nomineeRelation, phone: worker.nomineePhone } : null,
    },
    enrollments,
    modules: moduleRows,
    certificates: certs.map((c) => ({ ...c, status: certificateStatus(c) })),
  };
}

export async function updateWorker(id: string, patch: WorkerPatch) {
  const existing = await findWorker(id);

  const set: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
  if (patch.displayName !== undefined) set.displayName = patch.displayName;
  if (patch.preferredLang !== undefined) set.preferredLang = patch.preferredLang;
  if (patch.phoneNumber !== undefined) {
    set.phoneNumber = cleanPhone(patch.phoneNumber);
    // A number typed in by staff has not been proved by the learner: it cannot be used to sign in until they verify it.
    if (set.phoneNumber !== existing.phoneNumber) set.phoneVerifiedAt = null;
  }
  if (patch.email !== undefined) set.email = cleanEmail(patch.email);
  if (patch.isActive !== undefined) set.isActive = patch.isActive;
  if (patch.dateOfBirth !== undefined) set.dateOfBirth = cleanDateOfBirth(patch.dateOfBirth, { required: false });
  if (patch.trade !== undefined) set.trade = patch.trade;
  if (patch.experienceYears !== undefined) set.experienceYears = patch.experienceYears;
  if (patch.city !== undefined) set.city = blankToNull(patch.city);
  if (patch.district !== undefined) set.district = blankToNull(patch.district);

  const [updated] = await db.update(users).set(set).where(eq(users.id, id)).returning();
  if (patch.isActive === false && existing.isActive) await revokeAllSessions(id); // also kills access tokens
  else invalidateAuthUser(id);
  return publicUser(updated);
}

export async function resetWorkerPassword(id: string): Promise<OneTimePassword> {
  const worker = await findWorker(id);
  const { temporaryPassword, expiresAt } = await setTemporaryPassword(id);
  return { username: worker.username, temporaryPassword, expiresAt };
}

/**
 * A learner account made by an administrator (for REGISTRATION_MODE=closed, or for someone without a
 * smartphone at the briefing). It starts with a one-time password and no consent on record, so at the
 * first sign-in the learner chooses a password and then accepts the privacy notice themselves.
 */
export async function createWorker(input: WorkerCreate): Promise<{ user: ReturnType<typeof publicUser> } & OneTimePassword> {
  const username = cleanUsername(input.username);
  const email = cleanEmail(input.email);
  const phoneNumber = cleanPhone(input.phoneNumber);
  const temporaryPassword = generateTemporaryPassword(LEARNER_TEMP_PASSWORD_LENGTH);
  const passwordHash = await hashPassword(temporaryPassword);
  const expiresAt = temporaryPasswordExpiry();

  const [created] = await db
    .insert(users)
    .values({
      username,
      email,
      phoneNumber,
      passwordHash,
      displayName: input.displayName.trim(),
      preferredLang: input.preferredLang ?? "en",
      dateOfBirth: cleanDateOfBirth(input.dateOfBirth, { required: false }),
      trade: input.trade ?? null,
      role: "worker",
      mustChangePassword: true,
      tempPasswordExpiresAt: expiresAt,
      consentVersion: null,
      consentAcceptedAt: null,
    })
    .returning();
  return { user: publicUser(created), username: created.username, temporaryPassword, expiresAt };
}

export async function findWorkerForErasure(id: string) {
  return findWorker(id);
}

// ─── Staff (Super Admin, Admin, Trainer, Support) ───────────────────────────
const staffColumns = {
  id: users.id,
  username: users.username,
  displayName: users.displayName,
  email: users.email,
  role: users.role,
  isActive: users.isActive,
  mustChangePassword: users.mustChangePassword,
  twoFactorEnabled: sql<boolean>`${users.totpEnabledAt} IS NOT NULL`,
  createdAt: users.createdAt,
  lastLoginAt: users.lastLoginAt,
};

export async function listStaff() {
  return db
    .select(staffColumns)
    .from(users)
    .where(and(inArray(users.role, [...STAFF_ROLES]), isNull(users.deletedAt)))
    .orderBy(asc(users.role), asc(sql`lower(${users.displayName})`));
}

/** Active trainers, for assigning a course to one. */
export async function listTrainers() {
  return db
    .select({ id: users.id, displayName: users.displayName, username: users.username })
    .from(users)
    .where(and(eq(users.role, "trainer"), eq(users.isActive, true), isNull(users.deletedAt)))
    .orderBy(asc(sql`lower(${users.displayName})`));
}

async function findStaff(id: string, dbc: Pick<typeof db, "select"> = db) {
  const [row] = await dbc
    .select()
    .from(users)
    .where(and(eq(users.id, id), inArray(users.role, [...STAFF_ROLES]), isNull(users.deletedAt)))
    .limit(1);
  if (!row) throw notFound("Staff member");
  return row;
}

export type StaffRow = Awaited<ReturnType<typeof listStaff>>[number];

/**
 * A new staff account always starts as Support, the lowest role (RBAC key rule); the Super Admin
 * upgrades it afterwards with a separate, audited role change.
 */
export async function createStaff(input: StaffCreate): Promise<{ user: StaffRow; temporaryPassword: string; expiresAt: Date }> {
  const username = cleanUsername(input.username);
  const email = cleanEmail(input.email);
  const temporaryPassword = generateTemporaryPassword(STAFF_TEMP_PASSWORD_LENGTH);
  const passwordHash = await hashPassword(temporaryPassword);
  const expiresAt = temporaryPasswordExpiry();

  const [created] = await db
    .insert(users)
    .values({
      username,
      email,
      passwordHash,
      displayName: input.displayName.trim(),
      role: input.role ?? DEFAULT_STAFF_ROLE,
      mustChangePassword: true,
      tempPasswordExpiresAt: expiresAt,
    })
    .returning(staffColumns);
  return { user: created, temporaryPassword, expiresAt };
}

export async function updateStaff(actorId: string, id: string, patch: StaffPatch) {
  const roleChange = patch.role !== undefined;
  const deactivation = patch.isActive === false;

  return db.transaction(async (tx) => {
    await lockAdmins(tx); // two admins demoting each other at the same moment must not leave the system with none
    const existing = await findStaff(id, tx);

    const demoting = roleChange && patch.role !== existing.role && existing.role === "super_admin";
    const disabling = deactivation && existing.isActive;
    if (id === actorId && ((roleChange && patch.role !== existing.role) || deactivation)) throw err("SELF_ACTION_FORBIDDEN");

    // There must always be at least one active Super Admin, so nobody can lock everyone out.
    if (existing.role === "super_admin" && existing.isActive && (demoting || disabling)) {
      const [others] = await tx
        .select({ n: count() })
        .from(users)
        .where(and(eq(users.role, "super_admin"), eq(users.isActive, true), isNull(users.deletedAt), sql`${users.id} <> ${id}`));
      if (others.n === 0) throw err("LAST_ADMIN");
    }

    const set: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
    if (patch.displayName !== undefined) set.displayName = patch.displayName;
    if (patch.role !== undefined) set.role = patch.role;
    if (patch.isActive !== undefined) set.isActive = patch.isActive;
    const [updated] = await tx.update(users).set(set).where(eq(users.id, id)).returning(staffColumns);

    if (disabling) await revokeAllSessions(id, tx);
    else if (roleChange && patch.role !== existing.role) await bumpTokenVersion(id, tx);
    return updated;
  }).finally(() => {
    // After the commit: a request between the invalidation inside the transaction and the commit could
    // otherwise cache the old role or token version for AUTH_CACHE_TTL_MS.
    invalidateAuthUser(id);
  });
}

export async function resetStaffPassword(actorId: string, id: string): Promise<OneTimePassword> {
  if (id === actorId) throw err("SELF_ACTION_FORBIDDEN", { message: "Use “Change password” for your own account" });
  const staff = await findStaff(id);
  const { temporaryPassword, expiresAt } = await setTemporaryPassword(id, db, STAFF_TEMP_PASSWORD_LENGTH);
  return { username: staff.username, temporaryPassword, expiresAt };
}

/**
 * The Super Admin clears a staff member's authenticator app (lost phone): they set it up again at the
 * next sign-in. Every session of theirs ends.
 */
export async function resetStaffTwoFactor(actorId: string, id: string): Promise<void> {
  if (id === actorId) throw err("SELF_ACTION_FORBIDDEN", { message: "Use your recovery codes, or ask another Super Admin" });
  await findStaff(id);
  await clearTwoFactor(id);
}

/**
 * Removes the authenticator and recovery codes and signs the person out everywhere. An administrator
 * must then set two-factor up again at the next sign-in. Also used by `create-admin --reset-2fa`.
 */
export async function clearTwoFactor(id: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, totpPendingSecret: null, totpPendingAt: null, updatedAt: new Date() })
      .where(eq(users.id, id));
    await tx.delete(twoFactorRecoveryCodes).where(eq(twoFactorRecoveryCodes.userId, id));
    await revokeAllSessions(id, tx);
  });
  invalidateAuthUser(id);
}
