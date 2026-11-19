import { Router } from "express";
import { requireAuth, requireStaff } from "../../middleware/auth";
import type { Limiters } from "../../middleware/rateLimit";
import { contentRoutes } from "./content";
import { insightRoutes } from "./insights";
import { mediaRoutes } from "./media";
import { peopleRoutes } from "./people";
import { settingsRoutes } from "./settings";

/**
 * Everything under /api/v1/admin: staff only. What each role may do is the permission matrix in
 * shared/permissions.ts; every route names the permission it needs (requirePermission), and the
 * services narrow a trainer's view to their own courses. Writes share one per-user limiter.
 */
export function adminRoutes(l: Limiters): Router {
  const r = Router();
  r.use(requireAuth, l.authenticated, requireStaff);
  r.use((req, res, next) => (req.method === "GET" || req.method === "HEAD" ? next() : l.adminWrite(req, res, next)));

  r.use(insightRoutes());
  r.use(peopleRoutes(l));
  r.use(contentRoutes());
  r.use(mediaRoutes(l));
  r.use(settingsRoutes());
  return r;
}
