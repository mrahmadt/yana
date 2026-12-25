ALTER TABLE "routines" ADD COLUMN "watch" jsonb;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "watch_state" jsonb;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "watch_text" text;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "next_check_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "routines_check_idx" ON "routines" USING btree ("next_check_at") WHERE "routines"."watch" is not null;