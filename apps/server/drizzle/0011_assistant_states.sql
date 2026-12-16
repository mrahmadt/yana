ALTER TABLE "assistants" ADD COLUMN "photo" text;--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "read_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "read_attempt" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- What was there before this step counts as seen: each chat's newest reply, so that no old reply shows as new.
UPDATE "chats" SET "read_seq" = "newest"."seq", "read_attempt" = "newest"."attempt"
FROM (
  SELECT DISTINCT ON ("chat_id") "chat_id", "seq", "attempt" FROM "messages"
  WHERE "role" = 'assistant' ORDER BY "chat_id", "seq" DESC
) AS "newest"
WHERE "newest"."chat_id" = "chats"."id";
