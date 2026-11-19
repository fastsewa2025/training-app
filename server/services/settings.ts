/**
 * Organisation details the apps show to learners: company name, address, phone/WhatsApp, e-mail,
 * the Grievance Officer the policies name, and (optionally) links to policies hosted elsewhere.
 *
 * Where a value comes from, first match wins:
 *   1. what the Super Admin saved on the console's Settings page (app_settings, key "organisation");
 *   2. the older environment variables (SUPPORT_EMAIL, SUPPORT_PHONE, PRIVACY_POLICY_URL, TERMS_URL);
 *   3. the details printed in the policy documents (DEFAULT_ORGANISATION).
 *
 * The policy documents themselves (legal/*.md) are fixed text: changing a detail here does not
 * rewrite them. Change those files (and LEGAL_VERSION) for that, or point the policy links to
 * pages on your own website.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { LEGAL_DOCS, type LegalDoc } from "@shared/constants";
import { DEFAULT_ORGANISATION_DETAILS, type OrganisationDetails } from "@shared/organisation";
import { appSettings, users } from "@shared/schema";
import { config } from "../config";
import { db } from "../db";
import { LEGAL_VERSION_TEXT } from "../legalVersion";
import { logger } from "../logger";

export interface Organisation extends OrganisationDetails {
  /** Links to policies hosted elsewhere; a missing one means the built-in page (/legal/<doc>). */
  policyUrls: Partial<Record<LegalDoc, string>>;
}

/** As printed in the policy documents of 17 November 2026 (shared/organisation.ts). */
export const DEFAULT_ORGANISATION: Organisation = { ...DEFAULT_ORGANISATION_DETAILS, policyUrls: {} };

// ─── validation (what the Settings page may save) ───────────────────────────
const text = (max: number) => z.string().trim().min(1).max(max);
const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9 ()-]{6,22}$/, "Enter a phone number such as +91 93045 82940");
const email = z.string().trim().max(254).email("Enter an e-mail address such as help@example.com");
const link = z
  .string()
  .trim()
  .max(500)
  .refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === "https:" || (!config.isProd && u.protocol === "http:");
    } catch {
      return false;
    }
  }, "Enter a full https:// address");

export const organisationBody = z
  .object({
    brandName: text(80).optional(),
    legalName: text(160).optional(),
    cin: text(30).nullable().optional(),
    address: text(300).optional(),
    phone: phone.optional(),
    whatsapp: phone.nullable().optional(),
    email: email.nullable().optional(),
    supportEmail: email.nullable().optional(),
    grievanceOfficer: z
      .object({ name: text(120), designation: text(80), email, phone, hours: text(80) })
      .partial()
      .strict()
      .optional(),
    policyUrls: z.object(Object.fromEntries(LEGAL_DOCS.map((d) => [d, link.nullable().optional()])) as Record<LegalDoc, z.ZodOptional<z.ZodNullable<typeof link>>>).strict().optional(),
  })
  .strict();

/** What is stored: only the fields the Super Admin set. */
export type OrganisationOverrides = z.infer<typeof organisationBody>;

// ─── resolution ─────────────────────────────────────────────────────────────
const pick = <T>(stored: T | undefined, fallback: T): T => (stored === undefined ? fallback : stored);

export function resolveOrganisation(stored: OrganisationOverrides): Organisation {
  const d = DEFAULT_ORGANISATION;
  const env = config.legal;
  const envUrls: Partial<Record<LegalDoc, string>> = {};
  if (env.privacyPolicyUrl) envUrls.privacy = env.privacyPolicyUrl;
  if (env.termsUrl) envUrls.terms = env.termsUrl;

  const policyUrls: Partial<Record<LegalDoc, string>> = {};
  for (const doc of LEGAL_DOCS) {
    const value = stored.policyUrls?.[doc] !== undefined ? stored.policyUrls[doc] : envUrls[doc];
    if (value) policyUrls[doc] = value;
  }
  return {
    brandName: pick(stored.brandName, d.brandName),
    legalName: pick(stored.legalName, d.legalName),
    cin: pick(stored.cin, d.cin),
    address: pick(stored.address, d.address),
    phone: pick(stored.phone, env.supportPhone ?? d.phone),
    whatsapp: pick(stored.whatsapp, d.whatsapp),
    email: pick(stored.email, d.email),
    supportEmail: pick(stored.supportEmail, env.supportEmail ?? d.supportEmail),
    grievanceOfficer: { ...d.grievanceOfficer, ...(stored.grievanceOfficer ?? {}) },
    policyUrls,
  };
}

/** The address of a policy: the override, else the page this API serves. */
export function policyUrl(org: Organisation, doc: LegalDoc, origin: string): string {
  return org.policyUrls[doc] ?? `${origin}/legal/${doc}`;
}

export function policyUrls(org: Organisation, origin: string): Record<LegalDoc, string> {
  return Object.fromEntries(LEGAL_DOCS.map((doc) => [doc, policyUrl(org, doc, origin)])) as Record<LegalDoc, string>;
}

// ─── storage, with a short cache (every app start asks /config) ─────────────
const KEY = "organisation";
const CACHE_MS = 30_000;
let cache: { at: number; value: Organisation } | null = null;

async function readOverrides(): Promise<{ overrides: OrganisationOverrides; updatedAt: Date | null; updatedBy: string | null }> {
  const [row] = await db
    .select({ value: appSettings.value, updatedAt: appSettings.updatedAt, updatedBy: appSettings.updatedBy })
    .from(appSettings)
    .where(eq(appSettings.key, KEY))
    .limit(1);
  if (!row) return { overrides: {}, updatedAt: null, updatedBy: null };
  // A row written by an older or newer release may hold fields this one does not know: keep what still validates.
  const parsed = organisationBody.safeParse(row.value);
  if (!parsed.success) logger.warn({ issues: parsed.error.issues.length }, "stored organisation settings do not validate; using defaults for them");
  return { overrides: parsed.success ? parsed.data : {}, updatedAt: row.updatedAt, updatedBy: row.updatedBy };
}

export async function getOrganisation(): Promise<Organisation> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  try {
    const value = resolveOrganisation((await readOverrides()).overrides);
    cache = { at: Date.now(), value };
    return value;
  } catch (error) {
    // The public config must answer even while the database is unreachable.
    logger.error({ err: error }, "could not read organisation settings; using defaults");
    return resolveOrganisation({});
  }
}

export function clearSettingsCache(): void {
  cache = null;
}

export async function getSettingsForAdmin() {
  const { overrides, updatedAt, updatedBy } = await readOverrides();
  let updatedByName: string | null = null;
  if (updatedBy) {
    const [u] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, updatedBy)).limit(1);
    updatedByName = u?.name ?? null;
  }
  return {
    organisation: resolveOrganisation(overrides),
    overrides,
    defaults: DEFAULT_ORGANISATION,
    updatedAt,
    updatedBy: updatedByName,
    /** The date of the policy files this server publishes (legal/), for the note on the Settings page. */
    legalVersionText: LEGAL_VERSION_TEXT,
  };
}

/** Replaces the saved details with `overrides` (fields left out fall back to the environment and defaults). */
export async function saveOrganisation(overrides: OrganisationOverrides, actorId: string) {
  const before = (await readOverrides()).overrides;
  await db
    .insert(appSettings)
    .values({ key: KEY, value: overrides, updatedBy: actorId })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: overrides, updatedAt: new Date(), updatedBy: actorId } });
  clearSettingsCache();
  const changed = changedFields(before, overrides);
  return { settings: await getSettingsForAdmin(), changed };
}

function changedFields(before: OrganisationOverrides, after: OrganisationOverrides): string[] {
  const flat = (o: OrganisationOverrides) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) {
      if (v && typeof v === "object") for (const [k2, v2] of Object.entries(v)) out[`${k}.${k2}`] = v2;
      else out[k] = v;
    }
    return out;
  };
  const a = flat(before);
  const b = flat(after);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort();
}
