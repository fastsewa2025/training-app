# Runbook

For the person who runs FastSewa day to day. Commands assume the single-server setup from
[DEPLOYMENT.md](../DEPLOYMENT.md) (path A) and are run in `/opt/fastsewa`; on a platform (path B) use its dashboard and shell for the same things.

## 1. Cheat sheet

```bash
cd /opt/fastsewa
docker compose ps                                  # is the API running, and "healthy"?
docker compose logs -f --tail 100 api              # follow the API log (Ctrl-C leaves it running)
docker compose restart api                         # restart: it drains for 5 s, then closes connections as their answers finish
scripts/ops/check-deploy.sh https://api.yourdomain.com       # what a learner's phone sees: health, headers, certificate
scripts/ops/backup-db.sh                           # back up the database now
scripts/ops/psql.sh                                # database shell on the live data: look, do not edit
docker compose exec api node dist/create-admin.js --reset <username>     # new one-time password for any account
docker compose exec api node dist/create-admin.js --reset-2fa <username> # remove a lost authenticator (staff)
```

## 2. What healthy looks like, and what each alarm means

| Signal | Healthy | If not |
|--------|---------|--------|
| `GET /api/health` (public) | `200 {"status":"ok","version":"…"}` | The API process or the server is down, or nginx cannot reach it. `docker compose ps`, then the log. Learners see "can't reach the server". |
| `GET /api/health/ready` (from the server: `curl -s http://127.0.0.1:5000/api/health/ready`) | `200 "ready"`, database `latencyMs` in single digits to low tens | `503 "unavailable"`: the database cannot be reached (provider outage, wrong or rotated password, connection limit, network). The API keeps running and recovers by itself when the database returns. `503 "draining"`: it is shutting down for a restart or a deploy; normal for a few seconds. |
| nginx answers `503` JSON with `SERVICE_UNAVAILABLE` | never | The API container is down or restarting. |
| Many `429` | a few | From nginx (`RATE_LIMITED` with a 32-character `requestId`): one address is flooding. From the API (`requestId` with dashes): a login, registration or reset limit was hit: see section 5. |
| `server busy` (`SERVER_BUSY`, 503) | never | More sign-ins waiting than the machine can hash: a very large shift start. Raise `PASSWORD_HASH_CONCURRENCY` and/or the CPU count ([DEPLOYMENT.md](../DEPLOYMENT.md), Sizing). |
| Disk above 80 % | well below | Docker logs are capped (10 MB × 10 per container), so look at backups (`/var/backups/fastsewa`), `docker system df` and, with local media, the uploads volume. |
| Certificate under 21 days from expiry | about 60 days left | `sudo certbot renew` and read its error; the timer should have renewed it at 30 days. |
| No backup file from last night | a new file every day | `tail /var/log/fastsewa-backup.log`; then section 4. |

Set the uptime monitor on `/api/health`, and make the backup job report to a dead-man's-switch service
(`BACKUP_AFTER_COMMAND='curl -fsS https://hc-ping.example/<your id>'`) so a *missing* backup also raises an alarm, not only a failing one.

## 3. Reading the logs

The API writes JSON, one line per event, to the container log. Successful requests to `/api/health` and static files are not logged; every API request is.

```bash
docker compose logs --since 1h api | grep '"level":"error"'              # server errors in the last hour
docker compose logs --since 1h api | grep '"status":5'                   # every 5xx answer
docker compose logs --since 1d api | grep '<user id>'                    # one learner's requests (find the id with scripts/ops/psql.sh)
docker compose logs api | grep '<request id>'                            # one request, from an error body or the X-Request-Id header
docker compose logs --since 1h api | grep '"route":"/api/v1/auth/login"' | grep -c '"status":401'   # wrong passwords in the last hour
```

Useful fields: `reqId`, `method`, `route` (the route pattern such as `/api/v1/certificates/:id/pdf`, never the raw URL or query string, because signed links carry a secret there;
a request refused before any route matched, usually for a missing or expired sign-in, shows its area, such as `/api/v1/courses (unmatched)`), `status`, `ms`, `ip`, `userId`.
Before 3.1 the `route` of a failed request lost its prefix (`/login` instead of `/api/v1/auth/login`), so a search or alert written for the full path missed every wrong password.
nginx's own line has the same id as `rid=` in `/var/log/nginx/fastsewa.access.log`, so a slow request can be followed from the edge into the API.
Passwords, reset codes and tokens are never logged. In development the reset code is printed to the console; in production it is not.

Locate a learner's problem from what they can tell you (their username and roughly when). The app does not show them a reference number.

## 4. Backups and restores

* **Daily:** `scripts/ops/backup-db.sh` from cron ([DEPLOYMENT.md](../DEPLOYMENT.md), step 8). It writes a checked, compressed dump with a checksum, optionally encrypts it, optionally copies it off the server, and prunes old files only after a good new one exists.
  With a managed database also keep the provider's own backups and point-in-time recovery switched on: they usually give a smaller data-loss window than a nightly dump.
* **What a backup contains:** everything, including learners' names, phone numbers and e-mail addresses. Treat the files as personal data: encrypted disk or bucket, few readers, deleted on schedule.
* **Local media storage:** the uploads volume is *not* in the database backup. Back up `docker volume inspect fastsewa_uploads` (its mount point) as well, or use S3/Cloudinary, which have their own durability.

### Restore drill (every month, 15 minutes)

A backup nobody has restored is a hope. Restore the newest one into a scratch database and look at it:

```bash
# 1. an empty scratch database (on the same provider, or any PostgreSQL 16)
createdb -h <host> -U <user> fastsewa_drill
# 2. restore the newest backup into it (the password goes in the URL; use RESTORE_DATABASE_URL to keep it out of your shell history)
RESTORE_DATABASE_URL='postgresql://<user>:<password>@<host>:5432/fastsewa_drill' \
  scripts/ops/restore-db.sh /var/backups/fastsewa/fastsewa-<newest>.dump
# 3. compare the row counts it prints with production (scripts/ops/psql.sh), then drop the scratch database
dropdb -h <host> -U <user> fastsewa_drill
```

The restore script refuses to write into a database that already has tables, verifies the checksum first, and handles encrypted backups (`BACKUP_PASSPHRASE_FILE`). Write the date of the drill and the time it took in your log.

### Restoring for real

1. Stop writes: `docker compose stop api` (learners see "can't reach the server"; they lose nothing already saved).
2. Create a **new** empty database, restore the backup into it with `scripts/ops/restore-db.sh`.
3. Put its URL in `DATABASE_URL` in `.env`, `docker compose up -d`, run `scripts/ops/check-deploy.sh`.
4. Tell trainers what time the data goes back to: anything learners did after the backup is gone. Learners' phones keep their last-seen data, and the app saves progress again as they continue.

The data-loss window is the time since the last backup (or, with point-in-time recovery, a few minutes). If that is too long for the business, back up more often.

## 5. Routine tasks

| Task | How |
|------|-----|
| Add a staff member | Super Admin only: console → Staff accounts → Add a staff member. Choose the role (a new account is **Support**, read-only, unless you pick Admin or Trainer). A one-time password is shown **once** and works for 72 hours (`TEMP_PASSWORD_TTL_HOURS`); give it to the person safely. They choose their own password at first sign-in, and an Admin also sets up two-step sign-in then. Keep the Super Admin role for the owner. |
| Give a course to a trainer | Console → Courses → the course → "Trainer (owner)". A trainer sees only the courses they own and the learners enrolled in them. Before deactivating a trainer, give their courses to someone else. |
| Publish or change a course | A trainer edits a draft and presses "Submit for review"; an Admin or the Super Admin checks it and presses Publish. A live course is locked for its trainer: an Admin unpublishes it, the trainer changes it and submits it again. Learners already enrolled keep their progress. |
| Add a learner yourself | Console → Learners → Add a learner (needed with `REGISTRATION_MODE=closed`, for someone who cannot register alone, or for a learner whose phone still has the 3.1 app). The one-time password is shown once; at the first sign-in the learner chooses a password and accepts the policies. If it expired, use Reset password on their page. |
| A learner forgot their password | Console → Learners → the learner → Reset password (shown once, works for 72 hours, must be changed at next sign-in; "expired" at sign-in means: reset again). With SMS set up they can also use "Continue with mobile number"; with SMTP, "Forgot password". |
| A staff member lost the phone with the authenticator app | They sign in with one of their recovery codes and set up the app again ("Two-step sign-in" in the console). No codes left: confirm it is really them (in person, or a call to the number you know), then the Super Admin presses "Reset 2FA" on their row in Staff accounts; they set it up again at the next sign-in. The Super Admin's own: another Super Admin does it, or on the server `docker compose exec api node dist/create-admin.js --reset-2fa <username>`. Both are in the audit log. |
| SMS codes do not arrive | `docker compose logs --since 1h api \| grep -i sms`. "SMS provider refused the code": the key, the template or the DLT registration (MSG91 dashboard, "Reports"). "could not reach the SMS provider": their outage. "SMS_DAILY_LIMIT reached": real demand or abuse; raise it only if it is real. Meanwhile learners sign in with their password; a learner who registered by SMS has none, so give them a one-time password (Reset password). |
| A policy changed | Follow [legal/README.md](../legal/README.md): change the files in `legal/`, raise `LEGAL_VERSION`, deploy. Tell learners 7 days before with a Notification of the kind "Update" (Terms 1.5). From the deploy on, every learner accepts the new version in the app before continuing (staff are not asked). Acceptances are in the audit log ("Consent accepted"). |
| Company details, help line or Grievance Officer changed | Super Admin: console → Settings. The app shows the change within a few minutes, without an app update. If the change is also written in the policy text, change `legal/` too. |
| A certificate must be cancelled (cheating, wrong person) | Console → Certificates → the number → "Send cancellation notice" with the reason. The learner sees it in the app and can explain within 7 days (Certification Policy 7); the explanation appears on the certificate's page. Then "Cancel certificate", optionally barring the learner from new assessments for up to 12 months. For a serious case tick "Serious case" to cancel at once. `/verify/<number>` then says invalid. "Reinstate" undoes it; "Withdraw notice" when the explanation is accepted. |
| A learner asks for their data | In the app: Profile → Download my data. Someone without the app: the learner's page in the console shows the profile, progress and certificates. Record the request and date ([DPDP-CHECKLIST.md](DPDP-CHECKLIST.md)). |
| A learner asks to be deleted by WhatsApp or e-mail | The Delete Your Account policy promises it within 7 working days. Confirm it is them (the message comes from the registered number, or the trainer knows them). Super Admin: console → Learners → the learner → "Erase this learner's data", ticking "keep certificates" if they asked for it. Record it in your request log **outside** the database, then reply. In the app they can do it themselves: Profile → Delete my account. |
| A complaint to the Grievance Officer | Acknowledge within 48 hours and resolve within 30 days (Terms 10.5, Privacy Policy 6.4). Keep a log of complaints, dates and answers outside the database. |
| Someone left | Staff accounts (Super Admin) or Learners → Deactivate. They are signed out and cannot sign in; their history stays. "Erase this learner's data" (Super Admin; you type the username to confirm) removes the personal data permanently: use it for deletion requests. |
| Accounts nobody uses | Automatic: learner accounts unused for 3 years (`RETENTION_INACTIVE_MONTHS`) are erased, after a push warning 7 days before; certificates still valid stay verifiable. Both steps are in the audit log ("account.inactivity_warning", "account.erased_inactive"). |
| Change the registration code | Edit `REGISTRATION_CODE` in `.env`, `docker compose up -d`. Existing learners are not affected. |
| Export a report | Console → Learners → Export CSV. Every export is written to the audit log; the file holds personal data, so delete it when done. |
| Send everyone a push message | Console → Notifications (limited to 10 an hour, one at a time). "Update" reaches every learner; "Promotion" only those who agreed to promotional messages (Privacy Policy 6.2). A large audience is sent in the background: the delivery numbers appear in the audit log ("Notify broadcast") when it is done. Do not send it again meanwhile. |
| "Too many requests" for a learner or crew | Per-username limit: 8 wrong passwords in 15 minutes locks *that username* for the rest of the window (a typo never counts against anyone else). Per address, shared by everyone on the site's Wi-Fi: 60 wrong passwords in 15 minutes, 600 sign-in screen requests a minute, 200 registrations an hour, 3000 session refreshes per 15 minutes. Wait it out, or, when `REDIS_URL` is not set (counters are in memory), restart the API (`docker compose restart api`) to clear them if you are sure it is a mistake. A site that hits them regularly raises the `RATE_LIMIT_*` settings (`.env.example`). |
| Rotate the JWT secret | Put the new value in `JWT_SECRET` and the old one in `JWT_SECRET_PREVIOUS`, `docker compose up -d`. Nobody is signed out: a phone whose access token no longer verifies swaps it for a new one using its refresh token (those are random values stored hashed in the database, not signed with the secret). **Keep `JWT_SECRET_PREVIOUS` until every Admin and Super Admin has signed in once**: their authenticator secret is encrypted with a key derived from the JWT secret and is re-encrypted at that sign-in; anyone you miss needs `--reset-2fa`. Password-reset codes (30 minutes), SMS codes (5 minutes) and certificate download links (5 minutes) issued before the change stop working. If the old secret leaked, do not list it as previous (and reset two-step sign-in for every Admin). |
| Change a setting | Edit `.env`, `docker compose up -d` (it recreates the container with the new values; no rebuild). |

Every change staff make in the console is written to the audit log (Audit page: who, what, when, from where; Super Admin and Admin), and so are staff sign-ins ("Staff signed in", with the method), wrong passwords and wrong two-step codes for staff accounts ("Staff sign in failed", "Staff two factor failed": watch for bursts). Learners' sign-ins are only in the request log (`"route":"/api/v1/auth/login"`, `status` 200 or 401; the search is in section 3).

## 6. Incidents

First, stop the damage; then find out what happened; then fix it; then write it down. Keep notes with times as you go.

| What happened | Do this |
|---------------|---------|
| **The service is down** | `docker compose ps`, `docker compose logs --tail 200 api`. A start-up failure prints a list of what is wrong with the settings. Try `docker compose up -d`. If a deploy just happened, go back to the previous version ([DEPLOYMENT.md](../DEPLOYMENT.md), "Updating, and going back"). |
| **The database is unreachable** | Check the provider's status page, then the connection limit and the password. The API recovers on its own. Do not restart the API in a loop. |
| **The database is damaged or data was deleted by mistake** | Section 4, "Restoring for real". Stop the API first so nothing new is written on top. |
| **The server is lost** | New server, DEPLOYMENT.md steps 1 to 6 with the same `.env` (keep a copy in the team's password manager), point DNS at it, restore local media if you use it. The database is separate and is not affected. |
| **A secret leaked** (`.env` committed or shared, a laptop lost) | JWT secret: rotate as above and **do not** list the old one in `JWT_SECRET_PREVIOUS`; tokens forged with it stop working at once. Database password, SMTP password, S3 or Cloudinary keys: rotate them at the provider, update `.env`, `docker compose up -d`. Then read the audit log and request log for the period. If refresh tokens or the database may have been copied, also sign everyone out (below). |
| **A staff account is compromised** | Super Admin: deactivate it (signs it out everywhere), then reset its password and two-step sign-in (`--reset-2fa`) before reactivating. Read the audit log for what it did: cancel certificates it should not have issued, check courses it published, staff accounts it created and roles it changed. |
| **Personal data may have been exposed** | "Personal data breach" below. |
| **Someone is hammering the API** | nginx already flood-limits per address. Find the address in `/var/log/nginx/fastsewa.access.log`, block it: `sudo ufw deny from <address>`. For a distributed attack put a CDN/WAF in front (and set `TRUST_PROXY` to match). |

### Personal data breach

Treat it as serious until shown otherwise: a lost laptop with a backup, a leaked `.env`, a public bucket, a stolen staff password, a database copy
on the internet. The Privacy Policy (4.4) promises to tell affected people and the Data Protection Board "as required by law".

1. **Write down the time you noticed it.** The clocks start then.
2. **Stop it:** rotate the leaked secret (table above), deactivate the account, close the bucket. Sign everyone out if tokens or the database may
   have been copied (below).
3. **Keep the evidence:** do not delete logs, backups or the audit log; copy the relevant part somewhere safe.
4. **Call your lawyer and the Grievance Officer at once.** As I read the rules (confirm with counsel; [DPDP-CHECKLIST.md](DPDP-CHECKLIST.md), section 7):
   CERT-In within 6 hours for the incident types its directions list; each affected person without delay; the Data Protection Board without
   delay, with a detailed report within 72 hours.
5. **Tell the people affected** what happened, which data, what they should do (for example: ignore calls asking for SMS codes) and whom to contact.
   A Notification of the kind "Update" reaches every learner's phone; the console's export lists their phone numbers.
6. **Afterwards:** what failed, what changes, written down with dates.

### Signing everyone out

For suspected theft of tokens or a copied database. Learners keep their data and sign in again with their passwords (a crew should be told first); running API containers notice within about 10 seconds.

```bash
scripts/ops/psql.sh <<'SQL'
begin;
update refresh_tokens set revoked_at = now() where revoked_at is null;
update users set token_version = token_version + 1;
commit;
SQL
```

## 7. Maintenance calendar

| When | What |
|------|------|
| Weekly | Look at the pull requests Dependabot opened; merge the security ones within days. `npm audit --omit=dev --workspace=server` should say 0. Skim the error log. |
| Monthly | Restore drill (section 4). Review the Staff list (remove people who left) and the audit log. Check disk, certificate expiry and that the off-server copies of backups exist. Update the server: `sudo apt update && sudo apt upgrade`, reboot in a quiet hour, check `docker compose ps`. |
| Each release | Back up first, deploy a tag, `scripts/ops/check-deploy.sh … --expect-version`, watch the log for ten minutes. |
| Quarterly | Rotate secrets if your policy says so. Test the "server lost" plan on a spare machine. Review the privacy notice, retention periods and the content of courses with the safety officer. |
| Yearly | Domain renewal, Apple and Google developer fees, store review of the app's data-safety answers, a penetration test or at least a review of [SECURITY.md](SECURITY.md). |

## 8. Things to know

* **Data protection settings:** learners must have accepted the policies' current version (`LEGAL_VERSION`, which `CONSENT_VERSION` follows unless you pin it); a new version asks every learner again in the app (section 5, "A policy changed"). Learners can export, correct or delete their own data from the profile screen.
* **Housekeeping runs by itself** every six hours: expired sign-in sessions, abandoned upload tickets and SMS codes older than a day are deleted, and learner accounts unused for 3 years are warned and then erased (`RETENTION_INACTIVE_MONTHS`). Audit log rows are kept; decide a retention period for them ([DPDP-CHECKLIST.md](DPDP-CHECKLIST.md)).
* **Migrations:** run automatically at container start under a database lock. A failed migration stops the container instead of starting an API that expects a different schema; the log says which one. Migrations only ever add (new columns and tables first, removals a release later). Indexes on a very large table should be created `CONCURRENTLY` by hand first: the shipped migrations build indexes normally, which is fine at the size this app has today.
* **Open items you should know about** ([POLICY-ALIGNMENT-4.0.md](POLICY-ALIGNMENT-4.0.md), [SECURITY.md](SECURITY.md) section 3): the policies promise things the app does not do yet (payments, identity checks, practical assessments, placement); two-step sign-in is optional for Trainers and Support; uploaded media is public to anyone with its address; the certificate PDF is not digitally signed. The per-address limits fit a few hundred phones behind one address; bigger sites raise `RATE_LIMIT_*`.
