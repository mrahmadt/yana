ALTER TABLE "routine_runs" ADD COLUMN "missed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "start" jsonb;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "repeat" jsonb;