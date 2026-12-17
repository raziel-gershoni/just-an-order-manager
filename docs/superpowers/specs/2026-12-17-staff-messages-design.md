# Staff messages: who got it, fewer baker pings, kitchen screen order — design

Date: 2026-12-17. Approved by the owner in chat ("ok let's do this").

## Why

- The owner wants to see, on his own copy of a message, who else it reached.
- Bakers get up to five Telegram messages at 06:00. They should get few, each at
  the moment it is useful; the kitchen screen now carries the day's detail.
- The weekly summary shows money (turnover and every debt) to every member,
  bakers and drivers included.
- Approving (אשר) is how the owner knows a baker saw an order. The button in the
  lists is a backup. The kitchen screen's "waiting for approval" count should
  catch the eye (the bakers asked), without bold red.
- On the kitchen screen the baker should scroll through the day's orders before
  reaching its mixing weights.
- Built for many people per role (several bakers, managers, drivers), though
  today the team is an owner and one baker.

## The schedule after the change

Israel time. Every message is skipped when it has nothing to say. "Owner" is in
every list, as today (`getRecipientsByRole` always adds the owner).

| When | Message | Who |
|---|---|---|
| 05:30 daily, **not on a rest day** | ⚠️ Shabbat times running short | owner, managers |
| 06:00, **not on a rest day** | ⏳ awaiting approval | owner, **managers** (was bakers) |
| 06:00, not on a rest day | ⏰ overdue | owner, **managers** (was bakers) |
| 06:00, not on a rest day | 💰 unpaid | owner, managers (unchanged) |
| 06:00, not on a rest day | ⚠️ recurring reminders stalled | owner, managers (unchanged) |
| prep slot: 06:00 on a non-rest day, 20:00 the evening a rest ends | בהקדם question | owner, bakers (unchanged) |
| prep slot | **one day message**: today's bake (morning slot only) + tomorrow's prep | owner, bakers |
| **12:00, not on a rest day (new)** | ⏳ awaiting approval | owner, bakers |
| 10:00 Sun and Wed | recurring-order WhatsApp reminder | customers (unchanged) |
| 21:00 Saturday | 📊 weekly summary | owner, **managers only** (was everyone) |

Rest days are Shabbat and Yom Tov as `src/lib/rest-days.ts` gives them (famcal's
stored stretches, Saturday fallback).

## A. "Who got it" on the owner's copy

- Applies to every staff Telegram message sent through `src/lib/notifications.ts`
  (`sendEach`, so `sendToRecipients` and the 📦 delivered message) and to the
  WhatsApp forward (`notifyWhatsAppMessage`). The weekly summary moves onto
  this path (section F).
- The other recipients are sent first. The owner's copy goes last and ends with:
  - `נשלח גם אל: <names>`: the others it reached,
  - `לא הגיע אל: <names>`: the others whose send failed.
  Names are `users.name`, HTML-escaped, comma-separated, in recipient order, in
  italics, after a blank line. Strings go through `src/lib/i18n.ts`.
- No line when the owner is the only recipient. The others' copies are unchanged.
- The 📦 delivered message is redrawn when its payment changes
  (`src/lib/order-buttons.ts`). The owner's copy keeps its line, rebuilt from the
  other copies recorded for that order (those that reached someone).
- WhatsApp forward: the line ends the owner's last text message. Telegram's
  limits (4096 text, 1024 caption) still hold.
- "Got" means it reached their Telegram. A bot cannot know whether it was read.

## B. The bakers' day message (prep slot)

One message to owner and bakers instead of the morning summary plus the prep
reminder. The morning cron no longer sends the baking summary.

Morning slot, when something bakes today:

```
🍞 אופים היום
כוסמין: 6 כיכרות
שיפון: 12 כיכרות
סה"כ היום: 18 כיכרות
הפירוט והמשקלות במסך המטבח
```

- One line per bread with its loaves, no customer names; answered בהקדם orders
  baking today are counted in.
- When the kitchen screen hides the weights (`groups.kitchen_show_recipe` off),
  the weights block follows as the morning summary has it today, and the last
  line is `הפירוט במסך המטבח`.
- Unanswered בהקדם orders are not listed. The question sent at the same slot
  lists them, and the screen shows them first.

Then, after a blank line, when something bakes tomorrow: the prep part as the
prep reminder has it today (title, weekday, breads, להכין). The 20:00 slot sends
only the prep part. Nothing at all when both are empty.

The לישה reply (after a baker taps לישה) keeps the starter and tangzhong grams.
When the screen shows the weights, the mixing weights are replaced by
`משקלות הלישה במסך המטבח`. The אפייה reply is unchanged.

## C. Approvals

- 06:00 (morning cron): owner and managers.
- 12:00 (new cron `/api/cron/approval-reminder`, QStash schedule
  `razei-approval-reminder`, `CRON_TZ=Asia/Jerusalem 0 12 * * *`, created by
  `scripts/provision-schedules.ts` on the next production deploy): owner and
  bakers. Same list, same buttons, only orders still unapproved; skipped on a
  rest day.
- The owner gets both: 06:00 to see what's waiting, 12:00 with the bakers named.

## D. Overdue list: owner and managers. Bakers no longer get it.

## E. Rest days

The 06:00 morning cron and the 12:00 cron skip a bakery whose today is a rest
day. The 05:30 Shabbat-times refresh still runs on a rest day; only its warning
waits for the next morning that isn't one.

## F. Weekly summary

Owner and managers only, sent through `notifications.ts` (one send path, its
outbound check, and the who-got-it line). Its content is unchanged.

## G. Kitchen screen

- The awaiting-approval count gets its own band in the bottom dock, in the
  screen's amber (`--flame`): tinted ground, amber edge, a larger count. Not red,
  and readable in light and dark. The overdue count keeps its quiet style.
- Each day card's order becomes: header, don't-forget steps, לאפייה, the orders,
  then לישה (the mixing weights) last. The printed sheet keeps its order.

## Non-goals

- Customer reminders: the automatic recurring-order reminder stays. The owner
  sends the other reminders by hand, outside the app.
- Read receipts.
- Who receives event messages (new order, ready, delivered, cancelled, mixing
  answered) stays as it is; they only gain the who-got-it line.
- Settings or switches for any of these times.
- The weekly summary on a Saturday night that is a Yom Tov eve.

## Caveats

- The owner's copy arrives a moment after the others: it waits for their results.
- The 12:00 schedule exists only after a production deploy reaches QStash. A
  deploy that can't reach it logs so, and the next one creates it.
