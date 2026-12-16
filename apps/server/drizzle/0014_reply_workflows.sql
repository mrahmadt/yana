ALTER TABLE "ai_usage" ADD COLUMN "workflow_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "workflow_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_usage_workflow_step_idx" ON "ai_usage" USING btree ("workflow_id","step") WHERE "ai_usage"."workflow_id" is not null;