import { useEffect, useState } from "react";
import { LEVEL_LABELS, ROUTE_LABELS, TRADE_LABELS } from "@shared/constants";
import { api, ApiError } from "../api";
import { formatDate, formatDateTime } from "../format";
import { useAction, useApi, useDocumentTitle } from "../hooks";
import { useQueryState } from "../router";
import { useSession } from "../session";
import type { CertificateInfo, CertificateStatus } from "../types";
import { Badge, Button, CheckboxField, EmptyState, ErrorNotice, Loading, Modal, Notice, PageHeader, Panel, SelectField, TextField, fieldError, useConfirm, useToast } from "../ui";

export function StatusBadge({ status }: { status: CertificateStatus }) {
  if (status === "valid") return <Badge tone="good">Valid</Badge>;
  if (status === "expired") return <Badge tone="warn">Expired</Badge>;
  return <Badge tone="bad">Invalid (cancelled)</Badge>;
}

/** Certification Policy 7, first step: tell the learner why; they have 7 days to explain in the app. */
function NoticeDialog({ certificate, onClose, onDone }: { certificate: CertificateInfo; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const send = useAction(() => api.post(`/admin/certificates/${certificate.id}/notice`, { reason: reason.trim() }));

  const submit = async () => {
    if (reason.trim().length < 10) {
      setProblem("Say clearly why (at least 10 letters). The learner reads this.");
      return;
    }
    setProblem(undefined);
    if ((await send.run()).ok) onDone();
  };

  return (
    <Modal
      title="Send a cancellation notice"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button tone="primary" busy={send.busy} onClick={() => void submit()}>
            Send notice
          </Button>
        </>
      }
    >
      <Notice tone="info">
        The learner gets a notification and sees this reason in the app. They have 7 days to explain. The certificate stays valid until you decide.
      </Notice>
      {send.error ? <ErrorNotice error={send.error} /> : null}
      <TextField
        label="Reason (shown to the learner)"
        required
        multiline
        rows={3}
        maxLength={500}
        autoFocus
        value={reason}
        onChange={setReason}
        error={problem ?? fieldError(send.error, "reason")}
        hint="For example: the practical video does not show your own work. Write simply; many learners read Hindi."
      />
    </Modal>
  );
}

function CancelDialog({ certificate, onClose, onDone }: { certificate: CertificateInfo; onClose: () => void; onDone: () => void }) {
  const noticeOver = certificate.notice !== null && new Date(certificate.notice.respondBy).getTime() <= Date.now();
  const [reason, setReason] = useState((certificate.notice?.reason ?? "").slice(0, 300));
  const [serious, setSerious] = useState(!noticeOver);
  const [barMonths, setBarMonths] = useState("0");
  const [problem, setProblem] = useState<string | undefined>();
  const revoke = useAction(() =>
    api.post(`/admin/certificates/${certificate.id}/revoke`, { reason: reason.trim(), seriousCase: serious, ...(barMonths !== "0" ? { barMonths: Number(barMonths) } : {}) })
  );

  const submit = async () => {
    if (reason.trim().length < 3) {
      setProblem("Say why it is being cancelled");
      return;
    }
    setProblem(undefined);
    if ((await revoke.run()).ok) onDone();
  };

  return (
    <Modal
      title="Cancel this certificate"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Keep it valid</Button>
          <Button tone="danger" busy={revoke.busy} disabled={!noticeOver && !serious} onClick={() => void submit()}>
            Cancel certificate
          </Button>
        </>
      }
    >
      <Notice tone="warn">
        <div>
          <p>
            <strong>{certificate.certificateNumber}</strong> — {certificate.holderName}, {certificate.courseTitle}.
          </p>
          <p>Anyone who checks this number, including by scanning the QR code, will see “Invalid”. You can reinstate it later.</p>
        </div>
      </Notice>
      {revoke.error ? <ErrorNotice error={revoke.error} /> : null}
      {certificate.notice?.response ? (
        <Notice tone="info">
          <div>
            <strong>The learner’s explanation</strong> ({formatDateTime(certificate.notice.respondedAt)}):
            <p className="pre-line">{certificate.notice.response}</p>
          </div>
        </Notice>
      ) : null}
      <TextField label="Reason" required multiline rows={3} maxLength={300} autoFocus value={reason} onChange={setReason} error={problem ?? fieldError(revoke.error, "reason")} hint="Kept in the audit log. It is not shown on the public page." />
      {noticeOver ? null : (
        <CheckboxField
          label="Serious case: cancel now, without waiting for the 7 days"
          checked={serious}
          onChange={setSerious}
          hint={certificate.notice ? `The learner can explain until ${formatDateTime(certificate.notice.respondBy)}.` : "Normally you send a notice first and wait 7 days for the learner to explain (Certification Policy 7)."}
        />
      )}
      <SelectField
        label="Bar from new assessments"
        value={barMonths}
        onChange={setBarMonths}
        options={[{ value: "0", label: "No bar" }, ...[1, 3, 6, 9, 12].map((m) => ({ value: String(m), label: `${m} month${m === 1 ? "" : "s"}` }))]}
        hint="Up to 12 months (Certification Policy 7). Quizzes are refused until then."
      />
    </Modal>
  );
}

function Result({ certificate, onChanged }: { certificate: CertificateInfo; onChanged: () => void }) {
  const { can } = useSession();
  const confirm = useConfirm();
  const toast = useToast();
  const [dialog, setDialog] = useState<"notice" | "cancel" | null>(null);
  const manage = can("certificates.withdraw");
  const reinstate = useAction(async () => {
    await api.post(`/admin/certificates/${certificate.id}/reinstate`);
    toast("Certificate reinstated — it is valid again");
    onChanged();
  });
  const withdrawNotice = useAction(async () => {
    await api.del(`/admin/certificates/${certificate.id}/notice`);
    toast("Notice withdrawn — the certificate stays valid");
    onChanged();
  });

  const askReinstate = async () => {
    const ok = await confirm({ title: "Reinstate this certificate?", body: `${certificate.certificateNumber} will be reported as valid again to anyone who checks it.`, confirmLabel: "Reinstate" });
    if (ok) await reinstate.run();
  };
  const askWithdrawNotice = async () => {
    const ok = await confirm({ title: "Withdraw the notice?", body: "Use this when the explanation was accepted or the notice was a mistake. The learner is no longer asked to explain.", confirmLabel: "Withdraw notice" });
    if (ok) await withdrawNotice.run();
  };

  const notice = certificate.notice;
  return (
    <Panel
      title={
        <>
          <span className="mono">{certificate.certificateNumber}</span> <StatusBadge status={certificate.status} />
        </>
      }
      actions={
        manage ? (
          certificate.revoked ? (
            <Button busy={reinstate.busy} onClick={() => void askReinstate()}>
              Reinstate
            </Button>
          ) : (
            <div className="cluster">
              {notice ? (
                <Button busy={withdrawNotice.busy} onClick={() => void askWithdrawNotice()}>
                  Withdraw notice
                </Button>
              ) : (
                <Button onClick={() => setDialog("notice")}>Send cancellation notice</Button>
              )}
              <Button tone="danger" onClick={() => setDialog("cancel")}>
                Cancel certificate
              </Button>
            </div>
          )
        ) : null
      }
    >
      {reinstate.error ? <ErrorNotice error={reinstate.error} /> : null}
      {withdrawNotice.error ? <ErrorNotice error={withdrawNotice.error} /> : null}
      {notice && !certificate.revoked ? (
        <Notice tone="warn">
          <div>
            <p>
              <strong>Cancellation notice sent {formatDateTime(notice.sentAt)}.</strong> The learner can explain until {formatDateTime(notice.respondBy)}.
            </p>
            {notice.reason ? <p>Reason: {notice.reason}</p> : null}
            {notice.response ? (
              <p className="pre-line">
                <strong>Learner’s explanation ({formatDateTime(notice.respondedAt)}):</strong> {notice.response}
              </p>
            ) : (
              <p className="muted">No explanation yet.</p>
            )}
          </div>
        </Notice>
      ) : null}
      <dl className="facts">
        <div>
          <dt>Awarded to</dt>
          <dd>
            <a href={`#/learners/${certificate.userId}`}>{certificate.holderName}</a> <span className="muted">@{certificate.username}</span>
          </dd>
        </div>
        <div>
          <dt>Course</dt>
          <dd>
            <a href={`#/courses/${certificate.courseId}`}>{certificate.courseTitle}</a>
          </dd>
        </div>
        <div>
          <dt>Trade · level</dt>
          <dd>{[certificate.trade ? TRADE_LABELS[certificate.trade].en : null, certificate.level ? LEVEL_LABELS[certificate.level].en : null].filter(Boolean).join(" · ") || "—"}</dd>
        </div>
        <div>
          <dt>Route</dt>
          <dd>{ROUTE_LABELS[certificate.route].en}</dd>
        </div>
        <div>
          <dt>Issued on</dt>
          <dd>{formatDate(certificate.earnedAt)}</dd>
        </div>
        <div>
          <dt>Valid until</dt>
          <dd>{formatDate(certificate.validUntil)}</dd>
        </div>
        {certificate.revoked ? (
          <>
            <div>
              <dt>Cancelled on</dt>
              <dd>{formatDateTime(certificate.revokedAt)}</dd>
            </div>
            <div>
              <dt>Reason</dt>
              <dd className="pre-line">{certificate.revokedReason}</dd>
            </div>
          </>
        ) : null}
        <div>
          <dt>Public page</dt>
          <dd>
            <a href={`/verify/${encodeURIComponent(certificate.certificateNumber)}`} target="_blank" rel="noopener noreferrer">
              What an employer sees
            </a>
          </dd>
        </div>
      </dl>
      {dialog === "notice" ? (
        <NoticeDialog
          certificate={certificate}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            toast("Notice sent to the learner");
            onChanged();
          }}
        />
      ) : null}
      {dialog === "cancel" ? (
        <CancelDialog
          certificate={certificate}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            toast("Certificate cancelled");
            onChanged();
          }}
        />
      ) : null}
    </Panel>
  );
}

function OpenNotices({ onOpen }: { onOpen: (number: string) => void }) {
  const list = useApi<CertificateInfo[]>("/admin/certificates/notices");
  if (list.error) return <ErrorNotice error={list.error} onRetry={list.reload} />;
  if (!list.data) return null;
  if (list.data.length === 0) return null;
  return (
    <Panel title="Open cancellation notices" flush>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Certificate</th>
              <th>Learner</th>
              <th>Notice sent</th>
              <th>Explain by</th>
              <th>Explanation</th>
            </tr>
          </thead>
          <tbody>
            {list.data.map((c) => (
              <tr key={c.id}>
                <td className="primary-cell">
                  <button type="button" className="link-button mono" onClick={() => onOpen(c.certificateNumber)}>
                    {c.certificateNumber}
                  </button>
                  <span className="sub">{c.courseTitle}</span>
                </td>
                <td>{c.holderName}</td>
                <td className="nowrap">{formatDate(c.notice?.sentAt)}</td>
                <td className="nowrap">{formatDate(c.notice?.respondBy)}</td>
                <td>{c.notice?.respondedAt ? <Badge tone="info">Received</Badge> : <Badge>Waiting</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export function Certificates() {
  useDocumentTitle("Certificates");
  const { can, grant } = useSession();
  const [filters, setFilters] = useQueryState({ number: "" });
  const [input, setInput] = useState(filters.number);
  const [problem, setProblem] = useState<string | undefined>();
  useEffect(() => setInput(filters.number), [filters.number]);

  const lookup = useApi<CertificateInfo>(filters.number ? "/admin/certificates/lookup" : null, { number: filters.number });
  const notFound = lookup.error instanceof ApiError && lookup.error.status === 404;

  const submit = () => {
    const number = input.trim();
    if (number.length < 4) {
      setProblem("Enter the whole certificate number, as printed on the certificate");
      return;
    }
    setProblem(undefined);
    if (number === filters.number) lookup.reload();
    else setFilters({ number });
  };

  const own = grant("certificates.view") === "own";
  return (
    <>
      <PageHeader
        title="Certificates"
        subtitle={
          own
            ? "Check the certificates of your own courses. Issue one from the learner's page."
            : can("certificates.withdraw")
              ? "Check a certificate by its number; send a cancellation notice, cancel or reinstate one. Issue one (training or RPL) from the learner's page."
              : "Check a certificate by its number."
        }
      />
      <Panel>
        <form
          className="filters"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="grow">
            <TextField label="Certificate number" value={input} onChange={setInput} placeholder="FSWA-…" autoComplete="off" spellCheck={false} error={problem} />
          </div>
          <Button type="submit" tone="primary" icon="search" busy={lookup.loading && !!filters.number}>
            Look up
          </Button>
        </form>
      </Panel>

      {filters.number === "" ? <EmptyState title="Look up a certificate">Type the number printed on the certificate, or scan its QR code and copy the number from the page that opens.</EmptyState> : null}
      {filters.number !== "" && !lookup.data && lookup.loading ? <Loading /> : null}
      {notFound ? (
        <EmptyState title="No certificate has that number">
          Check it against the printed certificate. Numbers start with FSWA- and use only letters, digits and hyphens.{own ? " You only see certificates of your own courses." : ""}
        </EmptyState>
      ) : lookup.error ? (
        <ErrorNotice error={lookup.error} onRetry={lookup.reload} />
      ) : null}
      {lookup.data && filters.number !== "" && !notFound ? <Result certificate={lookup.data} onChanged={lookup.reload} /> : null}
      {can("certificates.withdraw") ? <OpenNotices onOpen={(number) => setFilters({ number })} /> : null}
    </>
  );
}
