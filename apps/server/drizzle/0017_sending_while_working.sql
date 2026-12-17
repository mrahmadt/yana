DROP INDEX "messages_continuable_idx";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "delivery" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "continues" uuid;--> statement-breakpoint
CREATE INDEX "messages_continuation_idx" ON "messages" USING btree ("id") WHERE "messages"."continuation" is not null;