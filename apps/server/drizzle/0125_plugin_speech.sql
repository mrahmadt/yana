CREATE TABLE "speech_grants" (
	"account" uuid PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"installation" uuid NOT NULL,
	"image" text NOT NULL,
	"version" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"selection" jsonb NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"credential" text NOT NULL,
	"revoking" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "speech_jobs" (
	"key" text PRIMARY KEY NOT NULL,
	"account" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"owner" text NOT NULL,
	"installation" uuid NOT NULL,
	"model" text NOT NULL,
	"month" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"micro_usd" bigint NOT NULL,
	"state" text NOT NULL,
	"started" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "speech_outbox" (
	"key" text PRIMARY KEY NOT NULL,
	"account" uuid NOT NULL,
	"sealed" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "speech_policy" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"version" uuid NOT NULL,
	"enabled" boolean NOT NULL,
	"model" jsonb,
	"minutes" integer NOT NULL,
	"micro_usd" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "speech_grants" ADD CONSTRAINT "speech_grants_account_plugin_accounts_id_fk" FOREIGN KEY ("account") REFERENCES "public"."plugin_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "speech_grants" ADD CONSTRAINT "speech_grants_installation_managed_plugins_id_fk" FOREIGN KEY ("installation") REFERENCES "public"."managed_plugins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "speech_outbox" ADD CONSTRAINT "speech_outbox_key_speech_jobs_key_fk" FOREIGN KEY ("key") REFERENCES "public"."speech_jobs"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "speech_outbox" ADD CONSTRAINT "speech_outbox_account_speech_grants_account_fk" FOREIGN KEY ("account") REFERENCES "public"."speech_grants"("account") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "speech_jobs_month_idx" ON "speech_jobs" USING btree ("month");