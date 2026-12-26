CREATE TABLE "plugin_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assistant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"reply_id" uuid,
	"workflow_id" text,
	"call_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "assistants" ADD COLUMN "suggestions" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_suggestions" ADD CONSTRAINT "plugin_suggestions_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_suggestions_call_idx" ON "plugin_suggestions" USING btree ("reply_id","workflow_id","call_id");--> statement-breakpoint
CREATE INDEX "plugin_suggestions_assistant_idx" ON "plugin_suggestions" USING btree ("assistant_id","status");