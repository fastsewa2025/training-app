/**
 * Certification Policy, section 7: before a certificate is cancelled the learner is told why and has
 * 7 days to explain. This is where they explain; an administrator reads it before deciding.
 */
import { useQueryClient } from "@tanstack/react-query";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { ThemedText } from "@/components/ThemedText";
import { Banner, Button, FormScroll, Screen, TextField } from "@/components/ui";
import { useLang } from "@/hooks/useLang";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/queries";
import type { ScreenProps } from "@/navigation/hooks";

export default function CertificateResponseScreen({ navigation, route }: ScreenProps<"CertificateResponse">) {
  const { t } = useTranslation();
  const lang = useLang();
  const client = useQueryClient();
  const { certificateId, reason, respondBy, response: earlier } = route.params;
  const [text, setText] = useState(earlier ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async () => {
    if (text.trim().length < 3) {
      setProblem(t("certificateResponse.tooShort"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.post(`/certificates/${certificateId}/response`, { response: text.trim() });
      await client.invalidateQueries({ queryKey: keys.certificates });
      setSent(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <Screen edges={["bottom", "left", "right"]}>
        <FormScroll>
          <Banner tone="success">{t("certificateResponse.sent")}</Banner>
          <Button label={t("common.ok")} onPress={() => navigation.goBack()} />
        </FormScroll>
      </Screen>
    );
  }

  return (
    <Screen edges={["bottom", "left", "right"]}>
      <FormScroll>
        <Banner tone="warning" icon="alert-triangle">
          {t("certificateResponse.intro", { date: formatDate(respondBy, lang) })}
        </Banner>
        {reason ? (
          <ThemedText>
            {t("certificateResponse.reason")} {reason}
          </ThemedText>
        ) : null}
        {error ? <Banner tone="error">{errorMessage(error, t)}</Banner> : null}
        <TextField
          label={t("certificateResponse.label")}
          hint={t("certificateResponse.hint")}
          value={text}
          onChangeText={(v) => {
            setText(v);
            setProblem(null);
          }}
          error={problem ?? undefined}
          multiline
          numberOfLines={6}
          maxLength={2000}
        />
        <Button label={t("certificateResponse.submit")} icon="send" onPress={() => void submit()} loading={busy} />
      </FormScroll>
    </Screen>
  );
}
