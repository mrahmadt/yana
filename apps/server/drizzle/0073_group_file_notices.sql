ALTER TABLE "file_notices" ALTER COLUMN "assistant_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "file_notices" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "file_notices" ADD CONSTRAINT "file_notices_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "file_notices_group_open_idx" ON "file_notices" USING btree ("group_id","kind") WHERE "file_notices"."closed_at" is null;--> statement-breakpoint
ALTER TABLE "file_notices" ADD CONSTRAINT "file_notices_one_owner" CHECK (("file_notices"."assistant_id" is null) <> ("file_notices"."group_id" is null));