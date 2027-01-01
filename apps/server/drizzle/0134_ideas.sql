CREATE TABLE "idea_rounds" (
	"user_id" text NOT NULL,
	"space_id" uuid NOT NULL,
	"ran_at" timestamp with time zone,
	"outcome" text,
	"message_seq" bigint DEFAULT 0 NOT NULL,
	"opened_at" timestamp with time zone,
	CONSTRAINT "idea_rounds_user_id_space_id_pk" PRIMARY KEY("user_id","space_id")
);
--> statement-breakpoint
CREATE TABLE "ideas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"space_id" uuid NOT NULL,
	"assistant_id" uuid NOT NULL,
	"picture" text NOT NULL,
	"title" text NOT NULL,
	"text" text NOT NULL,
	"linked" jsonb,
	"action" text NOT NULL,
	"message" text NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rank" integer DEFAULT 0 NOT NULL,
	"state" text DEFAULT 'new' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "server_settings" ADD COLUMN "ideas" jsonb;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "ideas" jsonb;--> statement-breakpoint
ALTER TABLE "idea_rounds" ADD CONSTRAINT "idea_rounds_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idea_rounds" ADD CONSTRAINT "idea_rounds_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ideas_space_idx" ON "ideas" USING btree ("user_id","space_id","state");