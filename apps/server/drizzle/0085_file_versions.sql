CREATE TABLE "file_versions" (
	"file_id" uuid PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"stored_in" text,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"media_type" text NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"chars" integer NOT NULL,
	"width" integer,
	"height" integer,
	"pages" integer,
	"description" text,
	"description_by" text,
	"changed_at" timestamp with time zone,
	"changed_by" uuid,
	"text" text,
	"text_pages" jsonb
);
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "stored_in" text;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "changed_by" uuid;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "changed_in" uuid;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "restored_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "restore_untold" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "message_files" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "file_versions" ADD CONSTRAINT "file_versions_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_versions" ADD CONSTRAINT "file_versions_changed_by_assistants_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."assistants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_changed_by_assistants_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."assistants"("id") ON DELETE set null ON UPDATE no action;