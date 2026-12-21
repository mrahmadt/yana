CREATE TABLE "plugin_servers" (
	"plugin_id" uuid PRIMARY KEY NOT NULL,
	"address" text NOT NULL,
	"headers" text,
	"server_name" text DEFAULT '' NOT NULL,
	"last_error" text,
	"last_error_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "plugin_tools" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plugin_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"schema" jsonb NOT NULL,
	"read_only" boolean DEFAULT false NOT NULL,
	"hash" text NOT NULL,
	"left_out" text
);
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "slug" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_servers" ADD CONSTRAINT "plugin_servers_plugin_id_plugins_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."plugins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_tools" ADD CONSTRAINT "plugin_tools_plugin_id_plugins_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."plugins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_tools_plugin_name_idx" ON "plugin_tools" USING btree ("plugin_id","name");