ALTER TABLE "assistants" ADD COLUMN "computer_size" text;--> statement-breakpoint
ALTER TABLE "assistants" ADD COLUMN "always_on" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "computers" ADD COLUMN "notice" text;