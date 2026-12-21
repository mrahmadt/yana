ALTER TABLE "approvals" ADD COLUMN "plugin_tool_id" uuid;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "always" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_tools" ADD COLUMN "rule" text DEFAULT 'ask' NOT NULL;