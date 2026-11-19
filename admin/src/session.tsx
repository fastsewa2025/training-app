/**
 * Who is signed in, and the screens before the console opens: sign-in (password, then the authenticator
 * code for accounts that have one), the forced "choose a new password" screen, and the forced
 * two-step sign-in setup for Admins and the Super Admin (RBAC: 2FA is required for both).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { ROLE_LABELS } from "@shared/constants";
import { isStaffRole, type Grant, type Permission } from "@shared/permissions";
import { PASSWORD_MIN_STAFF, checkPassword } from "@shared/validation";
import { api, ApiError, hasStoredSession, login as apiLogin, loginTwoFactor, logout as apiLogout, onPasswordChangeRequired, onSessionLost, onTwoFactorSetupRequired, setTokens } from "./api";
import type { AuthResult, PublicUser, TwoFactorChallenge, TwoFactorSetup as TwoFactorSetupInfo } from "./types";
import { Button, ErrorNotice, Notice, SecretBox, TextField, describeError, fieldError } from "./ui";

type Status = "loading" | "signedOut" | "twoFactorCode" | "mustChangePassword" | "twoFactorSetup" | "ready";

interface SessionValue {
  status: Status;
  user: PublicUser | null;
  /** Why the person is looking at the sign-in screen (session ended, account disabled, …). */
  notice: string | null;
  /** May this person do this anywhere (true), on their own courses ("own"), or not at all (false)? */
  grant: (permission: Permission) => Grant | false;
  can: (permission: Permission) => boolean;
  roleLabel: string;
  signIn: (username: string, password: string) => Promise<void>;
  /** The second step after a password, while status is "twoFactorCode". */
  submitTwoFactor: (code: string) => Promise<void>;
  cancelTwoFactor: () => void;
  signOut: () => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  /** After two-step sign-in was turned on: the fresh session the server answered with. */
  adopt: (result: AuthResult) => void;
  refreshUser: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession outside SessionProvider");
  return value;
}

const isStaff = (user: PublicUser) => isStaffRole(user.role);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>(hasStoredSession() ? "loading" : "signedOut");
  const [user, setUser] = useState<PublicUser | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<TwoFactorChallenge | null>(null);

  const finish = useCallback((next: PublicUser) => {
    setUser(next);
    setNotice(null);
    setChallenge(null);
    setStatus(next.mustChangePassword ? "mustChangePassword" : next.twoFactorSetupRequired ? "twoFactorSetup" : "ready");
  }, []);

  // Resume a session that survived a page reload.
  useEffect(() => {
    if (!hasStoredSession()) return;
    let cancelled = false;
    api
      .get<PublicUser>("/auth/me")
      .then(async (me) => {
        if (cancelled) return;
        if (!isStaff(me)) {
          await apiLogout();
          setStatus("signedOut");
          return;
        }
        finish(me);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.code === "PASSWORD_CHANGE_REQUIRED") return; // handled by the listener below
        setStatus("signedOut");
        if (error instanceof ApiError && error.code === "NETWORK") setNotice(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [finish]);

  useEffect(() => {
    const offLost = onSessionLost(() => {
      setUser(null);
      setStatus("signedOut");
      setNotice("Your session ended. Sign in again to continue.");
    });
    const offChange = onPasswordChangeRequired(() => setStatus("mustChangePassword"));
    const offSetup = onTwoFactorSetupRequired(() => setStatus((s) => (s === "mustChangePassword" ? s : "twoFactorSetup")));
    return () => {
      offLost();
      offChange();
      offSetup();
    };
  }, []);

  const accept = useCallback(
    async (result: AuthResult) => {
      if (!isStaff(result.user)) {
        // A learner's account: end the session the server just opened and say where learners go.
        setTokens(result);
        await apiLogout();
        throw new ApiError(403, "NOT_STAFF", "This console is for FastSewa staff. Learners use the mobile app.");
      }
      setTokens(result);
      finish(result.user);
    },
    [finish]
  );

  const signIn = useCallback(
    async (username: string, password: string) => {
      const result = await apiLogin(username, password);
      if ("twoFactorRequired" in result) {
        setChallenge(result);
        setStatus("twoFactorCode");
        return;
      }
      await accept(result);
    },
    [accept]
  );

  const submitTwoFactor = useCallback(
    async (code: string) => {
      if (!challenge) throw new ApiError(401, "UNAUTHORIZED", "Sign in again.");
      try {
        await accept(await loginTwoFactor(challenge.challengeToken, code.trim()));
      } catch (error) {
        // An expired or used-up challenge cannot be retried: back to the password.
        if (error instanceof ApiError && (error.code === "UNAUTHORIZED" || error.code === "TOKEN_EXPIRED")) {
          setChallenge(null);
          setStatus("signedOut");
          setNotice("That took too long. Sign in again.");
        }
        throw error;
      }
    },
    [accept, challenge]
  );

  const cancelTwoFactor = useCallback(() => {
    setChallenge(null);
    setStatus("signedOut");
  }, []);

  const refreshUser = useCallback(async () => {
    finish(await api.get<PublicUser>("/auth/me"));
  }, [finish]);

  const adopt = useCallback(
    (result: AuthResult) => {
      setTokens(result);
      finish(result.user);
    },
    [finish]
  );

  const signOut = useCallback(async () => {
    await apiLogout();
    setUser(null);
    setNotice(null);
    setStatus("signedOut");
    window.location.hash = "";
  }, []);

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      const result = await api.post<AuthResult>("/auth/change-password", { currentPassword, newPassword });
      setTokens(result);
      finish(result.user);
    },
    [finish]
  );

  const value = useMemo<SessionValue>(() => {
    const grant = (permission: Permission): Grant | false => user?.permissions?.[permission] ?? false;
    return {
      status,
      user,
      notice,
      grant,
      can: (permission: Permission) => grant(permission) !== false,
      roleLabel: user ? ROLE_LABELS[user.role].en : "",
      signIn,
      submitTwoFactor,
      cancelTwoFactor,
      signOut,
      changePassword,
      adopt,
      refreshUser,
    };
  }, [status, user, notice, signIn, submitTwoFactor, cancelTwoFactor, signOut, changePassword, adopt, refreshUser]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

// ─── screens ─────────────────────────────────────────────────────────────────
function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="10" fill="#e8590c" />
      <path d="M12 46 32 14l20 32z" fill="none" stroke="#1f2a33" strokeWidth="6" strokeLinejoin="round" />
      <rect x="29" y="26" width="6" height="12" rx="2" fill="#1f2a33" />
      <circle cx="32" cy="42" r="3" fill="#1f2a33" />
    </svg>
  );
}
export { BrandMark };

function SignInSide({ heading, text }: { heading: string; text: string }) {
  return (
    <section className="signin-side">
      <div className="brand">
        <BrandMark />
        <span className="brand-name">
          FastSewa
          <span className="brand-sub">Skill App · staff console</span>
        </span>
      </div>
      <div className="stack">
        <h1>{heading}</h1>
        <p>{text}</p>
      </div>
      <p className="small">Learners sign in on the FastSewa mobile app.</p>
    </section>
  );
}

export function SignInScreen() {
  const { signIn, notice, status } = useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (status === "twoFactorCode") return <TwoFactorCodeScreen />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await signIn(username, password);
    } catch (e) {
      setError(e);
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="signin">
      <SignInSide heading="Training records for every worker on site." text="Add courses, check who has finished what, issue and verify certificates. This console is for FastSewa staff only." />
      <section className="signin-main">
        <form className="signin-card" onSubmit={submit} noValidate>
          <div>
            <h2 className="signin-title">Sign in</h2>
            <p className="muted">Use the username and password your administrator gave you.</p>
          </div>
          {notice ? <Notice tone="warn">{notice}</Notice> : null}
          {error ? <ErrorNotice error={error} /> : null}
          <TextField label="Username" value={username} onChange={setUsername} autoComplete="username" autoFocus required spellCheck={false} />
          <TextField label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" required />
          <Button type="submit" tone="primary" busy={busy} disabled={!username.trim() || !password}>
            Sign in
          </Button>
          <p className="muted small">Forgot your password? Ask an administrator for a one-time password.</p>
        </form>
      </section>
    </main>
  );
}

export function ChangePasswordForm({ onDone, forced = false }: { onDone?: () => void; forced?: boolean }) {
  const { changePassword, user } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | undefined>();

  const problem = next ? checkPassword(next, { username: user?.username, staff: true }) : null;
  const localError =
    problem === "PASSWORD_TOO_SHORT"
      ? `Use at least ${PASSWORD_MIN_STAFF} characters`
      : problem === "PASSWORD_TOO_COMMON"
        ? "That password is too easy to guess"
        : problem === "PASSWORD_SAME_AS_USERNAME"
          ? "The password cannot be your username"
          : problem === "PASSWORD_TOO_LONG"
            ? "That password is too long"
            : undefined;
  const mismatch = again && again !== next ? "The two passwords do not match" : undefined;
  const ready = current && next && again && !problem && !mismatch;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await changePassword(current, next);
      onDone?.();
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, "UNKNOWN", describeError(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={submit} noValidate>
      {forced ? <Notice tone="warn">Your administrator gave you a one-time password. Choose your own before you continue.</Notice> : null}
      {error && !error.fields.newPassword && error.code !== "CURRENT_PASSWORD_INCORRECT" ? <ErrorNotice error={error} /> : null}
      <TextField
        label="Current password"
        type="password"
        value={current}
        onChange={setCurrent}
        autoComplete="current-password"
        required
        error={error?.code === "CURRENT_PASSWORD_INCORRECT" ? "That is not your current password" : undefined}
      />
      <TextField
        label="New password"
        type="password"
        value={next}
        onChange={setNext}
        autoComplete="new-password"
        required
        hint={`At least ${PASSWORD_MIN_STAFF} characters. A few unrelated words make a strong, memorable password.`}
        error={localError ?? fieldError(error, "newPassword") ?? (error?.code?.startsWith("PASSWORD_") ? error.message : undefined)}
      />
      <TextField label="New password again" type="password" value={again} onChange={setAgain} autoComplete="new-password" required error={mismatch} />
      <div className="cluster">
        <Button type="submit" tone="primary" busy={busy} disabled={!ready}>
          Save new password
        </Button>
        {!forced && onDone ? <Button onClick={onDone}>Cancel</Button> : null}
      </div>
      {!forced ? <p className="muted small">You stay signed in here. Every other device is signed out.</p> : null}
    </form>
  );
}

export function ForcedPasswordScreen() {
  const { signOut, user } = useSession();
  return (
    <main className="signin">
      <SignInSide heading="Choose your own password." text={`The password you signed in with was set by someone else, so it is only good for this one step. Signed in as ${user?.displayName ?? ""}.`} />
      <section className="signin-main">
        <div className="signin-card">
          <h2 className="signin-title">New password</h2>
          <ChangePasswordForm forced />
          <Button tone="quiet" onClick={() => void signOut()}>
            Sign out instead
          </Button>
        </div>
      </section>
    </main>
  );
}

function TwoFactorCodeScreen() {
  const { submitTwoFactor, cancelTwoFactor } = useSession();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || code.trim().length < 6) return;
    setBusy(true);
    setError(null);
    try {
      await submitTwoFactor(code);
    } catch (e) {
      setError(e);
      setCode("");
      setBusy(false);
    }
  };

  return (
    <main className="signin">
      <SignInSide heading="One more step." text="Your account is protected with two-step sign-in. Open your authenticator app and type the code it shows for FastSewa." />
      <section className="signin-main">
        <form className="signin-card" onSubmit={submit} noValidate>
          <div>
            <h2 className="signin-title">Authenticator code</h2>
            <p className="muted">The 6-digit code changes every 30 seconds. Lost your phone? Type one of your recovery codes instead.</p>
          </div>
          {error ? <ErrorNotice error={error} /> : null}
          <TextField label="Code" value={code} onChange={setCode} autoComplete="one-time-code" inputMode="text" autoFocus required spellCheck={false} maxLength={12} />
          <Button type="submit" tone="primary" busy={busy} disabled={code.trim().length < 6}>
            Sign in
          </Button>
          <Button tone="quiet" onClick={cancelTwoFactor}>
            Back
          </Button>
        </form>
      </section>
    </main>
  );
}

/**
 * Turns two-step sign-in on: scan the QR code (or type the key) into an authenticator app, confirm with
 * the first code, then save the recovery codes, which are shown once. Required for Admins and the
 * Super Admin before anything else; optional for Trainers and Support (from "Account security").
 */
export function TwoFactorSetup({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const { adopt } = useSession();
  const [setup, setSetup] = useState<TwoFactorSetupInfo | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [pending, setPending] = useState<AuthResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .post<TwoFactorSetupInfo>("/auth/2fa/setup", {})
      .then((value) => !cancelled && setSetup(value))
      .catch((e: unknown) => !cancelled && setError(e));
    return () => {
      cancelled = true;
    };
  }, []);

  const enable = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || code.trim().length < 6) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.post<AuthResult & { recoveryCodes: string[] }>("/auth/2fa/enable", { code: code.trim() });
      setPending(result);
      setRecovery(result.recoveryCodes);
    } catch (e) {
      setError(e);
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  if (recovery && pending) {
    return (
      <div className="stack">
        <Notice tone="good">Two-step sign-in is on. Other devices were signed out.</Notice>
        <p>
          Save these <strong>recovery codes</strong> somewhere safe (print them, or keep them in a password manager). Each one works once, in place of the
          authenticator code, if you lose your phone. They are not shown again.
        </p>
        <SecretBox label="Recovery codes" value={recovery.join("  ")} />
        <Button
          tone="primary"
          onClick={() => {
            adopt(pending);
            onDone();
          }}
        >
          I have saved them — continue
        </Button>
      </div>
    );
  }

  return (
    <form className="stack" onSubmit={enable} noValidate>
      {error ? <ErrorNotice error={error} /> : null}
      <ol className="steps">
        <li>Install an authenticator app on your phone (Google Authenticator, Microsoft Authenticator or similar).</li>
        <li>In the app, add an account and scan this QR code. If you cannot scan, type the key below.</li>
        <li>Type the 6-digit code the app shows.</li>
      </ol>
      {setup ? (
        <div className="qr-wrap">
          <img className="qr" src={setup.qrCode} alt="QR code for the authenticator app" width={200} height={200} />
          <SecretBox label="Key (if you cannot scan)" value={setup.secret.replace(/(.{4})(?=.)/g, "$1 ")} />
        </div>
      ) : !error ? (
        <p className="muted">Preparing…</p>
      ) : null}
      <TextField label="Code from the app" value={code} onChange={setCode} autoComplete="one-time-code" inputMode="numeric" required spellCheck={false} maxLength={8} />
      <div className="cluster">
        <Button type="submit" tone="primary" busy={busy} disabled={!setup || code.trim().length < 6}>
          Turn on two-step sign-in
        </Button>
        {onCancel ? <Button onClick={onCancel}>Cancel</Button> : null}
      </div>
    </form>
  );
}

export function TwoFactorSetupScreen() {
  const { signOut, user, refreshUser } = useSession();
  return (
    <main className="signin">
      <SignInSide
        heading="Protect your account."
        text={`Your account${user ? ` (${user.displayName})` : ""} can change learners, courses and certificates, so two-step sign-in is required: a password and a code from an app on your phone.`}
      />
      <section className="signin-main">
        <div className="signin-card">
          <h2 className="signin-title">Set up two-step sign-in</h2>
          <TwoFactorSetup onDone={() => void refreshUser()} />
          <Button tone="quiet" onClick={() => void signOut()}>
            Sign out instead
          </Button>
        </div>
      </section>
    </main>
  );
}

/** "Account security" in the side menu: status, new recovery codes, turning it off (where allowed). */
export function AccountSecurity({ onClose }: { onClose: () => void }) {
  const { user, refreshUser } = useSession();
  const [mode, setMode] = useState<"view" | "setup" | "codes" | "off">("view");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const required = user?.role === "admin" || user?.role === "super_admin";

  if (!user) return null;
  if (mode === "setup") {
    return (
      <TwoFactorSetup
        onDone={() => {
          setMode("view");
          void refreshUser();
        }}
        onCancel={() => setMode("view")}
      />
    );
  }

  const act = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || code.trim().length < 6) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "codes") {
        const result = await api.post<{ recoveryCodes: string[] }>("/auth/2fa/recovery-codes", { code: code.trim() });
        setCodes(result.recoveryCodes);
      } else {
        await api.del("/auth/2fa", { code: code.trim() });
        await refreshUser();
        setMode("view");
      }
      setCode("");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {user.twoFactorEnabled ? <Notice tone="good">Two-step sign-in is on for your account.</Notice> : <Notice tone="warn">Two-step sign-in is off. Anyone with your password can sign in as you.</Notice>}
      {error ? <ErrorNotice error={error} /> : null}
      {codes ? <SecretBox label="New recovery codes (the old ones no longer work)" value={codes.join("  ")} /> : null}
      {!user.twoFactorEnabled ? (
        <Button tone="primary" onClick={() => setMode("setup")}>
          Turn on two-step sign-in
        </Button>
      ) : mode === "view" ? (
        <div className="cluster">
          <Button onClick={() => setMode("codes")}>Make new recovery codes</Button>
          {!required ? <Button tone="danger" onClick={() => setMode("off")}>Turn off</Button> : null}
        </div>
      ) : (
        <form className="stack" onSubmit={act} noValidate>
          <TextField label="Current code from your authenticator app" value={code} onChange={setCode} autoComplete="one-time-code" required spellCheck={false} maxLength={12} />
          <div className="cluster">
            <Button type="submit" tone={mode === "off" ? "danger" : "primary"} busy={busy} disabled={code.trim().length < 6}>
              {mode === "off" ? "Turn off two-step sign-in" : "Make new codes"}
            </Button>
            <Button onClick={() => setMode("view")}>Cancel</Button>
          </div>
        </form>
      )}
      {required ? <p className="muted small">Two-step sign-in is required for Admin and Super Admin accounts. If you lose your phone and your recovery codes, ask another Super Admin to reset it.</p> : null}
      <div className="cluster">
        <Button onClick={onClose}>Close</Button>
      </div>
    </div>
  );
}
