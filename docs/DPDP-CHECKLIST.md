# Privacy and DPDP checklist

What the software does with people's data, what it already gives you for India's Digital Personal Data Protection (DPDP) Act, and what **you** still have to write, decide and sign.

> **This is an engineering checklist, not legal advice.** The dates and duties below are how I read public summaries of the Act and the DPDP Rules, 2025
> (sources at the end). Have a lawyer who knows Indian data-protection law review the notice, the retention periods and the contracts before launch.

## 1. Where the law stands (as understood in October 2026)

| Date | What starts |
|------|-------------|
| 13 Nov 2025 | The DPDP Rules, 2025 were notified (G.S.R. 846(E)). The rules that set up the Data Protection Board and the definitions (Rules 1, 2, 17 to 21) apply from this day |
| 13 Nov 2026 | Consent managers (Rule 4). Not relevant to this app |
| 13 May 2027 | The duties that bind a business like yours: the notice you give people (Rule 3), security safeguards, breach reporting, retention and erasure, a published contact for questions, children's data, people's rights (Rules 3 and 5 to 16, 22, 23) |

The government has said it intends to shorten the 18-month window; a legal tracker reviewed on 20 September 2026 found no amending notice, but confirm the date with counsel before you plan around 13 May 2027.

So there are about six months to get the notice, the retention rules, the contracts and the incident process in place. The penalties in the Act's schedule are large (up to ₹250 crore for failing to keep reasonable security safeguards, as I read it); confirm the current figures with counsel.

## 2. What the system holds about people

| Data | Where | Why | Who can see it | What happens to it |
|------|-------|-----|----------------|--------------------|
| Username, display name, language | `users` | Sign in, name on the certificate | The person; staff (a trainer: only learners of their own courses) | Erased: name becomes "Deleted user", username becomes `deleted_…` |
| Mobile number (confirmed with an SMS code when used for sign-in) and e-mail (optional) | `users` | Sign-in by SMS code, contact, password reset by e-mail | The person; staff (learner page, CSV export) | Erased |
| Date of birth | `users.date_of_birth` | The 18-or-older rule (Terms 2.1) | The person; staff | Erased |
| Village/city, district, trade, years of experience (optional) | `users` | Training and certificates by trade (Privacy Policy 2) | The person; staff | Erased |
| Nominee: name, relation and phone of **another person** (optional) | `users.nominee_*` | The nominee right (Privacy Policy 5) | The person; staff | Erased |
| Agreement to promotional messages | `users.marketing_consent_at` | Promotions only with consent (Privacy Policy 6.2) | The person; staff | Erased; the learner can switch it off in the profile |
| Password | `users.password_hash` (scrypt, not readable); none for accounts made with an SMS code | Sign in | Nobody | Replaced by an unusable value |
| SMS codes | `phone_otps`: number, keyed hash of the code, purpose, address, times | Sign-in and confirming a deletion | Operators | Deleted after a day |
| Staff two-step sign-in | `users.totp_*` (secret encrypted), `two_factor_recovery_codes` (hashed) | Security of staff accounts | Nobody | Removed on reset |
| Which policies they accepted, and when | `users.consent_version`, `consent_accepted_at`; every acceptance also as a `consent.accepted` audit entry (version, time, address) | Proof of consent | The person (export, with the history); Super Admin and Admins (learner page, audit log) | The account fields are erased; the audit entries stay without the name and address. The "I am 18 or older" tick is required at every acceptance but not stored (the date of birth is) |
| Sign-in sessions | `refresh_tokens`: hash of the token, browser/phone description, times (no IP address) | Stay signed in | Operators with database access | Deleted when they expire (30 days unused, 90 days at most) and on erase |
| Push address | `push_devices`: Expo token, platform, last seen | Notifications | Operators; sent to Expo | Removed at sign-out and on erase |
| Learning records | `course_enrollments`, `lesson_progress` (position, seconds watched), `module_progress`, `quiz_attempts` (answers and score) | Progress, certificate decisions | The person; admins and trainers | Erased |
| Certificates | `certificates`: number, name and course as on the day of issue, trade, level, route (training or RPL), issue and expiry dates, cancellation notice, the learner's explanation, cancellation | Proof of training | The person; staff. **Anyone with the number** sees name, course, trade, level, dates and status on `/verify/<number>`, never the phone or address | Deleted on erasure (the number then stops verifying), **unless** the learner chooses to keep them (or the Super Admin does on their request): then they stay verifiable, with the name frozen, until they expire. Erasure for inactivity keeps the ones still valid |
| Company details and the Grievance Officer | `app_settings` (Settings page): names, e-mail addresses and phone numbers of staff | Shown in the app and on certificates | Everyone | Changed or removed by the Super Admin |
| Admin audit log | `audit_logs`: who did what, to which record id, IP address, request id, small details | Accountability | Admins | Kept. Entries made *by* an erased person lose their username; entries about them hold only an opaque id |
| Request logs | API container log and nginx: time, path, status, user id, IP address, request id. Never query strings, passwords or tokens | Operations and security | Operators | Your log policy (section 5) |
| Backups | Copies of everything above | Recovery | Operators | Deleted after `BACKUP_KEEP_DAYS`. **A restore brings erased people back**: see section 6 |

Not collected: location, contacts, photos or selfies, identity documents (Aadhaar), bank or UPI details, gender, education, advertising identifiers,
analytics. The app has no analytics or advertising SDK and asks for no phone permission except notifications. The Privacy Policy lists several
of these as collected: see [POLICY-ALIGNMENT-4.0.md](POLICY-ALIGNMENT-4.0.md), section 4, before you publish it.

## 3. Who else touches the data

The organisation that runs the training is the **Data Fiduciary**. Every service below acts for you (a **Data Processor**), and the Act expects a written contract with each.

| Service | What it receives | Needed? |
|---------|------------------|---------|
| Server host and managed database (for example AWS, DigitalOcean, Neon, Render) | Everything | Always |
| E-mail (SMTP) provider | The learner's e-mail address and the reset code | Only if password reset by e-mail is on |
| SMS gateway (MSG91 or Twilio) and, in India, the telecom operators' DLT platform | The mobile number and the code (the registered template text) | Only if SMS sign-in is on (`SMS_PROVIDER`) |
| Expo push service, then Apple and Google | Push token, notification text | Only if learners allow notifications |
| YouTube (Google) | The learner's device talks to Google while a YouTube lesson plays | Only for YouTube lessons. Say so in the notice |
| S3 / Cloudinary | Course videos and images (no learner data) | Only for uploaded media |
| Backup storage | Encrypted database copies | Always |
| Error or log service you add | Whatever you send it | Optional |

Check where each one stores data. Sending personal data outside India is allowed unless the government restricts a country, but your counsel should confirm the position for the places you choose.

## 4. What the software already gives you

| Duty or right | What exists | What is still yours |
|---------------|-------------|---------------------|
| Notice and consent at sign-up | The five policies ship in `legal/` (English, Hindi summaries), are shown in the app and published at `/legal/…`. Registration needs the policies accepted, the adult tick and a date of birth; the accepted version and time are stored | Correct the policy text ([POLICY-ALIGNMENT-4.0.md](POLICY-ALIGNMENT-4.0.md)), have it and the Hindi summaries reviewed |
| Notice to people who already have accounts | Built. A learner whose recorded version differs from the current one (`LEGAL_VERSION`; an older account, an account staff created, or everyone after the policies change) sees only the consent screen until they accept, sign out, or delete their account; the API refuses everything else (`CONSENT_UPDATE_REQUIRED`). Each acceptance is recorded | Change the policies as [legal/README.md](../legal/README.md) says; give 7 days' notice with a Notification (Terms 1.5) |
| Access to one's data | Profile → "Download my data" (JSON of profile, nominee, policies accepted, devices, open sessions, progress, quiz attempts, certificates, and who the data is shared with) | Answer people who ask in another way (a phone call to the trainer) |
| Correction | Profile → My details: name, mobile number (confirmed with an SMS code when SMS is on), e-mail, language, date of birth, village/city, district, trade, experience | Decide how a wrong name on an issued certificate is corrected (cancel and reissue) |
| Erasure | Profile → "Delete my account" (password or SMS code), keeping certificates only if the learner ticks it; Super Admin: learner page → "Erase this learner's data" | Requests by WhatsApp or e-mail within 7 working days (section 6), and backups |
| Withdraw consent | Promotional messages: a switch in the profile. Everything else: erasure | |
| Nominee | Profile → My details → nominee (name, relation, phone) | Decide what the nominee may do and how you check who they are |
| Grievance contact | The Grievance Officer (Settings page) is shown on the Help screen and in the policies | Use a company e-mail address, not a personal Gmail; answer in 48 hours and resolve in 30 days as the Terms promise |
| Retention | Learner accounts unused for 3 years are erased automatically after a warning (Privacy Policy 4.1); SMS codes after a day | Audit log, request logs and backups: section 5 |
| Security safeguards | [SECURITY.md](SECURITY.md): roles, two-step sign-in for administrators, encrypted transport | Penetration test, a documented review, the off-server encrypted backups |
| Breach handling | Audit log, request ids, [RUNBOOK.md](RUNBOOK.md), "Personal data breach" | Section 7 below, agreed in advance |
| Children | Registration refused under 18 by the date of birth (India's calendar); older accounts give it at their next acceptance in the 4.0 app | Section 5 |

## 5. Decisions only you and your counsel can make

1. **Consent or "employment" as the basis.** If the employer or contractor requires the training, the Act's legitimate-use ground for employment may fit better than consent. It changes what the notice says and what people can withdraw. Ask.
2. **Under-18s.** The Act treats everyone under 18 as a child and requires verifiable parental consent. The app refuses a date of birth under 18, but the date is what the person types: a self-declaration. If apprentices or trainees under 18 can join, you need a different process; if not, have trainers check age at enrolment and tell your counsel that you rely on that. An account found to be under 18 is erased by the Super Admin (Privacy Policy 2).
3. **Retention.** Built as the Privacy Policy (4.1) says:
   * Learner accounts: erased automatically 3 years after last use (`RETENTION_INACTIVE_MONTHS`), with a push warning 7 days before.
   * Certificates: kept while valid (3 years from issue); erasure keeps them only if the learner chose it.
   * **On a deletion request the app erases at once**, while the Privacy Policy's table says account data is kept "3 years after deletion request". Correct the policy ([POLICY-ALIGNMENT-4.0.md](POLICY-ALIGNMENT-4.0.md), section 4).
   * Still yours: the audit log (keep at least as long as the logs below), and backups: `BACKUP_KEEP_DAYS` (30 in [DEPLOYMENT.md](../DEPLOYMENT.md)) on the server, and a delete rule of the same number of days on the off-site bucket (the script cannot delete there), then gone.
4. **Logs.** CERT-In directions ask for system logs for 180 days kept in India. The DPDP Rules (Rule 8(3), from May 2027, as I read them) ask a fiduciary to keep personal data, traffic data and processing logs for at least one year for the purposes in the Seventh Schedule. The API and nginx logs hold IP addresses and user ids. Choose a period (probably the longer one), a place in India, and who may read them.
5. **Who answers questions and complaints.** The Rules ask for published contact details of a person who can answer questions about processing. The policies name a Grievance Officer; keep the Settings page and the policy text in step when that changes.
6. **Contracts** with each service in section 3, and where their servers are.
7. **Staff accounts.** Trainers' and admins' own data (name, username, e-mail, what they did) is covered by their engagement terms, not by the learner consent screen. Confirm that with counsel.

## 6. Handling a deletion request

1. Confirm who is asking (the trainer knows the person; for a remote request, ask them to send it from the registered number or e-mail). The Delete Your Account policy promises it within 7 working days.
2. Super Admin: console → Learners → the person → **Erase this learner's data** (you type the username to confirm), ticking "keep certificates" if they asked to keep them verifiable. Record the date and who did it in your own request log, **outside** the database.
3. Tell the person it is done, and that old backups are deleted on schedule (`BACKUP_KEEP_DAYS`).
4. **After any database restore**, go through your request log and erase everyone who was erased after the backup was made. The audit log lives in the same database, so it cannot remind you.

## 7. If personal data is exposed

Treat a lost laptop with a backup, a leaked `.env`, a public bucket, a stolen admin password or a database dump on the internet as a breach until proven otherwise. As I read the rules:

| Within | Who | What |
|--------|-----|------|
| 6 hours of noticing | CERT-In (cert-in.org.in) | Report for the incident types its 2022 directions list; counsel confirms whether yours qualifies |
| Without delay | Every affected person | What happened, what data, what to do, who to contact |
| 72 hours | The Data Protection Board | A detailed report (the first alert is "without delay") |

Steps: [RUNBOOK.md](RUNBOOK.md) section 6 (rotate `JWT_SECRET`, sign everyone out, reset staff passwords, preserve the logs). Write down the time you noticed it. Decide **now** who calls whom.

## 8. What the privacy notice must say

The Privacy Policy in `legal/en/privacy.md` covers most of this. Check it against the list once it is corrected; it must be short, in plain
English and Hindi (any language of the Eighth Schedule is allowed), and reachable from the registration screen and the profile screen (it is):

* Who you are and how to reach the person who answers questions.
* Exactly what is collected (section 2) and why: to give training, track progress, issue and verify certificates, keep the service secure, and send training messages.
* Who can see it: the learner, trainers and administrators; anyone who has a certificate number sees name, course and date.
* Who else receives it (section 3), including YouTube and the push services.
* How long you keep it, and the rule for idle accounts.
* How to download, correct or delete data, and withdraw consent: Profile screen, or the contact above.
* How to complain, including to the Data Protection Board once it is working.
* That the app is for people aged 18 and over.
* Date and version. Raise `LEGAL_VERSION` when it changes ([legal/README.md](../legal/README.md)).

## 9. Before launch

- [ ] Counsel has read this page, the corrected policies ([POLICY-ALIGNMENT-4.0.md](POLICY-ALIGNMENT-4.0.md), section 4) and the Hindi summaries.
- [ ] `/legal/privacy` and the other policy pages open without signing in; the Settings page has the right company details and Grievance Officer (company e-mail addresses).
- [ ] Contracts with the host, database, SMS, e-mail and push providers (and S3/Cloudinary if used).
- [ ] Retention periods and log retention decided and written down; log copies go where you decided.
- [ ] Someone is named for questions and complaints, and for incidents; the breach call list exists.
- [ ] Deletion-request log exists outside the database ([RUNBOOK.md](RUNBOOK.md)).
- [ ] Backups are encrypted (`BACKUP_PASSPHRASE_FILE`), stored off the server, and a restore drill has been done.
- [ ] The decision on learners under 18 and on consent versus employment is recorded.
- [ ] `CONSENT_VERSION` is not set in `.env` (it then follows `LEGAL_VERSION`, the policies' date); learners with older accounts will be asked to accept the policies at their next sign-in (section 4).

## Sources

* Digital Personal Data Protection Act, 2023, and the Digital Personal Data Protection Rules, 2025 (G.S.R. 846(E), 13 November 2025): the text on MeitY's and the Gazette's sites is the authority.
* Summary of the Rules and the phased dates used above: <https://ssrana.in/articles/meity-notifies-final-digital-personal-data-protection-rules-2025/>
* CERT-In Directions of 28 April 2022 (six-hour reporting, 180-day logs).
