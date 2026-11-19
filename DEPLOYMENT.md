# Deploying FastSewa

This guide takes the project from a fresh server to a running, backed-up, monitored service. It has two
paths: **A**, one Linux server with Docker and nginx (written out in full), and **B**, a platform that runs
Docker images (Render, Railway, Fly.io and similar). Day-to-day running is in [docs/RUNBOOK.md](docs/RUNBOOK.md); the
mobile app is built and published separately ([docs/MOBILE-RELEASE.md](docs/MOBILE-RELEASE.md)).

```
phones (the app) ──┐                                      ┌──▶ PostgreSQL (managed, with backups)
                   ├─https─▶ nginx :443 ─▶ API :5000 ─────┼──▶ media: YouTube links, or S3 / Cloudinary / local disk
browsers (/admin,  │        (TLS, flood guard)  (Docker)  ├──▶ SMS gateway: MSG91 or Twilio (sign-in codes, optional)
 /verify, /legal) ─┘                                      ├──▶ SMTP (password-reset e-mail, optional)
                                                          └──▶ Expo push service (notifications, optional)
```

The API is one container. It applies pending database migrations when it starts, serves the admin console at `/admin`,
the public certificate page at `/verify` and the policies at `/legal`, and shuts down cleanly when told to.

## Before you start

| You need | Why | Notes |
|----------|-----|-------|
| A domain name for the API, e.g. `api.yourdomain.com` | HTTPS certificates, and the address printed on every certificate (QR code) | Cannot be changed later without reissuing links people have already printed |
| A server (path A) or a platform account (path B) | Runs the API | 2 vCPU / 2 GB is a sensible start; resize after a month of real numbers |
| **A managed PostgreSQL database** (14 or newer; 16 recommended) with automatic backups | All data lives here | Prefer a region in India. Neon, Supabase, Render, AWS RDS and DigitalOcean can all work, **if you use the right address and, for real learners, a paid plan**: read "The database address, and free plans" below before you create it |
| A person who owns backups, updates and incidents | Nobody else will | [docs/RUNBOOK.md](docs/RUNBOOK.md) is written for that person |
| An authenticator app on the phone of every Admin and Super Admin (Google Authenticator, Microsoft Authenticator or similar) | Two-step sign-in is required for those roles: without it they cannot get past their first sign-in | Free |
| The policies in `legal/`, corrected and reviewed by a lawyer | Learners accept them in the app; they are published at `/legal/…` | [docs/POLICY-ALIGNMENT-4.0.md](docs/POLICY-ALIGNMENT-4.0.md) lists what to correct first; [docs/DPDP-CHECKLIST.md](docs/DPDP-CHECKLIST.md) |
| Optional: an SMS gateway (MSG91 for India, or Twilio) | "Continue with mobile number" and SMS codes to confirm a deletion. Without it everything works with usernames and passwords | India needs DLT registration first, which takes one to three weeks: see "SMS codes" below |
| Optional: an SMTP account | Password-reset codes by e-mail. Without it trainers issue temporary passwords | Brevo, Resend, Amazon SES, Mailgun, Gmail all work |
| Optional: media storage | Uploading videos and images. YouTube links need none | See "Media storage" below |
| Accounts for the app stores and Expo | Mobile builds | [docs/MOBILE-RELEASE.md](docs/MOBILE-RELEASE.md) |

Nothing in this repository can create those accounts or pay for them; they are listed in [docs/REMEDIATION.md](docs/REMEDIATION.md) under "Needs you".

### The database address, and free plans

Checked against the providers' own pages on 14 November 2026; plans and limits change, so read the provider's page again before you buy.
**Not tried against a real Neon or Supabase project** (no account was available when this was written): do the first deploy on a staging project and read the start-up log.

* **Use the direct address, never a "transaction pooler".** The API keeps its own small pool (`DB_POOL_MAX`, 10 connections), and the migration that runs at start-up takes a session-level database lock, which a transaction pooler does not support.
  * **Neon:** the console shows the *pooled* address first (the host name contains `-pooler`). In the Connect dialog switch "Connection pooling" off, or remove `-pooler` from the host name. Neon has no India region; the nearest is Singapore (`aws-ap-southeast-1`).
  * **Supabase:** the direct address (`db.<project>.supabase.co:5432`) works over IPv6 only, unless you buy the IPv4 add-on (Pro plan and above), and most servers have no IPv6. Use the shared pooler in **session mode, port 5432** (user `postgres.<project>`), never port 6543 (transaction mode).
    Supabase has a Mumbai region (`ap-south-1`). To verify its certificate, download the root certificate shown under Database settings and set `DATABASE_SSL=verify` and `DATABASE_SSL_CA=<path to that file>`.
  * **RDS, DigitalOcean, Render:** the plain connection URL. For a private certificate authority (RDS, DigitalOcean) set `DATABASE_SSL_CA` as well.
* **Create the database as PostgreSQL 16,** or install the matching `postgresql-client-NN` on the server: `pg_dump` refuses to dump a server newer than itself, and the backup job would then fail every night.
* **Free plans are for trying the app with made-up data, not for real learners:**
  * Neon Free: the database goes to sleep after 5 minutes without use (this cannot be turned off), so the first request after a quiet spell is slow. It gets 100 compute-hours a month (about 400 hours of use if it stays at the smallest size);
    when they run out the database is switched off until the next month. 1 GB of data, a 6-hour window to go back in time, no uptime promise, community support.
  * Supabase Free: the project is paused after a week without activity and stays down until someone restores it; there are **no backups**; 500 MB; a small shared server.
  * Neither one runs the API: you still need a server (path A) or a platform (path B), a domain and HTTPS.

---

## Path A: one Linux server (Docker Compose + nginx)

Written for Ubuntu 24.04 LTS (Debian 12 is the same). Work as a normal user with `sudo`, not as root.

### 1. The server

```bash
sudo apt update && sudo apt install -y nginx certbot ufw curl git postgresql-client
curl -fsSL https://get.docker.com | sudo sh         # Docker Engine with the Compose plugin; or follow docs.docker.com/engine/install
sudo usermod -aG docker "$USER"                      # then log out and back in
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw --force enable
```

Point the DNS `A` record of `api.yourdomain.com` at the server now, so it has spread by the time you need the certificate.
`postgresql-client` provides `pg_dump` for the backups. On Ubuntu 24.04 it is version 16; if your managed database is newer than
your client, install the matching `postgresql-client-NN` from the PostgreSQL apt repository (pg_dump refuses to dump a newer server).

The firewall opens only SSH, 80 and 443. The API listens on `127.0.0.1:5000` and the database is a managed service, so neither is reachable from the internet.

### 2. The code

```bash
sudo mkdir -p /opt/fastsewa && sudo chown "$USER": /opt/fastsewa
git clone <your repository URL> /opt/fastsewa && cd /opt/fastsewa
git checkout v4.0.0          # deploy a tagged release, never a moving branch
```

### 3. Settings

```bash
cp .env.example .env && chmod 600 .env
openssl rand -hex 48         # paste the output as JWT_SECRET
nano .env
```

Fill in at least these (the file explains every other setting):

| Setting | Value |
|---------|-------|
| `PUBLIC_BASE_URL` | `https://api.yourdomain.com` |
| `DATABASE_URL` | the connection string from your database provider (percent-encode special characters in the password) |
| `JWT_SECRET` | the random value from above. Keep a copy in your password manager: losing it signs everyone out, a leak lets people forge logins |
| `REGISTRATION_MODE` and `REGISTRATION_CODE` | `code` with a code you give out at the site, `open`, or `closed` |
| `SMS_PROVIDER` and its keys | optional, see "SMS codes" below; leave it out until your DLT registration is approved |

Company details, the help line, WhatsApp number, e-mail addresses and the Grievance Officer are not settings in `.env`: the Super Admin
keeps them on the console's **Settings** page after the first sign-in (until then the app shows the details printed in the policies).

The API refuses to start in production with a missing or unsafe value and prints exactly what to fix, so a mistake costs you one
restart and not a silent misconfiguration.

### 4. Start it

```bash
docker compose up -d --build
docker compose logs -f api              # wait for "FastSewa API listening", then Ctrl-C
curl -s http://127.0.0.1:5000/api/health/ready
```

The last command prints `{"status":"ready", ...}`. The first start applies every migration to the empty database.
To run your own PostgreSQL in the same stack instead of a managed one, see the notes at the top of `docker-compose.yml`
(`--profile local-db`); you then own its backups, patching and disk.

### 5. The first admin

```bash
docker compose exec api node dist/create-admin.js yourname "Your Name" --generate
```

This makes the **Super Admin**: the owner, the only role that can add staff and change settings. It prints a one-time password. Sign in at
`https://api.yourdomain.com/admin/` once the next step is done. You are asked to choose a real password straight away, then to set up
**two-step sign-in**: scan the QR code with the authenticator app, type the 6-digit code, and keep the 10 recovery codes on paper or in a
password manager, never on the same phone. Then add the other staff under Staff accounts (a new account is Support, read-only, unless you choose
Admin or Trainer).

* Forgotten password: `--reset yourname` on the same command issues a new one-time password.
* Lost phone and no recovery codes left: `--reset-2fa yourname` removes the authenticator; two-step sign-in is set up again at the next sign-in.
  (For other staff the Super Admin uses "Reset 2FA" in the console.) Both are written to the audit log.
**Do not run `npm run seed` on a real deployment**: it creates sample accounts and courses and refuses to run in production for that reason.

### 6. HTTPS and nginx

Get the certificate first, then install the real configuration:

```bash
sudo mkdir -p /var/www/certbot
sudo rm -f /etc/nginx/sites-enabled/default
sudo tee /etc/nginx/conf.d/fastsewa-acme.conf > /dev/null <<'EOF'
server {
    listen 80;
    server_name api.yourdomain.com;
    location /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 404; }
}
EOF
sudo nginx -t && sudo systemctl reload nginx

sudo certbot certonly --webroot -w /var/www/certbot -d api.yourdomain.com -m you@yourdomain.com --agree-tos --no-eff-email

sudo rm /etc/nginx/conf.d/fastsewa-acme.conf
sudo cp nginx/fastsewa.conf /etc/nginx/conf.d/fastsewa.conf
sudo sed -i 's/api\.example\.com/api.yourdomain.com/g' /etc/nginx/conf.d/fastsewa.conf
sudo nginx -t && sudo systemctl reload nginx

# renew automatically (certbot installs the timer) and reload nginx after each renewal
printf '#!/bin/sh\nsystemctl reload nginx\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh > /dev/null
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
sudo certbot renew --dry-run
```

If the host has no IPv6, delete the two `listen [::]:…` lines in the nginx file or nginx will not start. What the configuration does
(flood guard, streamed uploads, JSON error pages, `/api/health/ready` closed to the outside, request ids shared with the API logs) is explained in its comments.
It trusts one proxy hop: if you put a CDN in front of nginx, read the notes at the top of that file and set `TRUST_PROXY` to match.

### 7. Check it from outside

From your own computer, not the server:

```bash
curl -s https://api.yourdomain.com/api/health           # {"status":"ok","version":"4.0.0",...}
curl -s -o /dev/null -w '%{http_code}\n' https://api.yourdomain.com/api/health/ready    # 403: closed to the outside on purpose
```

Then work through the checklist at the end of this page.

### 8. Backups, logs, monitoring (do this on day one, not after the first incident)

```bash
sudo mkdir -p /var/backups/fastsewa && sudo chown "$USER": /var/backups/fastsewa
sudo touch /var/log/fastsewa-backup.log && sudo chown "$USER": /var/log/fastsewa-backup.log
( crontab -l 2>/dev/null; echo '17 2 * * * cd /opt/fastsewa && BACKUP_DIR=/var/backups/fastsewa BACKUP_KEEP_DAYS=30 scripts/ops/backup-db.sh >> /var/log/fastsewa-backup.log 2>&1' ) | crontab -
cd /opt/fastsewa && BACKUP_DIR=/var/backups/fastsewa scripts/ops/backup-db.sh      # run one now to see it work
```

* **How often:** the cron line above runs once a day at 02:17, and you also take one before every deploy. The most you can lose is the time since the last good backup: up to 24 hours, which means certificates issued that day would have to be reissued and their printed numbers would not verify.
  The dump takes seconds and is small, so on a database without minute-level restore (next point) run it every 6 hours instead: `17 */6 * * *`.
* **Copy backups off the server**, because a backup on the disk that dies is not a backup. Set `BACKUP_AFTER_COMMAND` (for example `rclone copy "$1" remote:fastsewa/`) and
  `BACKUP_PASSPHRASE_FILE` to encrypt them; both are explained at the top of `scripts/ops/backup-db.sh`. Keep the passphrase somewhere other than the backups.
  **The script deletes old files only in `BACKUP_DIR`.** `rclone copy` and `aws s3 cp` never delete, so give the bucket a rule that removes objects older than `BACKUP_KEEP_DAYS` (Cloudflare R2, S3 and Backblaze B2 all have one).
  Without it every old copy stays for ever, which breaks the retention promise in [docs/DPDP-CHECKLIST.md](docs/DPDP-CHECKLIST.md).
* **The provider's own backups are a second layer, not a replacement.** As published on 14 November 2026: Supabase Pro takes a daily backup and keeps it 7 days (minute-level restore is a paid add-on);
  Neon Launch can go back to any moment in the last 7 days (Scale: 30); Neon Free only 6 hours; Supabase Free has none. They live inside the provider's account, so keep your own encrypted copy somewhere else too.
* **Rehearse a restore** into a scratch database once a month ([docs/RUNBOOK.md](docs/RUNBOOK.md), "Restore drill"). A backup nobody has restored is a hope.
* **Logs:** the API writes one JSON line per request and per error to the container log (10 MB × 10 files per container, rotated by Docker); nginx writes
  `/var/log/nginx/fastsewa.access.log` (rotated by the distribution's logrotate). Indian CERT-In directions ask for logs to be kept for 180 days, and the DPDP Rules (from 13 May 2027, as I read them)
  for at least one year for logs of processing: decide where they go (a log service, or a nightly copy to storage you control) and for how long, with your counsel
  ([docs/DPDP-CHECKLIST.md](docs/DPDP-CHECKLIST.md)).
* **Monitoring:** point an external uptime monitor at `https://api.yourdomain.com/api/health` once a minute and have it alert a human. Also watch free disk space, the
  certificate's expiry date and the backup log. [docs/RUNBOOK.md](docs/RUNBOOK.md) lists what to look at and what each alarm means.

---

## Path B: a platform that runs Docker images (Render, Railway, Fly.io, ...)

The platform builds the `Dockerfile` (last stage, `production`) or pulls the image that `.github/workflows/deploy.yml` publishes to
`ghcr.io/<owner>/<repository>-api`. Settings that matter:

| Setting | Value |
|---------|-------|
| Port | `5000`, or whatever the platform puts in `PORT` (the API reads it) |
| Health check path | `/api/health` (liveness: it never touches the database, so a database outage does not make the platform restart healthy containers) |
| Environment | everything from `.env.example` that applies; `PUBLIC_BASE_URL` is the platform's `https://` address or your custom domain |
| `TRUST_PROXY` | `1` (the default) for a platform load balancer; `2` if a CDN such as Cloudflare is also in front |
| Media | use S3 or Cloudinary. A container's disk is lost on redeploy; `MEDIA_PROVIDER=local` needs a persistent disk |
| Shutdown | on SIGTERM the API drains for 5 s, then closes each connection as its answer finishes (force-close after 25 s): allow the platform at least 30 s |
| Migrations | applied at container start (safe with several instances: they take a database lock). To migrate as a separate release step, set `RUN_MIGRATIONS=false` and run `node dist/migrate.js` there |
| More than one instance | set `REDIS_URL` so rate-limit counters are shared |
| Version | nothing to set: the image reports the version in `package.json` on `/api/health` (`APP_VERSION` only overrides it) |

TLS and the domain are the platform's job, so there is no nginx. `/api/health/ready` is then reachable from the internet and shows database latency and pool counts: harmless, but
use `/api/health` for public monitors. Free plans that put the service to sleep when idle are not suitable: the first learner of the morning would wait a minute.
Create the first admin with the platform's shell: `node dist/create-admin.js yourname "Your Name" --generate`.

---

## Updating, and going back

```bash
cd /opt/fastsewa
git fetch --tags && git checkout v4.0.1                       # the release you are deploying
scripts/ops/backup-db.sh                                      # a fresh backup first, always
docker compose up -d --build                                  # rebuilds and replaces the container
docker compose logs --tail 50 api && curl -s http://127.0.0.1:5000/api/health
```

Or, to deploy the image your CI built instead of building on the server:
`API_IMAGE=ghcr.io/<owner>/<repository>-api:4.0.1 docker compose pull api && API_IMAGE=ghcr.io/<owner>/<repository>-api:4.0.1 docker compose up -d --no-build`.

* **Downtime** is a few seconds while the container is replaced: nginx answers a short JSON "temporarily unavailable" instead of an error page, the app retries reads twice by itself and otherwise
  shows the last data it has with a "try again" option. A save in flight at that moment may need another tap. Do it outside shift hours. Zero-downtime updates need two API containers behind the proxy, which this setup does not do.
* **Migrations** run automatically before the new version starts. They are written to stay compatible with the previous release (new columns and tables first, removal one release
  later), so going back to the previous version does not need the database rolled back.
* **Going back:** `git checkout v4.0.0 && docker compose up -d --build`, or start the previous image tag with `--no-build`. Check `curl .../api/health` shows the old version.
  If a release's migration did something destructive that must be undone, restore the backup you took before updating ([docs/RUNBOOK.md](docs/RUNBOOK.md)).
  **From 4.0 back to 3.1 this is not enough** (3.1 does not know the new roles): see "Upgrading from 3.1 to 4.0" below.
* `/api/health` reports the version of the code the image was built from (taken from `package.json` at build time), so `docker compose up -d --build` after a checkout reports the new version without any setting.
* **From 3.0 to 3.1 when learners already have the 3.0 app:** the 3.1 API lets a learner without a consent record for the current `CONSENT_VERSION` do nothing but accept it,
  and only the 3.1 app can show that screen: on the 3.0 app those learners see "Something went wrong" on every screen. Count them before you deploy:
  `scripts/ops/psql.sh -c "select count(*) from users where role = 'worker' and deleted_at is null and consent_version is distinct from '1'"` (use your `CONSENT_VERSION`; 1 is the default).
  0 (the usual case when everyone registered on 3.0) means deploy in any order. Otherwise publish the 3.1 app first and deploy the API when most phones have it, or tell those learners to update.
  Never raise `CONSENT_VERSION` before the app that shows the consent screen is in the stores.
* To publish a release image from GitHub: bump the version everywhere (`package.json`, `server/package.json`, `app.json`; `npm run check:release` compares them), commit, then `git tag v4.0.1 && git push origin v4.0.1`.
  `.github/workflows/deploy.yml` checks the tag against the version, builds the image, publishes it and, if you configured a deploy hook, deploys it and waits until `/api/health` reports the new version.


### Upgrading from 3.1 to 4.0

4.0 brings the four staff roles, two-step sign-in for administrators, sign-in with a mobile number, and the policies as the app's
legal text ([CHANGELOG.md](CHANGELOG.md)). Plan an hour outside shift time, and do it in this order.

**1. Before the day**

* Read section 1 of [docs/POLICY-ALIGNMENT-4.0.md](docs/POLICY-ALIGNMENT-4.0.md): the policy text has statements to correct before real learners accept it.
* Every administrator installs an authenticator app on their phone. Without one they cannot get past their first sign-in.
* If `.env` sets `CONSENT_VERSION`, delete that line (or set it to `2026-11-17`). Otherwise learners are never shown the new policies.
* List the courses and who teaches each one: after the upgrade a trainer sees only the courses they own, and no course has an owner yet.

**2. Deploy the API** (backup first, as always). The migration:

* makes every 3.1 administrator a **Super Admin**, so nobody is locked out;
* keeps trainers as trainers, but with no courses until you assign them;
* gives every existing certificate a validity of 3 years from its issue date (the Certification Policy);
* adds tables and columns. Nothing is deleted.

**3. Right after the deploy, as the owner**

* Sign in to `/admin/`. Two-step sign-in comes first: scan the QR code, type the code, keep the recovery codes away from the phone.
* **Staff accounts:** make every Super Admin except the owner an **Admin** (the RBAC document keeps Super Admin for the owner). Make
  read-only helpers **Support**.
* **Courses:** open each course and choose its **Trainer (owner)**.
* **Settings:** check the company details, help line, WhatsApp number, e-mail addresses and the Grievance Officer. The app, the certificates
  and the verification page show them.
* Open `https://api.yourdomain.com/legal/privacy` and the other policy pages, in English and with `?lang=hi`.

**4. Learners, while they still have the 3.1 app**

* Sign-in, lessons, quizzes and certificates keep working.
* Everyone is asked once to accept the new policies (and confirm they are 18 or older).
* **New learners cannot register with the 3.1 app:** 4.0 needs a date of birth, and the 3.1 app has no field for it. It tells them to update
  the app. Until the 4.0 app is in the store, add new learners in the console (Learners > Add a learner).

**5. Publish the 4.0 app** ([docs/MOBILE-RELEASE.md](docs/MOBILE-RELEASE.md)) after the API has run for a day without problems. Never
before the API: the 4.0 app needs the 4.0 API (policy pages, mobile sign-in, date of birth).

**Going back to 3.1.** Possible only while the 4.0 app is not in the stores yet; after that, fix forward.

```bash
docker compose stop api
scripts/ops/backup-db.sh
scripts/ops/psql.sh -v ON_ERROR_STOP=1 -f scripts/ops/rollback-4.0-to-3.1.sql
git checkout v3.1.0 && docker compose up -d --build
```

* The script changes roles only, because 3.1 knows just admin, trainer and learner: the owner becomes a 3.1 admin; Admins and Support
  become 3.1 trainers (they see everything and change nothing, so a manager does not gain staff management). Nothing is deleted, so what
  learners did on 4.0 stays.
* Accounts made with an SMS code have no password; the script gives them one that nothing matches, so they get "wrong password" on 3.1
  until an admin issues a one-time password.
* While on 3.1, two-step sign-in, mobile sign-in, certificate notices and assessment bars do nothing. Learners who accepted the 4.0 policies are
  asked to accept again (3.1's version is 1), unless you set `CONSENT_VERSION=2026-11-17` for 3.1.
* **Back to 4.0:** with 3.1 stopped, `scripts/ops/psql.sh -v ON_ERROR_STOP=1 -f scripts/ops/rollforward-3.1-to-4.0.sql`, then deploy 4.0.
  It restores the saved roles and the "no password" accounts. Both scripts refuse to run twice.

This round trip (3.1 database, upgrade, rollback, 3.1 running on it, roll-forward, 4.0 running on it) was rehearsed on a copy of a 3.1
database and is repeated by the automated tests (`server/tests/migrations.test.ts`).

---

## Media storage

Lessons can link to a **YouTube** video with no setup. To let admins **upload** videos and images, choose one provider and set `MEDIA_PROVIDER` (see `.env.example`):

| Provider | Setup in short |
|----------|----------------|
| **S3 or compatible** (AWS S3, Cloudflare R2, Backblaze B2, DigitalOcean Spaces, MinIO) | Create a bucket. The browser uploads straight to it with a short-lived signed URL, so give the bucket a CORS rule (below). The files must be readable by the public at `MEDIA_PUBLIC_BASE_URL` (a public-read bucket policy for the `fastsewa/` prefix, or a CDN in front); the address of each upload is stored in the lesson. Give the API's access key only `s3:PutObject`, `s3:GetObject` (also what a HEAD request needs) and `s3:DeleteObject` on that bucket. |
| **Cloudinary** | Set the three `CLOUDINARY_*` values. Uploads are signed by the API and go straight to Cloudinary. |
| **Local disk** | Single server only. `docker-compose.yml` mounts a named volume at `/data/uploads`; back that volume up with the database, since uploaded videos cannot be recreated from it. nginx streams uploads to the API; keep `MAX_VIDEO_MB` and nginx's `client_max_body_size` in step. |

S3 CORS rule (the admin console runs on the API's own address, so that is the allowed origin):

```json
[{ "AllowedOrigins": ["https://api.yourdomain.com"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["*"], "ExposeHeaders": ["ETag"], "MaxAgeSeconds": 3000 }]
```

Uploaded lesson media is meant to be public: anyone with a file's long random address can play it. Do not upload anything that must stay private.

## E-mail

Set all four of `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` (and `SMTP_FROM`) and the "Forgot password" screen starts sending codes; leave them empty and it tells learners to
ask their trainer, who can issue a temporary password in the admin console. Port 465 uses TLS from the start; 587 must upgrade with STARTTLS, and if the server does not offer it nothing is sent (`SMTP_REQUIRE_TLS`). Use a sending domain you control and add its SPF and DKIM records at your mail provider, or reset
e-mails land in spam. Test with a real address after the first deploy.

## SMS codes

"Continue with mobile number" in the app (sign-in and registration without a password, a code to confirm deleting the account) needs an SMS
gateway. Staff never sign in by SMS: they use their password and the authenticator app.

**India: MSG91** (`SMS_PROVIDER=msg91`). Indian rules (TRAI) block any commercial SMS that is not registered on a DLT platform, so:

1. Register the company as a "principal entity" on a DLT platform (Jio, Vodafone Idea, Airtel or another operator's portal). You need the
   company's PAN or GST details and a letter of authorisation.
2. Register a **sender ID** (header, six letters, for example `FSTSWA`) and an **OTP content template** whose text contains a variable for the
   code, for example: `{#var#} is your FastSewa verification code. It is valid for 5 minutes. Do not share it with anyone. - FastSewa`.
   Put the "do not share" sentence in: the Terms (2.4) promise that staff never ask for the code.
3. In MSG91, create an OTP template with the DLT template id and the same text (with `##OTP##` where the code goes), and copy its template id.
4. Set `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID` in `.env`, `docker compose up -d`.

Approval usually takes one to three weeks: start early. Until then leave `SMS_PROVIDER` out; the app then offers usernames and passwords only.

**Twilio** (`SMS_PROVIDER=twilio`) suits other countries, or India through Twilio's own DLT registration. The text sent is `SMS_OTP_MESSAGE`,
which must match your DLT template word for word.

Costs and abuse: every code is a paid SMS. The API sends to the countries in `SMS_ALLOWED_COUNTRY_CODES` only (India by default), one code a
minute and five an hour per number, and at most `SMS_DAILY_LIMIT` (2000) a day in total, so a script cannot run up the bill. Each code works for
5 minutes and 5 tries, and only its hash is stored. Test with your own phone after setting it up: the provider's refusal (wrong key, template
not approved) is in the API log as "SMS provider refused the code", and the learner sees "The SMS could not be sent".

## Policies (legal pages)

The Terms of Use, Privacy Policy, Refund & Cancellation, Certification & Assessment and Delete Your Account pages are files in `legal/`
(English, and a Hindi summary in `legal/hi/`). The API publishes them, and the app shows the same text:

| Page | Address |
|------|---------|
| Terms of Use | `https://api.yourdomain.com/legal/terms` |
| Privacy Policy (the store listings' "privacy policy URL") | `https://api.yourdomain.com/legal/privacy` |
| Refund & Cancellation | `https://api.yourdomain.com/legal/refund` |
| Certification & Assessment | `https://api.yourdomain.com/legal/certification` |
| Delete Your Account (Google Play's "delete account URL") | `https://api.yourdomain.com/legal/delete-account` |

Add `?lang=hi` for the Hindi summary. If the policies also live on your website, put those addresses on the console's Settings page
("Policy links") and keep the text identical. To change a policy, follow [legal/README.md](legal/README.md): learners are asked to accept the
new version in the app.

## Acceptance checklist for day one

- [ ] `https://api.yourdomain.com/api/health` shows the version you deployed; `/api/health/ready` is closed (403) from the internet (path A)
- [ ] Sign in to `/admin/` with the one-time password, choose a real password, set up two-step sign-in, sign out and in again (password, then the 6-digit code)
- [ ] Settings page: company details, help line, WhatsApp, e-mails and Grievance Officer are right; the Help screen in the app shows them
- [ ] Staff: add a Trainer and a Support account; sign in as each and check what they can see (a trainer sees only their own courses)
- [ ] Create a course with one text lesson, one video lesson and a quiz, give it a trainer and a trade and level, publish it. Sample content is not for real learners
- [ ] On a real phone with the store or preview build: register (with the registration code and a date of birth), accept the policies, finish the lessons, pass the quiz, receive the certificate, open its PDF (trade, level, valid until)
- [ ] With SMS set up: "Continue with mobile number" sends a code to your phone and signs you in
- [ ] Scan the certificate's QR code: `/verify/<number>` shows it as valid. Cancel it in the console (Certificates, "Serious case") and check that the page now says invalid; reinstate it
- [ ] `/legal/privacy`, `/legal/delete-account` and the other policy pages open without signing in, also with `?lang=hi`
- [ ] Switch the app to Hindi; read one lesson, one quiz question and the Hindi policy summary to someone who reads Hindi (the translations need a native speaker's review)
- [ ] "Forgot password": a code arrives by e-mail (or the screen sends the learner to the trainer, if SMTP is not set up)
- [ ] The audit log (admin console) shows what you just did
- [ ] A backup file exists, and you have restored one into a scratch database
- [ ] The uptime monitor has paged you once on purpose (stop the container, wait, start it)
- [ ] The policies are corrected and reviewed by a lawyer ([docs/POLICY-ALIGNMENT-4.0.md](docs/POLICY-ALIGNMENT-4.0.md), [docs/DPDP-CHECKLIST.md](docs/DPDP-CHECKLIST.md))

## Sizing

Numbers worth knowing, measured on a 2-vCPU test machine (yours will differ):

* A sign-in costs about 100 ms of one CPU core (scrypt, deliberately slow; at most 3 run at once), so a crew of 100 signing in at the same minute takes the machine about 5 s of CPU, and
  more than 200 queued hashes get a "server busy" answer that the app retries. That is the first thing a very large shift start would feel; `PASSWORD_HASH_CONCURRENCY` and a bigger machine
  are the answer.
* Video lessons report progress every 10 seconds per watching learner; the per-user limit (300 requests a minute) is far above that.
* A certificate PDF takes about 100 ms of the API's single thread to draw (the same one again comes from memory). A crew of 100 downloading at the end of a course is about 10 s of work spread over their taps.
* A whole site behind one address shares a few budgets (sign-in screens 600 a minute, registration 200 an hour, session refresh 3000 per 15 minutes). For more than a few hundred phones on one Wi-Fi or carrier address, raise the `RATE_LIMIT_*` settings.
* The database connection pool defaults to 10 (`DB_POOL_MAX`). Managed plans cap connections: stay under the cap when you add API containers.

Start with 2 vCPU / 2 GB for the API and the smallest managed database plan that includes automatic backups, then watch CPU, memory, connection count and p95 latency for a month before resizing.
Heavy video should be served from a CDN or YouTube, not from the API server. Load-test with your real numbers before a large rollout; no load test was run as part of this hardening.
