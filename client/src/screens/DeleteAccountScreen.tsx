import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { CodeEntry } from "@/components/CodeEntry";
import { ThemedText } from "@/components/ThemedText";
import { Banner, Button, Checkbox, FormScroll, Screen, Segmented, TextField } from "@/components/ui";
import { useAppConfig } from "@/hooks/useAppConfig";
import { useAuth, useUser } from "@/hooks/useAuth";
import { confirmAction } from "@/lib/confirm";
import { errorCode, errorMessage, fieldErrors, isFieldError } from "@/lib/errors";
import type { OtpTicket } from "@/types";

/**
 * DPDP "right to erasure" (Delete Your Account policy): the person deletes their own account, confirmed
 * with the password or with a code sent to their registered mobile number, so a found phone cannot do
 * it. They choose whether their certificates stay verifiable; otherwise verification says "not found".
 */
export default function DeleteAccountScreen() {
  const { t } = useTranslation();
  const user = useUser();
  const { config } = useAppConfig();
  const { deleteAccount, requestConfirmationCode, confirmWithCode } = useAuth();
  const codeAvailable = user.role === "worker" && user.phoneVerified && config.smsLogin;
  const [method, setMethod] = useState<"password" | "code">(user.hasPassword || !codeAvailable ? "password" : "code");
  const [password, setPassword] = useState("");
  const [keepCertificates, setKeepCertificates] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [ticket, setTicket] = useState<OtpTicket | null>(null);
  const [codeError, setCodeError] = useState<string | undefined>(undefined);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const checks = (): boolean => {
    const found: Record<string, string> = {};
    if (!understood) found.understood = t("profile.deleteUnderstandRequired");
    if (method === "password" && password === "") found.password = t("validation.required");
    setProblems(found);
    return Object.keys(found).length === 0;
  };

  const sure = () => confirmAction({ title: t("profile.deleteConfirmTitle"), message: t("profile.deleteConfirmBody"), confirmLabel: t("profile.deleteConfirm"), cancelLabel: t("common.cancel"), destructive: true });

  const run = async (proof: { password?: string; confirmationToken?: string }) => {
    setBusy(true);
    setError(null);
    try {
      await deleteAccount(proof, keepCertificates);
      // Deleted: the navigator is already showing the login screen.
    } catch (e) {
      const fields = fieldErrors(e, t);
      if (fields.currentPassword) fields.password = fields.currentPassword;
      setProblems(fields);
      setError(isFieldError(e) ? null : e);
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!checks()) return;
    if (method === "password") {
      if (await sure()) await run({ password });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setTicket(await requestConfirmationCode());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const confirmCode = async (code: string) => {
    if (!ticket) return;
    setBusy(true);
    setCodeError(undefined);
    let token: string;
    try {
      token = await confirmWithCode(ticket.requestId, code);
    } catch (e) {
      const c = errorCode(e);
      if (c === "OTP_INVALID" || c === "OTP_EXPIRED") setCodeError(errorMessage(e, t));
      else setError(e);
      setBusy(false);
      return;
    }
    setBusy(false);
    if (await sure()) await run({ confirmationToken: token });
  };

  return (
    <Screen edges={["bottom", "left", "right"]}>
      <FormScroll>
        <Banner tone="warning" icon="alert-triangle">
          {t("profile.deleteWarning")}
        </Banner>
        <ThemedText>{t("profile.deleteWhat")}</ThemedText>
        {error ? <Banner tone="error">{errorMessage(error, t)}</Banner> : null}

        {ticket ? (
          <>
            <CodeEntry ticket={ticket} onSubmit={(code) => void confirmCode(code)} onResend={() => void submit()} busy={busy} error={codeError} submitLabel={t("profile.deleteConfirm")} />
            <Button variant="ghost" label={t("common.cancel")} onPress={() => setTicket(null)} />
          </>
        ) : (
          <>
            {codeAvailable && user.hasPassword ? (
              <Segmented
                label={t("profile.deleteHow")}
                options={[
                  { value: "password", label: t("profile.deleteByPassword") },
                  { value: "code", label: t("profile.deleteByCode") },
                ]}
                value={method}
                onChange={setMethod}
              />
            ) : null}
            {method === "password" ? (
              <TextField label={t("profile.deletePassword")} value={password} onChangeText={(v) => { setPassword(v); setProblems((p) => ({ ...p, password: "" })); }} error={problems.password || undefined} secure autoCapitalize="none" autoCorrect={false} autoComplete="current-password" textContentType="password" />
            ) : (
              <ThemedText muted>{t("profile.deleteCodeNote", { phone: user.phoneNumber ?? "" })}</ThemedText>
            )}
            <Checkbox checked={keepCertificates} onChange={setKeepCertificates}>
              <ThemedText>{t("profile.keepCertificates")}</ThemedText>
              <ThemedText type="small" muted>
                {t("profile.keepCertificatesHint")}
              </ThemedText>
            </Checkbox>
            <Checkbox checked={understood} onChange={(v) => { setUnderstood(v); setProblems((p) => ({ ...p, understood: "" })); }} error={problems.understood || undefined}>
              <ThemedText>{t("profile.deleteUnderstand")}</ThemedText>
            </Checkbox>
            <Button label={method === "password" ? t("profile.deleteConfirm") : t("profile.deleteSendCode")} variant="danger" icon="trash-2" onPress={() => void submit()} loading={busy} />
          </>
        )}
      </FormScroll>
    </Screen>
  );
}
