/**
 * Check a certificate by its number (Certification Policy, section 8): the same answer as the page
 * behind the QR code — name, trade, level, dates and Valid / Expired / Invalid. Works signed out, so a
 * supervisor can check a worker's certificate on their own phone.
 */
import Feather from "@expo/vector-icons/Feather"; // this icon set only (see ProfileScreen)
import React, { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useTranslation } from "react-i18next";
import { ThemedText } from "@/components/ThemedText";
import { Banner, Button, Card, Screen, TextField } from "@/components/ui";
import { Spacing } from "@/constants/theme";
import { useLang } from "@/hooks/useLang";
import { useTheme } from "@/hooks/useTheme";
import { api } from "@/lib/api";
import { errorCode, errorMessage } from "@/lib/errors";
import { validateRequired } from "@/lib/validation";
import type { ScreenProps } from "@/navigation/hooks";
import type { CertificateStatus } from "@/types";

interface VerifyAnswer {
  status: CertificateStatus;
  certificateNumber: string;
  holderName: string;
  courseTitle: string;
  tradeLabel: { en: string; hi: string } | null;
  levelLabel: { en: string; hi: string } | null;
  route: "training" | "rpl";
  issuedOnText: string;
  validUntilText: string;
}

export default function VerifyCertificateScreen({ route }: ScreenProps<"VerifyCertificate">) {
  const { t } = useTranslation();
  const lang = useLang();
  const { theme } = useTheme();
  const [number, setNumber] = useState(route.params?.number ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [answer, setAnswer] = useState<VerifyAnswer | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const check = async () => {
    const found = validateRequired(number);
    setProblem(found ? t(found) : null);
    if (found) return;
    setBusy(true);
    setError(null);
    setNotFound(false);
    setAnswer(null);
    try {
      setAnswer(await api.get<VerifyAnswer>(`/verify/${encodeURIComponent(number.trim().toUpperCase())}`, { auth: false }));
    } catch (e) {
      if (errorCode(e) === "NOT_FOUND") setNotFound(true);
      else setError(e);
    } finally {
      setBusy(false);
    }
  };

  const tone = answer?.status === "valid" ? theme.success : answer?.status === "expired" ? theme.warning : theme.error;
  const heading = answer ? (answer.status === "valid" ? t("verify.valid") : answer.status === "expired" ? t("verify.expired") : t("verify.invalid")) : "";
  const row = (label: string, value: string | null | undefined) =>
    value ? (
      <View style={styles.row}>
        <ThemedText type="caption" muted>
          {label}
        </ThemedText>
        <ThemedText>{value}</ThemedText>
      </View>
    ) : null;

  return (
    <Screen edges={["bottom", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <ThemedText>{t("verify.intro")}</ThemedText>
        <TextField
          label={t("verify.number")}
          placeholder="FSWA-XXXX-XXXX-XXXX"
          value={number}
          onChangeText={(v) => {
            setNumber(v);
            setProblem(null);
          }}
          error={problem ?? undefined}
          autoCapitalize="characters"
          autoCorrect={false}
          returnKeyType="search"
          onSubmitEditing={() => void check()}
        />
        <Button label={t("verify.check")} icon="search" onPress={() => void check()} loading={busy} />
        {error ? <Banner tone="error">{errorMessage(error, t)}</Banner> : null}
        {notFound ? <Banner tone="error">{t("verify.notFound")}</Banner> : null}
        {answer ? (
          <Card style={styles.card}>
            <View style={styles.head} accessible accessibilityLabel={heading}>
              <Feather name={answer.status === "valid" ? "check-circle" : "alert-triangle"} size={26} color={tone} />
              <ThemedText type="h3" style={{ color: tone, flex: 1 }}>
                {heading}
              </ThemedText>
            </View>
            {row(t("verify.holder"), answer.holderName)}
            {row(t("verify.trade"), answer.tradeLabel ? answer.tradeLabel[lang] : null)}
            {row(t("verify.level"), answer.levelLabel ? answer.levelLabel[lang] : null)}
            {row(t("verify.course"), answer.courseTitle)}
            {row(t("verify.route"), answer.route === "rpl" ? t("verify.routeRpl") : t("verify.routeTraining"))}
            {row(t("verify.issuedOn"), answer.issuedOnText)}
            {row(t("verify.validUntil"), answer.validUntilText)}
            {row(t("verify.numberLabel"), answer.certificateNumber)}
            <ThemedText type="small" muted>
              {t("verify.privateNote")}
            </ThemedText>
          </Card>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: Spacing.lg, gap: Spacing.lg, paddingBottom: Spacing["3xl"] },
  card: { gap: Spacing.md },
  head: { flexDirection: "row", alignItems: "center", gap: Spacing.md },
  row: { gap: 2 },
});
