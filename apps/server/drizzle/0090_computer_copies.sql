CREATE TABLE "computer_copies" (
	"assistant_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"name" text NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "computer_copies_assistant_id_file_id_pk" PRIMARY KEY("assistant_id","file_id")
);
--> statement-breakpoint
ALTER TABLE "computer_copies" ADD CONSTRAINT "computer_copies_assistant_id_assistants_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."assistants"("id") ON DELETE cascade ON UPDATE no action;