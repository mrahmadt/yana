CREATE TABLE "plugin_view_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plugin_id" uuid NOT NULL,
	"hash" text NOT NULL,
	"html" text NOT NULL,
	"csp" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"input" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plugin_tools" ADD COLUMN "view" text;--> statement-breakpoint
ALTER TABLE "plugin_view_pages" ADD CONSTRAINT "plugin_view_pages_plugin_id_plugins_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."plugins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_views" ADD CONSTRAINT "plugin_views_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_views" ADD CONSTRAINT "plugin_views_page_id_plugin_view_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."plugin_view_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_view_pages_plugin_hash_idx" ON "plugin_view_pages" USING btree ("plugin_id","hash");--> statement-breakpoint
CREATE INDEX "plugin_views_message_idx" ON "plugin_views" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "plugin_views_page_idx" ON "plugin_views" USING btree ("page_id");