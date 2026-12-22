CREATE TABLE "plugin_catalog" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"data" jsonb NOT NULL,
	"fetched_at" timestamp NOT NULL
);
