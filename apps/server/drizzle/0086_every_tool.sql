-- Every tool is offered now. One left out for its name was saved under a changed name, which its server does not know:
-- it goes, and Check for changes finds it under its own.
DELETE FROM "plugin_tools" WHERE "left_out" LIKE 'Its name uses%';--> statement-breakpoint
ALTER TABLE "plugin_tools" DROP COLUMN "left_out";