import { useEffect, useState } from "react";
import { LEGAL_DOCS, LEGAL_DOC_TITLES, type LegalDoc } from "@shared/constants";
import { api, ApiError } from "../api";
import { formatDateTime } from "../format";
import { useApi, useDocumentTitle } from "../hooks";
import type { Organisation, SettingsView } from "../types";
import { Button, ErrorNotice, Loading, Notice, PageHeader, Panel, TextField, useToast } from "../ui";

type Form = {
  brandName: string;
  legalName: string;
  cin: string;
  address: string;
  phone: string;
  whatsapp: string;
  email: string;
  supportEmail: string;
  officerName: string;
  officerDesignation: string;
  officerEmail: string;
  officerPhone: string;
  officerHours: string;
} & Record<`url_${LegalDoc}`, string>;

const toForm = (o: Organisation): Form => ({
  brandName: o.brandName,
  legalName: o.legalName,
  cin: o.cin ?? "",
  address: o.address,
  phone: o.phone,
  whatsapp: o.whatsapp ?? "",
  email: o.email ?? "",
  supportEmail: o.supportEmail ?? "",
  officerName: o.grievanceOfficer.name,
  officerDesignation: o.grievanceOfficer.designation,
  officerEmail: o.grievanceOfficer.email,
  officerPhone: o.grievanceOfficer.phone,
  officerHours: o.grievanceOfficer.hours,
  ...(Object.fromEntries(LEGAL_DOCS.map((d) => [`url_${d}`, o.policyUrls[d] ?? ""])) as Record<`url_${LegalDoc}`, string>),
});

/** Only what differs from the built-in details is saved, so a later correction of the defaults still reaches this server. */
function toBody(form: Form, defaults: Organisation) {
  const text = (v: string) => v.trim();
  const orNull = (v: string) => (v.trim() === "" ? null : v.trim());
  const body: Record<string, unknown> = {};
  const set = (key: string, value: unknown, fallback: unknown) => {
    if (value !== fallback) body[key] = value;
  };
  set("brandName", text(form.brandName), defaults.brandName);
  set("legalName", text(form.legalName), defaults.legalName);
  set("cin", orNull(form.cin), defaults.cin);
  set("address", text(form.address), defaults.address);
  set("phone", text(form.phone), defaults.phone);
  set("whatsapp", orNull(form.whatsapp), defaults.whatsapp);
  set("email", orNull(form.email), defaults.email);
  set("supportEmail", orNull(form.supportEmail), defaults.supportEmail);
  const officer: Record<string, string> = {};
  const d = defaults.grievanceOfficer;
  if (text(form.officerName) !== d.name) officer.name = text(form.officerName);
  if (text(form.officerDesignation) !== d.designation) officer.designation = text(form.officerDesignation);
  if (text(form.officerEmail) !== d.email) officer.email = text(form.officerEmail);
  if (text(form.officerPhone) !== d.phone) officer.phone = text(form.officerPhone);
  if (text(form.officerHours) !== d.hours) officer.hours = text(form.officerHours);
  if (Object.keys(officer).length > 0) body.grievanceOfficer = officer;
  const urls: Record<string, string> = {};
  for (const doc of LEGAL_DOCS) if (form[`url_${doc}`].trim()) urls[doc] = form[`url_${doc}`].trim();
  if (Object.keys(urls).length > 0) body.policyUrls = urls;
  return body;
}

/**
 * The details the app shows on its Help screen, in the policies' contact lines and on certificates
 * (issuer name): Super Admin only ("Billing / Settings" in the access matrix). Saved changes reach
 * every phone within a few minutes, without an app update.
 */
export function Settings() {
  useDocumentTitle("Settings");
  const toast = useToast();
  const view = useApi<SettingsView>("/admin/settings");
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    if (view.data) setForm(toForm(view.data.organisation));
  }, [view.data]);

  if (view.error) return <ErrorNotice error={view.error} onRetry={view.reload} />;
  if (!view.data || !form) return <Loading />;
  const defaults = view.data.defaults;

  const field = (key: keyof Form, label: string, opts: { hint?: string; type?: "text" | "email" | "tel"; wide?: boolean } = {}) => (
    <TextField
      className={opts.wide ? "wide" : undefined}
      label={label}
      type={opts.type ?? "text"}
      value={form[key]}
      onChange={(v) => setForm({ ...form, [key]: v })}
      hint={opts.hint}
      error={error?.fields[fieldPath(key)]?.[0]}
    />
  );

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.put("/admin/settings", toBody(form, defaults));
      toast("Settings saved. Phones show them within a few minutes.");
      view.reload();
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, "UNKNOWN", String(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Settings"
        subtitle="Company details and contacts shown in the app (Help screen), on certificates and on the verification page."
        actions={
          <Button tone="primary" icon="check" busy={busy} onClick={() => void save()}>
            Save settings
          </Button>
        }
      />
      {error && Object.keys(error.fields).length === 0 ? <ErrorNotice error={error} /> : null}
      {error && Object.keys(error.fields).length > 0 ? <Notice tone="warn">Some details need a fix: see the marked fields.</Notice> : null}

      <Panel title="Company">
        <div className="form-grid">
          {field("brandName", "App name", { hint: `Default: ${defaults.brandName}` })}
          {field("legalName", "Legal name (printed on certificates)", { hint: `Default: ${defaults.legalName}` })}
          {field("cin", "CIN", { hint: "Corporate Identity Number. Leave empty to hide it." })}
          {field("address", "Address", { wide: true })}
          {field("phone", "Help line (calls)", { type: "tel" })}
          {field("whatsapp", "WhatsApp number", { type: "tel", hint: "Leave empty to hide the WhatsApp button." })}
          {field("supportEmail", "Help and refunds e-mail", { type: "email" })}
          {field("email", "Company e-mail", { type: "email" })}
        </div>
      </Panel>

      <Panel title="Grievance Officer">
        <p className="muted small">Named in the Terms (10.5) and the Privacy Policy (6.4). The DPDP Act requires a working contact.</p>
        <div className="form-grid">
          {field("officerName", "Name")}
          {field("officerDesignation", "Designation")}
          {field("officerEmail", "E-mail", { type: "email" })}
          {field("officerPhone", "Phone", { type: "tel" })}
          {field("officerHours", "Hours", { wide: true, hint: "For example: Mon–Sat, 9:00 AM–8:00 PM" })}
        </div>
      </Panel>

      <Panel title="Policy links">
        <p className="muted small">
          Leave empty to use the pages this server publishes at /legal/…. If you host a policy on your own website, put its full https address here, and make sure
          its text matches the one the app shows (legal/ folder on the server).
        </p>
        <div className="form-grid">{LEGAL_DOCS.map((doc) => <div key={doc}>{field(`url_${doc}`, LEGAL_DOC_TITLES[doc].en)}</div>)}</div>
      </Panel>

      <Notice tone="info">
        The policy documents themselves are fixed text, version {view.data.legalVersionText}. Changing a contact here does not rewrite them: ask your developer to update the files
        in the legal/ folder (and the legal version) when the policies change.
      </Notice>
      <p className="muted small">{view.data.updatedAt ? `Last saved ${formatDateTime(view.data.updatedAt)}${view.data.updatedBy ? ` by ${view.data.updatedBy}` : ""}.` : "Not changed yet: the details from the policy documents are in use."}</p>
    </>
  );
}

/** The server reports problems by body path ("grievanceOfficer.email"); map the form's field names to them. */
function fieldPath(key: keyof Form): string {
  if (key.startsWith("officer")) return `grievanceOfficer.${key.slice(7, 8).toLowerCase()}${key.slice(8)}`;
  if (key.startsWith("url_")) return `policyUrls.${key.slice(4)}`;
  return key;
}
