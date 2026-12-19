CREATE TABLE "routine_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"routine_id" uuid NOT NULL,
	"delivery_id" text,
	"body" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid,
	"claimed" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "events" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "webhook" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "hook_key" text;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "hook_refused" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "hook_refused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routine_events" ADD CONSTRAINT "routine_events_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_events" ADD CONSTRAINT "routine_events_run_id_routine_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."routine_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_events_delivery_idx" ON "routine_events" USING btree ("routine_id","delivery_id");--> statement-breakpoint
CREATE INDEX "routine_events_waiting_idx" ON "routine_events" USING btree ("routine_id","received_at") WHERE "routine_events"."claimed" = false;--> statement-breakpoint
CREATE INDEX "routine_events_run_idx" ON "routine_events" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "routine_events_received_idx" ON "routine_events" USING btree ("received_at");--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_hook_key_unique" UNIQUE("hook_key");