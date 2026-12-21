CREATE TABLE "assistant_plugins" (
	"assistant_id" uuid NOT NULL,
	"plugin_id" uuid NOT NULL,
	CONSTRAINT "assistant_plugins_assistant_id_plugin_id_pk" PRIMARY KEY("assistant_id","plugin_id")
);
--> statement-breakpoint
CREATE TABLE "plugin_skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plugin_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"instructions" text NOT NULL,
	"files" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"source" text DEFAULT '' NOT NULL,
	"commit" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assistant_plugins" ADD CONSTRAINT "assistant_plugins_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_plugins" ADD CONSTRAINT "assistant_plugins_plugin_id_plugins_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."plugins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_skills" ADD CONSTRAINT "plugin_skills_plugin_id_plugins_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."plugins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugins" ADD CONSTRAINT "plugins_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_plugins_plugin_idx" ON "assistant_plugins" USING btree ("plugin_id");--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_skills_plugin_name_idx" ON "plugin_skills" USING btree ("plugin_id","name");--> statement-breakpoint
CREATE INDEX "plugins_user_idx" ON "plugins" USING btree ("user_id");