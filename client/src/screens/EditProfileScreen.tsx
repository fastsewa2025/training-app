import { normalizeEmail } from "@shared/validation";
import type { Trade } from "@shared/constants";
import React, { useRef, useState } from "react";
import { TextInput, View } from "react-native";
import { useTranslation } from "react-i18next";
import { CodeEntry } from "@/components/CodeEntry";
import { DateOfBirthField, TradePicker, dateOfBirthForField } from "@/components/ProfileFields";
import { ThemedText } from "@/components/ThemedText";
import { Banner, Button, Checkbox, FormScroll, Screen, SectionTitle, TextField } from "@/components/ui";
import { Spacing } from "@/constants/theme";
import { useAppConfig } from "@/hooks/useAppConfig";
import { useAuth, useUser, type ProfilePatch } from "@/hooks/useAuth";
import { errorCode, errorMessage, fieldErrors, isFieldError } from "@/lib/errors";
import {
  normaliseDateOfBirth,
  onlyProblems,
  validateDateOfBirth,
  validateDisplayName,
  validateEmail,
  validatePhone,
  validateRequired,
} from "@/lib/validation";
import { useAppNavigation } from "@/navigation/hooks";
import type { OtpTicket } from "@/types";

/**
 * The learner's details (Privacy Policy, section 2: name, date of birth, trade, experience, city and
 * district), the separate yes/no to promotional messages (6.2) and a nominee (5: someone to use these
 * rights after death or incapacity). A learner's mobile number is changed on its own screen, where a
 * code proves it.
 */
export default function EditProfileScreen() {
  const { t } = useTranslation();
  const user = useUser();
  const navigation = useAppNavigation();
  const { config } = useAppConfig();
  const { updateProfile, requestConfirmationCode, confirmWithCode } = useAuth();
  const learner = user.role === "worker";
  const phoneByCode = learner && config.smsLogin;

  const [displayName, setDisplayName] = useState(user.displayName);
  const [phone, setPhone] = useState(user.phoneNumber ?? "");
  const [email, setEmail] = useState(user.email ?? "");
  const [password, setPassword] = useState("");
  const [dob, setDob] = useState(dateOfBirthForField(user.dateOfBirth));
  const [trade, setTrade] = useState<Trade | null>(user.trade);
  const [experience, setExperience] = useState(user.experienceYears === null ? "" : String(user.experienceYears));
  const [city, setCity] = useState(user.city ?? "");
  const [district, setDistrict] = useState(user.district ?? "");
  const [marketing, setMarketing] = useState(user.marketingConsent);
  const [nomineeName, setNomineeName] = useState(user.nominee?.name ?? "");
  const [nomineeRelation, setNomineeRelation] = useState(user.nominee?.relation ?? "");
  const [nomineePhone, setNomineePhone] = useState(user.nominee?.phone ?? "");
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Changing the e-mail of an account without a password: confirmed with a code to the learner's number. */
  const [ticket, setTicket] = useState<OtpTicket | null>(null);
  const [codeError, setCodeError] = useState<string | undefined>(undefined);
  const phoneRef = useRef<TextInput>(null);
  const emailRef = useRef<TextInput>(null);

  // Password-reset codes go to this address, so pointing it somewhere new needs proof (the server checks it too).
  const emailChanging = normalizeEmail(email) !== "" && normalizeEmail(email) !== (user.email ?? "");
  const proofByCode = emailChanging && !user.hasPassword;

  const edit = (setter: (v: string) => void, field: string) => (value: string) => {
    setter(value);
    setSaved(false);
    setProblems((p) => ({ ...p, [field]: "" }));
  };

  const patch = (): ProfilePatch => {
    const nominee = nomineeName.trim() ? { name: nomineeName.trim(), relation: nomineeRelation.trim() || null, phone: nomineePhone.trim() || null } : null;
    return {
      displayName,
      ...(phoneByCode ? {} : { phoneNumber: phone.trim() === "" ? null : phone }),
      email: email.trim() === "" ? null : email,
      ...(learner
        ? {
            dateOfBirth: dob.trim() === "" ? null : normaliseDateOfBirth(dob),
            trade,
            experienceYears: experience.trim() === "" ? null : Number(experience),
            city: city.trim() || null,
            district: district.trim() || null,
            marketingConsent: marketing,
            nominee,
          }
        : {}),
    };
  };

  const save = async (proof: { currentPassword?: string; confirmationToken?: string } = {}) => {
    setBusy(true);
    setError(null);
    try {
      await updateProfile({ ...patch(), ...proof });
      setSaved(true);
      setPassword("");
      setTicket(null);
    } catch (e) {
      setProblems(fieldErrors(e, t));
      setError(isFieldError(e) ? null : e);
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    const years = experience.trim();
    const found = onlyProblems({
      displayName: validateDisplayName(displayName),
      phoneNumber: phoneByCode ? null : validatePhone(phone),
      email: validateEmail(email),
      currentPassword: emailChanging && user.hasPassword ? validateRequired(password) : null,
      ...(learner
        ? {
            dateOfBirth: validateDateOfBirth(dob, { optional: true }),
            experienceYears: years === "" || (/^\d{1,2}$/.test(years) && Number(years) <= 60) ? null : "validation.experience",
            nomineeName: nomineeName.trim() === "" && (nomineeRelation.trim() || nomineePhone.trim()) ? "validation.required" : nomineeName.trim() ? validateDisplayName(nomineeName) : null,
            nomineePhone: validatePhone(nomineePhone),
          }
        : {}),
    });
    const translated = Object.fromEntries(Object.entries(found).map(([field, key]) => [field, t(key)]));
    setProblems(translated);
    if (Object.keys(translated).length > 0) return;

    if (proofByCode) {
      setBusy(true);
      setError(null);
      try {
        setTicket(await requestConfirmationCode());
      } catch (e) {
        setError(e);
      } finally {
        setBusy(false);
      }
      return;
    }
    await save(emailChanging ? { currentPassword: password } : {});
  };

  const confirmCode = async (code: string) => {
    if (!ticket) return;
    setBusy(true);
    setCodeError(undefined);
    try {
      const confirmationToken = await confirmWithCode(ticket.requestId, code);
      await save({ confirmationToken });
    } catch (e) {
      const c = errorCode(e);
      if (c === "OTP_INVALID" || c === "OTP_EXPIRED") setCodeError(errorMessage(e, t));
      else setError(e);
      setBusy(false);
    }
  };

  if (ticket) {
    return (
      <Screen edges={["bottom", "left", "right"]}>
        <FormScroll>
          <ThemedText>{t("profile.emailCodeIntro")}</ThemedText>
          {error ? <Banner tone="error">{errorMessage(error, t)}</Banner> : null}
          <CodeEntry ticket={ticket} onSubmit={(code) => void confirmCode(code)} onResend={() => void submit()} busy={busy} error={codeError} submitLabel={t("profile.saveChanges")} />
          <Button variant="ghost" label={t("common.cancel")} onPress={() => setTicket(null)} />
        </FormScroll>
      </Screen>
    );
  }

  return (
    <Screen edges={["bottom", "left", "right"]}>
      <FormScroll>
        {saved ? <Banner tone="success">{t("profile.saved")}</Banner> : null}
        {error ? <Banner tone="error">{errorMessage(error, t)}</Banner> : null}
        <TextField label={t("auth.register.name")} hint={t("auth.register.nameHint")} value={displayName} onChangeText={edit(setDisplayName, "displayName")} error={problems.displayName || undefined} autoComplete="name" textContentType="name" autoCapitalize="words" returnKeyType="next" onSubmitEditing={() => phoneRef.current?.focus()} />

        {phoneByCode ? (
          <View style={{ gap: Spacing.xs }}>
            <ThemedText type="small" style={{ fontWeight: "600" }}>
              {t("auth.register.phone")}
            </ThemedText>
            <ThemedText>{user.phoneNumber ? `${user.phoneNumber} · ${user.phoneVerified ? t("profile.phoneConfirmed") : t("profile.phoneNotConfirmed")}` : t("profile.noPhone")}</ThemedText>
            <Button variant="secondary" compact icon="smartphone" label={user.phoneNumber ? t("profile.changePhone") : t("profile.addPhone")} onPress={() => navigation.navigate("PhoneVerify")} />
          </View>
        ) : (
          <TextField ref={phoneRef} label={t("auth.register.phone")} optional value={phone} onChangeText={edit(setPhone, "phoneNumber")} error={problems.phoneNumber || undefined} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" returnKeyType="next" onSubmitEditing={() => emailRef.current?.focus()} />
        )}

        <TextField ref={emailRef} label={t("auth.register.email")} hint={t("auth.register.emailHint")} optional value={email} onChangeText={edit(setEmail, "email")} error={problems.email || undefined} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" />
        {emailChanging && user.hasPassword ? (
          <TextField label={t("profile.emailPassword")} hint={t("profile.emailPasswordHint")} value={password} onChangeText={edit(setPassword, "currentPassword")} error={problems.currentPassword || undefined} secure autoCapitalize="none" autoCorrect={false} autoComplete="current-password" textContentType="password" />
        ) : null}
        {proofByCode ? <ThemedText type="small" muted>{t("profile.emailCodeNote")}</ThemedText> : null}

        {learner ? (
          <>
            <SectionTitle>{t("profileFields.workTitle")}</SectionTitle>
            <DateOfBirthField optional={!!user.dateOfBirth} value={dob} onChange={edit(setDob, "dateOfBirth")} error={problems.dateOfBirth || undefined} />
            <TradePicker value={trade} onChange={(v) => { setTrade(v); setSaved(false); }} />
            <TextField label={t("profileFields.experience")} optional value={experience} onChangeText={edit(setExperience, "experienceYears")} error={problems.experienceYears || undefined} keyboardType="number-pad" maxLength={2} />
            <TextField label={t("profileFields.city")} optional value={city} onChangeText={edit(setCity, "city")} autoCapitalize="words" maxLength={80} />
            <TextField label={t("profileFields.district")} optional value={district} onChangeText={edit(setDistrict, "district")} autoCapitalize="words" maxLength={80} />

            <SectionTitle>{t("profileFields.messagesTitle")}</SectionTitle>
            <Checkbox checked={marketing} onChange={(v) => { setMarketing(v); setSaved(false); }}>
              <ThemedText>{t("profileFields.marketing")}</ThemedText>
            </Checkbox>

            <SectionTitle>{t("profileFields.nomineeTitle")}</SectionTitle>
            <ThemedText type="small" muted>
              {t("profileFields.nomineeIntro")}
            </ThemedText>
            <TextField label={t("profileFields.nomineeName")} optional value={nomineeName} onChangeText={edit(setNomineeName, "nomineeName")} error={problems.nomineeName || undefined} autoCapitalize="words" />
            <TextField label={t("profileFields.nomineeRelation")} optional value={nomineeRelation} onChangeText={edit(setNomineeRelation, "nomineeRelation")} maxLength={40} />
            <TextField label={t("profileFields.nomineePhone")} optional value={nomineePhone} onChangeText={edit(setNomineePhone, "nomineePhone")} error={problems.nomineePhone || undefined} keyboardType="phone-pad" />
          </>
        ) : null}

        <Button label={t("profile.saveChanges")} onPress={() => void submit()} loading={busy} />
      </FormScroll>
    </Screen>
  );
}
