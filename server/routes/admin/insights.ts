import { Router } from "express";
import { grantFor, requirePermission } from "../../middleware/auth";
import { activityByDay, courseAnalytics, dashboardStats, listAudit } from "../../services/reports";
import { parse } from "../../utils/validate";
import { analyticsQuery, auditQuery } from "../../validators";

/** Dashboard numbers, analytics and the audit log. A trainer's numbers cover their own courses only. */
export function insightRoutes(): Router {
  const r = Router();
  const own = (req: Parameters<typeof grantFor>[0]) => (grantFor(req, "dashboard.view") === "own" ? req.user!.id : undefined);

  r.get("/dashboard", requirePermission("dashboard.view"), async (req, res) => {
    res.json(await dashboardStats(own(req)));
  });

  r.get("/analytics/courses", requirePermission("dashboard.view"), async (req, res) => {
    res.json(await courseAnalytics(own(req)));
  });

  r.get("/analytics/activity", requirePermission("dashboard.view"), async (req, res) => {
    const q = parse(analyticsQuery, req.query);
    res.json({ days: q.days, series: await activityByDay(q.days, own(req)) });
  });

  // Who did what: Super Admin and Admin (it holds staff usernames and IP addresses).
  r.get("/audit", requirePermission("audit.view"), async (req, res) => {
    res.json(await listAudit(parse(auditQuery, req.query)));
  });

  return r;
}
