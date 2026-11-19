/** Shapes returned by the API (see server/services/*). Dates arrive as ISO strings. */
import type { Category, CertificateRoute, ContentType, Difficulty, Lang, LegalDoc, Level, Role, StaffRole, Trade } from "@shared/constants";
import type { OrganisationDetails } from "@shared/organisation";
import type { Grant, Permission } from "@shared/permissions";

export type { StaffRole };

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  preferredLang: Lang;
  avatarUrl: string | null;
  email: string | null;
  phoneNumber: string | null;
  mustChangePassword: boolean;
  /** An authenticator app is set up. */
  twoFactorEnabled: boolean;
  /** Admin or Super Admin without one: the API answers nothing but the setup until it is done. */
  twoFactorSetupRequired: boolean;
  /** What this person may do (shared/permissions.ts): true = everywhere, "own" = own courses only. */
  permissions: Partial<Record<Permission, Grant>>;
  createdAt: string;
}

/** POST /auth/login for an account with an authenticator app. */
export interface TwoFactorChallenge {
  twoFactorRequired: true;
  challengeToken: string;
  expiresInSeconds: number;
}

/** POST /auth/2fa/setup */
export interface TwoFactorSetup {
  secret: string;
  otpauthUrl: string;
  /** An SVG image (data: URL) of the QR code. */
  qrCode: string;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}
export interface AuthResult extends Tokens {
  user: PublicUser;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

// ─── insights ────────────────────────────────────────────────────────────────
export interface Dashboard {
  totalWorkers: number;
  activeWorkers: number;
  newWorkers7d: number;
  activeLearners7d: number;
  totalCourses: number;
  draftCourses: number;
  totalEnrollments: number;
  completedEnrollments: number;
  completionRate: number;
  certificatesIssued: number;
}
export interface CourseAnalyticsRow {
  courseId: string;
  courseTitle: string;
  isPublished: boolean;
  isArchived: boolean;
  enrolled: number;
  completed: number;
  averagePercent: number;
  certificates: number;
  completionRate: number;
}
export interface ActivityPoint {
  day: string;
  signups: number;
  enrolments: number;
  certificates: number;
}
export interface AuditEntry {
  id: string;
  actorId: string | null;
  actorUsername: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown> | null;
  ip: string | null;
  requestId: string | null;
  createdAt: string;
}

// ─── people ──────────────────────────────────────────────────────────────────
export interface WorkerRow {
  id: string;
  username: string;
  displayName: string;
  phoneNumber: string | null;
  phoneVerified: boolean;
  trade: Trade | null;
  district: string | null;
  email: string | null;
  preferredLang: Lang;
  isActive: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  coursesEnrolled: number;
  coursesCompleted: number;
  certificates: number;
}
export interface WorkerDetail {
  user: {
    id: string;
    username: string;
    displayName: string;
    phoneNumber: string | null;
    email: string | null;
    preferredLang: Lang;
    isActive: boolean;
    mustChangePassword: boolean;
    createdAt: string;
    lastLoginAt: string | null;
    consentVersion: string | null;
    consentAcceptedAt: string | null;
    phoneVerified: boolean;
    dateOfBirth: string | null;
    trade: Trade | null;
    experienceYears: number | null;
    city: string | null;
    district: string | null;
    marketingConsent: boolean;
    assessmentBarredUntil: string | null;
    /** Only for staff who may see everything about learners (not a trainer's view). */
    nominee?: { name: string; relation: string | null; phone: string | null } | null;
  };
  enrollments: { courseId: string; courseTitle: string; enrolledAt: string; completedAt: string | null; completionPercent: number }[];
  modules: { moduleId: string; moduleTitle: string; courseId: string; startedAt: string; completedAt: string | null; quizScore: number | null; quizPassed: boolean | null }[];
  certificates: {
    id: string;
    certificateNumber: string;
    earnedAt: string;
    validUntil: string;
    status: CertificateStatus;
    route: CertificateRoute;
    revokedAt: string | null;
    revokedReason: string | null;
    cancellationNoticeAt: string | null;
    courseId: string;
    courseTitle: string;
  }[];
}
export interface StaffRow {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  role: StaffRole;
  isActive: boolean;
  mustChangePassword: boolean;
  twoFactorEnabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}
export interface TrainerOption {
  id: string;
  username: string;
  displayName: string;
}
export interface TemporaryPassword {
  username: string;
  temporaryPassword: string;
  /** The one-time password stops working at this moment if it has not been used (TEMP_PASSWORD_TTL_HOURS). */
  expiresAt: string;
}
export type CertificateStatus = "valid" | "expired" | "invalid";
export interface CertificateInfo {
  id: string;
  certificateNumber: string;
  earnedAt: string;
  validUntil: string;
  status: CertificateStatus;
  trade: Trade | null;
  level: Level | null;
  route: CertificateRoute;
  revoked: boolean;
  revokedAt: string | null;
  revokedReason: string | null;
  /** Certification Policy 7: the learner was told and has 7 days to explain. */
  notice: { sentAt: string; reason: string | null; respondBy: string; response: string | null; respondedAt: string | null } | null;
  issuedBy: string | null;
  userId: string;
  username: string;
  holderName: string;
  courseId: string;
  courseTitle: string;
}

// ─── settings ────────────────────────────────────────────────────────────────
export interface Organisation extends OrganisationDetails {
  policyUrls: Partial<Record<LegalDoc, string>>;
}
/** GET /admin/settings */
export interface SettingsView {
  organisation: Organisation;
  /** Only what was saved here (the rest comes from the environment or the defaults). */
  overrides: Partial<Organisation>;
  defaults: Organisation;
  updatedAt: string | null;
  updatedBy: string | null;
  /** The date of the policy files the server publishes. */
  legalVersionText: string;
}

// ─── content ─────────────────────────────────────────────────────────────────
export type CourseStatus = "draft" | "published" | "archived";

export interface CourseRow {
  id: string;
  slug: string;
  title: string;
  titleHi: string | null;
  description: string;
  descriptionHi: string | null;
  category: Category;
  difficulty: Difficulty;
  thumbnailUrl: string | null;
  durationMinutes: number;
  isPublished: boolean;
  archivedAt: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  status: CourseStatus;
  trade: Trade | null;
  level: Level | null;
  /** The trainer who owns it (they edit it while it is not live). */
  trainerId: string | null;
  trainerName: string | null;
  /** The trainer asked an administrator to check it and make it live. */
  reviewRequestedAt: string | null;
  moduleCount: number;
  lessonCount: number;
  enrolled: number;
  completed: number;
}
export interface LessonSummary {
  id: string;
  moduleId: string;
  title: string;
  titleHi: string | null;
  contentType: ContentType;
  videoUrl: string | null;
  videoProvider: string | null;
  videoDurationSeconds: number | null;
  imageUrl: string | null;
  sortOrder: number;
  isRequired: boolean;
  hasText: boolean;
}
export interface LessonFull extends Omit<LessonSummary, "hasText"> {
  content: string | null;
  contentHi: string | null;
  courseId: string;
}
export interface QuizSummary {
  id: string;
  moduleId: string;
  title: string;
  passingScore: number;
  questionCount: number;
}
export interface ModuleNode {
  id: string;
  courseId: string;
  title: string;
  titleHi: string | null;
  description: string | null;
  descriptionHi: string | null;
  sortOrder: number;
  lessons: LessonSummary[];
  quiz: QuizSummary | null;
}
export interface CourseTree extends Omit<CourseRow, "moduleCount" | "lessonCount" | "enrolled" | "completed"> {
  modules: ModuleNode[];
}
export interface QuizQuestion {
  id?: string;
  question: string;
  questionHi: string | null;
  options: string[];
  optionsHi: string[] | null;
  correctIndex: number;
  explanation: string | null;
  explanationHi: string | null;
}
export interface QuizFull {
  id: string;
  moduleId: string;
  title: string;
  passingScore: number;
  questions: QuizQuestion[];
}

// ─── media ───────────────────────────────────────────────────────────────────
export interface MediaConfig {
  enabled: boolean;
  provider: "none" | "local" | "s3" | "cloudinary";
  maxImageBytes: number;
  maxVideoBytes: number;
  imageTypes: string[];
  videoTypes: string[];
}
export interface UploadTicket {
  uploadId: string;
  provider: "local" | "s3" | "cloudinary";
  method: "PUT" | "POST";
  url: string;
  headers?: Record<string, string>;
  fields?: Record<string, string>;
  fileField?: string;
  expiresAt: string;
  maxBytes: number;
}
export interface BroadcastResult {
  /** "sent": every batch was delivered to Expo before the answer. "sending": still going out; the totals arrive in the audit log. */
  status: "sent" | "sending";
  devices: number;
  sent: number;
  failed: number;
  disabled: number;
}
