# Order from a customer's message: design

Date: 2026-12-30. Status: approved by the owner in chat (reads only the tapped message, "1 for now").

## Why

A customer's WhatsApp message already reaches the owner and managers in Telegram. When it holds an order, staff copy it by hand into the new-order form. The app can already read an order from a message that staff send the bot (`2026-10-29-order-from-message-design.md`), so the same reading can start from the customer's own message.

## What it does

1. The Telegram message gets a button, **"צור הזמנה"**, beside "פתח שיחה". It is on texts, voice notes, audio, photos, videos and files; not on stickers, reactions, locations, contacts and unsupported types.
2. It opens the new-order form (`/miniapp/orders/new?wa=<id of the stored message>`), which waits for the reading ("קוראים את ההודעה…") and opens filled, with the sender selected as the customer. Nothing is saved until staff save the form.
3. **Only the tapped message is read** (the owner's choice, for now): a text, a voice note, or the caption of a photo, video or file. An order written over several messages comes in partly.
4. **No order in it, or the reading failed:** the form still opens with the customer selected, says which of the two happened, and an order saved from it still counts as made from this message. A failed reading is tried again on the next tap.
5. **A number nobody saved:** "לקוח חדש" opens with the WhatsApp name, and the number is saved with the new customer, so the order confirmation reaches them. Existing customers with that name are offered first. A number shared by several customers offers them all. If a colleague saved the number in the meantime, that customer is taken instead of adding a second one.
6. **One message, one order.** Once an order is saved from the message, the button is taken off every copy of it (the owner's idea). A tap that comes first, or on a copy whose button could not be removed, opens the order instead of a form, and a second save is refused. The record of a used message is kept for as long as the message is.
7. **The waiting sign.** The order confirmation that goes out to the customer counts as an answer, up to the message the order was made from. A later message, which nobody read into the order, keeps the chat waiting. No confirmation (unticked, silenced number, refused or failed) means no answer.

## Decisions

- **"Tomorrow" is the customer's tomorrow.** The message is read against the day it was written, not the day it is tapped, and "לשבת" becomes that week's Friday. A day that has passed by then is left empty with the existing warning.
- **The customer list is not sent to Gemini** for these messages: the sender is known from the number.
- Owner and managers only, like the chats. The message is found only inside the caller's bakery.
- The button is on messages that arrive after this ships.
- It is in Telegram only. The chat in the app has no such button.

## Not now

- Reading the whole recent conversation.
- Reading what is in a photo.
- Adding to an order that already exists.

## How

- `order_drafts` gets `chat_message_id` (unique); a draft is keyed by it or by the bot message, so `tg_chat_id` and `tg_message_id` may be empty.
- `wa_forward_copies.order_button` says which Telegram message carries the button.
- `src/lib/order-from-chat.ts` reads the message and answers the form, through `POST /api/order-drafts/from-chat`. `src/lib/wa-order-button.ts` takes the button off.
- `ChatContext.answers` can name one chat and message, for a send that answers up to exactly that message.
