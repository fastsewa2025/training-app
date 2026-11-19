# Changelog

All notable changes. Version numbers follow `MAJOR.MINOR.PATCH`; `app.json`, `package.json` and `server/package.json` always carry the same one
(`npm run check:release` and the release workflow check it). The detail behind each item, and what is still open, is in [docs/REMEDIATION.md](docs/REMEDIATION.md).

## 4.0.0 — roles and permissions (RBAC), sign-in with SMS codes, the Skill App policies

Built to the two documents of 17 November 2026: *FastSewa Skill App — RBAC* and *Skill App — All Policies Combined*. What the policies
promise that the app does not do (payments, identity checks, practical assessments, work placement, …) and the contradictions inside the
policy text are listed in [docs/POLICY-ALIGNMENT-4.0.md](docs/POLICY-ALIGNMENT-4.0.md): read it before launch.

**Release the API and the admin console first, then the app.** App versions before 4.0 can no longer create accounts (the API now
requires a date of birth, and tells them to update the app); everything else they do keeps working. Upgrade steps, and the scripts to go
back to 3.1 and forward again: [DEPLOYMENT.md](DEPLOYMENT.md#upgrading-from-31-to-40).

### Database

* Migration `0005_rbac_otp_policies`. The `role` type becomes `super_admin, admin, trainer, support, worker` and **every 3.1 `admin` becomes a
  `super_admin`** (nobody loses access). New tables `phone_otps`, `two_factor_recovery_codes`, `app_settings`. New columns: learners' date of
  birth, trade, experience, city, district, nominee, marketing consent, verified phone, assessment bar; staff authenticator (encrypted) and
  last accepted step; courses' trainer, trade, level and review request; certificates' trade, level, route, `valid_until` (existing ones:
  issue date + 36 months), issuer, cancellation notice and the learner's answer. `password_hash` may be empty (learners who use SMS codes).
  One verified phone number per account.

### Roles and permissions (RBAC)

* Four staff roles from one matrix (`shared/permissions.ts`) used by the API and the console: **Super Admin** (everything, the only one who
  manages staff, settings, erases learners and deletes courses), **Admin** (learners, courses, certificates, notifications, audit log),
  **Trainer** (their own courses, the learners enrolled in them and their certificates), **Support** (looks, changes nothing).
* Trainers create courses (theirs), edit them while they are drafts and **submit them for review**; an Admin publishes. A live course is
  locked for its trainer (`COURSE_LIVE_LOCKED`). Outside their own courses everything answers "not found".
* New staff start as Support unless the Super Admin picks a role; there is always at least one active Super Admin.
* **Two-step sign-in (TOTP, any authenticator app) is required for Admins and the Super Admin**: until it is set up the API answers only the
  setup (`TWO_FACTOR_SETUP_REQUIRED`). Ten one-use recovery codes; a code is accepted once (replay refused); the secret is encrypted with a key
  derived from `JWT_SECRET`. The Super Admin can reset another person's; `create-admin --reset-2fa <username>` is the way back in for the last one.
  Optional for Trainers and Support. Every enable, failure, reset and new set of recovery codes is in the audit log.

### Sign-in with an SMS code

* "Continue with mobile number": a 6-digit code by SMS signs a learner in, or leads to a short registration (name, date of birth, trade).
  Providers: MSG91 (India, DLT template) or Twilio; `SMS_PROVIDER=none` keeps passwords only. Codes are stored as keyed hashes, work for
  5 minutes and 5 tries; one a minute, five an hour and ten a day per number, `RATE_LIMIT_OTP_PER_HOUR` per address, `SMS_DAILY_LIMIT` per
  server, and only the countries in `SMS_ALLOWED_COUNTRY_CODES` (India by default). Whether a number has an account is told only after the
  code proves the person holds it. Staff always use a password (and their authenticator).
* Learners add or change their number with a code; a learner without a password confirms deleting the account, changing the e-mail
  address or setting a password with a code sent to that number.

### Policies

* **18 or older** (Terms 2.1): registration needs a date of birth, checked on India's calendar (`UNDER_18`); older accounts are asked once.
* **Certificates** (Certification Policy): trade, level, route (Training or RPL) and **valid for 3 years**; verification shows
  Valid / Expired / Invalid and never a phone number. Staff issue certificates by hand (RPL, or an assessment held outside the app).
  Cancelling one for malpractice needs a **notice with the reason and 7 days for the learner to explain in the app** (a serious case can be
  cancelled at once, with the reason recorded), and may bar the learner from quizzes for up to 12 months. The certificate says
  "Skill Certificate", who issued it (legal name, CIN) and that it is a private certificate, not a government qualification.
* **Deleting an account** can keep the certificates verifiable (Delete Your Account, section 3); otherwise they answer "not found".
* **Promotional messages** need their own consent, given and withdrawn on "My details" (recorded in the audit log); broadcasts are marked
  update or promotion, and promotions reach only those who agreed.
* **Nominee** (DPDP Act): a family member to use the learner's data rights. The data export lists who the data is shared with.
* **The policy documents** are part of the release (`legal/en/*.md`, with Hindi summaries in `legal/hi/`), published at `/legal/<doc>`
  (the Play Store "delete account" link: `/legal/delete-account`) and in the app. `CONSENT_VERSION` now follows them (`2026-11-17`), so every
  learner accepts the new policies once.
* **Organisation settings** (Super Admin): company name, CIN, address, help line, WhatsApp, e-mails, Grievance Officer and optional policy
  links, served to the app in `/config`. Defaults: the details in the policy documents.
* **Retention** (Privacy Policy 4.1): learner accounts unused for `RETENTION_INACTIVE_MONTHS` (36) are erased by the housekeeping job, with a
  push warning 7 days before; certificates still valid stay verifiable. `0` turns it off.

### Admin console

* Menu and buttons follow the person's permissions; the role is shown under their name. Two-step sign-in: the code step at sign-in, the
  forced setup (QR code, key, recovery codes) and "Two-step sign-in" in the side menu.
* Staff: four roles, two-step sign-in status, "Reset 2FA". Settings page (new). Courses: trainer, trade and level, "Submit for review",
  "Waiting for review". Certificates: status, validity, notices (send, withdraw), cancel with serious case and bar, open notices list.
  Learners: the new profile fields, "Issue certificate", erase with "keep certificates". Notifications: update or promotion. Audit log:
  the new actions.

### App

* "Continue with mobile number" (code, then registration), the authenticator step for staff, a screen for Admins who still have to set up
  two-step sign-in. Registration and consent ask for the date of birth; registration offers the trade.
* Help (call, WhatsApp, e-mail, "Help / Refund", Grievance Officer), the policies in English and Hindi (kept for offline reading), checking a
  certificate by number, explaining after a cancellation notice, certificate status and validity, confirming the mobile number, "Delete my
  account" with password or SMS code and "keep my certificates", setting a password for SMS-only accounts. Every code screen repeats that
  staff never ask for the code (Terms 2.4). "My details": date of
  birth, trade, experience, city, district, promotional messages, nominee. The app is now called **FastSewa Skill App**.

### Operations

* `scripts/ops/rollback-4.0-to-3.1.sql` and `scripts/ops/rollforward-3.1-to-4.0.sql`: back to 3.1 without restoring a backup (roles mapped
  to what 3.1 knows and saved; password-less accounts made safe for 3.1), and forward again. Both refuse to run twice. Rehearsed on a copy of
  a 3.1 database with the 3.1 and 4.0 servers, and covered by `server/tests/migrations.test.ts`.
* New and updated guides: upgrading from 3.1, SMS codes (MSG91 and DLT, Twilio) and the policy pages in [DEPLOYMENT.md](DEPLOYMENT.md);
  roles, two-step sign-in, SMS outages, certificate notices, deletion requests and breaches in [docs/RUNBOOK.md](docs/RUNBOOK.md);
  [docs/SECURITY.md](docs/SECURITY.md), [docs/DPDP-CHECKLIST.md](docs/DPDP-CHECKLIST.md), [docs/MOBILE-RELEASE.md](docs/MOBILE-RELEASE.md);
  how to change a policy in [legal/README.md](legal/README.md).

### Fixed along the way

* The learner certificate routes had no JSON body parser (nothing posted to them before; the new explanation route needed one).
* A test that tampered with a signed link failed about one run in sixteen (it replaced the first digit with "0", which it sometimes already was).

## 3.1.0 — second audit: shared-site limits, consent, one-time password expiry

Found and fixed by the audit of 24 October 2026; the detail, the evidence and what is still open are in [docs/AUDIT-3.1.md](docs/AUDIT-3.1.md).
Release the API, the admin console and the app together (the app has a new consent screen and a password field on "My details").

### Database

* Migration `0004_temp_password_expiry`: `users.temp_password_expires_at` (nullable, additive: 3.0.0 runs against it unchanged).

### API

* A crew behind one site Wi-Fi is no longer refused: certificate PDFs are limited per person and per signed link (not per address), session refresh has its own
  budget and no longer counts against the anonymous one, registration allows 200 an hour per address. The per-address budgets are settings (`RATE_LIMIT_*`).
* Certificate dates on the public check page and in its JSON are the India-time day printed on the PDF (they were the UTC day).
* Certificate PDFs render about 2.5 times faster (fonts are unpacked once instead of in every document), and a repeated download comes from memory.
* Shutdown closes each connection as its answer finishes, so a deploy no longer waits for the 25-second force-close and exits 0.
* `/api/health` reports the version of the code that was built; nothing has to pass `APP_VERSION` (the compose file hard-coded 3.0.0).
* Consent: learners without a consent record for the current `CONSENT_VERSION` can only accept it (`POST /auth/consent`), sign out, export or delete their data;
  everything else answers `CONSENT_UPDATE_REQUIRED`. `/auth/me` has `consentRequired`. Each acceptance is in the audit log.
* Admins create learner accounts (`POST /admin/workers`): one-time password, password change and consent at first sign-in.
* One-time passwords expire after `TEMP_PASSWORD_TTL_HOURS` (72); `TEMPORARY_PASSWORD_EXPIRED` at sign-in. Reset and create answers carry `expiresAt`.
* A password that no longer meets the account's rule (short, common, the username; staff under 12) must be replaced at sign-in.
* A new e-mail address needs the current password (`PATCH /auth/me` with `currentPassword`).
* Uploading media is for admins only. Staff sign-ins and failed staff sign-ins are in the audit log.
* Broadcasts run in the background, one at a time: 200 `"sent"` with the numbers, or 202 `"sending"` with the numbers in the audit log later.
* SMTP requires TLS on every port but 465 (`SMTP_REQUIRE_TLS`); production refuses the placeholder database password from `.env.example`.
* The data export adds the notices accepted, devices and open sessions; erasure also removes the learner's addresses from their audit entries.
* A development server starts from a copied `.env.example` (code mode without a code opens registration there, and says so).
* Abandoned local uploads are cleaned up; the development media allow-list only trusts this machine's `/uploads`.
* Request logs name a failed request by its full route (`/api/v1/auth/login`; it was `/login`, so a search or alert for wrong passwords found nothing);
  a request refused before any route matched names its area (`/api/v1/courses (unmatched)`).
* The first sign-in after each start no longer writes a false `ERR_ERL_DOUBLE_COUNT` stack trace; the rate limiter's own messages are JSON log lines.

### Admin console

* Learners → Add a learner. One-time passwords show until when they work. Broadcast says when a large audience is still being sent.
  The audit log lists the new actions and no longer calls an anonymous failed sign-in "the learner themselves".

### Mobile app

* Consent screen (accept, sign out, or delete the account instead), shown after a forced password change and before anything else; push registration waits for it.
* "My details" asks for the password when the e-mail address changes. Texts for the two new error codes, in English and Hindi.

### Deployment and operations

* `tini -g`, so a stop during migrations reaches Node. CI fails when `shared/schema.ts` has changes no migration contains. `public/uploads/` is ignored by git.
* Version 3.1.0 in `package.json`, `server/package.json` and `app.json`.
* Documentation, corrected 14 November 2026: the guide no longer says every managed PostgreSQL works. It now says to use the direct address (Neon without `-pooler`; Supabase through the session pooler on port 5432 or over IPv6, with its certificate in `DATABASE_SSL_CA`),
  to create the database as PostgreSQL 16 (the backup tool needs a client at least as new as the server), and that free Neon and Supabase plans are for testing only (limits listed). Backups: how often (daily, every 6 hours without minute-level restore), the provider's own layer, and a delete rule on the off-site bucket (the script only cleans the server's folder).

## 3.0.0 — production-readiness release

This release answers every finding of the senior-management report of 10 October 2026. It is a **major** version: the API, the database, the admin console,
the deployment files and the mobile app were all reworked, and the app and the API must be released together.

### Database

* Migrations `0002_production_hardening` and `0003_report_and_purge_indexes`: consent and erasure columns, hashed refresh-token families, push devices, media uploads,
  audit log, certificate issue-day name and title, a unique certificate per person and course, per-lesson watch time, token versions, constraints and indexes.
  Existing databases upgrade in place (tested on a database made by the old version); on a very large table, run the index creation in a quiet hour.
* Migrations are applied by the container's entry point under a database lock, or with `npm run db:migrate`.

### API

* Production refuses to start with a missing, short or placeholder `JWT_SECRET`, a non-https or placeholder `PUBLIC_BASE_URL`, `TRUST_PROXY=true`, or disabled rate limits.
* Sessions: 15-minute access tokens, rotating opaque refresh tokens with reuse detection, 90-day maximum, sign-out on every device, forced password change after a one-time password.
* Passwords: scrypt with bounded concurrency (bcrypt hashes are upgraded at sign-in), deny-list of common passwords, 12 characters for staff.
* Rate limits per person, per username and per address, with Redis support; request ids in logs and error bodies; JSON error bodies for every failure.
* Learning rules decided on the server: genuine watch time for videos, quiz unlock after lessons, 10 attempts per 24 hours, answers withheld until passed, enrolment and publication checks.
* Certificates: Hindi and English PDFs with an embedded font and a QR code, public verification page, revoke and reinstate, signed 5-minute download links.
* Privacy: consent record, data export, self-service and admin erasure, audit log.
* Media: direct-to-storage uploads (S3, Cloudinary) or streaming to disk, type check by file content, per-kind size limits.
* Health (`/api/health`, `/api/health/ready`), graceful shutdown, readiness 503 while draining.
* Dependencies: express 5.2, multer 2.5, body-parser 2.4, nodemailer 10, zod 4.6; no known advisory in the API's production dependencies.

### Admin console

* Rebuilt as a precompiled React app served at `/admin` under a strict Content-Security-Policy (no CDN, no in-browser compiler, no default credentials).
* Courses, modules, lessons (video, text, image), quizzes (edit and delete), learners (paged, CSV export, reset, deactivate, erase), staff, certificates, audit log, broadcast, dashboard.

### Mobile app

* Fixed: module and lesson progress, the quiz unlock, certificate download and share, push registration after sign-in, forced password change, language switch, Search.
* Tokens in Keychain/Keystore; last-seen data available offline; a YouTube player the app controls; safe Markdown lessons; contrast, touch-target and font-scale fixes; English and Hindi.
* Build: valid `app.json`, generated brand images (replace them), corrected Babel and Metro config, `npm run check:release` refuses placeholders and `http://` addresses.

### Deployment and operations

* `Dockerfile` (three stages, non-root, `tini`, health check), `docker-compose.yml` (read-only file system, dropped capabilities, limits, optional local database and Redis), `nginx/fastsewa.conf` rebuilt.
* `scripts/ops`: encrypted, checksummed, pruned database backups; restore with safety checks; a post-deploy check; a `psql` helper.
* GitHub Actions: `ci.yml` (types, lint, tests on PostgreSQL 16, build, audit, app bundle, image build and smoke test) and `deploy.yml` (tagged releases); Dependabot.
* Documents: [README](README.md), [DEPLOYMENT](DEPLOYMENT.md), [RUNBOOK](docs/RUNBOOK.md), [SECURITY](docs/SECURITY.md), [DPDP-CHECKLIST](docs/DPDP-CHECKLIST.md), [MOBILE-RELEASE](docs/MOBILE-RELEASE.md), [REMEDIATION](docs/REMEDIATION.md).

### Known limits of this release

Not verified in the environment it was prepared in: the Docker image build, the compose file's runtime, the GitHub workflows, real phones, real SMTP/S3/Cloudinary,
load and penetration tests. Not built: an in-app prompt to accept an updated privacy notice, staff-created learner accounts, expiring one-time passwords,
multi-factor sign-in for staff. See [docs/REMEDIATION.md](docs/REMEDIATION.md) sections 5 to 7.

## 2.x and earlier

The version delivered for review (the report describes it). Not maintained.
