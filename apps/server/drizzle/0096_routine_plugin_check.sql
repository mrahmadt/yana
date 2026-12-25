DROP INDEX "routines_check_idx";--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "plugin_check" jsonb;--> statement-breakpoint
CREATE INDEX "routines_check_idx" ON "routines" USING btree ("next_check_at") WHERE "routines"."next_check_at" is not null;