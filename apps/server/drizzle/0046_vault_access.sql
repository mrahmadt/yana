CREATE TABLE "vault_item_exclusions" (
	"item_id" uuid NOT NULL,
	"assistant_id" uuid NOT NULL,
	CONSTRAINT "vault_item_exclusions_item_id_assistant_id_pk" PRIMARY KEY("item_id","assistant_id")
);
--> statement-breakpoint
ALTER TABLE "vault_items" ADD COLUMN "ask" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "vault_item_exclusions" ADD CONSTRAINT "vault_item_exclusions_item_id_vault_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."vault_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_item_exclusions" ADD CONSTRAINT "vault_item_exclusions_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;