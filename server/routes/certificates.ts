import { Router } from "express";
import { desc, eq } from "drizzle-orm";
import { grantOf } from "@shared/permissions";
import { certificates, courses, users, type CertificateRoute, type Level, type Role, type Trade } from "@shared/schema";
import { db } from "../db";
import { err, notFound } from "../errors";
import { signLink, verifyLink } from "../auth/tokens";
import { authenticate, requireAuth } from "../middleware/auth";
import { applyLimiter, type Limiters } from "../middleware/rateLimit";
import { audit } from "../services/audit";
import { NOTICE_DAYS, respondToNotice } from "../services/certAdmin";
import { certificateStatus, renderCertificatePdf } from "../services/certificate";
import { getOrganisation } from "../services/settings";
import { originOf } from "../utils/origin";
import { idParam } from "../utils/params";
import { parse } from "../utils/validate";
import { certificateResponseBody } from "../validators";

const LINK_TTL_SECONDS = 5 * 60;

export function certificatesRoutes(l: Limiters): Router {
  const r = Router();

  // GET /certificates — my certificates
  r.get("/", requireAuth, l.authenticated, async (req, res) => {
    const rows = await db
      .select({
        id: certificates.id,
        certificateNumber: certificates.certificateNumber,
        earnedAt: certificates.earnedAt,
        validUntil: certificates.validUntil,
        revokedAt: certificates.revokedAt,
        revokedReason: certificates.revokedReason,
        trade: certificates.trade,
        level: certificates.level,
        route: certificates.route,
        noticeAt: certificates.cancellationNoticeAt,
        noticeReason: certificates.cancellationNoticeReason,
        learnerResponse: certificates.learnerResponse,
        learnerResponseAt: certificates.learnerResponseAt,
        issuedCourseTitle: certificates.issuedCourseTitle,
        courseId: certificates.courseId,
        courseTitle: courses.title,
        courseTitleHi: courses.titleHi,
        courseCategory: courses.category,
      })
      .from(certificates)
      .innerJoin(courses, eq(courses.id, certificates.courseId))
      .where(eq(certificates.userId, req.user!.id))
      .orderBy(desc(certificates.earnedAt));

    res.json(
      rows.map((c) => ({
        id: c.id,
        certificateNumber: c.certificateNumber,
        earnedAt: c.earnedAt,
        validUntil: c.validUntil,
        status: certificateStatus(c),
        revoked: c.revokedAt !== null,
        revokedReason: c.revokedAt ? c.revokedReason : null,
        trade: c.trade as Trade | null,
        level: c.level as Level | null,
        route: c.route as CertificateRoute,
        // Policy section 7: the learner is told why, and has NOTICE_DAYS to explain.
        notice:
          c.noticeAt && !c.revokedAt
            ? {
                sentAt: c.noticeAt,
                reason: c.noticeReason,
                respondBy: new Date(c.noticeAt.getTime() + NOTICE_DAYS * 86_400_000),
                response: c.learnerResponse,
                respondedAt: c.learnerResponseAt,
              }
            : null,
        courseId: c.courseId,
        courseTitle: c.issuedCourseTitle ?? c.courseTitle,
        courseTitleHi: c.courseTitleHi,
        courseCategory: c.courseCategory,
      }))
    );
  });

  /** POST /certificates/:id/response — the learner's explanation after a cancellation notice. */
  r.post("/:id/response", requireAuth, l.authenticated, async (req, res) => {
    const id = idParam(req, "id", "Certificate");
    const { response } = parse(certificateResponseBody, req.body);
    const result = await respondToNotice(req.user!.id, id, response);
    await audit(req, "certificate.notice_answered", { type: "certificate", id });
    res.json(result);
  });

  /**
   * GET /certificates/:id/download-link — a short-lived URL that downloads the PDF without an
   * Authorization header. A phone's browser or share sheet cannot send the app's bearer token,
   * which is why the old "download" button never worked.
   */
  r.get("/:id/download-link", requireAuth, l.authenticated, l.certificate, async (req, res) => {
    const id = idParam(req, "id", "Certificate");
    const [cert] = await db
      .select({ id: certificates.id, userId: certificates.userId, revokedAt: certificates.revokedAt })
      .from(certificates)
      .where(eq(certificates.id, id))
      .limit(1);
    if (!cert || cert.userId !== req.user!.id || cert.revokedAt) throw notFound("Certificate");

    const { exp, sig } = signLink(`cert:${id}`, LINK_TTL_SECONDS);
    res.json({
      url: `${originOf(req)}/api/v1/certificates/${id}/pdf?exp=${exp}&sig=${sig}`,
      expiresAt: new Date(exp * 1000).toISOString(),
    });
  });

  /**
   * GET /certificates/:id/pdf — with a bearer token (own certificate) or a signed link.
   *
   * The budget is chosen after the request is identified: per person for a bearer token, per
   * certificate for a signed link. (Counting per address, as before, refused the 31st learner of a
   * crew that downloads its certificates together over the site's one Wi-Fi.) A generous per-address
   * ceiling still bounds the PDF rendering one address can ask for.
   */
  r.get("/:id/pdf", l.certificatePdfByIp, async (req, res) => {
    const id = idParam(req, "id", "Certificate");

    let viewer: { id: string; role: Role } | null = null;
    if (typeof req.query.sig === "string") {
      if (!verifyLink(`cert:${id}`, req.query.exp, req.query.sig)) {
        throw err("UNAUTHORIZED", { message: "This download link is invalid or has expired" });
      }
      await applyLimiter(l.certificateLink, req, res);
    } else {
      await authenticate(req);
      viewer = req.user!;
      await applyLimiter(l.certificate, req, res);
    }

    const [cert] = await db
      .select({
        number: certificates.certificateNumber,
        earnedAt: certificates.earnedAt,
        validUntil: certificates.validUntil,
        userId: certificates.userId,
        revokedAt: certificates.revokedAt,
        issuedName: certificates.issuedName,
        issuedCourseTitle: certificates.issuedCourseTitle,
        trade: certificates.trade,
        level: certificates.level,
        route: certificates.route,
        workerName: users.displayName,
        courseTitle: courses.title,
        courseTitleHi: courses.titleHi,
        trainerId: courses.trainerId,
      })
      .from(certificates)
      .innerJoin(users, eq(users.id, certificates.userId))
      .innerJoin(courses, eq(courses.id, certificates.courseId))
      .where(eq(certificates.id, id))
      .limit(1);

    if (!cert || cert.revokedAt) throw notFound("Certificate");
    if (viewer && viewer.id !== cert.userId) {
      // Staff with certificates.view: every certificate, or (trainers) those of their own courses.
      const grant = grantOf(viewer.role, "certificates.view");
      if (!(grant === true || (grant === "own" && cert.trainerId === viewer.id))) throw notFound("Certificate");
    }

    const org = await getOrganisation();
    const pdf = await renderCertificatePdf({
      certificateNumber: cert.number,
      holderName: cert.issuedName ?? cert.workerName,
      courseTitle: cert.issuedCourseTitle ?? cert.courseTitle,
      courseTitleHi: cert.courseTitleHi,
      earnedAt: cert.earnedAt,
      validUntil: cert.validUntil,
      trade: cert.trade as Trade | null,
      level: cert.level as Level | null,
      route: cert.route as CertificateRoute,
      brandName: org.brandName,
      issuerName: org.legalName,
      issuerCin: org.cin,
      fallbackOrigin: originOf(req),
    });

    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `${req.query.inline === "1" ? "inline" : "attachment"}; filename="certificate-${cert.number}.pdf"`,
      "Content-Length": String(pdf.length),
      "Cache-Control": "private, no-store",
    });
    res.end(pdf);
  });

  return r;
}
