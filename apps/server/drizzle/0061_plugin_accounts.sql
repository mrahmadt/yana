CREATE TABLE "plugin_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plugin_id" uuid NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"headers" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_tool_rules" (
	"tool_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"rule" text NOT NULL,
	CONSTRAINT "plugin_tool_rules_tool_id_account_id_pk" PRIMARY KEY("tool_id","account_id")
);
--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "plugin_account_id" uuid;--> statement-breakpoint
ALTER TABLE "plugin_accounts" ADD CONSTRAINT "plugin_accounts_plugin_id_plugins_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."plugins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_tool_rules" ADD CONSTRAINT "plugin_tool_rules_tool_id_plugin_tools_id_fk" FOREIGN KEY ("tool_id") REFERENCES "public"."plugin_tools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_tool_rules" ADD CONSTRAINT "plugin_tool_rules_account_id_plugin_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."plugin_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_accounts_plugin_label_idx" ON "plugin_accounts" USING btree ("plugin_id","label");--> statement-breakpoint
-- Each server's key becomes its first account, and its tools' rules that account's.
INSERT INTO "plugin_accounts" ("plugin_id", "headers") SELECT "plugin_id", "headers" FROM "plugin_servers";--> statement-breakpoint
INSERT INTO "plugin_tool_rules" ("tool_id", "account_id", "rule")
  SELECT t."id", a."id", t."rule" FROM "plugin_tools" t JOIN "plugin_accounts" a ON a."plugin_id" = t."plugin_id"
  WHERE t."rule" <> 'ask';--> statement-breakpoint
ALTER TABLE "plugin_servers" DROP COLUMN "headers";--> statement-breakpoint
ALTER TABLE "plugin_tools" DROP COLUMN "rule";