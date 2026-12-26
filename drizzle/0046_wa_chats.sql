-- IF NOT EXISTS throughout: the migrator runs these one by one, outside a
-- transaction, so a deploy that died halfway must be able to run them again.
--
-- One WhatsApp conversation per customer number per bakery (src/lib/wa-chats.ts).
-- The number is stored in the form Meta uses (digits, no +); bsuid is Meta's
-- username id for a customer whose number it hides.
CREATE TABLE IF NOT EXISTS "wa_chats" (
	"id" serial PRIMARY KEY NOT NULL,
	"group_id" integer NOT NULL REFERENCES "groups"("id"),
	"phone" varchar(32),
	"bsuid" varchar(128),
	"profile_name" text,
	"last_message_at" timestamp with time zone,
	"last_inbound_at" timestamp with time zone,
	"waiting_since" timestamp with time zone,
	"cleared_by" integer REFERENCES "users"("id") ON DELETE SET NULL,
	"cleared_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "wa_chats_group_phone_uniq" ON "wa_chats" ("group_id", "phone");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "wa_chats_group_bsuid_uniq" ON "wa_chats" ("group_id", "bsuid");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wa_chats_group_last_message_idx" ON "wa_chats" ("group_id", "last_message_at");
--> statement-breakpoint
-- Every message in a conversation: what the customer wrote, what the bakery sent
-- (the app, Telegram replies, the automatic templates) and internal notes.
CREATE TABLE IF NOT EXISTS "wa_chat_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"chat_id" integer NOT NULL REFERENCES "wa_chats"("id") ON DELETE CASCADE,
	"direction" varchar(4) NOT NULL,
	"source" varchar(10) NOT NULL,
	"sent_by" integer REFERENCES "users"("id") ON DELETE SET NULL,
	"content" jsonb NOT NULL,
	"tg_file_id" varchar(256),
	"wa_message_id" varchar(128),
	"status" varchar(12),
	"error_code" integer,
	"marked_read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "wa_chat_messages_chat_wamid_uniq" ON "wa_chat_messages" ("chat_id", "wa_message_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wa_chat_messages_wamid_idx" ON "wa_chat_messages" ("wa_message_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wa_chat_messages_chat_id_idx" ON "wa_chat_messages" ("chat_id", "id");
--> statement-breakpoint
-- Who has a conversation open and how far each one has read it: "here" is a
-- last_seen_at in the last seconds, "writing" a typing_at.
CREATE TABLE IF NOT EXISTS "wa_chat_views" (
	"chat_id" integer NOT NULL REFERENCES "wa_chats"("id") ON DELETE CASCADE,
	"user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"last_seen_at" timestamp with time zone NOT NULL,
	"typing_at" timestamp with time zone,
	"seen_through_id" integer,
	"seen_through_at" timestamp with time zone,
	PRIMARY KEY ("chat_id", "user_id")
);
