/**
 * Adds or changes the learner's mobile number, proven with a code sent to it. Only a confirmed number
 * can be used to sign in with codes, and to confirm deleting the account (Delete Account policy).
 */
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { CodeEntry } from "@/components/CodeEntry";
import { ThemedText } from "@/components/ThemedText";
import { Banner, Button, FormScroll, Screen, TextField } from "@/components/ui";
import { useAuth, useUser } from "@/hooks/useAuth";
import { errorCode, errorMessage } from "@/lib/errors";
import { validateMobile } from "@/lib/validation";
import type { ScreenProps } from "@/navigation/hooks";
import type { OtpTicket } from "@/types";

export default function PhoneVerifyScreen({ navigation }: ScreenProps<"PhoneVerify">) {
  const { t } = useTranslation();
  const user = useUser();
  const { requestPhoneVerification, verifyPhone } = useAuth();
  const [phone, setPhone] = useState(user.phoneNumber ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [ticket, setTicket] = useState<OtpTicket | null>(null);
  const [codeError, setCodeError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const send = async () => {
    const found = validateMobile(phone);
    setProblem(found ? t(found) : null);
    if (found) return;
    setBusy(true);
    setError(null);
    try {
      setTicket(await requestPhoneVerification(phone));
    } catch (e) {
      if (errorCode(e) === "PHONE_TAKEN" || errorCode(e) === "PHONE_INVALID") setProblem(errorMessage(e, t));
      else setError(e);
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
      await verifyPhone(ticket.requestId, code);
      setDone(true);
    } catch (e) {
      const c = errorCode(e);
      if (c === "OTP_INVALID" || c === "OTP_EXPIRED") setCodeError(errorMessage(e, t));
      else setError(e);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Screen edges={["bottom", "left", "right"]}>
        <FormScroll>
          <Banner tone="success">{t("phoneVerify.done")}</Banner>
          <Button label={t("common.ok")} onPress={() => navigation.goBack()} />
        </FormScroll>
      </Screen>
    );
  }

  return (
    <Screen edges={["bottom", "left", "right"]}>
      <FormScroll>
        <ThemedText>{t("phoneVerify.intro")}</ThemedText>
        {error ? <Banner tone="error">{errorMessage(error, t)}</Banner> : null}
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
          </>
        ) : (
          <>
            <CodeEntry ticket={ticket} onSubmit={(code) => void verify(code)} onResend={() => void send()} busy={busy} error={codeError} />
            <Button variant="ghost" label={t("auth.phone.changeNumber")} onPress={() => setTicket(null)} />
          </>
        )}
      </FormScroll>
    </Screen>
  );
}
