CREATE TABLE "managed_revocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation" uuid NOT NULL,
	"account_id" uuid,
	"credential" text NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "managed_revocations" ADD CONSTRAINT "managed_revocations_installation_managed_plugins_id_fk" FOREIGN KEY ("installation") REFERENCES "public"."managed_plugins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "managed_revocations_retry_idx" ON "managed_revocations" USING btree ("retry_at");