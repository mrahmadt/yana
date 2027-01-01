CREATE TABLE "site_icons" (
	"host" text PRIMARY KEY NOT NULL,
	"png" "bytea",
	"checked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "server_settings" ADD COLUMN "site_icons_outside" boolean DEFAULT true NOT NULL;