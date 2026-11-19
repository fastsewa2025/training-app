/**
 * The "enter the 6-digit code we sent" step, shared by sign-in with a mobile number, adding a number to
 * the profile and confirming a sensitive step (deleting the account, setting a password). The resend
 * button waits as long as the server asked (60 seconds), so a nervous double tap cannot burn the
 * number's hourly allowance.
 */
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ThemedText } from "@/components/ThemedText";
import { Button, TextField } from "@/components/ui";
import { waitText } from "@/lib/errors";
import { validateSmsCode } from "@/lib/validation";
import type { OtpTicket } from "@/types";

export function CodeEntry({
  ticket,
  onSubmit,
  onResend,
  busy,
  error,
  submitLabel,
}: {
  ticket: OtpTicket;
  onSubmit: (code: string) => void;
  onResend: () => void;
  busy: boolean;
  /** A message to show under the field (wrong or expired code). */
  error?: string;
  submitLabel?: string;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [waitLeft, setWaitLeft] = useState(ticket.resendInSeconds);

  useEffect(() => {
    setCode("");
    setWaitLeft(ticket.resendInSeconds);
    const started = Date.now();
    const timer = setInterval(() => {
      const left = ticket.resendInSeconds - Math.floor((Date.now() - started) / 1000);
      setWaitLeft(Math.max(0, left));
      if (left <= 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [ticket.requestId, ticket.resendInSeconds]);

  const submit = () => {
    const found = validateSmsCode(code);
    setProblem(found ? t(found) : null);
    if (!found) onSubmit(code.replace(/\s+/g, ""));
  };

  return (
    <>
      <ThemedText>{t("otp.sentTo", { phone: ticket.maskedPhone })}</ThemedText>
      <TextField
        label={t("otp.code")}
        hint={t("otp.codeHint")}
        value={code}
        onChangeText={(v) => {
          setCode(v.replace(/[^\d ]/g, ""));
          setProblem(null);
        }}
        error={problem ?? error}
        keyboardType="number-pad"
        maxLength={7}
        autoComplete="sms-otp"
        textContentType="oneTimeCode"
        returnKeyType="go"
        onSubmitEditing={submit}
      />
      {/* Terms 2.4: staff never ask for the code. Said again where the code is typed, because that is where a caller asks for it. */}
      <ThemedText type="small" muted>
        {t("auth.phone.smsNote")}
      </ThemedText>
      <Button label={submitLabel ?? t("otp.verify")} onPress={submit} loading={busy} />
      <Button
        variant="ghost"
        icon="refresh-cw"
        label={waitLeft > 0 ? t("otp.resendIn", { wait: waitText(waitLeft, t) }) : t("otp.resend")}
        onPress={onResend}
        disabled={waitLeft > 0 || busy}
      />
    </>
  );
}
