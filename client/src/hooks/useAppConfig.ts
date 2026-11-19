import { LEGAL_DOCS } from "@shared/constants";
import { DEFAULT_ORGANISATION_DETAILS } from "@shared/organisation";
import { useQuery } from "@tanstack/react-query";
import { API_BASE_URL } from "@/lib/config";
import { configOptions } from "@/lib/queries";
import type { AppConfig } from "@/types";

/** What the app assumes until the server has answered (and when it cannot be reached): the app still lets people sign in. */
export const DEFAULT_CONFIG: AppConfig = {
  apiVersion: 1,
  registrationMode: "open",
  registrationCodeRequired: false,
  passwordResetByEmail: true,
  smsLogin: false,
  minimumAge: 18,
  consentVersion: "",
  legalVersion: "",
  // Until the server has answered once: the policies it serves, and the company details the policies print.
  policies: Object.fromEntries(LEGAL_DOCS.map((doc) => [doc, `${API_BASE_URL}/legal/${doc}`])) as AppConfig["policies"],
  organisation: DEFAULT_ORGANISATION_DETAILS,
  privacyPolicyUrl: null,
  termsUrl: null,
  supportEmail: null,
  supportPhone: null,
  serverTime: "",
};

export function useAppConfig(): { config: AppConfig; loaded: boolean } {
  const query = useQuery(configOptions());
  return { config: query.data ?? DEFAULT_CONFIG, loaded: query.data !== undefined };
}
