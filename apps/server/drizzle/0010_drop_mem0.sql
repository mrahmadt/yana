-- Mem0 is no longer one of Yana's memory options (owner decision, 16 December 2026). A server that used it keeps no
-- memory until the admin chooses Basic or Advanced, and its Mem0 key is deleted.
UPDATE "server_settings" SET "memory" = '{"mode":"off"}'::jsonb WHERE "memory"->>'mode' = 'mem0';
--> statement-breakpoint
DELETE FROM "server_secrets" WHERE "name" = 'memory.mem0.apiKey';
