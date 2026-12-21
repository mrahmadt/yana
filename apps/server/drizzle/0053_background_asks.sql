CREATE TABLE "background_asks" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"space_id" uuid NOT NULL,
	"main_id" uuid NOT NULL,
	"assistant_id" uuid NOT NULL,
	"task" text NOT NULL,
	"reply_id" uuid NOT NULL,
	"call_id" text NOT NULL,
	"open_work_id" uuid,
	"status" text DEFAULT 'running' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "background_asks" ADD CONSTRAINT "background_asks_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "background_asks" ADD CONSTRAINT "background_asks_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "background_asks" ADD CONSTRAINT "background_asks_main_id_assistants_id_fk" FOREIGN KEY ("main_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "background_asks" ADD CONSTRAINT "background_asks_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "background_asks_space_status_idx" ON "background_asks" USING btree ("space_id","status");