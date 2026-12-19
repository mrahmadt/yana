CREATE TABLE "about_you_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"assistant_id" uuid,
	"chat_id" uuid,
	"reply_id" uuid,
	"workflow_id" text NOT NULL,
	"call_id" text NOT NULL,
	"content" text NOT NULL,
	"replaces" text,
	"status" text DEFAULT 'waiting' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "about_you_suggestions" ADD CONSTRAINT "about_you_suggestions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "about_you_suggestions" ADD CONSTRAINT "about_you_suggestions_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "about_you_suggestions" ADD CONSTRAINT "about_you_suggestions_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "about_you_suggestions" ADD CONSTRAINT "about_you_suggestions_reply_id_messages_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "about_you_suggestions_call_idx" ON "about_you_suggestions" USING btree ("reply_id","workflow_id","call_id");--> statement-breakpoint
CREATE INDEX "about_you_suggestions_user_idx" ON "about_you_suggestions" USING btree ("user_id","status");