-- Going back from 4.0 to 3.1 WITHOUT restoring a backup, so nothing learners did since the upgrade is lost.
-- Use it only before the 4.0 app is in the stores (DEPLOYMENT.md, "Upgrading from 3.1 to 4.0"): the 4.0 app
-- needs the 4.0 API.
--
--   docker compose stop api
--   scripts/ops/backup-db.sh
--   scripts/ops/psql.sh -v ON_ERROR_STOP=1 -f scripts/ops/rollback-4.0-to-3.1.sql
--   git checkout v3.1.0 && docker compose up -d --build
--
-- 3.1 knows three roles: admin (everything), trainer (sees everything, changes nothing) and worker (learner).
-- Every column and table 4.0 added stays where it is; 3.1 does not read them. The staff roles are saved in
-- rollback_40_roles so that scripts/ops/rollforward-3.1-to-4.0.sql can put them back.
\set ON_ERROR_STOP 1
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE role = 'super_admin') THEN
    RAISE EXCEPTION 'No Super Admin in this database: it was already rolled back, or it is not a 4.0 database. Nothing was changed.';
  END IF;
END $$;

DROP TABLE IF EXISTS rollback_40_roles;
CREATE TABLE rollback_40_roles AS
  SELECT id AS user_id, role::text AS role, now() AS saved_at FROM users WHERE role IN ('super_admin', 'admin', 'support');

-- Admin (manager) -> trainer: a 3.1 "admin" may also manage staff accounts, which a 4.0 manager may not.
--   To let a manager keep working on courses and learners during the rollback, make them admin on 3.1's Staff page.
-- Support -> trainer: a 3.1 trainer sees everything and changes nothing, which is what Support is.
-- Super Admin -> admin: the same powers on 3.1. (This statement must come second.)
-- Each changed account is signed out (token_version), so no session keeps a role it no longer has.
UPDATE users SET role = 'trainer', token_version = token_version + 1, updated_at = now() WHERE role IN ('admin', 'support');
UPDATE users SET role = 'admin', token_version = token_version + 1, updated_at = now() WHERE role = 'super_admin';

-- Accounts made with an SMS code have no password, and 3.1 has no SMS sign-in (and fails with an internal
-- error on an empty password). This marker is a "password" nothing matches; the roll-forward script empties it
-- again. Such learners can sign in on 3.1 once an admin gives them a one-time password (Learners > Reset password).
UPDATE users SET password_hash = '!no-password-4.0' WHERE password_hash IS NULL;
SELECT count(*) AS learners_without_password FROM users WHERE role = 'worker' AND password_hash = '!no-password-4.0' AND deleted_at IS NULL;
SELECT u.username, r.role AS role_in_4_0, u.role AS role_in_3_1 FROM rollback_40_roles r JOIN users u ON u.id = r.user_id ORDER BY r.role, u.username;

COMMIT;
