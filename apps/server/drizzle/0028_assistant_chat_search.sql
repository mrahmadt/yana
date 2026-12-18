CREATE TABLE "message_embeddings" (
	"message_id" uuid NOT NULL,
	"start" integer NOT NULL,
	"model" text NOT NULL,
	"embedding" vector NOT NULL,
	CONSTRAINT "message_embeddings_message_id_start_pk" PRIMARY KEY("message_id","start")
);
--> statement-breakpoint
ALTER TABLE "assistants" ADD COLUMN "chat_search" text DEFAULT 'keyword' NOT NULL;--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "search_through" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "message_embeddings" ADD CONSTRAINT "message_embeddings_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;