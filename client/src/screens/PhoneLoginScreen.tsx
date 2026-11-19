/**
 * "Continue with mobile number": a code by SMS instead of a username and password (most learners
 * find a password hard to remember). An existing learner is signed in; a new number goes on to the
 * short registration form.
 */
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandHeader } from "@/components/BrandHeader";
import { CodeEntry } from "@/components/CodeEntry";
import { ThemedText } from "@/components/ThemedText";
import { Banner, Button, FormScroll, Screen, TextField } from "@/components/ui";
import { useAuth } from "@/hooks/useAuth";
import { errorCode, errorMessage } from "@/lib/errors";
import { validateMobile } from "@/lib/validation";
import type { ScreenProps } from "@/navigation/hooks";
import type { OtpTicket } from "@/types";

export default function PhoneLoginScreen({ navigation }: ScreenProps<"PhoneLogin">) {
  const { t } = useTranslation();
  const { requestSignInCode, verifySignInCode } = useAuth();
  const [phone, setPhone] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [ticket, setTicket] = useState<OtpTicket | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [codeError, setCodeError] = useState<string | undefined>(undefined);
  const [unverifiedAccount, setUnverifiedAccount] = useState(false);
  const [busy, setBusy] = useState(false);

  const send = async () => {
    const found = validateMobile(phone);
    setProblem(found ? t(found) : null);
    if (found) return;
    setBusy(true);
    setError(null);
    try {
      setTicket(await requestSignInCode(phone));
      setCodeError(undefined);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const verify = async (code: string) => {
    if (!ticket) return;
    setBusy(true);
    setError(null);
    setCodeError(undefined);
    try {
      const next = await verifySignInCode(ticket.requestId, code);
      if (next === null) return; // signed in: the navigator replaces this screen
      if (next.accountWithUnverifiedNumber) setUnverifiedAccount(true);
      navigation.navigate("PhoneRegister", {
        registrationToken: next.registrationToken,
        maskedPhone: next.maskedPhone,
        registrationCodeRequired: next.registrationCodeRequired,
        accountWithUnverifiedNumber: next.accountWithUnverifiedNumber,
      });
      setBusy(false);
    } catch (e) {
      const code = errorCode(e);
      if (code === "OTP_INVALID" || code === "OTP_EXPIRED") setCodeError(errorMessage(e, t));
      else setError(e);
      setBusy(false);
    }
  };

  return (
    <Screen edges={["bottom", "left", "right"]}>
      <FormScroll>
        <BrandHeader title={t("auth.phone.title")} subtitle={t("auth.phone.intro")} />
        {error ? <Banner tone="error">{errorMessage(error, t)}</Banner> : null}
        {unverifiedAccount ? <Banner tone="info">{t("auth.phone.unverifiedAccount")}</Banner> : null}
        {ticket === null ? (
          <>
            <TextField
              label={t("auth.phone.number")}
              hint={t("auth.phone.numberHint")}
              value={phone}
              onChangeText={(v) => {
                setPhone(v);
                setProblem(null);
              }}
              error={problem ?? undefined}
              keyboardType="phone-pad"
              autoComplete="tel"
              textContentType="telephoneNumber"
              returnKeyType="go"
              onSubmitEditing={() => void send()}
            />
            <Button label={t("auth.phone.send")} icon="message-square" onPress={() => void send()} loading={busy} />
            <ThemedText type="small" muted>
              {t("auth.phone.smsNote")}
            </ThemedText>
          </>
        ) : (
          <>
            <CodeEntry ticket={ticket} onSubmit={(code) => void verify(code)} onResend={() => void send()} busy={busy} error={codeError} />
            <Button variant="ghost" label={t("auth.phone.changeNumber")} onPress={() => setTicket(null)} />
          </>
        )}
        <Button variant="ghost" label={t("auth.phone.usePassword")} onPress={() => navigation.popTo("Login")} />
      </FormScroll>
    </Screen>
  );
}
