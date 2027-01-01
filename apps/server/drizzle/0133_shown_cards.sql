CREATE TABLE "shown_cards" (
	"user_id" text NOT NULL,
	"card" text NOT NULL,
	"shown_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "shown_cards_user_id_card_pk" PRIMARY KEY("user_id","card")
);
--> statement-breakpoint
ALTER TABLE "shown_cards" ADD CONSTRAINT "shown_cards_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;