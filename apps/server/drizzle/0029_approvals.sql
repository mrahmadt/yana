CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"workflow_id" text NOT NULL,
	"seq" integer NOT NULL,
	"call_id" text NOT NULL,
	"tool" text NOT NULL,
	"action" text NOT NULL,
	"detail" text,
	"state" text DEFAULT 'waiting' NOT NULL,
	"how" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approvals_workflow_seq_idx" ON "approvals" USING btree ("workflow_id","seq");--> statement-breakpoint
CREATE INDEX "approvals_message_idx" ON "approvals" USING btree ("message_id");