# WhatsApp customer messages: price, pickup vs delivery, fixed reminder template

Owner approved in chat on 2026-12-21.

## Intent
Customers should see what their order costs when it is placed and when their
weekly order is reminded, and the "ready" message should be right for delivery
customers (today it says "ready for pickup" to everyone).

## The Meta templates (created 2026-12-21, all UTILITY, Hebrew)
Header "רזי הלחם" and the footer "הבוט הזה לא מקבל הודעות. לכל השאלות …" as on
the old ones.

| Template | Body | Values sent |
|---|---|---|
| `order_received_v2` | קיבלנו את ההזמנה שלכם: / {{1}} / סה״כ: {{2}} 🍞 | items, total |
| `order_ready_pickup` | ההזמנה שלכם מוכנה לאיסוף 🍞 | none |
| `order_ready_delivery` | ההזמנה שלכם מוכנה ותגיע אליכם בקרוב 🍞 | none |
| `order_recurring_reminder_v2` | ההזמנה הקבועה שלכם מתוכננת ל{{1}}. / פרטי ההזמנה: {{2}} / סה״כ: {{3}} 🍞 | day, items, total |

The reminder was submitted through WhatsApp Manager (the owner wanted Meta's
category notice, if any, to show; none did). Meta's editor needs about seven
words of fixed text for three variables. `order_cancelled` is unchanged.

## Approaches (owner's pick: B, fall back to A)
- **A.** The weekly reminder keeps sending the new-order template, now with the
  price. One template, utility.
- **B (picked).** The reminder has its own template with the day, items and
  total, worded "ההזמנה הקבועה שלכם…", submitted as utility. If Meta files it as
  marketing, fall back to A rather than send a marketing reminder (Meta drops
  marketing messages to heavy receivers without telling the sender).

## What the app does
- New order: `order_received_v2` with the items line it sends today and the
  order's total.
- Marked ready: `order_ready_delivery` when the order is a delivery, otherwise
  `order_ready_pickup`.
- Weekly reminder: always `order_recurring_reminder_v2` with the delivery day
  ("יום ג׳ 22/12", the bot's short day format), the items and the total. The
  template is fixed in code, not chosen per group.
- Total: the app's one read rule (manual price, else the frozen goods price,
  plus the delivery fee), shown as "₪84" or "₪84.50". Labelled סה״כ, not
  לתשלום, so it stays true for a customer who paid in advance.
- Template names live in one place in code. The `WHATSAPP_TEMPLATE_NAME` env
  fallback goes.

## Reminders in settings
The owner doesn't use the reminder-template settings: the template lists and
editor are removed, with their API routes. The separate תזכורות tab goes too
(owner): the on/off switch for the automatic reminder moves to a card on the
settings screen (owners and managers), with a button that opens the send log
full screen over it. Recurring sends no longer belong to a template row, so
`reminder_sends.template_id` becomes nullable; recurring rows written from now
on leave it empty. The parked manual send keeps its own template rows in the
database untouched; reviving it would need a way to choose templates again.

## Rollout
Meta must approve all four templates before the push (a send to an unapproved
template fails). Push on any day but Sunday or Wednesday before 10:00, when the
reminder runs. Old templates (`order_received`, `order_ready`,
`order_recurring_reminder`) stay at Meta until the owner has seen the new ones
work; archiving them needs the owner's OK.

## Non-goals
- No price in the ready or cancelled messages. Later (owner, 2026-12-21): maybe
  the ready message should show the price to customers who haven't paid ahead.
- No handling of customer replies; the footer stays. The owner wants to discuss
  replies next.
- The "payment method" banner in WhatsApp Manager: left alone (owner).
