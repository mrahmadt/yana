ALTER TABLE "assistant_plugins" ADD COLUMN "managed_skills" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "managed_plugins" ADD COLUMN "policy" jsonb DEFAULT '{"access":"linked"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "managed_plugins" ADD COLUMN "companion_skills" jsonb;--> statement-breakpoint
ALTER TABLE "managed_plugins" ADD COLUMN "credential" text;--> statement-breakpoint
ALTER TABLE "managed_plugins" ADD COLUMN "credential_rejected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "managed_plugins" ADD COLUMN "credential_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "managed_plugins" ADD COLUMN "status_support" boolean;--> statement-breakpoint
ALTER TABLE "managed_plugins" ADD COLUMN "status_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "managed_plugins" ADD COLUMN "previous_policy" jsonb;--> statement-breakpoint
ALTER TABLE "plugin_accounts" ADD COLUMN "installation_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_accounts_installation_idx" ON "plugin_accounts" USING btree ("plugin_id") WHERE "plugin_accounts"."installation_only";--> statement-breakpoint
ALTER TABLE "plugin_accounts" ADD CONSTRAINT "plugin_accounts_installation_no_credentials" CHECK (not "plugin_accounts"."installation_only" or ("plugin_accounts"."headers" is null and "plugin_accounts"."sign_in" is null));