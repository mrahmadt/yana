CREATE TABLE "computer_calls" (
	"workflow_id" text NOT NULL,
	"call_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "computer_calls_workflow_id_call_id_pk" PRIMARY KEY("workflow_id","call_id")
);
