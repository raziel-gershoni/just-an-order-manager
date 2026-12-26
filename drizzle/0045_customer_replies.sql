-- IF NOT EXISTS throughout: the migrator runs these one by one, outside a
-- transaction, so a deploy that died halfway must be able to run them again.
--
-- The number customers pay by Bit and PayBox, shown in the new-order and
-- weekly-order WhatsApp messages (src/lib/customer-whatsapp.ts).
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "payment_phone" varchar(32);
--> statement-breakpoint
-- Every Telegram message a forwarded WhatsApp message became, so a staff reply
-- to one of them can go back to the customer (src/lib/wa-forward-copies.ts).
CREATE TABLE IF NOT EXISTS "wa_forward_copies" (
	"id" serial PRIMARY KEY NOT NULL,
	"chat_id" varchar(50) NOT NULL,
	"message_id" integer NOT NULL,
	"group_id" integer NOT NULL REFERENCES "groups"("id"),
	"inbound_message_id" varchar(128) NOT NULL,
	"wa_phone" varchar(32),
	"customer_id" integer REFERENCES "customers"("id") ON DELETE SET NULL,
	"sender_line" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "wa_forward_copies_tg_message_uniq" ON "wa_forward_copies" ("chat_id", "message_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wa_forward_copies_inbound_idx" ON "wa_forward_copies" ("inbound_message_id");
--> statement-breakpoint
-- Each staff reply sent to a customer from Telegram, and what Meta made of it
-- (src/lib/wa-replies.ts).
CREATE TABLE IF NOT EXISTS "wa_replies" (
	"id" serial PRIMARY KEY NOT NULL,
	"group_id" integer NOT NULL REFERENCES "groups"("id"),
	"inbound_message_id" varchar(128) NOT NULL,
	"user_id" integer NOT NULL REFERENCES "users"("id"),
	"chat_id" varchar(50) NOT NULL,
	"tg_message_id" integer NOT NULL,
	"to_phone" varchar(32) NOT NULL,
	"text" text NOT NULL,
	"wa_message_id" varchar(128),
	"status" varchar(16) NOT NULL,
	"error_code" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "wa_replies_tg_message_uniq" ON "wa_replies" ("chat_id", "tg_message_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "wa_replies_wa_message_uniq" ON "wa_replies" ("wa_message_id");
