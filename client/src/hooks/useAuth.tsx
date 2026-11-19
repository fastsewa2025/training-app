/**
 * Who is signed in. The tokens themselves live in the phone's keystore (lib/storage.ts) and are
 * handled by the API client; this layer decides which part of the app to show:
 *
 *   loading      → checking whether the stored session still works
 *   signedOut    → login / registration
 *   signedIn     → the app (or, while `user.mustChangePassword`, only the "choose a new password" screen;
 *                  then, while `user.consentRequired`, only the "accept the privacy notice" screen)
 *   unreachable  → a session exists but the server cannot be reached and nothing is saved yet
 *
 * A signed-in person who loses signal keeps working: the profile is remembered in the keystore and the
 * course data in the offline cache, so opening the app in a basement shows their courses, not a login.
 */
import type { Lang, Trade } from "@shared/constants";
import { normalizeUsername } from "@shared/validation";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { currentLanguage, setLanguage as applyLanguage } from "@/i18n";
import { ApiError, api, sessionEvents, tokenStore } from "@/lib/api";
import { unregisterPushToken } from "@/lib/push";
import { forgetUserData } from "@/lib/queryClient";
import { forgetLegacyTokens, secureStore } from "@/lib/storage";
import type { AuthResult, AuthUser, Nominee, OtpTicket, OtpVerifyResult, TwoFactorChallenge } from "@/types";

export type { AuthUser };
export type AuthStatus = "loading" | "signedOut" | "signedIn" | "unreachable";

export interface RegisterInput {
  username: string;
  password: string;
  displayName: string;
  /** YYYY-MM-DD; the server refuses anyone under 18. */
  dateOfBirth: string;
  trade?: Trade | null;
  email?: string;
  phoneNumber?: string;
  registrationCode?: string;
  acceptTerms: boolean;
  confirmAdult: boolean;
}

/** Registration after the mobile number was proven with a code: no username or password needed. */
export interface PhoneRegisterInput {
  registrationToken: string;
  displayName: string;
  dateOfBirth: string;
  trade?: Trade | null;
  registrationCode?: string;
  acceptTerms: boolean;
  confirmAdult: boolean;
}

export interface ProfilePatch {
  displayName?: string;
  phoneNumber?: string | null;
  email?: string | null;
  dateOfBirth?: string | null;
  trade?: Trade | null;
  experienceYears?: number | null;
  city?: string | null;
  district?: string | null;
  marketingConsent?: boolean;
  nominee?: Nominee | null;
  /** Needed when the e-mail address changes: that address receives the password-reset codes. */
  currentPassword?: string;
  /** Instead of the password: proof from a code sent to the learner's own number (POST /auth/otp/confirm). */
  confirmationToken?: string;
}

/** Password, or a confirmation from an SMS code (for accounts without a password, or by choice). */
export interface IdentityProof {
  password?: string;
  confirmationToken?: string;
}

interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  /** Shown once on the login screen after the server ended the session. */
  notice: "sessionEnded" | null;
  dismissNotice(): void;
  retry(): Promise<void>;
  /** Resolves with a challenge when the account also needs an authenticator code (staff). */
  login(username: string, password: string): Promise<TwoFactorChallenge | null>;
  completeTwoFactor(challengeToken: string, code: string): Promise<void>;
  /** "Continue with mobile number": sends a code. */
  requestSignInCode(phone: string): Promise<OtpTicket>;
  /** Signs in when an account uses the number; otherwise says how to register with it. */
  verifySignInCode(requestId: string, code: string): Promise<Extract<OtpVerifyResult, { status: "register" }> | null>;
  registerWithPhone(input: PhoneRegisterInput): Promise<void>;
  register(input: RegisterInput): Promise<void>;
  logout(): Promise<void>;
  updateProfile(patch: ProfilePatch): Promise<void>;
  setLanguage(lang: Lang): Promise<void>;
  changePassword(proof: IdentityProof & { currentPassword?: string }, newPassword: string): Promise<void>;
  /** Records that the learner accepted the privacy notice and terms the server shows now. */
  acceptConsent(input: { acceptTerms: boolean; confirmAdult: boolean; dateOfBirth?: string }): Promise<void>;
  deleteAccount(proof: IdentityProof, keepCertificates: boolean): Promise<void>;
  /** A code to the learner's own verified number, to confirm a sensitive step instead of the password. */
  requestConfirmationCode(): Promise<OtpTicket>;
  /** Exchanges that code for a short-lived confirmation token. */
  confirmWithCode(requestId: string, code: string): Promise<string>;
  /** Adds or changes the mobile number: a code goes to the new number. */
  requestPhoneVerification(phone: string): Promise<OtpTicket>;
  verifyPhone(requestId: string, code: string): Promise<void>;
  exportData(): Promise<string>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const USER_KEY = "fastsewa.user";
/** How long sign-out waits for the server before signing out on this phone regardless. */
const LOGOUT_WAIT_MS = 4000;

async function readCachedUser(): Promise<AuthUser | null> {
  try {
    const raw = await secureStore.getItem(USER_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<AuthUser>) : null;
    return parsed && typeof parsed.id === "string" && typeof parsed.username === "string" ? (parsed as AuthUser) : null;
  } catch {
    return null;
  }
}

async function cacheUser(user: AuthUser | null): Promise<void> {
  try {
    if (user) await secureStore.setItem(USER_KEY, JSON.stringify(user));
    else await secureStore.removeItem(USER_KEY);
  } catch {
    /* the profile is re-fetched at the next start */
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [notice, setNotice] = useState<"sessionEnded" | null>(null);
  const userRef = useRef<AuthUser | null>(null);

  const adopt = useCallback(async (next: AuthUser) => {
    userRef.current = next;
    setUser(next);
    await cacheUser(next);
  }, []);

  const endSession = useCallback(async (reason: "sessionEnded" | null) => {
    userRef.current = null;
    setUser(null);
    setNotice(reason);
    setStatus("signedOut");
    await Promise.all([tokenStore.clear(), cacheUser(null), forgetUserData()]);
  }, []);

  const restore = useCallback(async () => {
    setStatus("loading");
    await forgetLegacyTokens();
    const { refreshToken, accessToken } = await tokenStore.read();
    if (!refreshToken && !accessToken) {
      setStatus("signedOut");
      return;
    }
    try {
      const me = await api.get<AuthUser>("/auth/me");
      await adopt(me);
      setStatus("signedIn");
    } catch (error) {
      const unreachable = error instanceof ApiError && (error.isConnectionProblem || error.status >= 500);
      if (unreachable) {
        const cached = await readCachedUser();
        if (cached) {
          userRef.current = cached;
          setUser(cached);
          setStatus("signedIn"); // offline: the offline cache serves the courses; the server is asked again on the next request
        } else {
          setStatus("unreachable");
        }
        return;
      }
      await endSession(null); // the stored session was refused: start from the login screen
    }
  }, [adopt, endSession]);

  useEffect(() => {
    void restore();
  }, [restore]);

  useEffect(() => {
    const offLost = sessionEvents.on("lost", () => {
      if (userRef.current) void endSession("sessionEnded");
    });
    const offPassword = sessionEvents.on("passwordChangeRequired", () => {
      const current = userRef.current;
      if (current && !current.mustChangePassword) void adopt({ ...current, mustChangePassword: true });
    });
    // The privacy notice changed while the app was open (or the cached profile predates it): show the consent screen.
    const offConsent = sessionEvents.on("consentRequired", () => {
      const current = userRef.current;
      if (current && !current.consentRequired) void adopt({ ...current, consentRequired: true });
    });
    return () => {
      offLost();
      offPassword();
      offConsent();
    };
  }, [adopt, endSession]);

  const startSession = useCallback(
    async (result: AuthResult) => {
      await forgetUserData(); // never inherit another person's cached courses
      await tokenStore.write({ accessToken: result.accessToken, refreshToken: result.refreshToken });
      await adopt(result.user);
      setNotice(null);
      setStatus("signedIn");
    },
    [adopt]
  );

  const login = useCallback(
    async (username: string, password: string) => {
      const result = await api.post<AuthResult | TwoFactorChallenge>("/auth/login", { username: normalizeUsername(username), password }, { auth: false });
      if ("twoFactorRequired" in result) return result; // staff with an authenticator app: the code is next
      await startSession(result);
      void applyLanguage(result.user.preferredLang); // the language chosen on an earlier phone follows the person
      return null;
    },
    [startSession]
  );

  const completeTwoFactor = useCallback(
    async (challengeToken: string, code: string) => {
      const result = await api.post<AuthResult>("/auth/login/2fa", { challengeToken, code: code.trim() }, { auth: false });
      await startSession(result);
      void applyLanguage(result.user.preferredLang);
    },
    [startSession]
  );

  const requestSignInCode = useCallback((phone: string) => api.post<OtpTicket>("/auth/otp/request", { phone: phone.trim() }, { auth: false }), []);

  const verifySignInCode = useCallback(
    async (requestId: string, code: string) => {
      const result = await api.post<OtpVerifyResult>("/auth/otp/verify", { requestId, code: code.trim() }, { auth: false });
      if (result.status === "register") return result;
      const { status: _status, ...auth } = result;
      await startSession(auth);
      void applyLanguage(auth.user.preferredLang);
      return null;
    },
    [startSession]
  );

  const registerWithPhone = useCallback(
    async (input: PhoneRegisterInput) => {
      const result = await api.post<AuthResult>(
        "/auth/register/phone",
        {
          registrationToken: input.registrationToken,
          displayName: input.displayName,
          dateOfBirth: input.dateOfBirth,
          trade: input.trade ?? undefined,
          registrationCode: input.registrationCode?.trim() || undefined,
          acceptTerms: input.acceptTerms,
          confirmAdult: input.confirmAdult,
          preferredLang: currentLanguage(),
        },
        { auth: false }
      );
      await startSession(result);
    },
    [startSession]
  );

  const register = useCallback(
    async (input: RegisterInput) => {
      const body = {
        username: normalizeUsername(input.username),
        password: input.password,
        displayName: input.displayName,
        dateOfBirth: input.dateOfBirth,
        trade: input.trade ?? undefined,
        email: input.email?.trim() || undefined,
        phoneNumber: input.phoneNumber?.trim() || undefined,
        registrationCode: input.registrationCode?.trim() || undefined,
        acceptTerms: input.acceptTerms,
        confirmAdult: input.confirmAdult,
        preferredLang: currentLanguage(),
      };
      const result = await api.post<AuthResult>("/auth/register", body, { auth: false });
      await startSession(result);
    },
    [startSession]
  );

  const logout = useCallback(async () => {
    const { refreshToken } = await tokenStore.read();
    // Best effort, and never for long: this phone is signed out whatever the server says.
    const serverSide = (async () => {
      try {
        await unregisterPushToken();
      } catch {
        /* offline: the server drops dead push addresses by itself */
      }
      try {
        await api.post("/auth/logout", { refreshToken: refreshToken ?? undefined }, { auth: false });
      } catch {
        /* the refresh token expires on its own */
      }
    })();
    await Promise.race([serverSide, new Promise<void>((resolve) => setTimeout(resolve, LOGOUT_WAIT_MS))]);
    await endSession(null);
  }, [endSession]);

  const updateProfile = useCallback(
    async (patch: ProfilePatch) => {
      await adopt(await api.patch<AuthUser>("/auth/me", patch));
    },
    [adopt]
  );

  const setLanguage = useCallback(
    async (lang: Lang) => {
      await applyLanguage(lang);
      const current = userRef.current;
      if (current && current.preferredLang !== lang) {
        try {
          await adopt(await api.patch<AuthUser>("/auth/me", { preferredLang: lang }));
        } catch {
          /* kept on this phone; the server copy is updated the next time the language is changed online */
        }
      }
    },
    [adopt]
  );

  const changePassword = useCallback(
    async (proof: IdentityProof & { currentPassword?: string }, newPassword: string) => {
      // The server signs every other phone out and answers with a fresh session for this one.
      const result = await api.post<AuthResult>("/auth/change-password", {
        currentPassword: proof.currentPassword ?? proof.password,
        confirmationToken: proof.confirmationToken,
        newPassword,
      });
      await tokenStore.write({ accessToken: result.accessToken, refreshToken: result.refreshToken });
      await adopt(result.user);
    },
    [adopt]
  );

  const acceptConsent = useCallback(
    async (input: { acceptTerms: boolean; confirmAdult: boolean; dateOfBirth?: string }) => {
      await adopt(await api.post<AuthUser>("/auth/consent", input));
    },
    [adopt]
  );

  const deleteAccount = useCallback(
    async (proof: IdentityProof, keepCertificates: boolean) => {
      await api.delete("/auth/me", { password: proof.password, confirmationToken: proof.confirmationToken, keepCertificates });
      await endSession(null);
    },
    [endSession]
  );

  const requestConfirmationCode = useCallback(() => api.post<OtpTicket>("/auth/otp/confirm/request", {}), []);

  const confirmWithCode = useCallback(async (requestId: string, code: string) => {
    const result = await api.post<{ confirmationToken: string }>("/auth/otp/confirm", { requestId, code: code.trim() });
    return result.confirmationToken;
  }, []);

  const requestPhoneVerification = useCallback((phone: string) => api.post<OtpTicket>("/auth/phone/request", { phone: phone.trim() }), []);

  const verifyPhone = useCallback(
    async (requestId: string, code: string) => {
      await adopt(await api.post<AuthUser>("/auth/phone/verify", { requestId, code: code.trim() }));
    },
    [adopt]
  );

  const exportData = useCallback(async () => JSON.stringify(await api.get<unknown>("/auth/me/export"), null, 2), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      notice,
      dismissNotice: () => setNotice(null),
      retry: restore,
      login,
      completeTwoFactor,
      requestSignInCode,
      verifySignInCode,
      registerWithPhone,
      register,
      logout,
      updateProfile,
      setLanguage,
      changePassword,
      acceptConsent,
      deleteAccount,
      requestConfirmationCode,
      confirmWithCode,
      requestPhoneVerification,
      verifyPhone,
      exportData,
    }),
    [
      status,
      user,
      notice,
      restore,
      login,
      completeTwoFactor,
      requestSignInCode,
      verifySignInCode,
      registerWithPhone,
      register,
      logout,
      updateProfile,
      setLanguage,
      changePassword,
      acceptConsent,
      deleteAccount,
      requestConfirmationCode,
      confirmWithCode,
      requestPhoneVerification,
      verifyPhone,
      exportData,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

/** For screens that only exist while signed in. */
export function useUser(): AuthUser {
  const { user } = useAuth();
  if (!user) throw new Error("useUser was used on a screen that is shown while signed out");
  return user;
}
