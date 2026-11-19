/**
 * Public certificate verification — the page the QR code on every certificate opens, and the JSON
 * behind it. No login: an employer or inspector must be able to check a certificate. Numbers are
 * ~59 random bits, so they cannot be guessed or enumerated.
 *
 * Certification & Assessment Policy, section 8: verification shows only the name, trade, level,
 * issue date and status (Valid / Expired / Invalid) — plus the course and validity date printed on
 * the certificate. Never a phone number, address or any identity number. A certificate whose holder
 * deleted their account without keeping it verifiable no longer exists, so it shows "not found".
 */
import { Router } from "express";
import { eq } from "drizzle-orm";
import { LEVEL_LABELS, ROUTE_LABELS, TRADE_LABELS, type CertificateRoute, type Level, type Trade } from "@shared/constants";
import { certificates, courses, users } from "@shared/schema";
import { db } from "../db";
import { notFound } from "../errors";
import type { Limiters } from "../middleware/rateLimit";
import { certificateStatus, issueDay, issueDayLong, parseCertificateNumber, type CertificateStatus } from "../services/certificate";
import { getOrganisation } from "../services/settings";
import { paramStr } from "../utils/params";

type Label = { en: string; hi: string };

export interface VerifyResult {
  status: CertificateStatus;
  valid: boolean;
  /** Withdrawn by the issuer (status "invalid"). */
  revoked: boolean;
  certificateNumber: string;
  holderName: string;
  courseTitle: string;
  trade: Trade | null;
  tradeLabel: Label | null;
  level: Level | null;
  levelLabel: Label | null;
  route: CertificateRoute;
  routeLabel: Label;
  /** Calendar day of issue in India time (YYYY-MM-DD), the same day the PDF prints. */
  issuedOn: string;
  /** The same day as printed on the certificate ("24 October 2026"). */
  issuedOnText: string;
  validUntil: string;
  validUntilText: string;
}

export async function lookupCertificate(raw: string): Promise<VerifyResult | null> {
  const number = parseCertificateNumber(raw);
  if (!number) return null;
  const [row] = await db
    .select({
      number: certificates.certificateNumber,
      earnedAt: certificates.earnedAt,
      validUntil: certificates.validUntil,
      revokedAt: certificates.revokedAt,
      issuedName: certificates.issuedName,
      issuedCourseTitle: certificates.issuedCourseTitle,
      trade: certificates.trade,
      level: certificates.level,
      route: certificates.route,
      workerName: users.displayName,
      courseTitle: courses.title,
    })
    .from(certificates)
    .innerJoin(users, eq(users.id, certificates.userId))
    .innerJoin(courses, eq(courses.id, certificates.courseId))
    .where(eq(certificates.certificateNumber, number))
    .limit(1);
  if (!row) return null;
  const status = certificateStatus(row);
  const trade = (row.trade as Trade | null) ?? null;
  const level = (row.level as Level | null) ?? null;
  const route = (row.route as CertificateRoute) ?? "training";
  return {
    status,
    valid: status === "valid",
    revoked: status === "invalid",
    certificateNumber: row.number,
    holderName: row.issuedName ?? row.workerName,
    courseTitle: row.issuedCourseTitle ?? row.courseTitle,
    trade,
    tradeLabel: trade ? TRADE_LABELS[trade] : null,
    level,
    levelLabel: level ? LEVEL_LABELS[level] : null,
    route,
    routeLabel: ROUTE_LABELS[route],
    issuedOn: issueDay(row.earnedAt),
    issuedOnText: issueDayLong(row.earnedAt),
    validUntil: issueDay(row.validUntil),
    validUntilText: issueDayLong(row.validUntil),
  };
}

/** GET /api/v1/verify/:number */
export function verifyApiRoutes(l: Limiters): Router {
  const r = Router();
  r.get("/:number", l.publicVerify, async (req, res) => {
    const result = await lookupCertificate(paramStr(req.params.number));
    if (!result) throw notFound("Certificate");
    res.json(result);
  });
  return r;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

const TONE = { ok: "#1B7F3B", warn: "#8A5A00", bad: "#B3261E" } as const;

function page(opts: { title: string; tone: keyof typeof TONE; brand: string; body: string; footer: string }): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${escapeHtml(opts.title)} · ${escapeHtml(opts.brand)}</title>
<style>
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans","Noto Sans Devanagari",sans-serif;background:#FFFDF7;color:#2C2C2C}
main{max-width:520px;margin:0 auto;padding:32px 20px}
.brand{color:#FF6B2C;font-weight:700;letter-spacing:.06em;font-size:13px;text-transform:uppercase}
.card{margin-top:16px;padding:24px;border:1px solid #E8E2D4;border-radius:14px;background:#fff}
.status{font-size:22px;font-weight:700;color:${TONE[opts.tone]}}
dl{margin:20px 0 0}dt{font-size:12px;color:#777;text-transform:uppercase;letter-spacing:.04em;margin-top:14px}dd{margin:2px 0 0;font-size:17px;word-break:break-word}
p.note{color:#777;font-size:13px;margin-top:20px}
footer{color:#777;font-size:12px;margin-top:16px;line-height:1.5}
a{color:#B34A16}
</style></head><body><main>
<div class="brand">${escapeHtml(opts.brand)}</div>
<div class="card">${opts.body}</div>
<footer>${opts.footer}</footer>
</main></body></html>`;
}

const HEADINGS: Record<CertificateStatus, { text: string; tone: keyof typeof TONE; note: string }> = {
  valid: { text: "Valid certificate ✓ / मान्य प्रमाणपत्र", tone: "ok", note: "" },
  expired: {
    text: "Expired / अवधि समाप्त",
    tone: "warn",
    note: "This certificate was genuine but its validity period has ended. It can be renewed by a refresher and re-assessment. / इस प्रमाणपत्र की वैधता समाप्त हो चुकी है।",
  },
  invalid: {
    text: "Invalid / अमान्य",
    tone: "bad",
    note: "This certificate has been cancelled by the issuer and is no longer valid. / यह प्रमाणपत्र रद्द कर दिया गया है।",
  },
};

/** GET /verify/:number — the human-readable page behind the certificate's QR code. */
export function verifyPageRoutes(l: Limiters): Router {
  const r = Router();
  r.get("/:number", l.publicVerify, async (req, res) => {
    const [result, org] = await Promise.all([lookupCertificate(paramStr(req.params.number)), getOrganisation()]);
    res.set({
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    const footer =
      `Issued by ${escapeHtml(org.legalName)}${org.cin ? ` (CIN ${escapeHtml(org.cin)})` : ""}. ` +
      `A Fastsewa certificate is a private skill certificate, not a government qualification. ` +
      `<a href="/legal/certification">Certification &amp; Assessment Policy</a>`;

    if (!result) {
      res.status(404).send(
        page({
          title: "Certificate not found",
          tone: "bad",
          brand: org.brandName,
          body: `<div class="status">Certificate not found / प्रमाणपत्र नहीं मिला</div>
           <p class="note">We could not find a certificate with that number. Check the number printed on the certificate and try again.<br>
           कृपया प्रमाणपत्र पर छपा नंबर जाँचें।</p>`,
          footer,
        })
      );
      return;
    }

    const h = HEADINGS[result.status];
    const row = (label: string, value: string | null) => (value ? `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>` : "");
    res.send(
      page({
        title: h.text,
        tone: h.tone,
        brand: org.brandName,
        body: `<div class="status">${escapeHtml(h.text)}</div>
         <dl>
           ${row("Awarded to / प्रदान किया गया", result.holderName)}
           ${row("Trade / ट्रेड", result.tradeLabel ? `${result.tradeLabel.en} / ${result.tradeLabel.hi}` : null)}
           ${row("Level / लेवल", result.levelLabel ? `${result.levelLabel.en} / ${result.levelLabel.hi}` : null)}
           ${row("Course / कोर्स", result.courseTitle)}
           ${row("Route / तरीका", result.route === "rpl" ? "Recognition of Prior Learning (RPL)" : "Training")}
           ${row("Issued on / जारी तिथि", result.issuedOnText)}
           ${row("Valid until / वैध तिथि तक", result.validUntilText)}
           ${row("Certificate No.", result.certificateNumber)}
         </dl>
         ${h.note ? `<p class="note">${escapeHtml(h.note)}</p>` : ""}`,
        footer,
      })
    );
  });
  return r;
}
