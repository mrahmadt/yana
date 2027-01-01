ALTER TABLE "idea_rounds" ADD COLUMN "no_tools" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "ideas" jsonb;--> statement-breakpoint
ALTER TABLE "user" DROP COLUMN "ideas";