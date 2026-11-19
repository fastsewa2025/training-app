import { Router } from "express";
import { config } from "../config";
import { LEGAL_VERSION } from "../legalVersion";
import type { Limiters } from "../middleware/rateLimit";
import { isEmailConfigured } from "../services/email";
import { getOrganisation, policyUrls } from "../services/settings";
import { smsAvailable } from "../services/sms";
import { originOf } from "../utils/origin";

/**
 * Public, unauthenticated runtime configuration for the mobile app. Lets the app adapt without a
 * new release: offer sign-in with a mobile number only when SMS is set up, hide "Forgot password"
 * when e-mail is not, ask for a registration code, and show the policies and the contacts
 * (help line, WhatsApp, Grievance Officer) the Super Admin keeps on the Settings page.
 */
export function configRoutes(l: Limiters): Router {
  const r = Router();
  r.get("/", l.anonymous, async (req, res) => {
    const org = await getOrganisation();
    const policies = policyUrls(org, originOf(req));
    const { policyUrls: _overrides, ...organisation } = org;
    res.json({
      apiVersion: 1,
      registrationMode: config.registration.mode,
      registrationCodeRequired: config.registration.mode === "code",
      passwordResetByEmail: isEmailConfigured(),
      smsLogin: smsAvailable(),
      minimumAge: 18,
      consentVersion: config.legal.consentVersion,
      legalVersion: LEGAL_VERSION,
      policies,
      organisation,
      // Kept for apps released before 4.0.
      privacyPolicyUrl: policies.privacy,
      termsUrl: policies.terms,
      supportEmail: org.supportEmail,
      supportPhone: org.phone,
      serverTime: new Date().toISOString(),
    });
  });
  return r;
}
