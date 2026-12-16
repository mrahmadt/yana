ALTER TABLE "ai_usage" ADD COLUMN "workflow_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "workflow_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "sources" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "continuable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "continuation" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_usage_workflow_step_idx" ON "ai_usage" USING btree ("workflow_id","step") WHERE "ai_usage"."workflow_id" is not null;--> statement-breakpoint
CREATE INDEX "messages_continuable_idx" ON "messages" USING btree ("id") WHERE "messages"."continuable";