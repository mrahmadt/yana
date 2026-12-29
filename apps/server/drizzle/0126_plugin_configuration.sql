CREATE TABLE "plugin_configuration" (
	"version" text PRIMARY KEY NOT NULL,
	"image" text NOT NULL,
	"plugin" text,
	"installation" uuid,
	"account" uuid,
	"assistant" uuid,
	"values" jsonb NOT NULL,
	CONSTRAINT "plugin_configuration_target" UNIQUE NULLS NOT DISTINCT("installation","account","assistant","plugin","image"),
	CONSTRAINT "plugin_configuration_scope" CHECK (num_nonnulls("plugin_configuration"."plugin", "plugin_configuration"."installation") = 1
      and num_nonnulls("plugin_configuration"."plugin", "plugin_configuration"."account", "plugin_configuration"."assistant") <= 1)
);
--> statement-breakpoint
ALTER TABLE "plugin_configuration" ADD CONSTRAINT "plugin_configuration_installation_managed_plugins_id_fk" FOREIGN KEY ("installation") REFERENCES "public"."managed_plugins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_configuration" ADD CONSTRAINT "configuration_assignment_fk" FOREIGN KEY ("assistant","installation") REFERENCES "public"."assistant_plugins"("assistant_id","plugin_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_configuration" ADD CONSTRAINT "configuration_account_fk" FOREIGN KEY ("installation","account") REFERENCES "public"."plugin_accounts"("plugin_id","id") ON DELETE cascade ON UPDATE no action;