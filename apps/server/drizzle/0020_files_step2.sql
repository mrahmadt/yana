CREATE TABLE "file_reads" (
	"message_id" uuid NOT NULL,
	"workflow_id" text NOT NULL,
	"call_id" text NOT NULL,
	"file_id" uuid,
	"name" text NOT NULL,
	"start" integer NOT NULL,
	"end" integer NOT NULL,
	"left_view_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_reads_message_id_workflow_id_call_id_pk" PRIMARY KEY("message_id","workflow_id","call_id")
);
--> statement-breakpoint
CREATE TABLE "file_texts" (
	"file_id" uuid PRIMARY KEY NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message_files" ADD COLUMN "end" integer;--> statement-breakpoint
ALTER TABLE "file_reads" ADD CONSTRAINT "file_reads_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_reads" ADD CONSTRAINT "file_reads_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_texts" ADD CONSTRAINT "file_texts_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;