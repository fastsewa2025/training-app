/**
 * The company behind the app, as printed in the policy documents of 17 November 2026. The server
 * serves these until the Super Admin changes them on the console's Settings page; the app shows them
 * until it has heard from the server (and offline, before the first contact).
 */
export interface GrievanceOfficer {
  name: string;
  designation: string;
  email: string;
  phone: string;
  hours: string;
}

export interface OrganisationDetails {
  brandName: string;
  legalName: string;
  cin: string | null;
  address: string;
  /** For calls. */
  phone: string;
  whatsapp: string | null;
  /** The company's general address. */
  email: string | null;
  /** Where learners write for help and refunds. */
  supportEmail: string | null;
  grievanceOfficer: GrievanceOfficer;
}

export const DEFAULT_ORGANISATION_DETAILS: OrganisationDetails = {
  brandName: "Fastsewa Skill App",
  legalName: "Jhaji Fastsewa E-Facilities Private Limited",
  cin: "U45309BR2022PTC059557",
  address: "Jhaji Fastsewa, Bairiya, Patna, Bihar – 800007, India",
  phone: "+91 93045 82940",
  whatsapp: "+91 93045 82940",
  email: "jhaji@fastsewa.com",
  supportEmail: "fastsewa2025@gmail.com",
  grievanceOfficer: {
    name: "Rahul Kumar Jha",
    designation: "Grievance Officer",
    email: "rkumar060699@gmail.com",
    phone: "+91 94310 86160",
    hours: "Mon–Sat, 9:00 AM–8:00 PM",
  },
};
