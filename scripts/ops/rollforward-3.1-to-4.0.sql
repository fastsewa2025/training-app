-- Back to 4.0 after scripts/ops/rollback-4.0-to-3.1.sql: puts the staff roles saved by the rollback back.
-- Run it with 3.1 stopped and before 4.0 starts (3.1 does not know the Super Admin and Support roles):
--
--   docker compose stop api
--   scripts/ops/psql.sh -v ON_ERROR_STOP=1 -f scripts/ops/rollforward-3.1-to-4.0.sql
--   git checkout v4.0.0 && docker compose up -d --build
--
-- The 4.0 migration is already recorded in the database, so it does not run again. Staff accounts created
-- on 3.1 during the rollback keep their 3.1 role (admin or trainer): check the Staff page afterwards.
\set ON_ERROR_STOP 1
BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE role IN ('super_admin', 'support')) THEN
    RAISE EXCEPTION 'This database already has 4.0 roles: it was already rolled forward. Nothing was changed.';
  END IF;
  IF to_regclass('public.rollback_40_roles') IS NULL THEN
    RAISE EXCEPTION 'No saved roles (rollback_40_roles). Make the owner Super Admin by hand: UPDATE users SET role = ''super_admin'' WHERE username = ''<owner>'';';
  END IF;
END $$;

-- Only accounts that still have the role the rollback gave them (an account changed on 3.1 keeps its change).
UPDATE users u
   SET role = r.role::role, token_version = u.token_version + 1, updated_at = now()
  FROM rollback_40_roles r
 WHERE u.id = r.user_id
   AND u.deleted_at IS NULL
   AND u.role = (CASE r.role WHEN 'super_admin' THEN 'admin' ELSE 'trainer' END)::role;

-- Accounts that had no password before the rollback (made with an SMS code) get "no password" back.
UPDATE users SET password_hash = NULL WHERE password_hash = '!no-password-4.0';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE role = 'super_admin' AND is_active AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'No active Super Admin would be left. Make the owner Super Admin by hand: UPDATE users SET role = ''super_admin'' WHERE username = ''<owner>''; then drop table rollback_40_roles.';
  END IF;
END $$;

SELECT username, role FROM users WHERE role IN ('super_admin', 'admin', 'trainer', 'support') AND deleted_at IS NULL ORDER BY role, username;
DROP TABLE rollback_40_roles;

COMMIT;
