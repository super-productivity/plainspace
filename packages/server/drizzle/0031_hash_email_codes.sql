-- Emailed codes are now stored as hashCode() (hex HMAC-SHA256) instead of
-- plaintext. The column keeps its name so old and new app instances can
-- overlap during a deploy. Outstanding codes live at most 10 minutes, so drop
-- them rather than backfill (the HMAC key is not available to SQL); affected
-- users just request a new code.
DELETE FROM "email_verifications";--> statement-breakpoint
DELETE FROM "creation_verifications";--> statement-breakpoint
DELETE FROM "login_verifications";--> statement-breakpoint
ALTER TABLE "email_verifications" ALTER COLUMN "code" TYPE varchar(64);--> statement-breakpoint
ALTER TABLE "creation_verifications" ALTER COLUMN "code" TYPE varchar(64);--> statement-breakpoint
ALTER TABLE "login_verifications" ALTER COLUMN "code" TYPE varchar(64);
