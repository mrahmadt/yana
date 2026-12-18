ALTER TABLE "assistants" ADD COLUMN "describe_files" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "description_by" text;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "description_state" text DEFAULT 'done' NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "description_tries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "description_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "description_message_id" uuid;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "origin" text DEFAULT 'files' NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_description_message_id_messages_id_fk" FOREIGN KEY ("description_message_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Descriptions written before this step are the person's; files without one stay as they are (not described).
UPDATE "files" SET "description_by" = 'person' WHERE "description" IS NOT NULL;