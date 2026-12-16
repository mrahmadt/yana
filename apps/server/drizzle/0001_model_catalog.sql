CREATE TABLE "model_catalog" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"data" jsonb NOT NULL,
	"fetched_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_connections" ADD COLUMN "transcription_models" jsonb DEFAULT '[]'::jsonb NOT NULL;