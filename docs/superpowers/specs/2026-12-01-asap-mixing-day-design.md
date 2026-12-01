# בהקדם orders get their own lifecycle — design

Date: 2026-12-01. Status: approved by the owner, 2026-12-01.
Supersedes the placement switch of `2026-11-04-asap-placement-design.md`.

## Why

A בהקדם order has no delivery date. Today a per-bakery switch decides whether these orders sit in their own group or inside today. Neither fits how the baker works. When they were merged into today, the baker said it wasn't what she expected: she means to bake a בהקדם order as soon as she can, not on a set date. In their own group they are second-class:
- no mixing weights on the kitchen screen;
- never in the day-before prep reminder;
- never overdue.

The owner wants them "whiter": their own lifecycle that still feeds the same screens and reminders as every other order.

Her real rhythm: depending on when the order arrives (and whether her starter is ready), she mixes that day and bakes the next, or mixes the next day and bakes the day after.

## What it is (owner's decisions)

- **The question.** The bakers are asked about each open בהקדם order: "mixing today, or baking today?" There are two buttons: **לישה היום** and **אפייה היום**. Whoever taps first answers for everyone. There is no approval step.
- **A note each time.** Every answer sends the owner a Telegram note saying who answered what. There are several bakers, and the owner needs to see who did what.
- **Not answered means asked again** at the next reminder time.
- **No mixing on the eve of Shabbat or Yom Tov.** Baking on the eve is fine. The days come from famcal, which the bakery already uses.
- **Yom Tov is treated as Shabbat** for the reminder times too: no morning run on a rest day, and an evening run when the rest days end.
- **The order screen sets the mixing day with a date picker,** which makes the flow easier than two buttons.
- **Answering also approves.** A pending (ממתינה לאישור) order is asked too, and answering it, from the bot or the picker, confirms it in the same tap. Confirming sends the customer nothing.
- **Marking an unanswered order באפייה or מוכן counts as the answer "אפייה היום".** The person who changed the status is recorded as the one who answered. No extra note is sent; the ready message already reaches the owner.
- **Only the mixing day is stored,** plus who answered and when.
  - The **baking day is the mixing day + 1**.
  - "אפייה היום" means the dough was mixed yesterday.
  - Once the baking day has passed and the order is still open, it is **overdue**.
- **The existing reminders are reused.** There is no second set of reminders. The question goes out at the prep reminder's times (06:00 Sun–Fri, 20:00 Saturday night) and when a בהקדם order is created.
- **Kitchen screen, layout B (the baker's pick):**
  - Orders not yet answered stay in the בהקדם card, under the line "עוד לא נקבע מתי".
  - Once answered, an order moves into its baking day's card, **on top, with a בהקדם badge**, and counts in that day's mixing and baking.
- **Kitchen screen, other changes:**
  - An empty today card is no longer shown. A one-line "אין הזמנות להיום" at the top replaces it (2026-12-02).
  - Day titles say how far off the day is: מחרתיים, בעוד N ימים.
- **Deliveries:** the "not ready yet today" list includes בהקדם deliveries baking today.
- **Removals and tightening:**
  - The `asap_in_today` switch goes.
  - The server refuses a weekly-repeating בהקדם order.
- **Customers are told nothing** until the order is marked ready, as today.
- **Reports** keep counting an order on its delivery day, as today.

## Non-goals

- Weekly-repeating בהקדם orders (the owner's "no go").
- An approval step for answers.
- New reminder schedules or new cron jobs.
- Telling the customer anything earlier than today.
- Changing reports, customer temperature, the MCP, or recurring reminders. Answering never stamps a delivery date, so these stay correct.

## Anti-goals

- The baker must never see a בהקדם order she already planned to bake drop out of that day's mixing and baking.
- The question must never become noise. It is one message per reminder time, and only when something is unanswered.
- Two people tapping at once must never produce two answers or two notes.

## How it works

### Words used below

- **בהקדם order:** `delivery_type = 'asap'`, no delivery date, not delivered or cancelled.
- **Unanswered / answered:** the mixing day is not set / is set.
- **Baking day:**
  - the delivery date when there is one;
  - otherwise the mixing day + 1;
  - an unanswered order has none.
  - Delivering an undated order already stamps today's date on it, so a delivered order's baking day becomes its delivery day, as today.

### Data

- **Three new nullable columns on `orders`:**
  - `mixing_day date`;
  - `mixing_answered_by integer` referencing `users.id` with `ON DELETE SET NULL`. A missing person shows as unknown; users are not deleted today anyway;
  - `mixing_answered_at timestamptz`.
- **The migration** is `drizzle/0041_asap_mixing_day.sql`, with a hand-written `_journal.json` entry (idx 41, `when` 1794500000000) and no snapshot, per the repo's convention. Existing rows need no backfill; they are simply unanswered.
- **`groups.asap_in_today`** leaves `schema.ts` and every reader. The column itself stays in the database. It is dropped later in the already-pending cleanup with `groups.starter_*`, so the old deployment still serving during the build never reads a missing column (my call).
- **One definition of the baking day, in `src/lib/asap.ts`.** Server code takes it only from there, just as "today" and "בהקדם" are taken only from there now:
  - `bakeDay`: the SQL expression `coalesce(delivery_date, mixing_day + 1)`, a `date`.
  - `bakesOn(day)`: `bakeDay = day`. It replaces `todayCondition(today, asapInToday)`. Callers add their own status rules, as they do now.
  - `unansweredAsap()`: asap type, no date, open, no mixing day.
  - `openUndated()` gains the `delivery_type = 'asap'` check.
  - `bakeDayOf({ deliveryDate, mixingDay })`: the same rule in TypeScript (via `addDaysStr`), for the mini-app grouping.
  - All dates come from `todayStr` / `addDaysStr` (Israel time), never from `new Date()`.

### One write path for an answer

`src/lib/asap-mixing.ts` exports `answerMixingDay({ groupId, orderId, answer, userId })`.
- `answer` is one of:
  - `'mix'`: the mixing day is today (the bot's לישה button);
  - `'bake'`: the mixing day is yesterday (the bot's אפייה button);
  - a date, `yyyy-MM-dd`: the order screen's picker. It may be yesterday or any later day (my call: up to 30 days ahead), and it may replace an existing answer;
  - `'clear'`: all three columns are set back to null.
- It returns `{ ok: true, order }` or `{ ok: false, status, error }`.
- **The day rule comes first** (see "Shabbat and Yom Tov" below). A mixing day the rule forbids is refused with 422 and a short reason, and nothing is written. That covers `'mix'` today, `'bake'` yesterday, and a picked date.
- **It is one guarded UPDATE.** It changes the order only while that order:
  - belongs to the group;
  - is a בהקדם order with no date, and is open;
  - is still unanswered (for `'mix'` and `'bake'`), or still answered (for `'clear'`). A picked date needs neither, since the screen shows the current answer and replaces it on purpose.
  - A lost race, or a tap on a stale copy, changes nothing. It answers 409 with the current state, for example who already answered and what.
- **The write is awaited before the response,** never inside `after()`, so the kitchen screen's cached copy goes stale through the write hook (see AGENTS.md on why a write inside `after()` may not).
- **A pending order is confirmed by the same UPDATE** (`pending` → `confirmed`, `updated_at` = now). `transitionOrderStatus`'s confirm has no side effects beyond the button refresh, which runs here anyway. That refresh also takes the אשר button off every copy. Clearing an answer never un-confirms.
- **After it succeeds:**
  - **The note** goes to the owner and managers, except the person who answered. It also says the order was approved, when it was. It says who, what, which order, and the resulting baking day. It is a new `notify…` function in `notifications.ts`, because `getRecipientsByRole(groupId, ['manager'])` is private to that file.
  - **The buttons:** `refreshOrderButtonsAfterResponse([orderId])` removes this order's question row from every copy.
  - Failures are logged with `[asap-mixing]` and never undo the answer.
- The bot button and the order screen both call this function. There is no second path. The one exception is the status change (below), which writes the same three columns inside its own UPDATE.

### Shabbat and Yom Tov

**The rule:** a mixing day is not allowed when the next day is a rest day (Shabbat or Yom Tov). That is the owner's "no mixing on the eve". Because of it, mixing day + 1 can never be a rest day, so the baking-day rule stays a plain `+ 1`.
- **לישה היום** is refused when tomorrow is a rest day: on Friday, on the eve of a Yom Tov, and inside a stretch of rest days.
- **אפייה היום** is refused when today is a rest day, because its mixing day (yesterday) was then an eve. Baking on the eve itself is allowed.

**Where the days come from:**
- Rest days are read from the bakery's stored famcal stretches (`readShabbatTimes`, `shabbat_times`). For each stretch, every day after its eve through its last day is a rest day.
- If nothing is stored (the kitchen's Shabbat mode is off, or the times are missing), Saturday alone counts as a rest day. Yom Tov is then not known, and a `[asap-mixing]` warning is logged (my call).
- **The functions,** in `src/lib/asap-mixing.ts`:
  - `restDays(groupId, from, to): Promise<Set<string>>`, the one reader;
  - `mixingDayAllowed(day, rest)`: true when the next day is not a rest day;
  - `answerMixingDay`, the question, the order screen's picker and the reminder times all use them.

**What people see:**
- The question shows only the buttons allowed on the day it is sent:
  - Friday 06:00: only אפייה.
  - Saturday 20:00: only לישה.
  - When neither is allowed (for example a Yom Tov just before Shabbat), the bakery isn't asked that run.
- A tap is checked again on the day of the tap. A refused tap gets a short toast saying why ("אין לישה בערב שבת או חג" / "אין אפייה בשבת או בחג"; final wording left to the builder).
- The order screen's picker greys out the days the rule forbids.

**The reminder times follow the same rest days (Yom Tov as Shabbat).** `prepSlotSends` changes from a weekday rule to a rest-day rule, decided per bakery:
- The 06:00 run sends when today is not a rest day.
- The 20:00 run sends when today is a rest day and tomorrow is not, which is the evening the rest ends.
- For a plain week this is exactly today's schedule: 06:00 Sunday to Friday, and 20:00 on Saturday. A weekday Yom Tov now works the same way: no 06:00 run on the day itself, and a 20:00 run when it ends. A Shabbat followed by Yom Tov sends only on the evening the last rest day ends.
- The prep reminder and the question share this rule, because they are one run. The cron schedule itself (06:00 and 20:00 daily) doesn't change.

### Marking באפייה or מוכן answers it

- **When:** `transitionOrderStatus` moves an unanswered בהקדם order to `baking` or `ready`.
- **What it writes,** in the same compare-and-set UPDATE as the status:
  - mixing day = yesterday (so the baking day is today);
  - answered by = the person who changed the status;
  - answered at = now.
- **The person:** `transitionOrderStatus` gains an `actorUserId` option. The bot passes the tapping user; the status route passes the signed-in user.
- **The day rule doesn't apply** here. It records what happened, not a plan.
- **No answer note is sent;** the existing status messages stand. Its question rows go through the refresh the status change already runs.

### The question in Telegram

**Who gets it:** `getRecipientsByRole(groupId, ['baker'])`, meaning the bakers plus the owner, the same people who get the prep reminder. Owners, managers and bakers may answer; drivers are refused.

**When it is sent:**
1. **At each prep-reminder run** (06:00 Sun–Fri, 20:00 Saturday; the same cron and the same slot check, with no schedule change):
   - It is one message per bakery, listing every unanswered בהקדם order. Nothing unanswered means no message.
   - It has its own try/catch, outside the prep reminder's "nothing tomorrow → skip" exit, so a bakery with nothing dated tomorrow is still asked.
   - The run's stats count the orders asked.
2. **When a בהקדם order is created:** the existing new-order message (`notifyNewOrder`) gets one more row, the two buttons under its אשר button. This is one message, not two (my call).
3. **When an existing order is edited into בהקדם:** a one-order question message.
4. **When an answer is cleared from the order screen:** nothing right away. The next run asks again. A day picked on the order screen is an answer, so that order is not asked.

Orders are not created on Shabbat, so the creation-time question has no Shabbat check.

**What it looks like:**
- A short title asking whether each order is mixed or baked today.
- One line per order: the name, `#id`, and the items. A pending order is marked as awaiting approval, and answering it approves it (the toast says so).
- One line explaining the buttons: לישה היום means baking tomorrow; אפייה היום means the dough is already waiting.
- Up to 10 orders, then "ועוד N". The rest are asked once rows clear, or can be answered from the order screen.
- One keyboard row per order with the buttons allowed that day (two, or one on an eve or a rest day):
  - In a list: `לישה · <name>` and `אפייה · <name>`, with the name clipped short. If two rows would read the same, the order number is added.
  - In a one-order message: `לישה היום` and `אפייה היום`.

**The buttons are tracked order buttons.** This reuses `src/lib/order-buttons.ts` and needs no new table:
- There are two new actions, `mix` and `bake`, with callback data `order_asap:<id>:mix|bake`. The data is made and read only through `orderButtonData` / `parseOrderButton`; the latter's pattern is widened to accept `order_asap`.
- `orderButtonApplies` holds them to "the order is still an open, undated בהקדם order with no mixing day". Its order argument grows to include the type, the date and the mixing day, and every caller passes them: the bot's existing handlers, the new one, and `refreshOrderButtons`, whose row select adds those fields.
- So answering, delivering, cancelling, or editing the order into a date removes its row from every baker's copy, older messages included. The message text stays as sent, which is the existing rule.
- Because the keyboard is made only of order buttons, it is recorded.

**The tap:**
- It is a new bot handler for `order_asap`. It uses `resolveBotOrderAccess` and refuses drivers.
- It checks `orderButtonApplies`, then calls `answerMixingDay` and answers the tap with a short toast:
  - "נרשם: לישה היום, אפייה מחר", or
  - "כבר נענה: …", naming who answered and what.
- Every branch answers the callback query, including "no access", so the button never spins.
- **The day is the Israel day at the moment of the tap.** A message tapped the next morning means that morning's day. The buttons say "today", and that is what they record.

**The reply to the person who tapped:**
- After `לישה`: the prep amounts (starter, tangzhong) and the mixing weights for this order.
- After `אפייה`: what to bake for this order.
- It reuses the prep reminder's and the morning message's builders. `prepBake`'s body becomes `bakeForOrders(groupId, orderIds)`, which both call, along with `buildRecipeBlockForOrders`. Nothing is copied.
- A failed reply is logged and doesn't affect the answer.

### Kitchen screen (`loadKitchenData`, `KitchenSheets.tsx`)

**The cards, in order:**
1. **The בהקדם card**, only when there are unanswered orders.
   - It looks as it does today: no mixing section, since it has no date; its loaf tally, don't-forget steps and order bags stay.
   - It adds the line **"עוד לא נקבע מתי"** under its header.
2. **One card per baking day** from today on that has orders, dated or answered.
   - A day with no orders gets no card. That includes today.
   - When today has no card but other days do, one line at the very top says **"אין הזמנות להיום"** (owner, 2026-12-02). Unanswered בהקדם orders don't count as today.

**When there are no cards at all,** the screen shows one line saying nothing is coming, and no today line. The pinned overdue and awaiting-approval counts still show.

**Answered orders in a day card:**
- They come **first** (בהקדם orders by id, then the rest by id) and carry a **בהקדם badge** next to the name.
- The badge is a real element with its text from `i18n.ts`, not CSS `content`. It lives in `SheetParts`' `OrderBlock`, so the printed sheet shows it too.
- It replaces the meta-line word "בהקדם" on those rows.
- The badge follows `delivery_type = 'asap'`, so a delivered בהקדם order keeps it on its day.
- **Answered orders count in the card's don't-forget steps, mixing weights and baking tally.** This happens for free, because `buildPrintSheet`'s day filter becomes `bakesOn(date)`.

**Card titles:**
- today: "היום · {weekday date}";
- tomorrow: "מחר · …";
- +2 days: "מחרתיים · …";
- +3 or more: "בעוד N ימים · …".
- This is on every card, not only when today and tomorrow are empty (my call), so a card's title never changes just because another day got an order.
- It is a small helper in `kitchen-sheet.ts`. The shared `formatDateRelative` stays as it is, because it changes the mini-app's labels and reads the device clock.

**Other rules:**
- An answered order whose baking day has passed leaves the cards and shows in the overdue count, exactly like a dated order.
- The recipe switch (`kitchen_show_recipe`) is unchanged and hides mixing on every card, answered orders included.

### Printed sheet and baker tab

**The printed sheet (`/print/orders`):**
- A day's sheet includes the orders answered for that baking day, first and with the badge.
- The "today" view keeps a separate בהקדם sheet first for unanswered orders, as with the switch off today, with the same "עוד לא נקבע מתי" line.
- The "active" view sorts unanswered orders first, then by baking day (falling back to the creation day), then by id.
- The stale sort comment in `print-sheet.ts` is fixed.

**The baker tab (`/api/baker`):**
- A day's weights include the orders answered for that baking day.
- The list of unanswered orders (name and loaves, no weights) stays on today only.
- Its hint is reworded to say no day has been set yet.

### Telegram day texts

- **The morning message, `/today` and `/week`:**
  - A day holds everything baking that day. Answered orders are tagged " · בהקדם" and are in that day's recipe block.
  - Unanswered orders stay in their own בהקדם section with no weights, as with the switch off today.
- **The prep reminder:** "tomorrow's breads" means everything baking tomorrow. The AGENTS.md line "undated orders are left to the morning message" is updated.

### Overdue and awaiting approval (`src/lib/order-attention.ts`)

- `overdue(today)`: open, and the baking day is before today.
- `awaitingApproval(today)`: pending, and either there is no baking day or it is today or later. The two never overlap, as documented there.
- The overdue nudge sorts and labels rows by baking day, with a בהקדם tag. The kitchen counts follow automatically, since they use the same two rules.

### Mini-app lists (my call: layout B everywhere orders are grouped by day)

- **The APIs.** `GET /orders`, the home screen API and the deliveries API return `mixingDay`.
- **Grouping.** `groupByDeliveryDate` groups an open order by `deliveryDate ?? bakeDayOf(order)`:
  - answered orders join their baking day;
  - unanswered ones stay in the בהקדם group;
  - the existing "בהקדם · " prefix on an undated row outside that group becomes the tag. The `asapInToday` option is deleted.
- **Sorting.** Open-only lists sort by baking day.
- **The home screen:**
  - today = baking today, with answered orders tagged;
  - the בהקדם section = unanswered only;
  - upcoming = baking tomorrow to the end of the week.
  - Today's counts and loaf totals include answered orders and leave out unanswered ones.
- **The deliveries screen:**
  - "Not ready yet today" (`notReadyTodayWhere(groupId, today)`) = delivery orders baking today;
  - the ready list is grouped by baking day;
  - unanswered deliveries stay out of the not-ready list.

### Order screen (`/miniapp/orders/[id]`)

- **Where:** a new "יום לישה" row under the delivery row, shown only for an open, undated בהקדם order.
- **Unanswered:** it shows "עוד לא נקבע".
- **Answered:** it shows the mixing day and the baking day as weekday dates, plus who answered.
- **Changing it:** tapping the row opens the repo's `DatePicker` (owner's choice). Picking a day saves at once. The picker:
  - runs from yesterday to 30 days ahead;
  - greys out the days the rule forbids;
  - has a "ביטול" action that clears the answer.
- **Who can change it:** everyone except drivers, the same as `canEdit`. Drivers see the row read-only.
- **The route:** `POST /api/orders/[id]/mixing` with `{ answer: 'yyyy-MM-dd' | 'clear' }` calls `answerMixingDay`. A 409 or 422 shows its message and reloads the order.
- **What the order API returns:**
  - the GET and PATCH responses add `mixingDay`, the answering person's name and `mixingAnsweredAt`;
  - the GET adds the forbidden mixing days within the picker's range, for an open undated בהקדם order.
- **The note** fires on every change from the screen, the same as from the bot.

### Order create and edit rules (server)

**One shared check,** used by `POST /api/orders` and `PATCH /api/orders/[id]`, run on the order as it will be after the save.
- **Dates:**
  - An order that isn't בהקדם must have a valid `yyyy-MM-dd` date, or the server answers 400. This closes the "specific_date with no date" gap, including a PATCH that empties the date.
  - In POST, the check runs before a draft is claimed.
- **Repeating:**
  - A בהקדם order is never weekly-repeating. A request asking for both gets 400.
  - Switching a repeating order to בהקדם turns repeating off, as the form already does.

**PATCH:**
- When the order stops being an undated בהקדם order (its type changes, or it gets a date), the three mixing columns are cleared in the same UPDATE, and its question rows are refreshed off.
- An order edited into בהקדם starts unanswered and gets the one-order question.
- Re-saving a בהקדם order as בהקדם keeps its answer.

### Removing the switch

Removed:
- the `asapInToday` field in `schema.ts`;
- `OrderDisplay.asapInToday`; `getOrderDisplay` keeps only `kitchenShowRecipe`;
- every `asapInToday` branch and response field, in:
  - `day-digest.ts`, `kitchen-sheet.ts`, `print-sheet.ts`, `order-grouping.ts`, `ready-deliveries.ts`;
  - the baker, home-screen, deliveries, orders and group routes;
  - the home, orders, customer, deliveries and settings pages;
- the settings "בהקדם placement" section and its three i18n keys.

The kitchen recipe switch stays.

### Strings, logging, docs

- **Strings.** Every user-facing string is a key in `src/lib/i18n.ts`, in native Hebrew. That covers:
  - the button labels and the question text;
  - the toast, the note and the reply;
  - the badge, the "עוד לא נקבע מתי" line, and the "nothing coming" line;
  - the relative day labels;
  - the order-screen row;
  - the 400 and 409 errors.
- **Logging:**
  - New logs use `[asap-mixing]` and `[asap-question]`.
  - Each answer logs the order id, the answer, the user id and the source (bot/app). It logs no names.
- **Docs:**
  - the AGENTS.md בהקדם, prep-reminder and kitchen-screen bullets;
  - a "superseded" line at the top of `2026-11-04-asap-placement-design.md`;
  - a dated addendum to `2026-11-18-prep-reminder-design.md`;
  - removing the switch from the second-business doc.

## Data check (read-only, 2026-12-01)

- There are no open בהקדם orders right now.
- No `specific_date` order lacks a date.
- No בהקדם order is weekly-repeating.
- There are about 3–5 בהקדם orders a month.
- The switch is off for the one bakery.
- So no existing data needs fixing.

## Verification

- **The gate:** `npx tsc --noEmit`, `eslint`, and `npx next build` with the offline database stub. The build script is never run, because it migrates production.
- **Offline proof** uses the PGlite harness with all migrations applied, in the scratchpad and never against the owner's database. It covers:
  - the baking-day helpers;
  - the day rule:
    - a Friday, a weekday Yom Tov eve, a Shabbat followed by Yom Tov, and a Saturday night;
    - no stored times (the Saturday fallback);
    - the picker's forbidden days;
  - the reminder times: a plain week (06:00 Sun–Fri, 20:00 Sat), a weekday Yom Tov, and a Shabbat followed by Yom Tov;
  - marking באפייה or מוכן on an unanswered order, on an answered one, and on a dated one;
  - `answerMixingDay`:
    - mix, bake, a picked date, and clear;
    - a pending order becoming confirmed, and its אשר button going;
    - a double tap;
    - a stale tap after delivery or after a date was set;
    - another bakery's order;
  - the create and edit checks;
  - the PATCH clearing the columns;
  - `orderButtonApplies` and the refresh row select;
  - the question's keyboard and labels;
  - the kitchen data:
    - cards, empty today, nothing coming, and titles at +0 to +4 days;
    - an answered order on top in its card, and in that card's weights and steps;
  - overdue versus awaiting approval never overlapping.
- **Fixture screenshots,** light and dark at phone width:
  - the kitchen screen, with an unanswered card, an answered badge, the relative titles, and the empty state;
  - the order screen row.
- **The owner tests manually in production** after the push.

## Left to the builder

- The Hebrew copy beyond the fixed labels above, written natively.
- The badge's look, through the frontend-design skill, within the existing kitchen and sheet tokens and in both themes.
- File and helper names, as long as they follow the repo's patterns.

## My calls (for the owner to check)

1. **A new בהקדם order:** the question rides on the new-order message (under אשר) instead of a second message.
2. **Layout B applies in the mini-app lists too** (orders, customer page, home, deliveries), not only on the kitchen screen and the printed sheet. One rule everywhere.
3. **Relative day titles go on every kitchen card,** not only when today and tomorrow are empty.
4. **The picker's range** runs from yesterday to 30 days ahead. Telegram keeps its two buttons.
5. **Who gets what:**
   - The note goes to the owner and managers, never to the person who answered.
   - Drivers can't answer.
6. **Pending orders are asked too, and answering approves them** (the owner chose this, 2026-12-01).
7. **The day an answer records** is the day of the tap, not the day the message was sent.
8. **An overdue answered order** leaves the kitchen cards and shows in the overdue count, like a dated one.
9. **The `asap_in_today` column** is dropped later with `groups.starter_*`, not in this deploy.
10. **Clearing an answer** re-asks at the next reminder time, not immediately.
11. **Without stored famcal times,** Saturday alone counts as a rest day, and a warning is logged.
12. **Days beyond the stored famcal times** use the Saturday fallback. famcal is fetched about 8 or more days ahead, so a picked day further out than that won't know about Yom Tov.
