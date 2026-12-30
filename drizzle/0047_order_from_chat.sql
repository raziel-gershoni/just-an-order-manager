-- IF NOT EXISTS throughout: the migrator runs these one by one, outside a
-- transaction, so a deploy that died halfway must be able to run them again.
--
-- An order draft can come from a customer's WhatsApp message, not only from a
-- message staff sent the bot (src/lib/order-from-chat.ts). One draft per message.
ALTER TABLE "order_drafts" ADD COLUMN IF NOT EXISTS "chat_message_id" integer REFERENCES "wa_chat_messages"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "order_drafts" ALTER COLUMN "tg_chat_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "order_drafts" ALTER COLUMN "tg_message_id" DROP NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "order_drafts_chat_message_uniq" ON "order_drafts" ("chat_message_id");
--> statement-breakpoint
-- Which of a forwarded message's copies carries the create-order button, so it
-- can be taken off once an order was made from it (src/lib/wa-order-button.ts).
ALTER TABLE "wa_forward_copies" ADD COLUMN IF NOT EXISTS "order_button" boolean DEFAULT false NOT NULL;
