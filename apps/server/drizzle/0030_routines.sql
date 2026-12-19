CREATE TABLE "routine_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reply_id" uuid NOT NULL,
	"workflow_id" text NOT NULL,
	"step" integer NOT NULL,
	"call_id" text NOT NULL,
	"routine_id" uuid NOT NULL,
	"occurrence_id" uuid,
	"before" jsonb,
	"summary" text NOT NULL,
	"undone" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "routine_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"routine_id" uuid NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"fired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"time_zone" text NOT NULL,
	"missed" integer DEFAULT 0 NOT NULL,
	"manual" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'complete' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "routines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"assistant_id" uuid NOT NULL,
	"name" text,
	"message" text NOT NULL,
	"kind" text DEFAULT 'reminder' NOT NULL,
	"date" text,
	"time" text,
	"start" jsonb,
	"repeat" jsonb,
	"enabled" boolean DEFAULT true NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"occurrence_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "routines_occurrence_id_unique" UNIQUE("occurrence_id")
);
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "routine_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "routine_run_id" uuid;--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "routine_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "read_routine_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "routine" jsonb;--> statement-breakpoint
ALTER TABLE "routine_changes" ADD CONSTRAINT "routine_changes_reply_id_messages_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD CONSTRAINT "routine_runs_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_changes_call_idx" ON "routine_changes" USING btree ("reply_id","workflow_id","step","call_id");--> statement-breakpoint
CREATE INDEX "routine_runs_history_idx" ON "routine_runs" USING btree ("routine_id","fired_at");--> statement-breakpoint
CREATE UNIQUE INDEX "routine_runs_active_idx" ON "routine_runs" USING btree ("routine_id") WHERE "routine_runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "routines_assistant_idx" ON "routines" USING btree ("assistant_id");--> statement-breakpoint
CREATE INDEX "ai_usage_run_idx" ON "ai_usage" USING btree ("routine_run_id") WHERE "ai_usage"."routine_run_id" is not null;