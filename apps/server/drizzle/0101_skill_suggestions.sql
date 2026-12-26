CREATE TABLE "skill_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assistant_id" uuid NOT NULL,
	"reply_id" uuid NOT NULL,
	"workflow_id" text NOT NULL,
	"call_id" text NOT NULL,
	"skill" jsonb NOT NULL,
	"changes" jsonb,
	"status" text DEFAULT 'waiting' NOT NULL,
	"plugin_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "skill_suggestions" ADD CONSTRAINT "skill_suggestions_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_suggestions" ADD CONSTRAINT "skill_suggestions_reply_id_messages_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_suggestions" ADD CONSTRAINT "skill_suggestions_plugin_id_plugins_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."plugins"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "skill_suggestions_reply_idx" ON "skill_suggestions" USING btree ("reply_id");--> statement-breakpoint
CREATE INDEX "skill_suggestions_assistant_idx" ON "skill_suggestions" USING btree ("assistant_id","status");--> statement-breakpoint
CREATE INDEX "skill_suggestions_plugin_idx" ON "skill_suggestions" USING btree ("plugin_id");