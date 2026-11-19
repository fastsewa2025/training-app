/**
 * Who may do what in the admin console: the permission matrix of the RBAC specification
 * ("FastSewa Skill App — Admin Dashboard, Role-Based Access Control"), in one place.
 *
 * The API enforces it (server/middleware/auth.ts `requirePermission` plus the "own" checks in the
 * services) and the console reads the same table to decide which pages and buttons to show, so the
 * two can never disagree. To change what a role may do, change this table: the owner's approval is
 * the only other thing the specification asks for.
 *
 *  - `true`  : on the whole platform
 *  - `"own"` : only on the trainer's own courses and the learners enrolled in them
 *  - absent  : not allowed
 */
import { STAFF_ROLES, type Role, type StaffRole } from "./constants";

export const PERMISSIONS = [
  "dashboard.view",
  "learners.view",
  "learners.create",
  /** Change details, deactivate and reactivate, issue a one-time password. */
  "learners.edit",
  /** Erase a learner's data (DPDP erasure on their behalf). */
  "learners.erase",
  "learners.export",
  "courses.view",
  "courses.create",
  /** Change a course, its modules, lessons and quizzes (a trainer: only while it is not live). */
  "courses.edit",
  /** Make a course live, or take it offline. */
  "courses.publish",
  "courses.archive",
  "courses.delete",
  "certificates.view",
  "certificates.issue",
  /** Send a cancellation notice, cancel (withdraw) and reinstate. */
  "certificates.withdraw",
  "notifications.send",
  "staff.manage",
  "audit.view",
  "settings.manage",
  "media.upload",
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export type Grant = true | "own";

const MATRIX: Record<StaffRole, Partial<Record<Permission, Grant>>> = {
  // Full access to everything, including staff accounts, roles, billing and settings.
  super_admin: Object.fromEntries(PERMISSIONS.map((p) => [p, true])) as Record<Permission, Grant>,
  // Learners, courses, certificates and notifications. Not staff, billing or settings; reads the audit log.
  admin: {
    "dashboard.view": true,
    "learners.view": true,
    "learners.create": true,
    "learners.edit": true,
    "learners.export": true,
    "courses.view": true,
    "courses.create": true,
    "courses.edit": true,
    "courses.publish": true,
    "courses.archive": true,
    "certificates.view": true,
    "certificates.issue": true,
    "certificates.withdraw": true,
    "notifications.send": true,
    "audit.view": true,
    "media.upload": true,
  },
  // Own courses and lessons, the learners enrolled in them, certificates for own courses.
  trainer: {
    "dashboard.view": "own",
    "learners.view": "own",
    "courses.view": "own",
    "courses.create": true,
    "courses.edit": "own",
    "certificates.view": "own",
    "certificates.issue": "own",
    "media.upload": true,
  },
  // View learners, courses and certificates to help with queries; cannot create, edit or delete anything.
  support: {
    "dashboard.view": true,
    "learners.view": true,
    "courses.view": true,
    "certificates.view": true,
  },
};

export const isStaffRole = (role: Role | string): role is StaffRole => (STAFF_ROLES as readonly string[]).includes(role);

/** The grant a role has for a permission, or false. */
export function grantOf(role: Role, permission: Permission): Grant | false {
  if (!isStaffRole(role)) return false;
  return MATRIX[role][permission] ?? false;
}

export const can = (role: Role, permission: Permission): boolean => grantOf(role, permission) !== false;

/** Every permission a role has (what the console is told at sign-in). */
export function permissionsOf(role: Role): Partial<Record<Permission, Grant>> {
  if (!isStaffRole(role)) return {};
  return { ...MATRIX[role] };
}

/** Two-factor authentication is required for Admin and Super Admin accounts (optional for other staff). */
export const requiresTwoFactor = (role: Role): boolean => role === "super_admin" || role === "admin";

/** A newly added staff member starts with the lowest role; only the Super Admin can upgrade it. */
export const DEFAULT_STAFF_ROLE: StaffRole = "support";
