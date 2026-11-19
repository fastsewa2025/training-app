import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Permission } from "@shared/permissions";
import { AccountSecurity, ChangePasswordForm, ForcedPasswordScreen, BrandMark, SessionProvider, SignInScreen, TwoFactorSetupScreen, useSession } from "./session";
import { useRoute } from "./router";
import { Button, ConfirmProvider, EmptyState, Icon, Loading, Modal, ToastProvider, useToast, type IconName } from "./ui";
import { Dashboard } from "./pages/Dashboard";
import { Learners } from "./pages/Learners";
import { LearnerDetail } from "./pages/LearnerDetail";
import { Courses } from "./pages/Courses";
import { CourseEditor } from "./pages/CourseEditor";
import { Certificates } from "./pages/Certificates";
import { Staff } from "./pages/Staff";
import { Audit } from "./pages/Audit";
import { Broadcast } from "./pages/Broadcast";
import { Settings } from "./pages/Settings";

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  match: string;
  /** Shown to people who have this permission (shared/permissions.ts, the RBAC matrix). */
  needs: Permission;
}

const MAIN_NAV: NavItem[] = [
  { to: "/", label: "Dashboard", icon: "dashboard", match: "", needs: "dashboard.view" },
  { to: "/learners", label: "Learners", icon: "users", match: "learners", needs: "learners.view" },
  { to: "/courses", label: "Courses", icon: "book", match: "courses", needs: "courses.view" },
  { to: "/certificates", label: "Certificates", icon: "award", match: "certificates", needs: "certificates.view" },
];
const ADMIN_NAV: NavItem[] = [
  { to: "/staff", label: "Staff accounts", icon: "shield", match: "staff", needs: "staff.manage" },
  { to: "/broadcast", label: "Notifications", icon: "megaphone", match: "broadcast", needs: "notifications.send" },
  { to: "/audit", label: "Audit log", icon: "clock", match: "audit", needs: "audit.view" },
  { to: "/settings", label: "Settings", icon: "settings", match: "settings", needs: "settings.manage" },
];

function Requires({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { can, roleLabel } = useSession();
  if (can(permission)) return <>{children}</>;
  return <EmptyState title="Not available for your role">This page is not part of the {roleLabel} role. Ask the Super Admin if you need it.</EmptyState>;
}

function Screen() {
  const { segments } = useRoute();
  const [section, id] = segments;
  switch (section) {
    case undefined:
      return (
        <Requires permission="dashboard.view">
          <Dashboard />
        </Requires>
      );
    case "learners":
      return <Requires permission="learners.view">{id ? <LearnerDetail id={id} /> : <Learners />}</Requires>;
    case "courses":
      return <Requires permission="courses.view">{id ? <CourseEditor id={id} /> : <Courses />}</Requires>;
    case "certificates":
      return (
        <Requires permission="certificates.view">
          <Certificates />
        </Requires>
      );
    case "staff":
      return (
        <Requires permission="staff.manage">
          <Staff />
        </Requires>
      );
    case "broadcast":
      return (
        <Requires permission="notifications.send">
          <Broadcast />
        </Requires>
      );
    case "audit":
      return (
        <Requires permission="audit.view">
          <Audit />
        </Requires>
      );
    case "settings":
      return (
        <Requires permission="settings.manage">
          <Settings />
        </Requires>
      );
    default:
      return (
        <EmptyState title="Page not found" action={<a className="btn btn-secondary" href="#/">Go to the dashboard</a>}>
          That address does not exist in the console.
        </EmptyState>
      );
  }
}

function Shell() {
  const { user, can, roleLabel, signOut } = useSession();
  const { segments } = useRoute();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [passwordDialog, setPasswordDialog] = useState(false);
  const [securityDialog, setSecurityDialog] = useState(false);
  const adminLinks = ADMIN_NAV.filter((item) => can(item.needs));
  const mainRef = useRef<HTMLElement>(null);
  const section = segments[0] ?? "";
  const pageKey = segments.join("/");

  // Each page change starts at the top, and screen readers land on the new page.
  useEffect(() => {
    setOpen(false);
    window.scrollTo(0, 0);
    mainRef.current?.focus({ preventScroll: true });
  }, [pageKey]);

  const link = (item: NavItem) => (
    <a key={item.to} href={`#${item.to}`} aria-current={section === item.match ? "page" : undefined}>
      <Icon name={item.icon} />
      {item.label}
    </a>
  );

  return (
    <div className="shell">
      <aside className={`rail${open ? " open" : ""}`}>
        <a className="brand" href="#/">
          <BrandMark />
          <span className="brand-name">
            FastSewa
            <span className="brand-sub">Staff console</span>
          </span>
        </a>
        <button type="button" className="btn btn-quiet btn-icon menu-toggle" aria-label="Menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <Icon name={open ? "x" : "menu"} />
        </button>
        <nav className="nav" aria-label="Main">
          {MAIN_NAV.filter((item) => can(item.needs)).map(link)}
          {adminLinks.length > 0 ? (
            <>
              <span className="nav-group">Administration</span>
              {adminLinks.map(link)}
            </>
          ) : null}
        </nav>
        <div className="rail-user">
          <div>
            <strong title={user?.displayName}>{user?.displayName}</strong>
            <span className="role">{roleLabel}</span>
          </div>
          <Button tone="quiet" small icon="key" onClick={() => setPasswordDialog(true)}>
            Change password
          </Button>
          <Button tone="quiet" small icon="shield" onClick={() => setSecurityDialog(true)}>
            Two-step sign-in
          </Button>
          <Button tone="quiet" small icon="logout" onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
      </aside>
      <main className="main" ref={mainRef} tabIndex={-1} id="main">
        <div className="main-inner">
          <Screen />
        </div>
      </main>
      {securityDialog ? (
        <Modal title="Two-step sign-in" onClose={() => setSecurityDialog(false)}>
          <AccountSecurity onClose={() => setSecurityDialog(false)} />
        </Modal>
      ) : null}
      {passwordDialog ? (
        <Modal title="Change password" onClose={() => setPasswordDialog(false)}>
          <ChangePasswordForm
            onDone={() => {
              setPasswordDialog(false);
              toast("Password changed. Other devices were signed out.");
            }}
          />
        </Modal>
      ) : null}
    </div>
  );
}

function Gate() {
  const { status } = useSession();
  if (status === "loading") {
    return (
      <div className="signin-main fill-screen">
        <Loading label="Checking your session…" />
      </div>
    );
  }
  if (status === "signedOut" || status === "twoFactorCode") return <SignInScreen />;
  if (status === "mustChangePassword") return <ForcedPasswordScreen />;
  if (status === "twoFactorSetup") return <TwoFactorSetupScreen />;
  return <Shell />;
}

export function App() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <SessionProvider>
          <Gate />
        </SessionProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}
