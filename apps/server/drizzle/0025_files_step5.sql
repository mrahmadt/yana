ALTER TABLE "file_reads" ADD COLUMN "form" text;--> statement-breakpoint
ALTER TABLE "file_texts" ADD COLUMN "pages" jsonb;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "pages" integer;--> statement-breakpoint
ALTER TABLE "message_files" ADD COLUMN "form" text;