/** Form fields the registration, consent and profile screens share. */
import { LEVEL_LABELS, TRADES, TRADE_LABELS, type Level, type Trade } from "@shared/constants";
import React from "react";
import { StyleSheet, View } from "react-native";
import { useTranslation } from "react-i18next";
import { ThemedText } from "@/components/ThemedText";
import { Chip, TextField } from "@/components/ui";
import { Spacing } from "@/constants/theme";
import { useLang } from "@/hooks/useLang";

/** Day-month-year, as people write it ("15-08-1996"); the screens turn it into YYYY-MM-DD for the server. */
export function DateOfBirthField({ value, onChange, error, optional = false }: { value: string; onChange: (v: string) => void; error?: string; optional?: boolean }) {
  const { t } = useTranslation();
  return (
    <TextField
      label={t("profileFields.dateOfBirth")}
      hint={t("profileFields.dateOfBirthHint")}
      placeholder="DD-MM-YYYY"
      optional={optional}
      value={value}
      onChangeText={(v) => onChange(v.replace(/[^\d\-/.]/g, ""))}
      error={error}
      keyboardType="numbers-and-punctuation"
      maxLength={10}
      autoComplete="birthdate-full"
    />
  );
}

/** "1996-08-15" → "15-08-1996", for showing a stored date in the field. */
export const dateOfBirthForField = (day: string | null | undefined): string => (day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day.slice(8, 10)}-${day.slice(5, 7)}-${day.slice(0, 4)}` : "");

export function TradePicker({ value, onChange }: { value: Trade | null; onChange: (trade: Trade | null) => void }) {
  const { t } = useTranslation();
  const lang = useLang();
  return (
    <View style={styles.wrap} accessibilityRole="radiogroup" accessibilityLabel={t("profileFields.trade")}>
      <ThemedText type="small" style={styles.label}>
        {t("profileFields.trade")} ({t("common.optional")})
      </ThemedText>
      <View style={styles.chips}>
        {TRADES.map((trade) => (
          <Chip key={trade} label={TRADE_LABELS[trade][lang]} selected={value === trade} onPress={() => onChange(value === trade ? null : trade)} />
        ))}
      </View>
    </View>
  );
}

export const tradeLabel = (trade: Trade | null | undefined, lang: "en" | "hi"): string | null => (trade ? TRADE_LABELS[trade][lang] : null);
export const levelLabel = (level: Level | null | undefined, lang: "en" | "hi"): string | null => (level ? LEVEL_LABELS[level][lang] : null);

const styles = StyleSheet.create({
  wrap: { gap: Spacing.sm },
  label: { fontWeight: "600" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: Spacing.sm },
});
