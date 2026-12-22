ALTER TABLE "plugin_tools" ADD COLUMN "callers" text DEFAULT 'both' NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_views" ADD COLUMN "account_id" uuid;--> statement-breakpoint
ALTER TABLE "plugin_views" ADD CONSTRAINT "plugin_views_account_id_plugin_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."plugin_accounts"("id") ON DELETE set null ON UPDATE no action;