import { Router } from "express";
import { requirePermission } from "../../middleware/auth";
import { audit } from "../../services/audit";
import { getSettingsForAdmin, organisationBody, saveOrganisation } from "../../services/settings";
import { parse } from "../../utils/validate";

/** Organisation details shown in the apps (Super Admin only: "Billing/Settings" in the access matrix). */
export function settingsRoutes(): Router {
  const r = Router();

  r.get("/settings", requirePermission("settings.manage"), async (_req, res) => {
    res.json(await getSettingsForAdmin());
  });

  r.put("/settings", requirePermission("settings.manage"), async (req, res) => {
    const overrides = parse(organisationBody, req.body);
    const { settings, changed } = await saveOrganisation(overrides, req.user!.id);
    await audit(req, "settings.updated", { type: "settings", id: "organisation" }, { fields: changed });
    res.json(settings);
  });

  return r;
}
