ALTER TABLE "ai_usage" ADD COLUMN "space_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "cost" jsonb;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_usage_created_idx" ON "ai_usage" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "ai_usage_space_idx" ON "ai_usage" USING btree ("space_id","created_at");--> statement-breakpoint
-- Calls made before this step: the space and the person of the assistant that made them, where it still exists and
-- belongs to the same person. Nothing is guessed for the others.
UPDATE "ai_usage" SET "space_id" = "assistants"."space_id", "user_id" = COALESCE("ai_usage"."user_id", "assistants"."user_id")
FROM "assistants"
WHERE "assistants"."id" = "ai_usage"."assistant_id"
  AND ("ai_usage"."user_id" IS NULL OR "ai_usage"."user_id" = "assistants"."user_id");--> statement-breakpoint
-- Their price waits for the model catalog; a call whose connection is gone cannot be priced.
UPDATE "ai_usage" SET "cost" = jsonb_build_object('provider', "ai_connections"."provider", 'earlier', true, 'status', 'pending', 'usd', NULL)
FROM "ai_connections"
WHERE "ai_connections"."id" = "ai_usage"."connection_id";--> statement-breakpoint
UPDATE "ai_usage" SET "cost" = jsonb_build_object('provider', NULL, 'earlier', true, 'status', 'no-price', 'usd', NULL)
WHERE "cost" IS NULL;
