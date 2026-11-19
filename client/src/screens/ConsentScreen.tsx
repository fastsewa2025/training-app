import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { PolicyLinks } from "@/components/PolicyLinks";
import { DateOfBirthField } from "@/components/ProfileFields";
import { ThemedText } from "@/components/ThemedText";
import { Banner, Button, Checkbox, FormScroll, Screen } from "@/components/ui";
import { useAuth, useUser } from "@/hooks/useAuth";
import { errorMessage, fieldErrors, isFieldError } from "@/lib/errors";
import { normaliseDateOfBirth, validateDateOfBirth } from "@/lib/validation";
import { useAppNavigation } from "@/navigation/hooks";

/**
 * Shown instead of the app while the learner has not accepted the privacy notice the server shows now:
 * an account a trainer created, an account from before consent was recorded, or a notice that has
 * changed since (CONSENT_VERSION). The same two confirmations as at registration; the learner may also
 * sign out, or delete the account instead of agreeing.
 */
export default function ConsentScreen() {
  const { t } = useTranslation();
  const navigation = useAppNavigation();
  const { acceptConsent, logout } = useAuth();
  const user = useUser();
  // Accounts from before 4.0 (or made by staff) may have no date of birth yet: the 18+ rule needs it once.
  const needsDob = user.role === "worker" && !user.dateOfBirth;
  const [dob, setDob] = useState("");
  const [adult, setAdult] = useState(false);
  const [terms, setTerms] = useState(false);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const found: Record<string, string> = {};
    if (!adult) found.confirmAdult = t("consent.adultRequired");
    if (!terms) found.acceptTerms = t("errors.CONSENT_REQUIRED");
    const dobProblem = needsDob ? validateDateOfBirth(dob) : null;
    if (dobProblem) found.dateOfBirth = t(dobProblem);
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      await acceptConsent({ acceptTerms: true, confirmAdult: true, ...(needsDob ? { dateOfBirth: normaliseDateOfBirth(dob)! } : {}) });
      // Accepted: the navigator now swaps this screen for the app.
    } catch (e) {
      setProblems(fieldErrors(e, t));
      setError(isFieldError(e) ? null : e);
      setBusy(false);
    }
  };

  return (
    <Screen edges={["bottom", "left", "right"]}>
      <FormScroll>
        <Banner tone="info" icon="shield">
          {t("consent.intro")}
        </Banner>
        {error ? <Banner tone="error">{errorMessage(error, t)}</Banner> : null}
        <ThemedText type="small">{t("auth.register.whatWeKeep1")}</ThemedText>
        <ThemedText type="small">{t("auth.register.whatWeKeep2")}</ThemedText>
        <ThemedText type="small">{t("auth.register.whatWeKeep3")}</ThemedText>

        {needsDob ? (
          <DateOfBirthField
            value={dob}
            onChange={(v) => {
              setDob(v);
              setProblems((p) => ({ ...p, dateOfBirth: "" }));
            }}
            error={problems.dateOfBirth || undefined}
          />
        ) : null}
        <Checkbox
          checked={adult}
          onChange={(v) => {
            setAdult(v);
            setProblems((p) => ({ ...p, confirmAdult: "" }));
          }}
          error={problems.confirmAdult || undefined}
        >
          <ThemedText>{t("auth.register.adult")}</ThemedText>
        </Checkbox>
        <Checkbox
          checked={terms}
          onChange={(v) => {
            setTerms(v);
            setProblems((p) => ({ ...p, acceptTerms: "" }));
          }}
          error={problems.acceptTerms || undefined}
        >
          <PolicyLinks />
        </Checkbox>

        <Button label={t("consent.submit")} icon="check" onPress={() => void submit()} loading={busy} />
        <Button variant="ghost" label={t("profile.logout")} onPress={() => void logout()} />
        <Button variant="ghost" label={t("consent.decline")} onPress={() => navigation.navigate("DeleteAccount")} />
      </FormScroll>
    </Screen>
  );
}
