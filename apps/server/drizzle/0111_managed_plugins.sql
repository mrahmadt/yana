CREATE TABLE "managed_plugins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner" text NOT NULL,
	"user_id" text,
	"plugin" text NOT NULL,
	"image" text NOT NULL,
	"desired" text DEFAULT 'running' NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "managed_plugins" ADD CONSTRAINT "managed_plugins_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "managed_plugins_owner_plugin_idx" ON "managed_plugins" USING btree ("owner","plugin");