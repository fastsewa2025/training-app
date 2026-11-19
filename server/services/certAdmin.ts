/**
 * Staff tools for certificates (Certification & Assessment Policy):
 *  - look one up by number;
 *  - issue one by hand: Recognition of Prior Learning (an experienced worker passed the assessment without
 *    the course) or an assessment held outside the app;
 *  - cancel one for malpractice: first a notice that gives the learner 7 days to explain (section 7), then
 *    the cancellation ("Invalid" on verification), optionally with a bar on new assessments of up to 12
 *    months. A serious case may be cancelled at once, with the reason recorded;
 *  - reinstate one cancelled by mistake.
 * A trainer works on certificates of their own courses only (RBAC); the routes pass the course ids.
 */
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { certificates, courseEnrollments, courses, users, type CertificateRoute } from "@shared/schema";
import { db } from "../db";
import { err, notFound } from "../errors";
import { parseCertificateNumber } from "./certificate";
import { allocateCertificate } from "./progress";

/** The learner has this long to explain after a cancellation notice. */
export const NOTICE_DAYS = 7;

const columns = {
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
  issuedBy: certificates.issuedBy,
  userId: certificates.userId,
  username: users.username,
  holderName: certificates.issuedName,
  workerName: users.displayName,
  courseId: certificates.courseId,
  courseTitle: courses.title,
  issuedCourseTitle: certificates.issuedCourseTitle,
};

function present(row: Awaited<ReturnType<typeof selectRows>>[number]) {
  const now = new Date();
  const status = row.revokedAt ? "invalid" : row.validUntil <= now ? "expired" : "valid";
  return {
    id: row.id,
    certificateNumber: row.certificateNumber,
    earnedAt: row.earnedAt,
    validUntil: row.validUntil,
    status,
    trade: row.trade,
    level: row.level,
    route: row.route,
    revoked: row.revokedAt !== null,
    revokedAt: row.revokedAt,
    revokedReason: row.revokedReason,
    notice: row.cancellationNoticeAt
      ? {
          sentAt: row.cancellationNoticeAt,
          reason: row.cancellationNoticeReason,
          respondBy: new Date(row.cancellationNoticeAt.getTime() + NOTICE_DAYS * 86_400_000),
          response: row.learnerResponse,
          respondedAt: row.learnerResponseAt,
        }
      : null,
    issuedBy: row.issuedBy,
    userId: row.userId,
    username: row.username,
    holderName: row.holderName ?? row.workerName,
    courseId: row.courseId,
    courseTitle: row.issuedCourseTitle ?? row.courseTitle,
  };
}

function selectRows(where: ReturnType<typeof and>, limit = 1) {
  return db
    .select(columns)
    .from(certificates)
    .innerJoin(users, eq(users.id, certificates.userId))
    .innerJoin(courses, eq(courses.id, certificates.courseId))
    .where(where)
    .orderBy(desc(certificates.cancellationNoticeAt), desc(certificates.earnedAt))
    .limit(limit);
}

export type StaffCertificate = ReturnType<typeof present>;

/** `courseIds`: a trainer's own courses (null: every course). Outside them the certificate is "not found". */
async function find(where: ReturnType<typeof eq>, courseIds: string[] | null): Promise<StaffCertificate> {
  const scope = courseIds === null ? undefined : courseIds.length > 0 ? inArray(certificates.courseId, courseIds) : sql`FALSE`;
  const [row] = await selectRows(and(where, scope));
  if (!row) throw notFound("Certificate");
  return present(row);
}

export async function lookupByNumber(raw: string, courseIds: string[] | null = null) {
  const number = parseCertificateNumber(raw);
  if (!number) throw notFound("Certificate");
  return find(eq(certificates.certificateNumber, number), courseIds);
}

export const getCertificate = (id: string, courseIds: string[] | null = null) => find(eq(certificates.id, id), courseIds);

/** Certificates with an open cancellation notice (newest first): what an administrator has to decide on. */
export async function listOpenNotices() {
  const rows = await selectRows(and(isNotNull(certificates.cancellationNoticeAt), isNull(certificates.revokedAt)), 200);
  return rows.map(present);
}

/**
 * Issues a certificate by hand. `courseIds` limits a trainer to their own courses, and to learners
 * enrolled in them; an administrator may certify any learner (an RPL candidate need not be enrolled).
 */
export async function issueCertificateManually(input: {
  learnerId: string;
  courseId: string;
  route: CertificateRoute;
  issuedBy: string;
  courseIds: string[] | null;
}): Promise<StaffCertificate> {
  if (input.courseIds !== null && !input.courseIds.includes(input.courseId)) throw notFound("Course");
  const [learner] = await db
    .select({ id: users.id, isActive: users.isActive })
    .from(users)
    .where(and(eq(users.id, input.learnerId), eq(users.role, "worker"), isNull(users.deletedAt)))
    .limit(1);
  if (!learner) throw notFound("Worker");
  if (input.courseIds !== null) {
    const [enrolled] = await db
      .select({ id: courseEnrollments.id })
      .from(courseEnrollments)
      .where(and(eq(courseEnrollments.userId, input.learnerId), eq(courseEnrollments.courseId, input.courseId)))
      .limit(1);
    if (!enrolled) throw notFound("Worker");
  }
  const [course] = await db.select({ id: courses.id }).from(courses).where(eq(courses.id, input.courseId)).limit(1);
  if (!course) throw notFound("Course");

  const created = await db.transaction((tx) => allocateCertificate(tx, input.learnerId, input.courseId, { route: input.route, issuedBy: input.issuedBy }));
  if (!created.created) throw err("CERTIFICATE_EXISTS");
  return getCertificate(created.row.id);
}

/** Policy section 7: the learner is told why, and has NOTICE_DAYS to explain before it can be cancelled. */
export async function sendCancellationNotice(id: string, reason: string, courseIds: string[] | null = null): Promise<StaffCertificate> {
  const cert = await getCertificate(id, courseIds);
  if (cert.revoked) throw err("CERTIFICATE_NOT_ACTIVE");
  await db
    .update(certificates)
    .set({ cancellationNoticeAt: new Date(), cancellationNoticeReason: reason, learnerResponse: null, learnerResponseAt: null })
    .where(eq(certificates.id, id));
  return getCertificate(id);
}

/** The notice was a mistake or the explanation was accepted: the certificate stays valid. */
export async function withdrawCancellationNotice(id: string): Promise<StaffCertificate> {
  const cert = await getCertificate(id);
  if (!cert.notice) throw err("NO_CANCELLATION_NOTICE");
  await db
    .update(certificates)
    .set({ cancellationNoticeAt: null, cancellationNoticeReason: null })
    .where(eq(certificates.id, id));
  return getCertificate(id);
}

/**
 * Cancels ("withdraws") a certificate: after the notice period, or at once in a serious case. With
 * `barMonths`, the learner may not take assessments (quizzes) until then.
 */
export async function revokeCertificate(id: string, input: { reason: string; seriousCase?: boolean; barMonths?: number }): Promise<StaffCertificate> {
  const cert = await getCertificate(id);
  if (cert.revoked) throw err("CERTIFICATE_NOT_ACTIVE");
  if (!input.seriousCase) {
    if (!cert.notice) throw err("NO_CANCELLATION_NOTICE", { message: "Send a cancellation notice first (the learner has 7 days to explain), or mark this as a serious case" });
    if (cert.notice.respondBy > new Date()) throw err("NOTICE_PERIOD_RUNNING", { details: { respondBy: cert.notice.respondBy } });
  }
  await db.transaction(async (tx) => {
    await tx.update(certificates).set({ revokedAt: new Date(), revokedReason: input.reason }).where(eq(certificates.id, id));
    if (input.barMonths && input.barMonths > 0) {
      await tx
        .update(users)
        .set({ assessmentBarredUntil: sql`GREATEST(coalesce(${users.assessmentBarredUntil}, now()), now() + make_interval(months => ${input.barMonths}))` })
        .where(eq(users.id, cert.userId));
    }
  });
  return getCertificate(id);
}

export async function reinstateCertificate(id: string): Promise<StaffCertificate> {
  const [updated] = await db
    .update(certificates)
    .set({ revokedAt: null, revokedReason: null, cancellationNoticeAt: null, cancellationNoticeReason: null })
    .where(eq(certificates.id, id))
    .returning({ id: certificates.id });
  if (!updated) throw notFound("Certificate");
  return getCertificate(id);
}

/** The learner's explanation, while a notice is open (their own certificate only). */
export async function respondToNotice(userId: string, id: string, response: string) {
  const [row] = await db
    .select({ noticeAt: certificates.cancellationNoticeAt, revokedAt: certificates.revokedAt })
    .from(certificates)
    .where(and(eq(certificates.id, id), eq(certificates.userId, userId)))
    .limit(1);
  if (!row) throw notFound("Certificate");
  if (!row.noticeAt || row.revokedAt) throw err("NO_CANCELLATION_NOTICE");
  await db.update(certificates).set({ learnerResponse: response, learnerResponseAt: new Date() }).where(eq(certificates.id, id));
  return { message: "Your explanation was sent" };
}
