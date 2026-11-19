/**
 * The policies: without a `doc`, the list; with one, the document itself (English, or the Hindi
 * summary the Terms promise in section 1.4). Opened from registration, consent, Help and Profile,
 * signed in or not.
 */
import { LEGAL_DOCS, LEGAL_DOC_TITLES, type LegalDoc } from "@shared/constants";
import { useQuery } from "@tanstack/react-query";
import React, { useEffect, useState } from "react";
import { Linking, ScrollView, StyleSheet } from "react-native";
import { useTranslation } from "react-i18next";
import { Markdown } from "@/components/Markdown";
import { ThemedText } from "@/components/ThemedText";
import { Button, Card, ErrorView, LoadingView, Screen, Segmented } from "@/components/ui";
import { Spacing } from "@/constants/theme";
import { useAppConfig } from "@/hooks/useAppConfig";
import { useLang } from "@/hooks/useLang";
import { legalDocOptions } from "@/lib/queries";
import type { ScreenProps } from "@/navigation/hooks";
import type { Lang } from "@/types";

export default function PolicyScreen({ navigation, route }: ScreenProps<"Policy">) {
  const doc = route.params?.doc;
  return doc ? <PolicyDocument doc={doc} setTitle={(title) => navigation.setOptions({ title })} /> : <PolicyList onOpen={(d) => navigation.push("Policy", { doc: d })} />;
}

function PolicyList({ onOpen }: { onOpen: (doc: LegalDoc) => void }) {
  const { t } = useTranslation();
  const lang = useLang();
  return (
    <Screen edges={["bottom", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.content}>
        <ThemedText muted>{t("policy.intro")}</ThemedText>
        {LEGAL_DOCS.map((doc) => (
          <Card key={doc} onPress={() => onOpen(doc)} accessibilityLabel={LEGAL_DOC_TITLES[doc][lang]}>
            <ThemedText type="h4">{LEGAL_DOC_TITLES[doc][lang]}</ThemedText>
            {lang === "hi" ? <ThemedText type="small" muted>{LEGAL_DOC_TITLES[doc].en}</ThemedText> : null}
          </Card>
        ))}
      </ScrollView>
    </Screen>
  );
}

function PolicyDocument({ doc, setTitle }: { doc: LegalDoc; setTitle: (title: string) => void }) {
  const { t } = useTranslation();
  const appLang = useLang();
  const { config } = useAppConfig();
  const [lang, setLang] = useState<Lang>(appLang);
  const query = useQuery(legalDocOptions(doc, lang));

  useEffect(() => setTitle(LEGAL_DOC_TITLES[doc][lang]), [doc, lang, setTitle]);

  return (
    <Screen edges={["bottom", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.content}>
        <Segmented
          label={t("policy.language")}
          options={[
            { value: "en", label: "English" },
            { value: "hi", label: "हिंदी (सारांश)" },
          ]}
          value={lang}
          onChange={setLang}
        />
        {lang === "hi" ? <ThemedText type="small" muted>{t("policy.hindiSummaryNote")}</ThemedText> : null}
        {query.data ? (
          <>
            <Markdown source={query.data.markdown} />
            <ThemedText type="caption" muted>
              {t("policy.version", { date: query.data.versionText })}
            </ThemedText>
          </>
        ) : query.isError ? (
          <ErrorView error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <LoadingView />
        )}
        {config.policies[doc] ? <Button variant="ghost" icon="external-link" label={t("policy.openWeb")} onPress={() => void Linking.openURL(config.policies[doc])} /> : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: Spacing.lg, gap: Spacing.lg, paddingBottom: Spacing["3xl"] },
});
