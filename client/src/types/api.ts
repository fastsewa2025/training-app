/**
 * Shapes of what the API sends, as the server builds them (server/routes/*.ts). Dates arrive as ISO strings.
 * Keep these in step with the routes; server/tests/client-contract.test.ts checks real server answers against them.
 * (No React Native imports here, so the server's tests can use these types too.)
 */
import type { Category, CertificateRoute, ContentType, Difficulty, Lang, LegalDoc, Level, Role, Trade } from "@shared/constants";
import type { OrganisationDetails } from "@shared/organisation";
import type { Grant, Permission } from "@shared/permissions";

export type { Category, CertificateRoute, ContentType, Difficulty, Grant, Lang, LegalDoc, Level, Permission, Role, Trade };

// ─── Auth ─────────────────────────────────────────────────────────────────────
export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  preferredLang: Lang;
  avatarUrl: string | null;
  email: string | null;
  phoneNumber: string | null;
  /** The number was confirmed with an SMS code: the person can sign in with codes sent to it. */
  phoneVerified: boolean;
  /** False for a learner who registered with a mobile number and never chose a password. */
  hasPassword: boolean;
  /** YYYY-MM-DD. Required for new registrations (18+); older accounts may not have it yet. */
  dateOfBirth: string | null;
  trade: Trade | null;
  experienceYears: number | null;
  city: string | null;
  district: string | null;
  /** Agreed to promotional messages (separate from training updates; can be withdrawn any time). */
  marketingConsent: boolean;
  /** Someone to use the person's data rights after death or incapacity (DPDP Act). */
  nominee: Nominee | null;
  /** After a certificate was cancelled for malpractice: no quizzes until then. */
  assessmentBarredUntil: string | null;
  /** True after an administrator issued a one-time password: nothing else works until a new one is chosen. */
  mustChangePassword: boolean;
  /**
   * True while a learner has not accepted the privacy notice the server shows now (an account made by a
   * trainer, an account from before consent was recorded, or a notice that has changed since). Nothing
   * but the consent screen, signing out and the learner's data rights works until then.
   */
  consentRequired: boolean;
  /** Staff: an authenticator app is set up. */
  twoFactorEnabled: boolean;
  /** An Admin or Super Admin without an authenticator app: they must set one up (in the admin console). */
  twoFactorSetupRequired: boolean;
  /** Staff: what the admin console may show. Empty for learners. */
  permissions: Partial<Record<Permission, Grant>>;
  createdAt: string;
}

export interface Nominee {
  name: string;
  relation: string | null;
  phone: string | null;
}

export interface AuthResult {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/** POST /auth/login for staff with an authenticator app: the password step is done, the code is next. */
export interface TwoFactorChallenge {
  twoFactorRequired: true;
  challengeToken: string;
  expiresInSeconds: number;
}

/** POST /auth/otp/request (and /phone/request, /otp/confirm/request): a code was sent. */
export interface OtpTicket {
  requestId: string;
  /** "+91XXXXXX3210" */
  maskedPhone: string;
  expiresInSeconds: number;
  resendInSeconds: number;
}

/** POST /auth/otp/verify */
export type OtpVerifyResult =
  | ({ status: "signed_in" } & AuthResult)
  | {
      status: "register";
      /** Proves the number for POST /auth/register/phone. */
      registrationToken: string;
      expiresInSeconds: number;
      maskedPhone: string;
      /** The number is on an account that was never verified (sign in with the password, then verify it). */
      accountWithUnverifiedNumber: boolean;
      registrationCodeRequired: boolean;
    };

/** The company behind the app and the people to contact (Settings page of the admin console). */
export type OrganisationInfo = OrganisationDetails;

/** GET /config — public, lets the app adapt without a new release. */
export interface AppConfig {
  apiVersion: number;
  registrationMode: "open" | "code" | "closed";
  registrationCodeRequired: boolean;
  passwordResetByEmail: boolean;
  /** "Continue with mobile number" (SMS one-time codes) is available. */
  smsLogin: boolean;
  minimumAge: number;
  consentVersion: string;
  legalVersion: string;
  /** Web addresses of the policies (built-in pages, or the company's own). */
  policies: Record<LegalDoc, string>;
  organisation: OrganisationInfo;
  privacyPolicyUrl: string | null;
  termsUrl: string | null;
  supportEmail: string | null;
  supportPhone: string | null;
  serverTime: string;
}

/** GET /legal/:doc — a policy as Markdown (the small dialect of shared/markdown.ts). */
export interface LegalDocument {
  doc: LegalDoc;
  lang: Lang;
  title: string;
  version: string;
  versionText: string;
  url: string;
  markdown: string;
}

// ─── Courses ──────────────────────────────────────────────────────────────────
interface CourseBase {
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
}

/** GET /courses */
export interface CourseListItem extends CourseBase {
  moduleCount: number;
  lessonCount: number;
  enrolled: boolean;
  completionPercent: number;
  completedAt: string | null;
}

export interface LessonOutline {
  id: string;
  moduleId: string;
  title: string;
  titleHi: string | null;
  contentType: ContentType;
  videoDurationSeconds: number | null;
  sortOrder: number;
  isRequired: boolean;
  completed: boolean;
}

export interface ModuleOutline {
  id: string;
  title: string;
  titleHi: string | null;
  description: string | null;
  descriptionHi: string | null;
  sortOrder: number;
  hasQuiz: boolean;
  quizPassed: boolean;
  completed: boolean;
  lessons: LessonOutline[];
}

export interface EnrollmentView {
  id: string;
  enrolledAt: string;
  completedAt: string | null;
  completionPercent: number;
}

/** GET /courses/:id — outline only; lesson text and media URLs come from the lesson endpoint. */
export interface CourseOutline extends CourseBase {
  /** Staff looking at a course they are not enrolled in. */
  preview: boolean;
  enrollment: EnrollmentView | null;
  modules: ModuleOutline[];
}

export interface QuizStatus {
  locked: boolean;
  passed: boolean;
  bestScore: number | null;
  attemptsToday: number;
  maxAttempts: number;
  /** Set when today's allowance is used up: when the next attempt is allowed. */
  nextAttemptAt: string | null;
}

/** GET /courses/module/:id */
export interface ModuleDetail {
  id: string;
  courseId: string;
  title: string;
  titleHi: string | null;
  description: string | null;
  descriptionHi: string | null;
  sortOrder: number;
  lessons: LessonOutline[];
  progress: { requiredLessons: number; requiredDone: number; lessonsDone: boolean; completed: boolean } | null;
  quiz: ({ id: string; title: string; passingScore: number } & QuizStatus) | null;
}

export interface LessonProgressView {
  lessonId: string;
  completed: boolean;
  videoProgressSeconds: number;
  /** Time the server itself measured between heartbeats. */
  watchedSeconds: number;
  requiredSeconds: number;
  canComplete: boolean;
  completedAt: string | null;
}

export type VideoProvider = "youtube" | "cloudinary" | "s3" | "local" | "external";

/** GET /courses/lesson/:id */
export interface LessonDetail {
  id: string;
  moduleId: string;
  courseId: string;
  title: string;
  titleHi: string | null;
  contentType: ContentType;
  videoUrl: string | null;
  videoProvider: VideoProvider | null;
  videoDurationSeconds: number | null;
  content: string | null;
  contentHi: string | null;
  imageUrl: string | null;
  sortOrder: number;
  isRequired: boolean;
  progress: LessonProgressView;
}

// ─── Progress ─────────────────────────────────────────────────────────────────
export interface CertificateIssued {
  id: string;
  certificateNumber: string;
  courseId: string;
  earnedAt: string;
}

/** POST /progress/lesson */
export interface RecordResult {
  progress: LessonProgressView;
  course: { percent: number; completed: boolean } | null;
  newCertificate: CertificateIssued | null;
}

export interface TaskLesson {
  id: string;
  moduleId: string;
  title: string;
  titleHi: string | null;
  contentType: ContentType;
  sortOrder: number;
  isRequired: boolean;
  completed: boolean;
}

export interface TaskModule {
  id: string;
  title: string;
  titleHi: string | null;
  sortOrder: number;
  lessons: TaskLesson[];
}

/** GET /progress/enrolled-courses */
export interface EnrolledCourse {
  id: string;
  title: string;
  titleHi: string | null;
  category: Category;
  completionPercent: number;
  completedAt: string | null;
  modules: TaskModule[];
}

/** GET /progress/stats */
export interface Stats {
  modulesCompleted: number;
  lessonsCompleted: number;
  certificatesEarned: number;
  coursesEnrolled: number;
  coursesCompleted: number;
  learningMinutes: number;
}

// ─── Quiz ─────────────────────────────────────────────────────────────────────
export interface QuizQuestion {
  id: string;
  question: string;
  questionHi: string | null;
  options: string[];
  optionsHi: string[] | null;
  sortOrder: number;
}

/** GET /quiz/module/:moduleId — never contains the answers. */
export interface QuizData {
  quiz: { id: string; title: string; passingScore: number; moduleId: string };
  questions: QuizQuestion[];
  status: QuizStatus;
}

export interface QuizFeedback {
  questionId: string;
  yourAnswer: number;
  isCorrect: boolean;
  /** Only after the quiz is passed. */
  correctAnswer?: number;
  explanation?: string | null;
  explanationHi?: string | null;
}

/** POST /quiz/:id/submit */
export interface QuizResult {
  score: number;
  passed: boolean;
  passingScore: number;
  correctCount: number;
  totalQuestions: number;
  feedback: QuizFeedback[];
  attemptsToday: number;
  attemptsRemaining: number;
  course: { percent: number; completed: boolean } | null;
  newCertificate: CertificateIssued | null;
}

// ─── Certificates ─────────────────────────────────────────────────────────────
/** Valid / Expired / Invalid (cancelled), as on the public verification page. */
export type CertificateStatus = "valid" | "expired" | "invalid";

/** Certification Policy, section 7: why the certificate may be cancelled, and the 7 days to explain. */
export interface CertificateNotice {
  sentAt: string;
  reason: string | null;
  respondBy: string;
  response: string | null;
  respondedAt: string | null;
}

/** GET /certificates */
export interface CertificateItem {
  id: string;
  certificateNumber: string;
  earnedAt: string;
  /** Three years after issue (Certification Policy, section 4). */
  validUntil: string;
  status: CertificateStatus;
  revoked: boolean;
  revokedReason: string | null;
  trade: Trade | null;
  level: Level | null;
  route: CertificateRoute;
  notice: CertificateNotice | null;
  courseId: string;
  courseTitle: string;
  courseTitleHi: string | null;
  courseCategory: Category;
}

/** GET /certificates/:id/download-link */
export interface DownloadLink {
  url: string;
  expiresAt: string;
}
