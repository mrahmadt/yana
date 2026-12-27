CREATE TABLE "assistant_plugin_accounts" (
	"assistant_id" uuid NOT NULL,
	"plugin_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"restrictions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "assistant_plugin_accounts_pk" PRIMARY KEY("assistant_id","plugin_id","account_id")
);
--> statement-breakpoint
ALTER TABLE "assistant_plugin_accounts" ADD CONSTRAINT "grant_assignment_fk" FOREIGN KEY ("assistant_id","plugin_id") REFERENCES "public"."assistant_plugins"("assistant_id","plugin_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_accounts_plugin_id_idx" ON "plugin_accounts" USING btree ("plugin_id","id");
--> statement-breakpoint
ALTER TABLE "assistant_plugin_accounts" ADD CONSTRAINT "grant_account_fk" FOREIGN KEY ("plugin_id","account_id") REFERENCES "public"."plugin_accounts"("plugin_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
INSERT INTO assistant_plugin_accounts (assistant_id, plugin_id, account_id)
SELECT ap.assistant_id, ap.plugin_id, a.id
FROM assistant_plugins ap
JOIN plugins p ON p.id = ap.plugin_id
JOIN assistants s ON s.id = ap.assistant_id AND s.user_id = p.user_id
JOIN plugin_accounts a ON a.plugin_id = p.id;
