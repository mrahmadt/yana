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
ALTER TABLE "routine_changes" ADD CONSTRAINT "routine_changes_reply_id_messages_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_changes_call_idx" ON "routine_changes" USING btree ("reply_id","workflow_id","step","call_id");