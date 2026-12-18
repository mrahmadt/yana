CREATE TABLE "file_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"assistant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"file_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "message_files" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "message_files" ADD COLUMN "included" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "message_files" DROP CONSTRAINT "message_files_pkey";--> statement-breakpoint
ALTER TABLE "message_files" ADD CONSTRAINT "message_files_message_id_position_pk" PRIMARY KEY("message_id","position");--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "display_name" text;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "folder" text;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "keep" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "file_notices" ADD CONSTRAINT "file_notices_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_notices" ADD CONSTRAINT "file_notices_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "file_notices_open_idx" ON "file_notices" USING btree ("assistant_id","kind") WHERE "file_notices"."closed_at" is null;