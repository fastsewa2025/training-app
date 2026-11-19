/**
 * Registration after the mobile number was proven with a code: name, date of birth (18 or older,
 * Terms 2.1), optionally the trade, and the two confirmations. No username or password: the learner
 * signs in with codes, and can choose a password later from the profile.
 */
import type { Trade } from "@shared/constants";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandHeader } from "@/components/BrandHeader";
import { DateOfBirthField, TradePicker } from "@/components/ProfileFields";
import { PolicyLinks } from "@/components/PolicyLinks";
import { ThemedText } from "@/components/ThemedText";
import { Banner, Button, Checkbox, FormScroll, Screen, TextField } from "@/components/ui";
import { useAuth } from "@/hooks/useAuth";
import { errorCode, errorMessage, fieldErrors, isFieldError } from "@/lib/errors";
import { normaliseDateOfBirth, onlyProblems, validateDateOfBirth, validateDisplayName, validateRequired } from "@/lib/validation";
import type { ScreenProps } from "@/navigation/hooks";

export default function PhoneRegisterScreen({ navigation, route }: ScreenProps<"PhoneRegister">) {
  const { t } = useTranslation();
  const { registerWithPhone } = useAuth();
  const { registrationToken, maskedPhone, registrationCodeRequired, accountWithUnverifiedNumber } = route.params;
  const [displayName, setDisplayName] = useState("");
  const [dob, setDob] = useState("");
  const [trade, setTrade] = useState<Trade | null>(null);
  const [code, setCode] = useState("");
  const [adult, setAdult] = useState(false);
  const [terms, setTerms] = useState(false);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const clear = (field: string) => setProblems((p) => ({ ...p, [field]: "" }));

  const submit = async () => {
    const found = onlyProblems({
      displayName: validateDisplayName(displayName),
      dateOfBirth: validateDateOfBirth(dob),
      ...(registrationCodeRequired ? { registrationCode: validateRequired(code) } : {}),
      confirmAdult: adult ? null : "errors.ADULT_CONFIRMATION_REQUIRED",
      acceptTerms: terms ? null : "errors.CONSENT_REQUIRED",
    });
    const translated = Object.fromEntries(Object.entries(found).map(([field, key]) => [field, t(key)]));
    setProblems(translated);
    if (Object.keys(translated).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      await registerWithPhone({
        registrationToken,
        displayName,
        dateOfBirth: normaliseDateOfBirth(dob)!,
        trade,
        registrationCode: code,
        acceptTerms: true,
        confirmAdult: true,
      });
      // Registered and signed in: the navigator shows the app.
    } catch (e) {
      if (errorCode(e) === "REGISTRATION_TOKEN_INVALID") {
        navigation.popTo("PhoneLogin");
        return;
      }
      setProblems(fieldErrors(e, t));
      setError(isFieldError(e) ? null : e);
      setBusy(false);
    }
  };

  return (
    <Screen edges={["bottom", "left", "right"]}>
      <FormScroll>
        <BrandHeader title={t("auth.register.title")} subtitle={t("auth.phone.registerIntro", { phone: maskedPhone })} />
        {accountWithUnverifiedNumber ? <Banner tone="info">{t("auth.phone.unverifiedAccount")}</Banner> : null}
        {error ? <Banner tone="error">{errorMessage(error, t)}</Banner> : null}
        <TextField label={t("auth.register.name")} hint={t("auth.register.nameHint")} value={displayName} onChangeText={(v) => { setDisplayName(v); clear("displayName"); }} error={problems.displayName || undefined} autoComplete="name" textContentType="name" autoCapitalize="words" />
        <DateOfBirthField value={dob} onChange={(v) => { setDob(v); clear("dateOfBirth"); }} error={problems.dateOfBirth || undefined} />
        <TradePicker value={trade} onChange={setTrade} />
        {registrationCodeRequired ? <TextField label={t("auth.register.code")} hint={t("auth.register.codeHint")} value={code} onChangeText={(v) => { setCode(v); clear("registrationCode"); }} error={problems.registrationCode || undefined} autoCapitalize="none" autoCorrect={false} /> : null}
        <Checkbox checked={adult} onChange={(v) => { setAdult(v); clear("confirmAdult"); }} error={problems.confirmAdult || undefined}>
          <ThemedText>{t("auth.register.adult")}</ThemedText>
        </Checkbox>
        <Checkbox checked={terms} onChange={(v) => { setTerms(v); clear("acceptTerms"); }} error={problems.acceptTerms || undefined}>
          <PolicyLinks />
        </Checkbox>
        <Button label={t("auth.register.submit")} onPress={() => void submit()} loading={busy} />
      </FormScroll>
    </Screen>
  );
}
