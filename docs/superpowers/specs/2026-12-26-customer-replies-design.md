# Customer replies from the bakery number — design

Date: 2026-12-26. Status: draft for the owner's approval.

## Why

The owner wants to stop using their personal WhatsApp for the bakery: one number, the bakery's, for both the automatic messages and the conversations with customers. Today the automatic messages come from the bakery number (Cloud API), but every template's footer says "הבוט הזה לא מקבל הודעות. לכל השאלות <personal number>", and the owner chats, and sends the weekly "want to order?" message, from the personal number.

The blocker the owner named: Bit and PayBox are on the personal number, and customers would naturally pay the number they talk to. So every message that shows a total says where to pay.

## Goals

1. **Answer from Telegram.** A customer's WhatsApp message already reaches the owner and managers in Telegram. Replying to it there (Telegram's own Reply) sends the text to the customer from the bakery number.
2. **Invite replies.** Every customer template's footer invites a reply instead of refusing one.
3. **Say where to pay.** The new-order and weekly-order messages, the two that show a total, name the number for Bit and PayBox, taken from a setting. A weekly-order reminder for an order that is already paid has no payment line (owner's choice c, 2026-12-26).
4. **Send the weekly invitation from the app.** The owner's weekly message, in a Shabbat and a start-of-week version, is sent from the customer list: pick customers (or select all), pick the occasion, send.

## Non-goals

- A chat screen in the mini app (C). It comes after this, with its own spec.
- Photos, voice or files from staff to a customer. Text only.
- Starting a conversation with free text. Past the 24-hour window WhatsApp allows only templates, and the invitations are the templates for that.
- An automatic schedule for the invitations. The owner chose to press send (option a).
- The price on the ready message for customers who didn't pay ahead (owner's note of 2026-12-21). Not picked for this round.
- Dropping `reminder_templates`. It stops being read, and joins the pending drops (`groups.asap_in_today`, `groups.starter_*`).

## Anti-goals

- A staff reply to a forwarded customer message becoming an order draft. Today every text or voice message to the bot from staff becomes a Gemini draft.
- Two staff members answering the same customer without seeing each other's answer.
- A send that fails without the person who sent it hearing about it.
- Customers invited to reply before staff can answer. The new templates switch on in the same deploy as the replies.
- A customer who already paid being asked to pay.

## Constraints

- WhatsApp Cloud API: free text is allowed only within 24 hours of the customer's last message. It is free then. Past that Meta refuses it (error 131047). The refusal can come back in the send's answer or later as a `failed` delivery status on the webhook. Handle both.
- A template whose `{{n}}` slots change gets a new name and a code change, never an edit at Meta (AGENTS.md).
- Template rules at Meta: footer at most 60 characters with no slots. The body may not start or end with a slot. A slot needs enough words around it. A slot value can't be empty and can't contain newlines.
- Owner's standing preference: submit UTILITY templates through WhatsApp Manager in Chrome, where Meta warns if it would file one as marketing. The MCP doesn't show that warning.
- Invitations are MARKETING. They go through `sendWhatsAppTemplate(..., { marketing: true })`, about 13–15 agorot each. Meta may hold back marketing messages to people who get many.
- Repo is public: no real phone numbers or names in code, docs or commits. The payment number lives only in the database.
- Tests are offline (PGlite harness, stubbed fetch). Never touch prod.

## Approaches considered

For the replies (chosen in conversation, 2026-12-23):
- **A. Coexistence** (the WhatsApp Business app and the API on one number). Meta won't let this account onboard itself, and the number would have to leave the API first. Dropped.
- **B. Reply from Telegram.** Chosen first. It builds on the forward that already works.
- **C. A chat screen in the mini app.** Chosen second, later.

For the payment confusion (chosen 2026-12-25):
- **1. Say where to pay in the message.** Chosen.
- 2. Move Bit and PayBox to the bakery number. Not chosen.
- 3. A payment link. Not chosen.

For who gets the invitation (chosen 2026-12-26):
- **a. The owner picks and presses send.** Chosen.
- b. Automatic, on a fixed day. Not chosen.

## Design

### 1. Templates at Meta

Eight new templates, all Hebrew (`he`), each with the same TEXT header the current order templates use. Every one carries the same new footer:

> אפשר להשיב להודעה הזו או לכתוב לנו כאן מתי שתרצו

| Code key | New name | Category | Body | Slots |
|---|---|---|---|---|
| received | `order_received_v3` | UTILITY | the v2 body, plus a payment line | items, total, payment number |
| readyPickup | `order_ready_pickup_v2` | UTILITY | unchanged | none |
| readyDelivery | `order_ready_delivery_v2` | UTILITY | unchanged | none |
| cancelled | `order_cancelled_v2` | UTILITY | unchanged | none |
| recurringReminder | `order_recurring_reminder_v3` | UTILITY | the v2 body, plus a payment line | day, items, total, payment number |
| recurringReminderPaid | `order_recurring_reminder_paid` | UTILITY | the v2 body, unchanged | day, items, total |
| inviteShabbat | `order_invite_shabbat` | MARKETING | `שלום עליכם! תרצו להזמין לחמים לכבוד שבת?` (owner's text) | none |
| inviteWeekStart | `order_invite_week` | MARKETING | `שבוע טוב! תרצו להזמין לחמים לשבוע הקרוב?` (my call, mirroring the owner's old start-of-week template) | none |

- The payment line, on its own line after the total: `תשלום בביט או בפייבוקס למספר {{n}}. תודה!` Meta's editor refuses a body that ends on a slot even with a full stop after it, so the line ends in a word (changed 2026-12-26).
- The new-order message needs no paid version: a new order is never paid when its message goes out (paying ahead is done afterwards, on the order screen).
- Approving this spec approves submitting these eight. The UTILITY ones go in through WhatsApp Manager in Chrome; the MARKETING ones may use either route.
- If Meta files a UTILITY one as marketing, stop and bring the options to the owner.

### 2. Payment number setting

- New column `groups.payment_phone`, a nullable varchar(32).
- On the settings screen, a small card with one phone field, editable by the owner and managers (`canManage`), saved through the group's existing settings route. Label: the number customers pay by Bit and PayBox. Hint: new-order and weekly-order messages show it.
- Must be an Israeli number (Bit and PayBox take only those), refused otherwise. Stored and shown in local form with one dash, `050-1234567`: inside a Hebrew line, spaces or a leading + get reordered by the bidi algorithm, a dash between digits doesn't (changed in the final review, 2026-12-26; was "as typed, trimmed").
- A send on a v3 template that Meta refuses is logged and fails as sends do today; it does not fall back to v2. The only fallback is the empty setting.
- Which template goes out, decided at send time:
  - weekly-order reminder for an order whose `orders.paid` is true: `order_recurring_reminder_paid`, whatever the setting;
  - otherwise, with the number set: v3 with the number;
  - otherwise (number empty): the v2 template, which stays approved at Meta, and the server logs a warning on each such send.
- A partly prepaid order is not paid (`orders.paid` false, as `syncPrepaidFlag` keeps it), so it gets the line.
- The choice lives in `src/lib/customer-whatsapp.ts` next to `CUSTOMER_TEMPLATES`, one function for both sends.

### 3. Recording what was forwarded

- `notifyWhatsAppMessage` / `deliverForward` record every Telegram message they send for an inbound WhatsApp message:
  - the chat id and message id of each part (head, file, location);
  - the recipient's user id;
  - the group;
  - the inbound wamid;
  - the sender's WhatsApp number, exactly as Meta gave it;
  - the matched customer id, only when exactly one customer matched;
  - the sender line already shown in the head.
- Recording failure is logged and doesn't fail the forward, which already reached Telegram.
- Rows older than 30 days may be pruned, as `tg_order_buttons` are. A reply to a pruned or never-recorded message is an ordinary message (it becomes a draft, as today).

### 4. Replying from Telegram

A new handler, registered **before** the order-draft handlers (`message:voice`, `message:text`, the media catch-all). It acts only on a private-chat message that replies to a recorded Telegram message. Anything else passes on (`next()`) unchanged.

- **Who may reply.** The replier must be the recorded recipient of that copy and still an owner or manager of its group. Otherwise the reply is ignored, logged and passed on.
- **No number.** If Meta gave the sender only a username id and no phone number, the reply is not sent and staff are told the customer's number isn't visible, so there's no way to answer from here. (My call.)
- **The 24-hour window is Meta's call.** The app doesn't track it. It sends and reports what Meta answers.
- **Text reply.**
  1. Send the text as-is, in a WhatsApp text message, to the recorded sender number. This needs a new function in `src/lib/whatsapp.ts` next to `sendWhatsAppTemplate`, through the same `postToMeta` and the same outbound guard.
  2. It returns Meta's answer and error code, not just a boolean.
  3. Log every attempt: the sender user, the forward, the text, the wamid or the error, and the status.
- **On Meta's acceptance:**
  - Reply under the staff message: "נשלח".
  - Send the other recipients of that forward a copy: who answered, the sender line, and the text. Send it through the existing staff-message path, so the owner's copy ends with the recipients line.
  - Record the copies as forward copies of the same customer message, one row per recipient, with the same sender and customer, so replying to a copy also reaches the customer.
  - "The other recipients" are the other recipients of that forward, in its group.
- **On Meta's refusal.** Reply under the staff message with the reason:
  - 131047 (window closed): more than 24 hours since the customer last wrote, so WhatsApp allows only a ready message. You can send the Shabbat or start-of-week invitation from the customer screen.
  - Anything else: not sent, with Meta's error code. Staff can try again by replying again.
- **Delivery status later.** The webhook already parses statuses.
  - A `failed` status whose wamid is a logged reply marks it failed, and the staff member gets the same reason, as a reply under their message.
  - Do this once per reply: a compare-and-set on the row before the Telegram send. Statuses repeat.
  - A failed Telegram notice is logged, not retried.
- **Non-text reply** (voice, photo, file, sticker) to a recorded message: reply "only text goes to the customer for now". It doesn't become a draft and nothing is sent.
- Editing the reply in Telegram doesn't send again. Telegram delivers edits as `edited_message`, which this handler doesn't take.
- No signature is added: the customer sees the bakery answering.
- All new strings go through `src/lib/i18n.ts`, in native Hebrew, with the English entries the file keeps.

### 5. Sending the invitations

Revive the parked manual send and fix its templates in code.

- **Entry points.** Remove `MANUAL_REMINDERS_ENABLED` (`src/lib/features.ts`). Its three entry points come back:
  - the customer list's select mode;
  - the send button on the customer screen;
  - the per-phone send button.
- **Select all.** Select mode gains "בחירת הכל", which selects every customer shown, under the current search. Customers who opted out stay unselectable, as today, and so (since 2026-12-27) do those with no number the send would use: none on WhatsApp, all silenced, or no number at all; the row says which. Pressed again, it clears.
- **Send route** (`/api/reminders/send`):
  - `occasion: 'shabbat'` sends `order_invite_shabbat`, and `'week_start'` sends `order_invite_week`, with `{ marketing: true }`.
  - It no longer reads `reminder_templates` or rotates templates.
  - `reminder_sends` rows get `templateId: null` and the occasion, as the recurring rows already do.
  - The header-image option (`mediaId`) goes, because the new templates have a text header.
  - Opt-out, the per-phone notify and has-WhatsApp rules, and the skipped counts stay as they are.
  - The existing fallback from `marketing_messages` to `messages` stays, as for every marketing send.
- **Sheet** (`SendReminderSheet`): the occasion picker (שבת / תחילת שבוע) and the confirm button stay. The image section goes.
- The settings screen's send log must show these rows correctly, with occasion and no template. `reminder_sends.template_id` is already nullable, and the log (`/api/reminder-sends`) left-joins the template, so no migration is needed. Check the screen shows the occasion when there's no label.

### 6. Switch-over and clean-up

- The code points at the eight new names. It ships in one push, after Meta approves all eight, and not on a Sunday or Wednesday before the 10:00 reminder run.
- After the push, the owner fills in the payment number and tests by hand.
- With the owner's OK, archive the replaced templates: `order_ready_pickup`, `order_ready_delivery`, `order_cancelled`, `order_reminder_1`, `order_reminder_1_shabat`. `order_received_v2` and `order_recurring_reminder_v2` stay, as the empty-setting fallback.
- Update AGENTS.md: the WhatsApp inbound paragraph (replies) and the customer templates paragraph (new names, the payment slot, the fallback, the invitations). Update `src/lib/customer-whatsapp.ts`'s slot table.

### Owner's own check, no code

If the public site's WhatsApp button (site settings) points to the personal number, change it there.

## Left to the builder

- Table and column names, and whether forward copies and reply logs are one table or two.
- The wording of the bot's notices, in native Hebrew, within the meanings above.
- Where the payment card sits on the settings screen, mirroring the existing cards.
