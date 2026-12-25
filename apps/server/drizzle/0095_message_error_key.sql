ALTER TABLE "messages" ADD COLUMN "error_key" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "error_values" jsonb;