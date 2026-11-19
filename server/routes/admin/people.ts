import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { Router, type Request } from "express";
import { normalizeUsername } from "@shared/validation";
import { err } from "../../errors";
import { logger } from "../../logger";
import { grantFor, requirePermission } from "../../middleware/auth";
import type { Limiters } from "../../middleware/rateLimit";
import { eraseAccount } from "../../services/accounts";
import { audit } from "../../services/audit";
import {
  getCertificate,
  issueCertificateManually,
  listOpenNotices,
  lookupByNumber,
  reinstateCertificate,
  revokeCertificate,
  sendCancellationNotice,
  withdrawCancellationNotice,
} from "../../services/certAdmin";
import { notifyUser, startBroadcast } from "../../services/notification";
import {
  createStaff,
  createWorker,
  findWorkerForErasure,
  getWorkerDetail,
  iterateWorkers,
  listStaff,
  listTrainers,
  listWorkers,
  resetStaffPassword,
  resetStaffTwoFactor,
  resetWorkerPassword,
  updateStaff,
  updateWorker,
} from "../../services/people";
import { csvLine } from "../../services/reports";
import { assertLearnerVisible, learnerScope, ownCourseIds, type Actor } from "../../services/scope";
import { idParam } from "../../utils/params";
import { parse } from "../../utils/validate";
import {
  broadcastBody,
  certificateIssueBody,
  certificateLookupQuery,
  certificateNoticeBody,
  eraseWorkerBody,
  revokeBody,
  staffCreateBody,
  staffUpdateBody,
  workerCreateBody,
  workerExportQuery,
  workerListQuery,
  workerUpdateBody,
} from "../../validators";

/** How long the broadcast request waits for delivery before answering "still sending" (well under the proxy's 60 s). Tests shorten it. */
export const broadcastTiming = { waitMs: 15_000 };

const actorOf = (req: Request): Actor => req.user!;

/** The course ids a trainer is limited to under this permission, or null for the whole platform. */
async function courseLimit(req: Request, permission: "learners.view" | "certificates.view" | "certificates.issue"): Promise<string[] | null> {
  return grantFor(req, permission) === "own" ? ownCourseIds(req.user!.id) : null;
}

/** Learners, staff, certificates and outreach. Each route names its permission (shared/permissions.ts). */
export function peopleRoutes(l: Limiters): Router {
  const r = Router();

  // ─── Workers ───────────────────────────────────────────────────────────────
  r.get("/workers", requirePermission("learners.view"), async (req, res) => {
    res.json(await listWorkers(parse(workerListQuery, req.query), learnerScope(actorOf(req), grantFor(req, "learners.view"))));
  });

  /**
   * An administrator creates a learner account (REGISTRATION_MODE=closed, or someone who cannot
   * register on their own). The one-time password is shown once; the learner picks their own password
   * and accepts the privacy notice at the first sign-in.
   */
  r.post("/workers", requirePermission("learners.create"), async (req, res) => {
    const body = parse(workerCreateBody, req.body);
    const created = await createWorker(body);
    await audit(req, "worker.created", { type: "user", id: created.user.id });
    res.status(201).json({ ...created, mustChangePassword: true });
  });

  // Registered before "/workers/:id" so "export.csv" is not read as an id.
  r.get("/workers/export.csv", requirePermission("learners.export"), l.sensitiveAccount, async (req, res) => {
    const filter = parse(workerExportQuery, req.query);
    await audit(req, "workers.export", { type: "workers" }, { status: filter.status, search: filter.q ?? null });

    res.set({
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="fastsewa-workers-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    });
    const write = async (chunk: string) => {
      if (!res.write(chunk)) await once(res, "drain");
    };
    try {
      await write("﻿"); // so Excel reads Hindi names as UTF-8
      await write(
        csvLine(["Username", "Name", "Phone", "Phone verified", "Email", "Language", "Trade", "District", "Status", "Joined", "Last login", "Courses enrolled", "Courses completed", "Certificates"])
      );
      for await (const page of iterateWorkers(filter)) {
        if (res.destroyed) return;
        await write(
          page
            .map((w) =>
              csvLine([
                w.username,
                w.displayName,
                w.phoneNumber,
                w.phoneVerified ? "yes" : "no",
                w.email,
                w.preferredLang,
                w.trade,
                w.district,
                w.isActive ? "active" : "inactive",
                w.createdAt,
                w.lastLoginAt,
                w.coursesEnrolled,
                w.coursesCompleted,
                w.certificates,
              ])
            )
            .join("")
        );
      }
      res.end();
    } catch (error) {
      logger.error({ err: error }, "worker export failed part-way");
      res.destroy(); // headers are already out; cutting the connection is the only honest signal
    }
  });

  const workerDetail = async (req: Request) => {
    const id = idParam(req, "id", "Worker");
    const grant = grantFor(req, "learners.view");
    await assertLearnerVisible(actorOf(req), grant, id);
    return getWorkerDetail(id, {
      courseIds: grant === "own" ? await ownCourseIds(req.user!.id) : undefined,
      // The nominee is for those who act on a learner's rights (Super Admin, Admin).
      private: grantFor(req, "learners.view") === true && req.user!.role !== "support",
    });
  };
  r.get("/workers/:id", requirePermission("learners.view"), async (req, res) => {
    res.json(await workerDetail(req));
  });
  // Older consoles asked for "/workers/:id/progress"; same data.
  r.get("/workers/:id/progress", requirePermission("learners.view"), async (req, res) => {
    res.json(await workerDetail(req));
  });

  r.patch("/workers/:id", requirePermission("learners.edit"), async (req, res) => {
    const id = idParam(req, "id", "Worker");
    const patch = parse(workerUpdateBody, req.body);
    const updated = await updateWorker(id, patch);
    await audit(req, "worker.updated", { type: "user", id }, { fields: Object.keys(patch) });
    res.json(updated);
  });

  r.patch("/workers/:id/deactivate", requirePermission("learners.edit"), async (req, res) => {
    const id = idParam(req, "id", "Worker");
    await updateWorker(id, { isActive: false });
    await audit(req, "worker.deactivated", { type: "user", id });
    res.json({ message: "Worker deactivated" });
  });

  r.patch("/workers/:id/activate", requirePermission("learners.edit"), async (req, res) => {
    const id = idParam(req, "id", "Worker");
    await updateWorker(id, { isActive: true });
    await audit(req, "worker.activated", { type: "user", id });
    res.json({ message: "Worker activated" });
  });

  /** Returns a one-time password (shown once). The worker must choose their own at the next sign-in. */
  r.post("/workers/:id/reset-password", requirePermission("learners.edit"), l.sensitiveAccount, async (req, res) => {
    const id = idParam(req, "id", "Worker");
    const result = await resetWorkerPassword(id);
    await audit(req, "worker.password_reset", { type: "user", id });
    res.json({ ...result, mustChangePassword: true });
  });

  /**
   * DPDP erasure on behalf of a learner (a request by phone, WhatsApp or e-mail). The administrator types
   * the username to confirm, and records whether the learner wants their certificates kept verifiable.
   */
  r.delete("/workers/:id", requirePermission("learners.erase"), l.sensitiveAccount, async (req, res) => {
    const id = idParam(req, "id", "Worker");
    const body = parse(eraseWorkerBody, req.body);
    const worker = await findWorkerForErasure(id);
    if (normalizeUsername(body.confirmUsername) !== worker.username) throw err("CONFIRMATION_MISMATCH");
    const { certificatesKept } = await eraseAccount(id, undefined, { keepCertificates: body.keepCertificates === true });
    await audit(req, "worker.erased", { type: "user", id }, { certificatesKept });
    res.json({ message: "Worker erased", certificatesKept });
  });

  // ─── Staff (Super Admin only) ──────────────────────────────────────────────
  r.get("/staff", requirePermission("staff.manage"), async (_req, res) => {
    res.json(await listStaff());
  });

  /** For assigning a course to a trainer (whoever may change any course). */
  r.get("/trainers", requirePermission("courses.edit"), async (req, res) => {
    if (grantFor(req, "courses.edit") !== true) throw err("FORBIDDEN");
    res.json(await listTrainers());
  });

  /** A new staff member always starts as Support; the role is raised afterwards (a separate, audited change). */
  r.post("/staff", requirePermission("staff.manage"), l.sensitiveAccount, async (req, res) => {
    const body = parse(staffCreateBody, req.body);
    const created = await createStaff(body);
    await audit(req, "staff.created", { type: "user", id: created.user.id }, { role: created.user.role });
    res.status(201).json({ ...created, mustChangePassword: true });
  });

  r.patch("/staff/:id", requirePermission("staff.manage"), async (req, res) => {
    const id = idParam(req, "id", "Staff member");
    const patch = parse(staffUpdateBody, req.body);
    const updated = await updateStaff(req.user!.id, id, patch);
    await audit(req, patch.role !== undefined ? "staff.role_changed" : "staff.updated", { type: "user", id }, { fields: Object.keys(patch), role: patch.role ?? null, active: patch.isActive ?? null });
    res.json(updated);
  });

  r.post("/staff/:id/reset-password", requirePermission("staff.manage"), l.sensitiveAccount, async (req, res) => {
    const id = idParam(req, "id", "Staff member");
    const result = await resetStaffPassword(req.user!.id, id);
    await audit(req, "staff.password_reset", { type: "user", id });
    res.json({ ...result, mustChangePassword: true });
  });

  /** Lost phone: clears the staff member's authenticator app; they set it up again at the next sign-in. */
  r.post("/staff/:id/reset-2fa", requirePermission("staff.manage"), l.sensitiveAccount, async (req, res) => {
    const id = idParam(req, "id", "Staff member");
    await resetStaffTwoFactor(req.user!.id, id);
    await audit(req, "staff.two_factor_reset", { type: "user", id });
    res.json({ message: "Two-step sign-in was reset. They set it up again at their next sign-in." });
  });

  // ─── Certificates ──────────────────────────────────────────────────────────
  r.get("/certificates/lookup", requirePermission("certificates.view"), async (req, res) => {
    const q = parse(certificateLookupQuery, req.query);
    res.json(await lookupByNumber(q.number, await courseLimit(req, "certificates.view")));
  });

  /** Certificates with an open cancellation notice: the learner's explanation, and when a decision is due. */
  r.get("/certificates/notices", requirePermission("certificates.withdraw"), async (_req, res) => {
    res.json(await listOpenNotices());
  });

  /** Issues a certificate by hand: Recognition of Prior Learning, or an assessment held outside the app. */
  r.post("/certificates", requirePermission("certificates.issue"), async (req, res) => {
    const body = parse(certificateIssueBody, req.body);
    const cert = await issueCertificateManually({
      learnerId: body.learnerId,
      courseId: body.courseId,
      route: body.route,
      issuedBy: req.user!.id,
      courseIds: await courseLimit(req, "certificates.issue"),
    });
    await audit(req, "certificate.issued", { type: "certificate", id: cert.id }, { learnerId: body.learnerId, courseId: body.courseId, route: body.route, note: body.note ?? null });
    void notifyUser(cert.userId, {
      title: "New certificate / नया प्रमाणपत्र",
      body: `${cert.courseTitle}: ${cert.certificateNumber}`,
      data: { type: "certificate", certificateId: cert.id },
    });
    res.status(201).json(cert);
  });

  /** Policy section 7: tells the learner why and gives them 7 days to explain before a cancellation. */
  r.post("/certificates/:id/notice", requirePermission("certificates.withdraw"), async (req, res) => {
    const id = idParam(req, "id", "Certificate");
    const body = parse(certificateNoticeBody, req.body);
    const cert = await sendCancellationNotice(id, body.reason);
    await audit(req, "certificate.notice_sent", { type: "certificate", id }, { reason: body.reason });
    void notifyUser(cert.userId, {
      title: "Certificate under review / प्रमाणपत्र की जाँच",
      body: "Open the app to read why and to explain within 7 days. / कारण पढ़ने और 7 दिन में जवाब देने के लिए ऐप खोलें।",
      data: { type: "certificate_notice", certificateId: cert.id },
    });
    res.json(cert);
  });

  r.delete("/certificates/:id/notice", requirePermission("certificates.withdraw"), async (req, res) => {
    const id = idParam(req, "id", "Certificate");
    const cert = await withdrawCancellationNotice(id);
    await audit(req, "certificate.notice_withdrawn", { type: "certificate", id });
    res.json(cert);
  });

  r.post("/certificates/:id/revoke", requirePermission("certificates.withdraw"), async (req, res) => {
    const id = idParam(req, "id", "Certificate");
    const body = parse(revokeBody, req.body);
    const cert = await revokeCertificate(id, body);
    await audit(req, "certificate.revoked", { type: "certificate", id }, { reason: body.reason, seriousCase: body.seriousCase === true, barMonths: body.barMonths ?? 0 });
    res.json(cert);
  });

  r.post("/certificates/:id/reinstate", requirePermission("certificates.withdraw"), async (req, res) => {
    const id = idParam(req, "id", "Certificate");
    const cert = await reinstateCertificate(id);
    await audit(req, "certificate.reinstated", { type: "certificate", id });
    res.json(cert);
  });

  r.get("/certificates/:id", requirePermission("certificates.view"), async (req, res) => {
    res.json(await getCertificate(idParam(req, "id", "Certificate"), await courseLimit(req, "certificates.view")));
  });

  // ─── Outreach ──────────────────────────────────────────────────────────────
  /**
   * Sends in the background. A small audience finishes within broadcastTiming.waitMs and the console gets
   * the delivery numbers (200, status "sent"); a large one answers 202 with status "sending" and the
   * numbers arrive in the audit log when Expo has taken every batch. A "promotion" reaches only learners
   * who agreed to promotional messages (Privacy Policy 6.2).
   */
  r.post("/notify/broadcast", requirePermission("notifications.send"), l.broadcast, async (req, res) => {
    const body = parse(broadcastBody, req.body);
    const job = await startBroadcast({ title: body.title, body: body.body, kind: body.kind });
    const recorded = job.done.then((stats) =>
      audit(req, "notify.broadcast", { type: "broadcast" }, { title: body.title, kind: body.kind, devices: stats.devices, sent: stats.sent, failed: stats.failed, disabled: stats.disabled })
    );
    const waited = new AbortController();
    const finished = await Promise.race([job.done, sleep(broadcastTiming.waitMs, null, { signal: waited.signal, ref: false }).catch(() => null)]);
    waited.abort();
    if (finished) {
      await recorded;
      res.json({ status: "sent", ...finished });
      return;
    }
    res.status(202).json({ status: "sending", devices: job.devices, sent: 0, failed: 0, disabled: 0 });
  });

  return r;
}
