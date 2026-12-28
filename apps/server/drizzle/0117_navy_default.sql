ALTER TABLE "user" ALTER COLUMN "look" SET DEFAULT 'navy';--> statement-breakpoint
-- Sky was the look nobody had to choose, so the accounts that have it move to the new one. Sky can be chosen again.
UPDATE "user" SET "look" = 'navy' WHERE "look" = 'sky';
