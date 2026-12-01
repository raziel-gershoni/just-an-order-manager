# בהקדם mixing day Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give בהקדם orders a mixing day. The bakers answer it in Telegram or on the order screen, it sets a baking day (mixing day + 1), and every by-day view, reminder and overdue rule follows that baking day. The `asap_in_today` switch is removed.

**Architecture:**
- One baking-day definition (`bakeDay` SQL + `bakeDayOf` TS in `src/lib/asap.ts`) replaces `todayCondition`.
- One answer write path (`answerMixingDay` in `src/lib/asap-mixing.ts`) serves the bot, the order screen's picker and nothing else. The status change records its own answer inside its compare-and-set.
- Rest days (Shabbat and Yom Tov) come from the stored famcal stretches (`src/lib/rest-days.ts`). They gate the answers and the prep-reminder slots.
- The question reuses the tracked order buttons (`src/lib/order-buttons.ts`) and the prep-reminder cron.

**Tech Stack:** Next.js 16, React 19, TypeScript, Drizzle on Neon (neon-http), grammy, react-day-picker, date-fns.

**Spec:** `docs/superpowers/specs/2026-12-01-asap-mixing-day-design.md` (approved 2026-12-01). Read it before any task; it is the authority.

## Global Constraints

- Never touch the production database. `DATABASE_URL` in `.env.local` is production. Never run `pnpm build`, `npm run build`, any `db:*` script, drizzle-kit, `scripts/migrate.ts` or `provision-schedules`.
- pnpm only (`npm install` in the repo crashes).
- Tests are offline only, in the harness at `$H` (see Task 1, Step 1), and are run with `DISABLE_OUTBOUND=1`. They must never reach Telegram, WhatsApp, famcal or Google. The one exception is Task 5's bot test, which leaves outbound on so the sends can be seen. It installs a grammy transformer that never calls the real API, and makes `globalThis.fetch` throw, asserting it is never called (see `$H/buttons-ref/`).
- **The gate per task:** `npx tsc --noEmit`, and `npx eslint <changed files>` with no new warnings. The task's own test scripts must print `ok`.
- **Dates:** Israel calendar days come only from `todayStr` / `addDaysStr` / `israelDateStr` (`src/lib/date-utils.ts`), and in SQL from `israelDay()`. Never `new Date()` for a day. SQL `date` values returned to JS are cast `::text`.
- **Strings:** every user-facing string is a key in `src/lib/i18n.ts`, written as native Hebrew. No inline strings, and no CSS `content:` text.
- **Queries:** every query whose rows reach a user has an explicit `ORDER BY` with an id tie-break.
- **Database access:** all DB access goes through `@/db`. A write the kitchen screen shows (the mixing columns, status) is awaited before the response, never put inside `after()`.
- **Logging:** every caught error is logged with a tag (`[asap-mixing]`, `[asap-question]`, `[rest-days]`, or the file's existing tag). Log order ids, user ids and answers, never names.
- **Public repo:** no real names, phones or ids in code, tests, fixtures or commits.
- **Branch:** `asap-lifecycle`, made from `main`. One commit per task, ending with:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01CQkBxFKHQNxmwV3fjqC8tX
  ```
- `groups.asap_in_today` stays in the database. Task 10 only takes it out of `schema.ts` and the code. There is no DROP COLUMN.
- `H=/private/tmp/claude-501/-Users-razielgershoni-development-just-an-orders-manager/210db9cb-6ed2-48f7-ad91-469826ed584c/scratchpad/asaprw`

## Review Focus

1. **A tap on an old question message after the order changed.** This covers an order delivered, cancelled, given a date, or answered from the order screen. The tap answers with a toast, writes nothing, sends no note, and the row comes off. Tested in Task 5 (`t5-bot.ts`).
2. **An order edited asap → dated → asap.** Its answer is cleared at the first edit. It comes back unanswered and gets the one-order question. Tested in Task 3 (`t3-schedule.ts`) and Task 6 (`t6-question.ts`).
3. **The owner answering while also the only note recipient.** No note goes to the owner's own chat. Tested in Task 4 (`t4-answer.ts`).
4. **Two unanswered orders for customers with the same clipped name.** The two rows must be told apart by `#id`. Tested in Task 6.
5. **A Shabbat followed by Yom Tov, and a picked mixing day beyond the stored famcal horizon.** The first gives no prep-reminder run until the last rest day ends. The second falls back to "Saturday only". Tested in Task 2 (`t2-rest.ts`).

---

### Task 1: Harness, data model and baking-day helpers

**Files:**
- Create: `drizzle/0041_asap_mixing_day.sql`
- Modify: `drizzle/meta/_journal.json`, `src/db/schema.ts` (orders table), `src/lib/asap.ts`
- Test: `$H/t1-bakeday.ts`

**Interfaces:**
- Produces:
  - In `schema.ts`, on `orders`:
    - `mixingDay: date('mixing_day')`;
    - `mixingAnsweredBy: integer('mixing_answered_by').references(() => users.id, { onDelete: 'set null' })`;
    - `mixingAnsweredAt: timestamp('mixing_answered_at', { withTimezone: true })`.
  - In `src/lib/asap.ts`:
    - `bakeDay: SQL` = `coalesce(delivery_date, mixing_day + 1)`, a Postgres `date`;
    - `bakeDayText: SQL<string | null>` = `(bakeDay)::text`, for selects;
    - `bakesOn(day: string): SQL` = `bakeDay = day::date`;
    - `unansweredAsap(): SQL` = asap type, `delivery_date is null`, `mixing_day is null`, status not delivered/cancelled;
    - `openUndated(): SQL`, which now also requires `delivery_type = 'asap'`;
    - `asapFirst: SQL` = `delivery_type <> 'asap'`, an ascending sort key that puts בהקדם orders first;
    - `bakeDayOf(o: { deliveryDate: string | null; mixingDay?: string | null }): string | null`.
  - `todayCondition`, `undatedFirst` and `getOrderDisplay` stay until Task 10.

- [ ] **Step 1: Build the harness.**
  - `git checkout -b asap-lifecycle`.
  - `mkdir -p $H`, then `cp -R` from `$H/../steps` the files `pgdb.ts`, `next-server-stub.ts`, `api-utils-stub.ts`, `fakeneon.cjs`, `package.json`, `node_modules`, `tsconfig.json`, `tsconfig.route.json`, `tsconfig.t3.json`, `run.sh`, `run-route.sh` and `build.sh`.
  - In each copied script and tsconfig, replace the path `scratchpad/steps` with `scratchpad/asaprw`.
  - If `node_modules/@electric-sql/pglite` lacks `package.json`, run `npm i @electric-sql/pglite` in `$H`. That is the scratch dir, never the repo.
  - Also copy `$H/../buttons/` (the offline bot test from 2026-11-25) to `$H/buttons-ref/`, as a reference for Task 5.
- [ ] **Step 2: Write `$H/t1-bakeday.ts` (failing).** It runs `migrate()`, then inserts a user, a group, a customer, and these orders:
  - O1: dated D;
  - O2: asap with no mixing day;
  - O3: asap with mixing day D−1;
  - O4: asap, delivered, with delivery date D+3 and mixing day D;
  - O5: asap, cancelled, with no mixing day.

  Assertions:
  - Selecting `bakeDayText` gives O1 → D, O2 → null, O3 → D, O4 → D+3.
  - `bakesOn(D)` matches exactly {O1, O3}.
  - `unansweredAsap()` matches exactly {O2}.
  - `openUndated()` matches exactly {O2, O3}.
  - `bakeDayOf({deliveryDate:null, mixingDay:'2026-12-04'}) === '2026-12-05'`.
  - `bakeDayOf({deliveryDate:'2026-12-01', mixingDay:'2026-12-04'}) === '2026-12-01'`.
  - `bakeDayOf({deliveryDate:null}) === null`.
  - Ordering by `asc(asapFirst), asc(orders.id)` over {O1, O3} gives [O3, O1].
  - The script prints `ok`.
- [ ] **Step 3:** Run `zsh $H/run.sh $H/t1-bakeday.ts`. It is expected to FAIL, because the columns and exports don't exist yet.
- [ ] **Step 4: Implement the migration and the helpers.**
  - `0041_asap_mixing_day.sql`:
    - starts with a leading `--` comment explaining its purpose;
    - adds the three `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS …` statements: `"mixing_day" date`, `"mixing_answered_by" integer REFERENCES "users"("id") ON DELETE SET NULL`, and `"mixing_answered_at" timestamp with time zone`;
    - separates the statements with `--> statement-breakpoint`.
  - The journal entry is `{ "idx": 41, "version": "7", "when": 1794500000000, "tag": "0041_asap_mixing_day", "breakpoints": true }`.
  - Add the schema fields and the helpers above, with doc comments in the file's style.
- [ ] **Step 5:** Run the test, then tsc and eslint. All must pass.
- [ ] **Step 6:** Commit with `git add drizzle/0041_asap_mixing_day.sql drizzle/meta/_journal.json src/db/schema.ts src/lib/asap.ts` and the message `feat(asap): mixing day columns and one baking-day rule`.

### Task 2: Rest days and the prep-reminder slots

**Files:**
- Create: `src/lib/rest-days.ts`
- Modify: `src/lib/prep-reminder.ts`, `src/app/api/cron/prep-reminder/route.ts`
- Test: `$H/t2-rest.ts`

**Interfaces:**
- Consumes: `readShabbatTimes(groupId)` and `StoredShabbatTimes` (`blocks[].eve`, `blocks[].last`, `through`) from `src/lib/shabbat-times.ts` and `src/lib/shabbat-view.ts`.
- Produces, in `src/lib/rest-days.ts`:
  - `restDaysFrom(times: StoredShabbatTimes | null, from: string, to: string): Set<string>`. It is pure.
    - For each block, the days `eve+1 .. last` are rest days.
    - Days after `times.through` (or every day when `times` is null) fall back to "a Saturday is a rest day".
  - `restDays(groupId: number, from: string, to: string): Promise<Set<string>>`. It logs `[rest-days]` once with `console.warn` when it falls back because nothing is stored.
  - `mixingDayAllowed(day: string, rest: Set<string>): boolean`, which is `!rest.has(addDaysStr(day, 1))`.
  - `mixingAnswersToday(today: string, rest: Set<string>): { mix: boolean; bake: boolean }`, which is `{ mix: mixingDayAllowed(today), bake: mixingDayAllowed(addDaysStr(today, -1)) }`.
- Changes, in `src/lib/prep-reminder.ts`:
  - `prepSlotSends(today: string, hour: number, rest: Set<string>): boolean`. Before 12:00 it is `!rest.has(today)`; from 12:00 it is `rest.has(today) && !rest.has(addDaysStr(today, 1))`.

- [ ] **Step 1: Write `$H/t2-rest.ts` (failing).** It is pure, with no DB needed, and uses fixture `StoredShabbatTimes`.
  - **A plain week (eve Fri 2026-12-04, last Sat 12-05, through 12-04):**
    - `restDaysFrom` over 11-29..12-12 = {12-05, 12-12}. 12-12 comes from the fallback after `through`.
    - `prepSlotSends` is true at 06 on Sun 11-29 through Fri 12-04, false at 06 on Sat 12-05, true at 20 on Sat 12-05, and false at 20 on Fri 12-04 and on Wed 12-02.
  - **A weekday Yom Tov (eve Tue 2026-10-06, last Wed 10-07):** 06 on Wed is false; 20 on Wed is true; 06 on Thu is true. `mixingAnswersToday('2026-10-06')` = `{mix:false, bake:true}`, and on Wed 10-07 it is `{mix:true, bake:false}`.
  - **A Shabbat followed by Yom Tov (eve Fri 2026-10-02, last Sun 10-04):** 20 on Sat 10-03 is false; 06 on Sun is false; 20 on Sun is true; `mixingAnswersToday('2026-10-03')` = `{mix:false, bake:false}`.
  - **Null times:** the rest days are only the Saturdays.
- [ ] **Step 2:** Run it. It is expected to FAIL.
- [ ] **Step 3: Implement `rest-days.ts` and the new `prepSlotSends`.**
  - In the cron route, the slot decision moves into the per-group loop: `restDays(group.id, today, addDaysStr(today, 1))`, then `prepSlotSends(today, hour, rest)`.
  - A group not in its slot counts in a new `stats.offSlot` and is logged.
  - The early global return goes. The header comment is updated to say the slots follow rest days (Yom Tov treated as Shabbat).
- [ ] **Step 4:** Run the test, tsc and eslint.
- [ ] **Step 5:** Commit with the message `feat(prep-reminder): rest days from famcal decide the slots (Yom Tov as Shabbat)`.

### Task 3: The schedule check, and clearing the answer on edit

**Files:**
- Create: `src/lib/order-schedule.ts`
- Modify: `src/app/api/orders/route.ts` (POST), `src/app/api/orders/[id]/route.ts` (GET select, PATCH)
- Test: `$H/t3-schedule.ts` (run with `run-route.sh`, which uses the api-utils stub)

**Interfaces:**
- Produces:
  - `checkOrderSchedule(s: { deliveryType: string; deliveryDate: string | null; isRecurring: boolean }): { ok: true } | { ok: false; code: 'date_required' | 'asap_not_recurring' }`.
    - A non-asap order without a valid `yyyy-MM-dd` date gives `date_required`.
    - An asap order with `isRecurring` gives `asap_not_recurring`.
  - The GET and PATCH order JSON gains `mixingDay: string | null`, `mixingAnsweredBy: string | null` (the user's name, through a left join on `users`) and `mixingAnsweredAt: string | null`.

- [ ] **Step 1: Write `t3-schedule.ts` (failing).**
  - **Pure checks:**
    - `{specific_date, null, false}` gives date_required.
    - `{specific_date, '2026-13-40', false}` gives date_required.
    - `{asap, null, true}` gives asap_not_recurring.
    - `{asap, null, false}` is ok.
    - `{shabbat, '2026-12-04', true}` is ok.
  - **Through the PATCH route on PGlite:**
    1. An asap order with mixing day set, saved again as asap, keeps all three columns.
    2. Changed to `specific_date` with a date, all three are null.
    3. Changed back to asap, it is unanswered.
    4. A PATCH with `{deliveryDate: ''}` on a `specific_date` order answers 400 and leaves the row unchanged.
    5. A PATCH `{deliveryType:'asap'}` on a recurring weekly order stores `is_recurring = false`.
    6. A PATCH `{deliveryType:'asap', isRecurring:true}` answers 400.
  - **Through POST:** a `specific_date` order with no date answers 400 and leaves no `orders` row. A claimed draft stays unclaimed.
- [ ] **Step 2:** Run it. It is expected to FAIL.
- [ ] **Step 3: Implement.**
  - **POST:** run the check after `resolveDeliveryDate` and before `claimDraft`, on `{deliveryType, resolvedDate, isRecurring ?? false}`.
  - **PATCH:**
    - Compute the effective type, date and isRecurring from the stored row plus the body, then run the check.
    - When switching to asap, set `isRecurring = false` unless the body asked for `true`. Asking for `true` with asap gets 400.
    - When the effective order is not (asap and undated), add `mixingDay: null, mixingAnsweredBy: null, mixingAnsweredAt: null` to `updateData`.
    - After the update, if the type or date changed, `await refreshOrderButtonsAfterResponse([id])`.
  - Error text follows each route's existing `errorResponse` style.
- [ ] **Step 4:** Run the test, tsc and eslint.
- [ ] **Step 5:** Commit with the message `feat(orders): server checks dates and refuses weekly בהקדם; edits clear a stale mixing day`.

### Task 4: One answer write path, and the status change answering it

**Files:**
- Create: `src/lib/asap-mixing.ts`
- Modify: `src/lib/notifications.ts` (the note), `src/lib/order-status.ts`, `src/app/api/bot/route.ts` (pass the actor to `transitionOrderStatus`), `src/app/api/orders/[id]/status/route.ts` (pass the actor), `src/lib/i18n.ts`
- Test: `$H/t4-answer.ts`

**Interfaces:**
- Consumes: `restDays`, `mixingAnswersToday`, `mixingDayAllowed` (Task 2); the Task 1 columns.
- Produces:
  - `type MixingAnswer = 'mix' | 'bake' | 'clear' | string` (a picked `yyyy-MM-dd`);
  - `MIXING_PICK_DAYS = 30`;
  - `answerMixingDay(input: { groupId: number; orderId: number; answer: MixingAnswer; userId: number; source: 'bot' | 'app' }): Promise<MixingResult>`;
  - `type MixingResult = { ok: true; order: OrderRow; mixingDay: string | null; confirmed: boolean } | { ok: false; status: 400 | 404 | 409 | 422; code: 'bad_answer' | 'not_found' | 'not_asap' | 'already_answered' | 'not_answered' | 'rest_day' | 'out_of_range'; answeredByName?: string | null; mixingDay?: string | null }`;
  - `forbiddenMixingDays(groupId: number, today: string): Promise<string[]>`, the days from yesterday to today+30 that the rule forbids;
  - in `notifications.ts`:
    - `notifyMixingAnswered(groupId: number, n: { orderId: number; customerName: string; byName: string; mixingDay: string | null; confirmed: boolean; excludeUserId: number })`. A null `mixingDay` means the answer was cleared;
    - the exported pure `mixingAnsweredText(n, lang): string`;
    - the exported `mixingNoteChats(groupId: number, excludeUserId: number): Promise<string[]>`, which is the owner and managers minus that user's chat;
  - `transitionOrderStatus(order, newStatus, opts: { notifyCustomer?; holdPrepayment?; actorUserId?: number })`.

- [ ] **Step 1: Write `t4-answer.ts` (failing).** It runs on PGlite with `DISABLE_OUTBOUND=1`. The note is checked through `mixingAnsweredText`, and its recipients through `mixingNoteChats`. A group without stored Shabbat times uses the Saturday fallback. Pin the day by choosing fixture dates relative to `todayStr()`, and skip the Friday/Saturday-specific assertions on days where they don't apply, saying so in the output.
  - `'mix'` on an unanswered asap order sets `mixing_day = today`, `answered_by = user` and `answered_at` not null.
  - `'bake'` sets `mixing_day = yesterday`.
  - A second `'mix'` gives 409 `already_answered` with `answeredByName` and no change.
  - `'clear'` nulls all three; a second `'clear'` gives 409 `not_answered`.
  - A picked date replaces an existing answer.
  - A picked date of today+31 or today−2 gives 422 `out_of_range`. A malformed date gives 400 `bad_answer`.
  - A pending order becomes `confirmed` with `confirmed: true`. Clear leaves it confirmed.
  - An order of another group gives 404. A dated or delivered order gives 409 `not_asap`.
  - The rule: with the rest set containing tomorrow, `'mix'` gives 422 `rest_day`. Use `mixingAnswersToday` directly for the weekday-independent check, plus one end-to-end case through a stored `shabbat_times` row whose block makes tomorrow a rest day.
  - **The status change:**
    - `transitionOrderStatus(unansweredAsap, 'ready', {actorUserId})` sets `mixing_day = yesterday` and `answered_by = actor`.
    - On an answered order, the mixing day is unchanged.
    - On a dated order, nothing is set.
    - `'baking'` sets it too.
  - **The note:**
    - `mixingAnsweredText` names the person, the customer, `#id` and the baking day, and says "approved" only when `confirmed`.
    - A cleared answer reads as cleared.
    - When the actor is the owner and there are no managers, `mixingNoteChats` is empty. When the actor is a baker, it is the owner's chat.
- [ ] **Step 2:** Run it. It is expected to FAIL.
- [ ] **Step 3: Implement.**
  - **The validity rule:** `'mix'` is today, `'bake'` is yesterday, a picked date must be in [yesterday, today+30] and pass `mixingDayAllowed`. `'clear'` has no rule.
  - **The guarded UPDATE:** `where id, group_id, delivery_type='asap', delivery_date is null, status not in (delivered, cancelled)`, plus `mixing_day is null` for mix/bake or `mixing_day is not null` for clear. It also sets `order_status = case when 'pending' then 'confirmed' else status end` (except on clear) and `updated_at = now()`, with `returning`.
  - **When 0 rows change,** re-read the order to choose the code (404 / not_asap / already_answered / not_answered), and on `already_answered` fill in `answeredByName`.
  - **After a success:** log `[asap-mixing] order <id> <answer> by user <id> via <source>`; await `notifyMixingAnswered` inside try/catch with a log, on every answer including clear; then `await refreshOrderButtonsAfterResponse([orderId])`.
  - **The note's recipients** are `getRecipientsByRole(groupId, ['manager'])` minus the chat of `excludeUserId`, found through `users.telegram_id`.
  - **In `transitionOrderStatus`:** when `newStatus` is `baking` or `ready` and the order is an unanswered undated asap order, the same `.set()` also writes `mixingDay: addDaysStr(todayStr(), -1)`, `mixingAnsweredBy: opts.actorUserId ?? null` and `mixingAnsweredAt: new Date()`.
  - **The callers:** the bot passes `access.user.id`; the status route passes `auth.dbUser.id`.
  - **The i18n keys** (native Hebrew) cover: the note, "approved", and the 409/422 messages (`mixing.already_answered`, `mixing.rest_day_mix`, `mixing.rest_day_bake`, `mixing.out_of_range`).
- [ ] **Step 4:** Run the test, tsc and eslint.
- [ ] **Step 5:** Commit with the message `feat(asap): one write path for the mixing day; marking baking or ready answers it`.

### Task 5: Order buttons for the question, and the bot tap

**Files:**
- Modify: `src/lib/order-buttons.ts`, `src/app/api/bot/route.ts`, `src/lib/day-digest.ts` (extract `bakeForOrders`), `src/lib/notifications.ts` (the reply text), `src/lib/i18n.ts`
- Test: `$H/t5-bot.ts`, modelled on `$H/buttons-ref/` (a grammy transformer stub, `globalThis.fetch` throwing, taps through `POST` of the bot route)

**Interfaces:**
- Consumes: `answerMixingDay` (Task 4).
- Produces:
  - `OrderButtonAction = 'confirm' | 'deliver' | 'pay' | 'mix' | 'bake'`;
  - `orderButtonData('mix', id) === 'order_asap:<id>:mix'`, and `'bake'` likewise;
  - `parseOrderButton` accepts `order_asap`;
  - `type ButtonOrderState = { status: string; paid: boolean; deliveryType: string; deliveryDate: string | null; mixingDay: string | null }`;
  - `orderButtonApplies(action, order: ButtonOrderState)`. Mix and bake apply while the order is asap, undated, not delivered or cancelled, and has `mixingDay === null`;
  - `bakeForOrders(groupId: number, rows: { id: number; customerName: string }[]): Promise<{ lines: BakeLine[]; prep: PrepLine[] } | null>`. `prepBake` calls it;
  - `mixingReplyText(kind: 'mix' | 'bake', bake: { lines: BakeLine[]; prep: PrepLine[] }, recipeBlock: string, lang): string`.

- [ ] **Step 1: Write `t5-bot.ts` (failing).**
  - **Pure checks:**
    - data and parse round-trip;
    - `parseOrderButton('order_asap:5:mix')` gives `{action:'mix', orderId:5}`, and `'order_asap:5:other'` gives null;
    - an applies table across status × type × date × mixingDay.
  - **Bot taps through the route on PGlite:**
    1. A baker taps mix: the DB is answered; `answerCallbackQuery` was called with the "נרשם" toast; one `sendMessage` reply goes to the tapper's chat with the recipe/prep text; a note goes to the owner's chat; `editMessageReplyMarkup` drops that order's row from a recorded two-order message and keeps the other row.
    2. A second tap on the same order answers "כבר נענה" and makes no change.
    3. A driver gets refused.
    4. A tap after the order was given a date answers "already updated", and the row comes off.
    5. An unknown user still gets `answerCallbackQuery`.
  - **Regression:** the existing אשר tap still confirms.
- [ ] **Step 2:** Run it. It is expected to FAIL.
- [ ] **Step 3: Implement.**
  - **In `order-buttons.ts`:** extend `ButtonRow` and its select in `refreshOrderButtons` with the order's `deliveryType`, `deliveryDate` and `mixingDay`. Update the existing bot callers, which pass the order row.
  - **The new handler** is `bot.callbackQuery(/^order_asap:(\d+):(mix|bake)$/)`:
    - `resolveBotOrderAccess`; with no access, answer the query with `t('bot.status_change_failed')` and return;
    - refuse drivers;
    - check `pressedTracking`;
    - check `orderButtonApplies`, and if it no longer applies, reply with the "already updated" toast, refresh, and remove the pressed button when untracked;
    - call `answerMixingDay({source:'bot'})`;
    - toast the result (the 409/422 texts come from Task 4's keys);
    - then reply to the tapper with `mixingReplyText`, using `bakeForOrders` and `buildRecipeBlockForOrders([orderId])`, inside try/catch with a log.
- [ ] **Step 4:** Run the test, tsc and eslint.
- [ ] **Step 5:** Commit with the message `feat(bot): לישה/אפייה buttons answer a בהקדם order, kept in step on every copy`.

### Task 6: The question message

**Files:**
- Create: `src/lib/asap-question.ts`
- Modify: `src/lib/notifications.ts`, `src/app/api/cron/prep-reminder/route.ts`, `src/app/api/orders/route.ts` (new-order row), `src/app/api/orders/[id]/route.ts` (edit into asap), `src/lib/i18n.ts`
- Test: `$H/t6-question.ts`

**Interfaces:**
- Consumes: `orderButtonData` (Task 5); `restDays` and `mixingAnswersToday` (Task 2); `unansweredAsap` (Task 1).
- Produces:
  - `type AsapQuestionOrder = { id: number; customerName: string; itemsSummary: string; pending: boolean }`;
  - `asapQuestionMessage(orders: AsapQuestionOrder[], allowed: { mix: boolean; bake: boolean }, lang): { text: string; keyboard: InlineKeyboard } | null`. It is pure, and null when the list is empty or nothing is allowed;
  - `unansweredForQuestion(groupId: number): Promise<AsapQuestionOrder[]>`, ordered by id;
  - `askAsapQuestion(groupId: number, today: string, onlyOrderIds?: number[]): Promise<{ asked: number; sent: number; failed: number }>`;
  - `notifyNewOrder`'s order param gains `asapAsk?: { mix: boolean; bake: boolean }`.

- [ ] **Step 1: Write `t6-question.ts` (failing).**
  - **Pure checks:**
    - Two orders with both allowed: two rows of two buttons, labelled `לישה · <name>` / `אפייה · <name>`, with callback data from `orderButtonData`.
    - One order: the labels are `לישה היום` / `אפייה היום`.
    - With `{mix:false, bake:true}`, each row has one button.
    - Same clipped names: both labels gain `#id`.
    - Twelve orders: ten rows, and the text ends with the "ועוד 2" key.
    - A pending order's line carries the awaiting-approval mark.
    - `{mix:false, bake:false}` gives null.
  - **On PGlite with `DISABLE_OUTBOUND=1`:**
    - `unansweredForQuestion` excludes answered, dated, delivered and other-group orders.
    - `askAsapQuestion` on a group with none returns `asked: 0`.
    - `notifyNewOrder` with `asapAsk` builds a keyboard of אשר plus the asap row, which `recordOrderButtons` accepts. Assert through the exported builder.
- [ ] **Step 2:** Run it. It is expected to FAIL.
- [ ] **Step 3: Implement.**
  - **The cron:** in each group's slot, a separate try/catch runs `askAsapQuestion(group.id, today)` before `prepBake`, independent of its early skip. Stats gain `asked` and `askFailed`.
  - **POST:** for an asap order, pass `asapAsk: mixingAnswersToday(todayStr(), await restDays(groupId, yesterday, tomorrow))` into `notifyNewOrder`. A failed rest-day read is logged and sends the message without the row.
  - **PATCH:** when the stored type wasn't asap and the effective one is, call `askAsapQuestion(groupId, todayStr(), [id])` after the update, with errors logged.
  - **The i18n keys** cover: the title, the button labels, the key line explaining the buttons, the awaiting-approval mark, and "ועוד {n}".
- [ ] **Step 4:** Run the test, tsc and eslint.
- [ ] **Step 5:** Commit with the message `feat(asap): ask the bakers לישה or אפייה at the prep times and on a new order`.

### Task 7: Telegram day texts and the attention rules

**Files:**
- Modify: `src/lib/day-digest.ts` (`morningBake`, `todayDigestText`, `weekDigestText`, `prepBake`, `loadOpenUndated`), `src/lib/order-attention.ts`, `src/lib/order-nudges.ts`, `src/lib/notifications.ts` (`notifyOverdueOrders`, `sendMorningSummary` doc)
- Test: `$H/t7-digest.ts`

**Interfaces:**
- Consumes: `bakesOn`, `bakeDayText`, `unansweredAsap`, `asapFirst` (Task 1).
- Produces:
  - `overdue(today)`, which is open and `bakeDay < today`;
  - `awaitingApproval(today)`, which is pending and (`bakeDay is null` or `bakeDay >= today`);
  - the day texts no longer read `getOrderDisplay().asapInToday`.

- [ ] **Step 1: Write `t7-digest.ts` (failing).**
  - Fixture: today T; dated T; answered asap baking T; answered asap baking T+1; unanswered asap; answered asap baking T−1, still open and pending.
  - **`morningBake(group, T)`:** today's lines hold the dated order and the answered-T order; the asap list holds only the unanswered one; the recipe block covers the today ids.
  - **`todayDigestText`:** the answered-T line carries ` · בהקדם`; the unanswered one sits under the בהקדם block.
  - **`weekDigestText`:** the T+1 answered order is in T+1's bucket.
  - **`prepBake(group, T+1)`:** includes the T+1 answered order.
  - **The attention rules:** `overdue(T)` = {T−1 answered}; `awaitingApproval(T)` excludes it but includes the unanswered pending one; the two sets are disjoint.
  - **The overdue nudge** sorts by baking day and labels the T−1 order with its weekday and the בהקדם tag.
- [ ] **Step 2:** Run it. It is expected to FAIL.
- [ ] **Step 3: Implement.**
  - Replace `todayCondition(today, asapInToday)` with `bakesOn(today)`, and the dated `eq(deliveryDate, day)` with `bakesOn(day)`.
  - `loadOpenUndated` uses `unansweredAsap()`.
  - Order today's rows `asc(asapFirst), asc(id)`.
  - Tag answered rows with the existing ` · בהקדם` suffix in /today, /week and the morning lines.
  - Update `order-attention.ts`'s header and doc comments.
  - The prep-reminder doc line saying "undated orders are left to the morning message" goes.
- [ ] **Step 4:** Run the test, tsc and eslint.
- [ ] **Step 5:** Commit with the message `feat(asap): day texts, prep reminder and overdue follow the baking day`.

### Task 8: Kitchen screen, printed sheet and baker tab

**Files:**
- Modify: `src/lib/print-sheet.ts`, `src/components/print/SheetParts.tsx`, `src/app/print/orders/sheet-css.ts`, `src/app/kitchen/kitchen-css.ts`, `src/lib/kitchen-sheet.ts`, `src/components/kitchen/KitchenSheets.tsx`, `src/app/print/orders/page.tsx`, `src/app/api/baker/route.ts`, `src/app/miniapp/baker/page.tsx`, `src/lib/i18n.ts`
- Test: `$H/t8-kitchen.ts`, plus fixture screenshots in `$H/shots/`

**Interfaces:**
- Consumes: `bakesOn`, `unansweredAsap`, `asapFirst` (Task 1).
- Produces:
  - `buildPrintSheet(groupId, date, opts: { unansweredOnly?: boolean } = {})`. `withUndated` and `undatedOnly` are gone;
  - `PrintOrder.isAsap: boolean`, which is `delivery_type = 'asap'`;
  - `relativeDayLabel(date: string, today: string): string`, giving היום / מחר / מחרתיים / `בעוד {n} ימים`.
  - The i18n keys are `kitchen.day_after` = "מחרתיים", `kitchen.in_days` = "בעוד {n} ימים", `kitchen.asap_unset` = "עוד לא נקבע מתי" and `kitchen.nothing_coming` = "אין הזמנות בקרוב". `kitchen.no_orders_today` is removed. `baker.asap_hint` is reworded to say no day has been set yet.

- [ ] **Step 1: Write `t8-kitchen.ts` (failing).**
  - **`loadKitchenData` cards:**
    - Only an unanswered order and a T+3 dated one: the cards are [asap, T+3], with no today card, and T+3's title starts "בעוד 3 ימים · ".
    - An answered order baking T and a dated T order: the T card lists the answered order first, `isAsap: true`, and its id is in `sheet.recipes` and `steps`.
    - Nothing at all: `days` is empty.
    - Titles at T, T+1, T+2 and T+4 start היום / מחר / מחרתיים / בעוד 4 ימים.
    - An answered order baking T−1 (overdue) is on no card, and `overdue` is 1.
  - **`buildPrintSheet`:** the `active` view orders unanswered first, then by baking day.
  - **`/api/baker`:** for T, `byType` includes the answered order; `asap` lists only the unanswered one; for T+1, `asap` is empty.
- [ ] **Step 2:** Run it. It is expected to FAIL.
- [ ] **Step 3: Implement.**
  - **The kitchen cards:**
    - Card dates come from `selectDistinct(bakeDayText)` where `bakeDay >= today` and the order isn't cancelled, ordered by the same expression. Today is no longer forced in.
    - The asap card is `buildPrintSheet(groupId, null, {unansweredOnly:true})`.
    - Day titles use `relativeDayLabel(date, today) + ' · ' + headingFor(date)`.
  - **In `KitchenSheets.tsx`:**
    - the asap card shows the `kitchen.asap_unset` line under its header;
    - empty `days` shows one `.empty` line with `kitchen.nothing_coming`;
    - the empty-today branch goes.
  - **The badge:**
    - `OrderBlock` shows it when `order.isAsap`, a span with `t('delivery.asap')` and the classes `.asap-badge` / `.asap-order` styled in `sheet-css.ts` and `kitchen-css.ts`, using the existing `--stamp`/`--on-stamp` tokens in light and dark.
    - The meta-line word "בהקדם" is dropped for `isAsap` rows on dated cards.
    - Invoke the frontend-design skill for the badge.
  - **The print page:**
    - drop `getOrderDisplay`;
    - the today view keeps an `unansweredOnly` sheet first, with the `kitchen.asap_unset` line;
    - the active-view sort is `asc(unanswered first), coalesce(bakeDay, israelDay(created_at)), id`;
    - fix the stale comment.
  - **The baker route:** the WHERE becomes `bakesOn(date)` and not cancelled; `asap` comes from `unansweredAsap()` and only when `date === today`.
  - **Screenshots:**
    - Render the `KitchenSheets` fixture (unanswered card, answered badge, relative titles, empty state) with the real CSS at 390px, light and dark, following `$H/tsconfig.t3.json` and the 2026-11-29 approach.
    - Save them to `$H/shots/` and look at them.
- [ ] **Step 4:** Run the test, tsc and eslint.
- [ ] **Step 5:** Commit with the message `feat(kitchen): answered בהקדם orders join their baking day with a badge; relative day titles`.

### Task 9: Mini-app lists, deliveries, and the order screen's picker

**Files:**
- Create: `src/app/api/orders/[id]/mixing/route.ts`
- Modify: `src/lib/order-grouping.ts`, `src/lib/ready-deliveries.ts`, `src/app/api/orders/route.ts` (list select and sort), `src/app/api/dashboard/route.ts`, `src/app/api/deliveries/route.ts`, `src/app/api/orders/[id]/route.ts` (GET adds `mixingForbidden`), `src/components/ui/DatePicker.tsx`, `src/app/miniapp/page.tsx`, `src/app/miniapp/orders/page.tsx`, `src/app/miniapp/customers/[id]/page.tsx`, `src/app/miniapp/deliveries/page.tsx`, `src/app/miniapp/orders/[id]/page.tsx`, `src/lib/i18n.ts`
- Test: `$H/t9-lists.ts` (pure grouping, plus PGlite for the routes, through `run-route.sh`), plus screenshots of the order-screen row

**Interfaces:**
- Consumes: `bakeDayOf`, `bakesOn`, `unansweredAsap` (Task 1); `answerMixingDay`, `forbiddenMixingDays`, `MIXING_PICK_DAYS` (Task 4).
- Produces:
  - `GroupingOptions = { today: string; order: 'soonest' | 'latest' }`, with `asapInToday` gone;
  - `DatedOrder.mixingDay?: string | null`;
  - `notReadyTodayWhere(groupId: number, today: string): SQL`;
  - `DatePicker` gains `max?: string` and `disabled?: string[]`, both `yyyy-MM-dd`;
  - `POST /api/orders/[id]/mixing` with body `{ answer: string }`. The answer is a `yyyy-MM-dd` date or `'clear'`; `'mix'` and `'bake'` are bot-only. It responds with the order JSON on success, or `{ error, code }` with the result's status. Drivers get 403.
  - The GET order JSON adds `mixingForbidden: string[]` (empty unless the order is an open, undated בהקדם order).

- [ ] **Step 1: Write `t9-lists.ts` (failing).**
  - **Grouping:**
    - An answered open order with no date and a mixing day of T−1 lands in group T, and `rowItemsLine` prefixes `בהקדם · `.
    - An unanswered one lands in the `__asap__` group.
    - A closed undated order stays in `__asap__`.
    - The `latest` order still works.
  - **`notReadyTodayWhere(g, T)`:** includes an answered asap delivery baking T and excludes an unanswered one.
  - **The mixing route:**
    - a picked date saves and returns `mixingDay`;
    - `'clear'` clears;
    - a driver gets 403;
    - a forbidden day gets 422 with its code.
  - **GET:** `mixingForbidden` includes a Friday within range when no times are stored.
- [ ] **Step 2:** Run it. It is expected to FAIL.
- [ ] **Step 3: Implement.**
  - **Grouping:** `groupByDeliveryDate` buckets an open order by `o.deliveryDate ?? bakeDayOf(o)`. Unanswered open undated orders and closed undated orders go to the asap group. The merge branch goes.
  - **The APIs:**
    - Select `mixingDay` (`::text`) in the orders list, dashboard and deliveries.
    - The open-only list sorts by `bakeDay` nulls last, then id; the history sort uses `coalesce(bakeDay, israelDay(created_at))`.
    - Dashboard: today is `bakesOn(today)`; the asap section is `unansweredAsap()`; upcoming is `bakeDay` between tomorrow and the week's end.
    - Deliveries: the ready list is grouped by baking day.
  - **The pages:** drop `asapInToday` from the API responses and from the pages' state.
  - **The order screen:**
    - A "יום לישה" row under the delivery row, shown for open, undated asap orders.
    - It shows "עוד לא נקבע" or "<mixing weekday date> · אפייה <baking weekday date> · <name>".
    - For `canEdit`, it has a `DatePicker` with `min = yesterday`, `max = today+MIXING_PICK_DAYS` and `disabled = mixingForbidden`, which saves on change, plus an X button that clears.
    - On an error, the screen shows the i18n text for the response's `code` (the Task 4 keys) through the toast, and the order reloads.
    - Drivers see the row read-only.
  - **`DatePicker`:** pass `max` and `disabled` to react-day-picker's `disabled` matchers.
  - **Screenshots:** a fixture render of the row (unanswered, answered, drivers) at 390px, in light and dark.
- [ ] **Step 4:** Run the test, tsc and eslint.
- [ ] **Step 5:** Commit with the message `feat(miniapp): lists group by baking day; mixing-day picker on the order screen`.

### Task 10: Remove the switch, then docs

**Files:**
- Modify:
  - code: `src/db/schema.ts` (the `asapInToday` field goes; the column stays in the DB), `src/lib/asap.ts` (`OrderDisplay`, `getOrderDisplay` → `kitchenShowRecipe` only; delete `todayCondition` and `undatedFirst` if unused), `src/app/api/groups/[id]/route.ts`, `src/app/miniapp/settings/page.tsx` (the בהקדם placement section goes), `src/lib/i18n.ts` (`settings.asap_title`, `settings.asap_in_today` and `settings.asap_hint` go);
  - docs: `AGENTS.md` (the בהקדם, prep-reminder and kitchen-screen bullets), `docs/superpowers/specs/2026-11-04-asap-placement-design.md` (a "Superseded by 2026-12-01-asap-mixing-day-design.md" line), `docs/superpowers/specs/2026-11-18-prep-reminder-design.md` (a dated addendum: baking day, rest-day slots, the question), `docs/superpowers/specs/2026-11-24-second-business-readiness.md` (drop the switch from the settings list).
- Test: `grep -rn "asapInToday\|asap_in_today\|todayCondition" src` finds nothing. Run every earlier `t*.ts` again.

- [ ] **Step 1:** Remove the code. Run `npx tsc --noEmit` and fix every reference it reports.
- [ ] **Step 2:** Write the docs. The new AGENTS.md בהקדם bullet names:
  - `src/lib/asap.ts` (`bakeDay`, `bakesOn`, `unansweredAsap`, `bakeDayOf`);
  - `src/lib/asap-mixing.ts` (the one write path);
  - `src/lib/rest-days.ts`;
  - `src/lib/asap-question.ts`;
  - the spec path.

  Also note that `groups.asap_in_today` is unused and due to be dropped along with `groups.starter_*`.
- [ ] **Step 3:** Run the grep (expected: no matches), every `t1`–`t9` script (each prints `ok`), tsc, `npx eslint` on all changed files, and `zsh $H/build.sh` (expected: "Compiled successfully" and no errors).
- [ ] **Step 4:** Commit with the message `refactor: remove the בהקדם placement switch; docs for the mixing day`.
