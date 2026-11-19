/** Everything the screens import as "@/types": the API shapes (api.ts) and the navigation parameter lists. */
import type { NavigatorScreenParams } from "@react-navigation/native";
import type { LegalDoc } from "@shared/constants";

export * from "./api";

// ─── Navigation ──────────────────────────────────────────────────────────────
export type TabParamList = {
  Learn: undefined;
  Tasks: undefined;
  Profile: undefined;
};

/** One stack for the whole app; which screens exist depends on who is signed in (see navigation/index.tsx). */
export type AppParamList = {
  // signed out
  Login: { notice?: "passwordReset" } | undefined;
  Register: undefined;
  ForgotPassword: undefined;
  ResetPassword: { email: string };
  /** "Continue with mobile number" (SMS code). */
  PhoneLogin: undefined;
  /** The short registration after a new number was proven with a code. */
  PhoneRegister: { registrationToken: string; maskedPhone: string; registrationCodeRequired: boolean; accountWithUnverifiedNumber: boolean };
  // any time (signed in or not)
  Help: undefined;
  /** Without `doc`: the list of policies. */
  Policy: { doc?: LegalDoc } | undefined;
  VerifyCertificate: { number?: string } | undefined;
  // signed in
  Tabs: NavigatorScreenParams<TabParamList> | undefined;
  CourseDetail: { courseId: string };
  ModuleDetail: { moduleId: string };
  LessonDetail: { lessonId: string };
  Quiz: { moduleId: string };
  Search: undefined;
  EditProfile: undefined;
  ChangePassword: undefined;
  DeleteAccount: undefined;
  /** Add or change the learner's mobile number (proven with a code). */
  PhoneVerify: undefined;
  /** The learner explains, after a notice that a certificate may be cancelled (Certification Policy 7). */
  CertificateResponse: { certificateId: string; reason: string | null; respondBy: string; response: string | null };
  // signed in, but an administrator issued a one-time password: only this screen until a new one is chosen
  ForcedPassword: undefined;
  // signed in, but the learner has not accepted the current privacy notice: this screen (and DeleteAccount) only
  Consent: undefined;
  // signed in as an Admin or Super Admin without two-step sign-in: set it up in the admin console first
  TwoFactorRequired: undefined;
};
