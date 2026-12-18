CREATE TABLE "routine_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"routine_id" uuid NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"fired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"time_zone" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "done" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "occurrence_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD CONSTRAINT "routine_runs_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routine_runs_history_idx" ON "routine_runs" USING btree ("routine_id","fired_at");--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_occurrence_id_unique" UNIQUE("occurrence_id");--> statement-breakpoint
-- Saved while reminders were a preview: let the person explicitly turn these on.
UPDATE "routines" SET "enabled" = false;
