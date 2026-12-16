CREATE TABLE "speech_cache" (
	"message_id" uuid NOT NULL,
	"piece" integer NOT NULL,
	"key" text NOT NULL,
	"mime_type" text NOT NULL,
	"audio" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "speech_cache" ADD CONSTRAINT "speech_cache_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "speech_cache_message_piece_idx" ON "speech_cache" USING btree ("message_id","piece");--> statement-breakpoint
CREATE INDEX "speech_cache_created_idx" ON "speech_cache" USING btree ("created_at");