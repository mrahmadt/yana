ALTER TABLE "phones" ADD COLUMN "watch_link" uuid;--> statement-breakpoint
ALTER TABLE "phones" ADD COLUMN "watch_hash" text;--> statement-breakpoint
ALTER TABLE "phones" ADD COLUMN "watch_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "watch_request" uuid;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "watch_buttons" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "phones" ADD CONSTRAINT "phones_watch_hash_unique" UNIQUE("watch_hash");--> statement-breakpoint
ALTER TABLE "routine_runs" ADD CONSTRAINT "routine_runs_watch_request_unique" UNIQUE("watch_request");