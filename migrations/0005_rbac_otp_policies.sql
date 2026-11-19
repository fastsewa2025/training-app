-- Roles from the RBAC specification (super_admin, admin, trainer, support; learners stay "worker").
-- The type is recreated instead of using ALTER TYPE ... ADD VALUE: drizzle applies every pending migration in
-- one transaction, and a value added that way cannot be used before that transaction commits.
ALTER TYPE "public"."role" RENAME TO "role_3x";--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('super_admin', 'admin', 'trainer', 'support', 'worker');--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" TYPE "public"."role" USING ("role"::text::"public"."role");--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'worker';--> statement-breakpoint
DROP TYPE "public"."role_3x";--> statement-breakpoint
-- An administrator of 3.x had every power the Super Admin has now (staff accounts included). Keeping that means
-- nobody is locked out by the upgrade; the owner then makes managers "Admin" under Staff accounts.
UPDATE "users" SET "role" = 'super_admin' WHERE "role" = 'admin';--> statement-breakpoint
CREATE TABLE "app_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" varchar(36)
);
--> statement-breakpoint
CREATE TABLE "phone_otps" (
	"id" varchar(36) PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"purpose" text NOT NULL,
	"user_id" varchar(36),
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_otps_purpose_chk" CHECK ("phone_otps"."purpose" IN ('sign_in', 'verify_phone', 'confirm'))
);
--> statement-breakpoint
CREATE TABLE "two_factor_recovery_codes" (
	"id" varchar(36) PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar(36) NOT NULL,
	"code_hash" text NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "password_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "trade" text;--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "level" text;--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "route" text DEFAULT 'training' NOT NULL;--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "valid_until" timestamp with time zone DEFAULT (now() + interval '36 months') NOT NULL;--> statement-breakpoint
-- Certificates are valid for 3 years from issue (Certification & Assessment Policy, section 4), those issued before 4.0 too.
UPDATE "certificates" SET "valid_until" = "earned_at" + interval '36 months';--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "issued_by" varchar(36);--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "cancellation_notice_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "cancellation_notice_reason" text;--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "learner_response" text;--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "learner_response_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "trainer_id" varchar(36);--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "trade" text;--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "level" text;--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "review_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "phone_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "date_of_birth" date;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "trade" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "experience_years" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "city" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "district" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "marketing_consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "nominee_name" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "nominee_relation" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "nominee_phone" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "assessment_barred_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_secret" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_enabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_last_step" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_pending_secret" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_pending_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_otps" ADD CONSTRAINT "phone_otps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "two_factor_recovery_codes" ADD CONSTRAINT "two_factor_recovery_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "phone_otps_phone_idx" ON "phone_otps" USING btree ("phone","created_at");--> statement-breakpoint
CREATE INDEX "phone_otps_expires_idx" ON "phone_otps" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "phone_otps_created_idx" ON "phone_otps" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "two_factor_recovery_user_idx" ON "two_factor_recovery_codes" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_issued_by_users_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courses" ADD CONSTRAINT "courses_trainer_id_users_id_fk" FOREIGN KEY ("trainer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "courses_trainer_idx" ON "courses" USING btree ("trainer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_verified_phone_key" ON "users" USING btree ("phone_number") WHERE "users"."phone_verified_at" IS NOT NULL AND "users"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_route_chk" CHECK ("certificates"."route" IN ('training', 'rpl'));--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_trade_chk" CHECK ("certificates"."trade" IS NULL OR "certificates"."trade" IN ('masonry', 'bar_bending', 'shuttering', 'plastering', 'tiling', 'painting', 'plumbing', 'electrical', 'general', 'other'));--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_level_chk" CHECK ("certificates"."level" IS NULL OR "certificates"."level" IN ('helper', 'assistant', 'skilled'));--> statement-breakpoint
ALTER TABLE "courses" ADD CONSTRAINT "courses_trade_chk" CHECK ("courses"."trade" IS NULL OR "courses"."trade" IN ('masonry', 'bar_bending', 'shuttering', 'plastering', 'tiling', 'painting', 'plumbing', 'electrical', 'general', 'other'));--> statement-breakpoint
ALTER TABLE "courses" ADD CONSTRAINT "courses_level_chk" CHECK ("courses"."level" IS NULL OR "courses"."level" IN ('helper', 'assistant', 'skilled'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_trade_chk" CHECK ("users"."trade" IS NULL OR "users"."trade" IN ('masonry', 'bar_bending', 'shuttering', 'plastering', 'tiling', 'painting', 'plumbing', 'electrical', 'general', 'other'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_experience_chk" CHECK ("users"."experience_years" IS NULL OR "users"."experience_years" BETWEEN 0 AND 60);