# Policy and RBAC alignment — release 4.0

Checked against two documents dated 17 November 2026:

* *FastSewa Skill App — Admin Dashboard, Role-Based Access Control (RBAC) Specification* ("RBAC")
* *Skill App — All Policies Combined*: Terms of Use, Privacy Policy, Refund & Cancellation, Certification & Assessment, Delete Your Account

Status marks: **Done** = the app does it now. **Process** = no software needed, but someone must do it by hand. **Missing** = the policy
promises something the app does not have. **Wrong** = the policy text says something untrue about the app, or contradicts itself.

## 1. What blocks a launch with real learners

1. **Fix the policy text** (section 4). Seven statements need correcting, and one (keeping account data for 3 years after a deletion request)
   conflicts with the Delete Your Account page and with the DPDP duty to erase. A lawyer should sign off the corrected text.
2. **Have the Hindi summaries checked** by a fluent Hindi reader and the lawyer. They are in `legal/hi/`. I drafted them; the Terms (1.4)
   promise a Hindi summary, so a wrong one is a real risk.
3. **Make the owner the only Super Admin.** The upgrade turns every 3.1 administrator into a Super Admin so nobody is locked out. The RBAC
   document reserves that role for the owner (Akhilesh Kumar): after the upgrade, make the others Admin under Staff accounts.
4. **Decide on SMS before launch.** The Delete Your Account page says the app confirms deletion "with the OTP". That is true only with
   `SMS_PROVIDER=msg91` (or `twilio`). MSG91 needs DLT registration of the company, a sender ID and an approved OTP template, which usually
   takes one to three weeks. Without SMS the app works with passwords, and the policy wording must say so.
5. **Use company e-mail addresses** for the Grievance Officer and for support (today `rkumar060699@gmail.com` and `fastsewa2025@gmail.com`).
   A personal Gmail address leaves with the person, and looks unofficial to a regulator. The company already has `fastsewa.com`
   (`jhaji@fastsewa.com`): create, for example, `grievance@fastsewa.com` and `support@fastsewa.com`, then change them on the console's
   Settings page and in the policy files.

## 2. RBAC specification

| Rule in the RBAC document | Status | How it works |
|---|---|---|
| Four roles: Super Admin, Admin, Trainer, Support | Done | `shared/permissions.ts`, one matrix for the API and the console |
| Super Admin: everything, including staff, roles and settings | Done | Only role with `staff.manage` and `settings.manage` |
| Admin: learners, courses, certificates, notifications; not staff, billing or settings | Done | Admin can also read the audit log ("View" in the matrix) |
| Trainer: own courses and lessons, their learners and progress, certificates of own courses | Done | Ownership is `courses.trainer_id`; everything else answers "not found" |
| Trainer cannot deactivate learners or send notifications | Done | |
| Support: views learners, courses and certificates, changes nothing | Done | |
| Only the Super Admin changes staff | Done | |
| Always at least one active Super Admin | Done | Checked under a database lock, so two people acting at once cannot both succeed |
| Every create / edit / delete in the audit log | Done | Console actions, sign-ins, two-step sign-in events, learners' consent and deletion |
| New staff default to Support | Done | The Super Admin may pick another role when creating the account |
| 2FA for every Admin and Super Admin | Done | Authenticator app (TOTP). Until it is set up the API answers only the setup |
| Billing | Missing | There is no billing module. "Settings" (company details, contacts, policy links) is Super Admin only |

Choices I made where the RBAC document is open to two readings (each can be changed in `shared/permissions.ts`):

* **Admin cannot erase a learner's data or delete a course.** The matrix gives Admin "Add / Edit" and the Super Admin "Full".
* **A trainer cannot publish.** They submit a course for review; an Admin publishes it (your choice when we started). A live course is locked
  for its trainer until an Admin takes it offline.
* **Trainers issue certificates for learners enrolled in their own courses.** Withdrawing a certificate is Admin and Super Admin only.
* **After the upgrade, 3.1 trainers see no courses** until an Admin sets the course's "Trainer (owner)". In 3.1 they could look at everything.

## 3. The policies, item by item

### Terms of Use

| Clause | Status | Notes |
|---|---|---|
| 1.1 Company details | Done | Help screen, policy pages, certificates (legal name and CIN), Settings page |
| 1.4 Hindi summary in the app | Done | Needs human review (section 1) |
| 1.5 Changes with 7 days' notice | Process | The app asks every learner to accept a new version; the 7-day notice is yours to send (Notifications page, "Update") |
| 2.1 18 or older | Done | Date of birth required at registration, checked on India's calendar; older accounts asked once |
| 2.2 Register with mobile number and OTP | Done | Needs `SMS_PROVIDER`. Identity verification (Aadhaar e-KYC, photo): **Missing** |
| 2.3 One account per person | Partly | One confirmed mobile number per account; nothing stops a second account with another number |
| 2.4 Staff never ask for the OTP | Done | On the number and code screens. With MSG91 the SMS text is your DLT template: put the warning in it |
| 3 Fees, payments, GST, access period | Missing | No payments in the app. Fine while every course is free |
| 4.1 Certificate only after passing; RPL route | Done | Quiz pass needed; staff issue RPL certificates by hand |
| 4.2 Private certificate, not a government qualification | Done | Printed on the certificate, the verification page and the app |
| 4.3 Unique number and QR code, verifiable online | Done | |
| 4.4 Cancellation for cheating | Done | With notice and 7 days to explain (Certification 7) |
| 5 Earn-While-You-Learn | Missing | No site, contractor, wage or attendance records in the app |
| 6 Placement, profile shown to contractors | Missing | Nothing is shared with contractors today |
| 8 Warning, suspension with a chance to explain | Partly | Deactivating an account has no notice step; certificates do |
| 9.2 Your photos and videos in promotion only with separate consent | Missing | Learners cannot upload photos or videos today |
| 10.4 Delete your account any time | Done | |
| 10.5 Grievance Officer, 48 h / 30 days | Done + Process | Contact in the app; the timelines are yours to keep |

### Privacy Policy

| Clause | Status | Notes |
|---|---|---|
| 2 Data collected | Partly | Collected: name, mobile, date of birth, village/city, district, language, trade, experience, learning records, certificates, device and usage. **Not collected** (by design, data minimisation): gender, education, work area. **Not built**: identity verification, assessment videos, site records, bank/UPI, welfare registration, payments |
| 2 Location only when marking attendance | Done | The app asks for no location at all |
| 2 Under 18: account closed and deleted | Partly | Registration refuses them; an existing account found to be under 18 must be erased by the Super Admin |
| 3 Sharing | Done | Only the verification page and service providers. The data export lists them (`sharedWith`) |
| 4.1 Certificate kept while valid | Done | Kept on deletion only if the learner chooses; the retention job keeps valid ones |
| 4.1 Account kept 3 years after last use | Done | Erased automatically after `RETENTION_INACTIVE_MONTHS` (36), warning 7 days before |
| 4.1 Account kept 3 years after a **deletion request** | **Wrong** | See section 4. The app erases at once |
| 4.2 Storage in India or Asia-Pacific | Process | True only if you host there (Supabase Mumbai or Singapore, Neon Singapore) |
| 4.3 HTTPS, OTP login, role-based access, encrypted storage, backups, access logs | Done | OTP login needs SMS; "encrypted storage" is your database host's disk encryption plus the app's own for authenticator secrets |
| 4.4 Breach notice to people and to the Data Protection Board | Process | Steps in [RUNBOOK.md](RUNBOOK.md#personal-data-breach) |
| 5 Access, correction, erasure, withdraw consent, nominee | Done | Export, "My details", delete, promotional-messages switch, nominee |
| 6.1 Camera, storage, location permissions | **Wrong** | The app asks only for notifications |
| 6.2 Promotions only with consent | Done | Push broadcasts marked "Promotion" reach only learners who agreed. "Reply STOP" applies to SMS/WhatsApp you send outside the app |
| 6.4 Grievance Officer | Done | |

### Refund & Cancellation

No payments exist in the app, so the refund rules apply only to money taken outside it. The "Help / Refund" option the policy names is in
the app (Help screen): it opens WhatsApp or e-mail with the details the policy asks for. Decisions and refunds are **Process**.

### Certification & Assessment

| Clause | Status | Notes |
|---|---|---|
| 2 Training and RPL routes | Done | RPL is issued by hand after an assessment held outside the app |
| 3 Theory quiz in Hindi or English | Done | Oral test on request: **Process** |
| 3 Practical test, assessor, video | Missing | |
| 3 Selfie and identity check | Missing | |
| 3 Pass mark per trade and level | Partly | Pass mark is per quiz |
| 4 Trade, level, route, dates, validity, number, QR | Done | |
| 4 Photo on the certificate | Missing | See section 4 |
| 4 Valid 3 years | Done | `CERTIFICATE_VALIDITY_MONTHS` |
| 4 Renewal by refresher and re-assessment | Missing | An expired certificate cannot be renewed in the app yet |
| 5 Results within 7 days | Done | Quiz results are immediate |
| 5 One free re-test within 60 days | Different | The app allows 10 tries in 24 hours, free |
| 5 Appeal within 15 days, second assessor | Process | Through the Grievance Officer |
| 6 Assessors | Missing | No Assessor role (the RBAC document has none). Trainers and Admins issue certificates |
| 7 Notice, 7 days to explain, "Invalid", bar up to 12 months | Done | |
| 8 Verification shows name, trade, level, date, status; never phone or address | Done | Photo: **Missing** |
| 8 Download again any time, free | Done | |

### Delete Your Account

| Item | Status | Notes |
|---|---|---|
| Option A: Profile → Settings → Delete Account, confirmed with OTP | Done | In the app it is Profile → Delete my account (no Settings step). OTP needs SMS; otherwise the password |
| Option B: WhatsApp or e-mail, done within 7 working days | Process | The Super Admin erases the learner in the console (with "keep certificates" if asked) |
| What is deleted | Done | Profile, progress, quiz results. Identity, bank, videos: never collected |
| Certificate kept only if chosen | Done | |
| Delete only some data | Partly | Promotional use can be switched off; other items do not exist in the app |
| Public page for the Play Store | Done | `https://<your API>/legal/delete-account` |

## 4. Statements in the policies to correct

| Where | What it says | What is true | Suggested fix |
|---|---|---|---|
| Privacy 4.1, first row | Account and profile kept "3 years after deletion request" | The app erases on request; the Delete Your Account page says it is deleted | "While the account is active, and for 3 years after last use. On a deletion request, deleted within 7 working days, except the records in the rows below." |
| Terms 2.2, Privacy 2 and 3, Certification 4 and 8 | A photo is taken and shown on certificates and verification | No photo anywhere | Remove "photo" until the selfie step exists |
| Privacy 6.1 | The app asks for camera, storage and location | Only notifications | List notifications only; add the others when those features ship |
| Certification 6 | Assessors are a separate group with rules | No Assessor role; trainers issue certificates for their own courses | Say trainers assess their own courses, or add an Assessor role (RBAC change) |
| Certification 5 | One free re-test in 60 days, then a fee | 10 free tries a day | Match the app, or limit the app |
| Delete Your Account, option A | "Profile → Settings → Delete Account" | Profile → Delete my account | Match the app (Google Play checks that the steps work) |
| RBAC header vs policies | "JHA JI FASTSEWA E-FACILITIES PVT. LTD." vs "Jhaji Fastsewa E-Facilities Private Limited" | The app uses the policies' spelling (with the CIN) | Use the exact name on the MCA record everywhere |

## 5. Things the policies describe that are not in the app

Payments and refunds, Aadhaar / identity verification, selfies and photos, practical assessments and videos, assessors, certificate renewal,
Earn-While-You-Learn (contractors, sites, attendance with location, wages, bank/UPI), welfare-board registration help, placement and a
contractor view of learner profiles, SMS/WhatsApp marketing with "STOP". Each one is a project of its own; the identity check, selfie and
photo are what the certification promises lean on most.

## 6. What the policies mean for running the service

* Publish the policies at stable addresses: they are at `/legal/terms`, `/legal/privacy`, `/legal/refund`, `/legal/certification` and
  `/legal/delete-account` (add `?lang=hi` for the Hindi summary). Changing them is described in `legal/README.md`.
* When the policy text changes, raise `LEGAL_VERSION`; every learner then accepts the new version in the app.
* Keep the 48-hour acknowledgement and 30-day resolution for complaints, and the 7-working-day deletion for WhatsApp and e-mail requests.
