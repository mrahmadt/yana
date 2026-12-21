ALTER TABLE "routine_runs" ADD COLUMN "late" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "place_id" uuid;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "place_event" text;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "place_once" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "place_fired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routines_place_idx" ON "routines" USING btree ("place_id") WHERE "routines"."place_id" is not null;