ALTER TABLE "routine_runs" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "only_when_needed" boolean DEFAULT false NOT NULL;