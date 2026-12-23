CREATE TABLE "vault_pay_limits" (
	"space_id" uuid PRIMARY KEY NOT NULL,
	"currency" text NOT NULL,
	"total" bigint,
	"period" text NOT NULL,
	"each" bigint
);
--> statement-breakpoint
CREATE TABLE "vault_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"assistant_id" uuid,
	"call_key" text NOT NULL,
	"site" text NOT NULL,
	"shown" text,
	"amount" bigint,
	"currency" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_payments_call_key_unique" UNIQUE("call_key")
);
--> statement-breakpoint
ALTER TABLE "vault_pay_limits" ADD CONSTRAINT "vault_pay_limits_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_payments" ADD CONSTRAINT "vault_payments_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_payments" ADD CONSTRAINT "vault_payments_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vault_payments_space_idx" ON "vault_payments" USING btree ("space_id","at");