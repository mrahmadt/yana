CREATE TABLE "watch_grants" (
	"link" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"session_id" text,
	"token_hash" text NOT NULL,
	"removal_hash" text NOT NULL,
	"pending_until" timestamp with time zone,
	CONSTRAINT "watch_grants_session_id_unique" UNIQUE("session_id"),
	CONSTRAINT "watch_grants_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "phones" DROP CONSTRAINT "phones_watch_hash_unique";--> statement-breakpoint
ALTER TABLE "watch_grants" ADD CONSTRAINT "watch_grants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watch_grants" ADD CONSTRAINT "watch_grants_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phones" DROP COLUMN "watch_link";--> statement-breakpoint
ALTER TABLE "phones" DROP COLUMN "watch_hash";--> statement-breakpoint
ALTER TABLE "phones" DROP COLUMN "watch_until";