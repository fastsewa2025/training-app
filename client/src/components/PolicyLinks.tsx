/**
 * "I agree to the Terms of Use and the Privacy Policy", with both names opening the policy inside the
 * app (the text comes from the server, in English or as the Hindi summary, and is kept for offline use).
 */
import React from "react";
import { useTranslation } from "react-i18next";
import { ThemedText } from "@/components/ThemedText";
import { useAppNavigation } from "@/navigation/hooks";

export function PolicyLinks() {
  const { t } = useTranslation();
  const navigation = useAppNavigation();
  const link = { textDecorationLine: "underline", fontWeight: "700" } as const;
  return (
    <ThemedText>
      {t("auth.register.termsBefore")}
      <ThemedText accessibilityRole="link" onPress={() => navigation.navigate("Policy", { doc: "terms" })} style={link}>
        {t("auth.register.termsLink")}
      </ThemedText>
      {t("auth.register.termsAnd")}
      <ThemedText accessibilityRole="link" onPress={() => navigation.navigate("Policy", { doc: "privacy" })} style={link}>
        {t("auth.register.privacyLink")}
      </ThemedText>
      {t("auth.register.termsAfter")}
    </ThemedText>
  );
}
