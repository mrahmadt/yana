ALTER TABLE "routines" ALTER COLUMN "date" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ALTER COLUMN "time" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "routine_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "routine_run_id" uuid;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "manual" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "status" text DEFAULT 'complete' NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "kind" text DEFAULT 'reminder' NOT NULL;--> statement-breakpoint
CREATE INDEX "ai_usage_run_idx" ON "ai_usage" USING btree ("routine_run_id") WHERE "ai_usage"."routine_run_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_runs_active_idx" ON "routine_runs" USING btree ("routine_id") WHERE "routine_runs"."status" = 'running';