/**
 * Value lists used by the API, the mobile app and the admin console. Dependency-free on purpose
 * (see validation.ts): the database schema builds its enums from these, so the lists cannot drift.
 */

/**
 * Staff roles from the RBAC specification (lowest privilege last), then learners ("worker").
 * super_admin: the business owner; admin: manager; trainer: instructor; support: view-only help desk.
 */
export const ROLES = ["super_admin", "admin", "trainer", "support", "worker"] as const;
export const STAFF_ROLES = ["super_admin", "admin", "trainer", "support"] as const;
export const CATEGORIES = ["safety", "basics", "tools", "discipline", "electrical", "plumbing", "masonry", "equipment"] as const;
export const DIFFICULTIES = ["beginner", "intermediate", "advanced"] as const;
export const CONTENT_TYPES = ["video", "text", "image", "quiz"] as const;
export const LANGS = ["en", "hi"] as const;

/** Construction trades the Terms of Use name, plus general site work and "other". Certificates are issued by trade and level. */
export const TRADES = ["masonry", "bar_bending", "shuttering", "plastering", "tiling", "painting", "plumbing", "electrical", "general", "other"] as const;
/** Certificate levels (Certification & Assessment Policy, section 4: Helper, Assistant Mason, Mason / Skilled). */
export const LEVELS = ["helper", "assistant", "skilled"] as const;
/** How a certificate was earned: the course and its assessment, or Recognition of Prior Learning. */
export const CERTIFICATE_ROUTES = ["training", "rpl"] as const;

export type Role = (typeof ROLES)[number];
export type StaffRole = (typeof STAFF_ROLES)[number];
export type Category = (typeof CATEGORIES)[number];
export type Difficulty = (typeof DIFFICULTIES)[number];
export type ContentType = (typeof CONTENT_TYPES)[number];
export type Lang = (typeof LANGS)[number];
export type Trade = (typeof TRADES)[number];
export type Level = (typeof LEVELS)[number];
export type CertificateRoute = (typeof CERTIFICATE_ROUTES)[number];

export const TRADE_LABELS: Record<Trade, { en: string; hi: string }> = {
  masonry: { en: "Masonry", hi: "चिनाई (राजमिस्त्री)" },
  bar_bending: { en: "Bar bending", hi: "सरिया बंधाई" },
  shuttering: { en: "Shuttering", hi: "शटरिंग" },
  plastering: { en: "Plastering", hi: "प्लास्टर" },
  tiling: { en: "Tiling", hi: "टाइल लगाना" },
  painting: { en: "Painting", hi: "पेंटिंग" },
  plumbing: { en: "Plumbing", hi: "प्लंबिंग" },
  electrical: { en: "Electrical work", hi: "बिजली का काम" },
  general: { en: "General construction", hi: "सामान्य निर्माण कार्य" },
  other: { en: "Other", hi: "अन्य" },
};

export const LEVEL_LABELS: Record<Level, { en: string; hi: string }> = {
  helper: { en: "Helper", hi: "हेल्पर" },
  assistant: { en: "Assistant", hi: "सहायक" },
  skilled: { en: "Skilled", hi: "कुशल" },
};

export const ROUTE_LABELS: Record<CertificateRoute, { en: string; hi: string }> = {
  training: { en: "Training", hi: "प्रशिक्षण" },
  rpl: { en: "Recognition of Prior Learning (RPL)", hi: "पूर्व अनुभव की मान्यता (RPL)" },
};

export const ROLE_LABELS: Record<Role, { en: string; hi: string }> = {
  super_admin: { en: "Super Admin (Owner)", hi: "सुपर एडमिन (मालिक)" },
  admin: { en: "Admin (Manager)", hi: "एडमिन (मैनेजर)" },
  trainer: { en: "Trainer", hi: "ट्रेनर" },
  support: { en: "Support (view only)", hi: "सपोर्ट (केवल देखना)" },
  worker: { en: "Learner", hi: "शिक्षार्थी" },
};

/** The policy documents (legal/<lang>/<doc>.md), served at /legal/<doc> and /api/v1/legal/<doc>. */
export const LEGAL_DOCS = ["terms", "privacy", "refund", "certification", "delete-account"] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];

export const LEGAL_DOC_TITLES: Record<LegalDoc, { en: string; hi: string }> = {
  terms: { en: "Terms of Use", hi: "उपयोग की शर्तें" },
  privacy: { en: "Privacy Policy", hi: "गोपनीयता नीति" },
  refund: { en: "Refund & Cancellation Policy", hi: "रिफंड नीति" },
  certification: { en: "Certification & Assessment Policy", hi: "सर्टिफिकेट और असेसमेंट नीति" },
  "delete-account": { en: "Delete Your Account", hi: "खाता डिलीट करें" },
};

export const isLegalDoc = (value: unknown): value is LegalDoc => typeof value === "string" && (LEGAL_DOCS as readonly string[]).includes(value);
