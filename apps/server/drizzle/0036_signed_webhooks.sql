ALTER TABLE "routine_events" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "routine_events" ADD COLUMN "event" text;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "hook_github" text;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "hook_standard" text;