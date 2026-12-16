ALTER TABLE "assistants" ADD COLUMN "model" jsonb;--> statement-breakpoint
ALTER TABLE "assistants" ADD COLUMN "background_model" jsonb;--> statement-breakpoint
ALTER TABLE "assistants" ADD COLUMN "effort_level" text;