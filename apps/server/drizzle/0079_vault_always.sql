CREATE TABLE "vault_item_allows" (
	"item_id" uuid NOT NULL,
	"assistant_id" uuid NOT NULL,
	"use" text NOT NULL,
	CONSTRAINT "vault_item_allows_item_id_assistant_id_use_pk" PRIMARY KEY("item_id","assistant_id","use")
);
--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "vault_item_id" uuid;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "vault_use" text;--> statement-breakpoint
ALTER TABLE "vault_item_allows" ADD CONSTRAINT "vault_item_allows_item_id_vault_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."vault_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_item_allows" ADD CONSTRAINT "vault_item_allows_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;