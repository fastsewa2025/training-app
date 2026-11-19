/**
 * Help, refunds and complaints in one place: the help line (call / WhatsApp / e-mail), the "Help /
 * Refund" request the Refund Policy (section 5) points to, the Grievance Officer the Terms (10.5) and
 * the Privacy Policy (6.4) name, the policies, and checking a certificate. The contacts come from the
 * server (the Super Admin keeps them on the console's Settings page).
 */
import React from "react";
import { Linking, ScrollView, StyleSheet, View } from "react-native";
import { useTranslation } from "react-i18next";
import { ThemedText } from "@/components/ThemedText";
import { Button, Card, SectionTitle, Screen } from "@/components/ui";
import { Spacing } from "@/constants/theme";
import { useAppConfig } from "@/hooks/useAppConfig";
import { useAuth } from "@/hooks/useAuth";
import type { ScreenProps } from "@/navigation/hooks";

const digits = (phone: string) => phone.replace(/[^\d]/g, "");
const tel = (phone: string) => `tel:+${digits(phone)}`;
const whatsapp = (phone: string, text: string) => `https://wa.me/${digits(phone)}?text=${encodeURIComponent(text)}`;

export default function HelpScreen({ navigation }: ScreenProps<"Help">) {
  const { t } = useTranslation();
  const { config } = useAppConfig();
  const { user } = useAuth();
  const org = config.organisation;
  const officer = org.grievanceOfficer;
  const helpPhone = org.phone || config.supportPhone;
  const helpWhatsapp = org.whatsapp ?? helpPhone;
  const helpEmail = org.supportEmail ?? config.supportEmail;
  const who = user ? `${user.displayName} (@${user.username}${user.phoneNumber ? `, ${user.phoneNumber}` : ""})` : "";
  const refundText = t("help.refundMessage", { who });

  return (
    <Screen edges={["bottom", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.content}>
        <ThemedText>{t("help.intro")}</ThemedText>

        <SectionTitle>{t("help.contactTitle")}</SectionTitle>
        <View style={styles.buttons}>
          {helpPhone ? <Button variant="secondary" icon="phone" label={t("help.call", { phone: helpPhone })} onPress={() => void Linking.openURL(tel(helpPhone))} /> : null}
          {helpWhatsapp ? <Button variant="secondary" icon="message-circle" label={t("help.whatsapp")} onPress={() => void Linking.openURL(whatsapp(helpWhatsapp, t("help.whatsappMessage", { who })))} /> : null}
          {helpEmail ? <Button variant="secondary" icon="mail" label={t("help.email", { email: helpEmail })} onPress={() => void Linking.openURL(`mailto:${helpEmail}`)} /> : null}
        </View>

        <SectionTitle>{t("help.refundTitle")}</SectionTitle>
        <Card style={styles.card}>
          <ThemedText>{t("help.refundBody")}</ThemedText>
          {helpWhatsapp ? <Button icon="message-circle" label={t("help.refundWhatsapp")} onPress={() => void Linking.openURL(whatsapp(helpWhatsapp, refundText))} /> : null}
          {helpEmail ? (
            <Button variant="secondary" icon="mail" label={t("help.refundEmail")} onPress={() => void Linking.openURL(`mailto:${helpEmail}?subject=${encodeURIComponent(t("help.refundSubject"))}&body=${encodeURIComponent(refundText)}`)} />
          ) : null}
          <Button variant="ghost" icon="file-text" label={t("help.refundPolicy")} onPress={() => navigation.navigate("Policy", { doc: "refund" })} />
        </Card>

        {officer.name ? (
          <>
            <SectionTitle>{t("help.grievanceTitle")}</SectionTitle>
            <Card style={styles.card}>
              <ThemedText type="h4">{officer.name}</ThemedText>
              <ThemedText muted>{officer.designation}</ThemedText>
              <ThemedText type="small" muted>
                {t("help.grievanceHours", { hours: officer.hours })}
              </ThemedText>
              <ThemedText type="small">{t("help.grievanceBody")}</ThemedText>
              <Button variant="secondary" icon="phone" label={t("help.call", { phone: officer.phone })} onPress={() => void Linking.openURL(tel(officer.phone))} />
              <Button variant="secondary" icon="mail" label={t("help.email", { email: officer.email })} onPress={() => void Linking.openURL(`mailto:${officer.email}`)} />
              <ThemedText type="small" muted>
                {t("help.dpb")}
              </ThemedText>
            </Card>
          </>
        ) : null}

        <SectionTitle>{t("help.moreTitle")}</SectionTitle>
        <View style={styles.buttons}>
          <Button variant="secondary" icon="file-text" label={t("help.policies")} onPress={() => navigation.navigate("Policy")} />
          <Button variant="secondary" icon="award" label={t("help.verify")} onPress={() => navigation.navigate("VerifyCertificate")} />
        </View>

        <ThemedText type="caption" muted style={styles.company}>
          {org.legalName}
          {org.cin ? ` · CIN ${org.cin}` : ""}
          {"\n"}
          {org.address}
        </ThemedText>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: Spacing.lg, gap: Spacing.lg, paddingBottom: Spacing["3xl"] },
  buttons: { gap: Spacing.sm },
  card: { gap: Spacing.sm },
  company: { textAlign: "center" },
});
