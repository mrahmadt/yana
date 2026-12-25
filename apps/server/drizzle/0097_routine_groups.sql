ALTER TABLE "routines" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routines_group_idx" ON "routines" USING btree ("group_id") WHERE "routines"."group_id" is not null;