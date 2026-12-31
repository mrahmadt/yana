ALTER TABLE "user" ALTER COLUMN "approval_mode" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "user" ALTER COLUMN "approval_mode" DROP NOT NULL;