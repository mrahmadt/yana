ALTER TABLE "routines" ADD COLUMN "hook_filter" jsonb;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "hook_ignored" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "hook_ignored_at" timestamp with time zone;