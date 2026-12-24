CREATE TABLE "video_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"assistant_id" uuid NOT NULL,
	"reply_id" uuid NOT NULL,
	"call_id" text NOT NULL,
	"attempt" integer NOT NULL,
	"connection_id" uuid NOT NULL,
	"model" text NOT NULL,
	"provider_job" text,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ai_connections" ADD COLUMN "video_models" jsonb;--> statement-breakpoint
ALTER TABLE "video_jobs" ADD CONSTRAINT "video_jobs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_jobs" ADD CONSTRAINT "video_jobs_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "video_jobs_running_idx" ON "video_jobs" USING btree ("assistant_id") WHERE "video_jobs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "video_jobs_reply_idx" ON "video_jobs" USING btree ("reply_id");