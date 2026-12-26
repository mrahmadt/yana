ALTER TABLE "user" ADD COLUMN "update_card_closed" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "support_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "support_closed_version" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "supported" boolean DEFAULT false NOT NULL;