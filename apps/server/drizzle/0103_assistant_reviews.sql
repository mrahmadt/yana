ALTER TABLE "assistants" ADD COLUMN "reviewed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "assistants" ADD COLUMN "review_at" timestamp with time zone DEFAULT now() + interval '14 days' NOT NULL;--> statement-breakpoint
ALTER TABLE "assistants" ADD COLUMN "review_retry" boolean DEFAULT false NOT NULL;