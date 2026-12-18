-- IF NOT EXISTS: a test install ran these columns once as an earlier 0022 of the branch.
ALTER TABLE "ai_usage" ADD COLUMN IF NOT EXISTS "images" integer;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN IF NOT EXISTS "width" integer;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN IF NOT EXISTS "height" integer;
