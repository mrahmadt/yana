CREATE TABLE "plugin_sign_ins" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"address" text NOT NULL,
	"redirect_url" text NOT NULL,
	"flow" text NOT NULL,
	"tokens" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plugin_accounts" ADD COLUMN "sign_in" text;--> statement-breakpoint
ALTER TABLE "plugin_accounts" ADD COLUMN "needs_sign_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_sign_ins" ADD CONSTRAINT "plugin_sign_ins_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;