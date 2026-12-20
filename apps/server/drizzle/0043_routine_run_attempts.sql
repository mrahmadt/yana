ALTER TABLE "routine_runs" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "routine_runs" SET "attempts" = 1 WHERE "retried";
