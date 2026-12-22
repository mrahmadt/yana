ALTER TABLE "files" ALTER COLUMN "assistant_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "files_group_idx" ON "files" USING btree ("group_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "files_group_same_idx" ON "files" USING btree ("group_id","name","sha256") WHERE "files"."group_id" is not null;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_one_owner" CHECK (("files"."assistant_id" is null) <> ("files"."group_id" is null));