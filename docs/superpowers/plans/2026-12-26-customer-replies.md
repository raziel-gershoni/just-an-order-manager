# Customer replies from the bakery number Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff answer a customer's WhatsApp message by replying to its Telegram forward. Customer templates invite replies and say where to pay. The weekly invitations go out from the customer list.

**Architecture:**
- Forwards record each Telegram message they send (`wa_forward_copies`).
- A bot handler ahead of the order-draft handlers turns a staff reply to one of them into a WhatsApp text, logs it (`wa_replies`) and reports the result in Telegram. A failure Meta reports later comes back the same way.
- Template choice for the two total-bearing messages is one function in `src/lib/customer-whatsapp.ts`.
- The parked manual send is revived with fixed templates.

**Tech Stack:** Next.js 16 route handlers, Drizzle on Neon (Postgres), grammy, WhatsApp Cloud API (Graph v26.0).

**Spec:** `docs/superpowers/specs/2026-12-26-customer-replies-design.md`

## Global Constraints

**Template names**, exactly:
- `order_received_v3`
- `order_ready_pickup_v2`
- `order_ready_delivery_v2`
- `order_cancelled_v2`
- `order_recurring_reminder_v3`
- `order_recurring_reminder_paid`
- `order_invite_shabbat`
- `order_invite_week`
- Fallbacks while `groups.payment_phone` is empty: `order_received_v2`, `order_recurring_reminder_v2`.

**Slots**, in order:
- received v3: items, total, payment number.
- reminder v3: day, items, total, payment number.
- reminder paid and v2: day, items, total.
- received v2: items, total.
- Every other template has no slots.

**Invitations** are sent with `{ marketing: true }`. Every other customer template goes on plain `/messages`.

**Rules:**
- No real phone numbers or names in code, tests, docs or commits. Use `050-1234567` and `972500000001` style fakes.
- Every user-facing string goes in `src/lib/i18n.ts`, in native Hebrew, plus the English entry the file keeps.
- Every caught error is logged with a `[tag]`. No empty catches.
- Never touch the prod DB. Never run `pnpm build`, `db:*`, drizzle-kit, `scripts/migrate.ts` or `scripts/provision-schedules.ts`. Tests never reach Telegram or Meta.
- The migration is hand-written: `drizzle/0045_customer_replies.sql`, plus the `_journal.json` entry (idx 45, `when` greater than 1797900000000). The `src/db/schema.ts` tables mirror it.

## Review Focus

1. **HTML in staff text.** A staff reply holding `<`, `&` or `>` must reach the customer as typed, and appear escaped in the copies sent to the other staff. Test: Task 4, `reply text with html`.
2. **Telegram re-delivering the same update** after a slow answer must not send the customer two messages. Test: Task 4, `duplicate update sends once`.
3. **A failed status that arrives twice** must tell the staff member once. Test: Task 4, `failed status twice notifies once`.
4. **A sender matched to customers in two groups.** A reply's copies go only to the replier's forward group. Test: Task 4, `copies stay in the forward's group`.
5. **Payment number** typed with spaces around it, or longer than 32 characters. It's trimmed, and over 32 is refused with 400. Test: Task 1, `payment phone trims and limits`.

---

### Task 0: Rebuild the offline harness (scratch only, no commit)

The scratchpad was wiped. Rebuild it from memory `reference_pglite_harness.md` in `$S/replies/`, where `S=/private/tmp/claude-501/-Users-razielgershoni-development-just-an-orders-manager/210db9cb-6ed2-48f7-ad91-469826ed584c/scratchpad`.

- [ ] Run `npm i @electric-sql/pglite` in `$S/replies`.
- [ ] Write `pgdb.ts` to apply every `drizzle/*.sql` in journal order. It is a drizzle pg-proxy `db` with `execute`, and `SET TIME ZONE 'UTC'`. It also exports `pg` (raw) for asserts.
- [ ] Add `tsconfig.json` with the paths from the memory note.
- [ ] Add `run.sh <test.ts>`. It runs the repo's tsx with the tsconfig, `TELEGRAM_BOT_TOKEN=123:fake`, `TELEGRAM_WEBHOOK_SECRET=s`, `WHATSAPP_TOKEN=t` and `WHATSAPP_PHONE_ID=999`.
- [ ] Add `fakeneon.cjs`, matching `api.test`.
- [ ] Add `build.sh`: `DATABASE_URL=postgresql://u:p@fake.test/db NODE_OPTIONS=--require=$S/replies/fakeneon.cjs npx next build`, run in the repo.
- [ ] Smoke test: `run.sh smoke.ts` applies all migrations and prints the count. Expected: `46 migrations` once Task 1 adds 0045, and `45` before it.

### Task 1: Schema, payment number, template choice

**Files:**
- Create: `drizzle/0045_customer_replies.sql`
- Modify: `drizzle/meta/_journal.json`, `src/db/schema.ts`
- Modify: `src/lib/customer-whatsapp.ts`
- Modify: `src/app/api/orders/route.ts:296-306`
- Modify: `src/app/api/cron/recurring-reminder/route.ts` (the select adds `paid: orders.paid`; the send)
- Modify: `src/app/api/groups/[id]/route.ts` (GET returns `paymentPhone`; PATCH accepts it under `canManage`, like `kitchenShowRecipe`)
- Create: `src/components/settings/PaymentPhoneCard.tsx`
- Modify: `src/app/miniapp/settings/page.tsx`, `src/lib/i18n.ts`
- Test: `$S/replies/t1-templates.ts`, `$S/replies/t1-group-route.ts`

**Interfaces:**
- Produces, in `customer-whatsapp.ts`:
  - `CUSTOMER_TEMPLATES` keys: `received`, `receivedNoPhone`, `readyPickup`, `readyDelivery`, `cancelled`, `recurringReminder`, `recurringReminderNoPhone`, `recurringReminderPaid`, `inviteShabbat`, `inviteWeekStart`.
  - `type TotalMessage = { kind: 'received'; items: string; total: string } | { kind: 'reminder'; day: string; items: string; total: string; paid: boolean }`
  - `totalMessageSend(msg: TotalMessage, paymentPhone: string | null): { template: string; params: string[] }`
  - `paymentPhoneOf(groupId: number): Promise<string | null>` returns trimmed, or null for empty.
- Produces, in `schema.ts`:
  - `groups.paymentPhone` (varchar 32, nullable).
  - `waForwardCopies`: id, chatId varchar(50), messageId int, groupId, inboundMessageId varchar(128), waPhone varchar(32) nullable, customerId nullable (FK set null on delete), senderLine text, createdAt. Unique (chatId, messageId); index on inboundMessageId.
  - `waReplies`: id, groupId, inboundMessageId, userId (FK users), chatId, tgMessageId int, toPhone varchar(32), text, waMessageId varchar(128) unique nullable, status varchar(16) (`sending` | `sent` | `refused` | `failed`), errorCode int nullable, createdAt. Unique (chatId, tgMessageId).

- [ ] **Step 1: Write the failing tests.**
  - `t1-templates.ts` asserts:
    - `totalMessageSend({kind:'received', items:'2 לחם', total:'₪84'}, '050-1234567')` deep-equals `{template:'order_received_v3', params:['2 לחם','₪84','050-1234567']}`.
    - The same with `null` gives `{template:'order_received_v2', params:['2 לחם','₪84']}`, and `console.warn` is called once.
    - A reminder with `paid:true` gives `order_recurring_reminder_paid` with 3 params, both with a phone and with null.
    - A reminder with `paid:false` and a phone gives `order_recurring_reminder_v3` with 4 params; with null, `order_recurring_reminder_v2` with 3.
  - `t1-group-route.ts` (auth stub per the memory note) asserts:
    - an owner's PATCH `{paymentPhone:'  050-1234567 '}` then GET returns `paymentPhone: '050-1234567'`;
    - `''` stores null;
    - 33 characters gives 400;
    - a baker gives 403.
- [ ] **Step 2: Run both.** Expected: FAIL (missing export or column).
- [ ] **Step 3: Implement.**
  - Migration: `ALTER TABLE groups ADD COLUMN payment_phone varchar(32)`, plus the two tables, split by `--> statement-breakpoint`.
  - Orders route: `const send = totalMessageSend({kind:'received', items: itemsSummary, total}, await paymentPhoneOf(groupId));` then `notifyCustomerWhatsApp(phones, send.template, send.params)`.
  - Cron: `totalMessageSend({kind:'reminder', day, items: summary, total, paid: c.paid}, phone)`, with the group's phone read once per group.
  - The warn reads `[customer-whatsapp] payment phone not set, sending <name>`.
  - Card: frontend-design skill, mirroring `KitchenScreenCard`. One `Input` (`inputMode="tel"`, `dir="ltr"` on the digits only, maxLength 32), a save button, a hint line, a toast through `friendlyError` on failure. Label "מספר לתשלום בביט ובפייבוקס"; hint "מופיע בהודעת ההזמנה החדשה ובתזכורת ההזמנה הקבועה".
- [ ] **Step 4: Run both.** Expected: PASS. `run.sh smoke.ts` prints `46 migrations`.
- [ ] **Step 5: Commit** `feat(whatsapp): payment number setting and the template choice for totals`.

### Task 2: Free-text WhatsApp send

**Files:** Modify `src/lib/whatsapp.ts`. Test: `$S/replies/t2-text.ts`.

**Interfaces:**
- Produces `type WhatsAppTextResult = { ok: true; messageId: string | null } | { ok: false; code: number | null; error: string }`.
- Produces `sendWhatsAppText(to: string, text: string): Promise<WhatsAppTextResult>`.
- It reuses `postToMeta('messages', …)`, `normalizePhoneNumber`, `outboundAllowed`/`logSuppressed` and `graphErrorCode`. A network throw is caught, logged and returned as `{ ok:false, code:null }`.

- [ ] **Step 1: Write the failing test.** With `globalThis.fetch` stubbed and outbound on:
  - `sendWhatsAppText('972500000001', 'שלום')` POSTs to `/v26.0/999/messages` with the body `{messaging_product:'whatsapp', to:'972500000001', type:'text', text:{body:'שלום', preview_url:false}}` and returns `{ok:true, messageId:'wamid.X'}` for the answer `{"messages":[{"id":"wamid.X"}]}`.
  - A 400 with the body `{"error":{"code":131047}}` returns `{ok:false, code:131047}`.
  - A throwing fetch returns `{ok:false, code:null}`.
  - With `DISABLE_OUTBOUND=1`, there's no fetch and the result is `{ok:false, code:null}`.
- [ ] **Step 2: Run.** Expected: FAIL (not exported).
- [ ] **Step 3: Implement** in `src/lib/whatsapp.ts`, next to `sendWhatsAppTemplate`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(whatsapp): free-text send for replies`.

### Task 3: Record forward copies

**Files:**
- Create `src/lib/wa-forward-copies.ts`.
- Modify `src/lib/notifications.ts` (`WhatsAppForward`, `deliverForward`, `notifyWhatsAppMessage`) and `src/lib/whatsapp-inbound-handler.ts`.
- Test: `$S/replies/t3-copies.ts`.

**Interfaces:**
- Produces `type ForwardCopy = { chatId: string; messageId: number; groupId: number; inboundMessageId: string; waPhone: string | null; customerId: number | null; senderLine: string }`.
- `recordForwardCopies(rows: ForwardCopy[]): Promise<void>` inserts, ignores conflicts, then prunes rows older than 30 days. It logs and swallows its own errors.
- `findForwardCopy(chatId: string, messageId: number): Promise<(ForwardCopy & { id: number }) | null>`
- `forwardCopyChats(inboundMessageId: string, groupId: number): Promise<string[]>` returns the distinct chat ids, ordered.
- `WhatsAppForward` gains `messageId: string`. `deliverForward` returns `Promise<number[]>`, the ids of every Telegram message it sent.

- [ ] **Step 1: Write the failing test.** Seed a group with an owner and a manager and one customer with the phone `972500000001`. Call `notifyWhatsAppMessage([{groupId, customers:[{id,name}]}], {messageId:'wamid.in1', sender:{phone:'972500000001', bsuid:null, name:'X'}, content:{kind:'text', text:'hi'}, file:null})` with the grammy api transformer returning ascending message ids. Assert:
  - two rows, one per chat, `waPhone='972500000001'`, `customerId` set, `senderLine` containing the customer's name;
  - with two matched customers, `customerId` is null;
  - with `phone:null`, `waPhone` is null;
  - a row with `created_at` 31 days old is gone after a record;
  - with the `wa_forward_copies` insert made to throw (hook), the call still resolves to `{sent:2}`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** In the handler, pass `item.messageId`. In `notifyWhatsAppMessage`, collect each delivered job's ids with its target, then call `recordForwardCopies` once after all sends. `senderLine` is the function already used by `planForward`.
- [ ] **Step 4: Run.** Expected: PASS. Re-run Task 2's and Task 1's tests: PASS.
- [ ] **Step 5: Commit** `feat(whatsapp): remember the Telegram copies of each forwarded message`.

### Task 4: Replies from Telegram and their failures

**Files:**
- Create `src/lib/wa-replies.ts`.
- Modify `src/lib/notifications.ts` (`notifyWhatsAppReplied`), `src/app/api/bot/route.ts` (handler before `bot.on('message:voice')`), `src/app/api/whatsapp/webhook/route.ts` (statuses loop) and `src/lib/i18n.ts`.
- Test: `$S/replies/t4-replies.ts`.

**Interfaces:**
- Consumes Task 2's `sendWhatsAppText` and Task 3's `findForwardCopy`, `forwardCopyChats` and `recordForwardCopies`.
- Produces, in `notifications.ts`: `notifyWhatsAppReplied(groupId: number, chatIds: string[], data: { replierName: string; senderLine: string; text: string }): Promise<{ chatId: string; messageId: number }[]>`. It runs `getRecipientsByRole(groupId, ['manager'])` filtered to `chatIds`, then `sendEach`, so the owner's copy gets the recipients line. The text is escaped.
- Produces, in `wa-replies.ts`:
  - `handleStaffReply(input: { chatId: string; fromTelegramId: string; messageId: number; replyToMessageId: number; text: string | null }): Promise<'handled' | 'pass'>`
  - `handleReplyStatus(status: InboundStatus): Promise<void>`
- Telegram notices go out through `getBot().api.sendMessage(chatId, text, { reply_parameters: { message_id } })`.

**Behaviour, in order, for `handleStaffReply`:**
1. No copy for `(chatId, replyToMessageId)`, or `fromTelegramId !== chatId`: `'pass'`.
2. The replier isn't an owner or manager of `copy.groupId`: log and `'pass'`.
3. `text === null`: notice `wa.reply_text_only`, `'handled'`.
4. `copy.waPhone === null`: notice `wa.reply_no_number`, `'handled'`.
5. Insert a `wa_replies` row with status `sending`. On a conflict on `(chatId, tgMessageId)`, log the duplicate and return `'handled'` without sending.
6. Call `sendWhatsAppText`. On ok, set `sent` and `waMessageId`, send notice `wa.reply_sent`, then `notifyWhatsAppReplied` to `forwardCopyChats(...)` minus `chatId`, and record those messages as copies with the same phone, customer and sender line. On refusal, set `refused` and `errorCode`, then send notice `wa.reply_window_closed` for 131047, or else `wa.reply_failed` with `{code}`.

**`handleReplyStatus`:** only for `status === 'failed'` with a messageId. It runs `UPDATE wa_replies SET status='failed', error_code=… WHERE wa_message_id=… AND status='sent' RETURNING`. If a row came back, it sends the same reason notice under that row's `tgMessageId`. Everything is caught and logged, and the webhook keeps answering as before.

**Bot route:** `bot.on('message', async (ctx, next) => { … })`. It applies only to private chats with `ctx.msg.reply_to_message`. It passes `text = ctx.msg.text ?? null`, but a text starting with `/` takes the `'pass'` path. It calls `next()` on `'pass'`, catches and logs errors, and never throws.

**Strings** (`he`, natural):
- `wa.reply_sent`: "נשלח"
- `wa.reply_text_only`: "רק טקסט נשלח ללקוח בינתיים"
- `wa.reply_no_number`: "המספר של הלקוח לא גלוי לנו, אי אפשר להשיב מכאן"
- `wa.reply_window_closed`: "לא נשלח: עברו יותר מ־24 שעות מההודעה האחרונה של הלקוח, ווטסאפ מאפשר רק הודעה מוכנה. אפשר לשלוח הזמנה לשבת או לשבוע ממסך הלקוח"
- `wa.reply_failed`: "לא נשלח (שגיאה {code})"
- `notify.wa_replied`: "<b>↩️ התשובה של {name}</b>"

- [ ] **Step 1: Write the failing tests.** All updates go through `POST` of the bot route with the secret header, the grammy transformer records calls, and fetch is stubbed for Meta. Seed via Task 3's `notifyWhatsAppMessage` so the copies exist.
  - `text reply sends`: a reply to the owner's copy calls Meta once with `to:'972500000001'` and body `'מחר בבוקר'`. The owner gets `נשלח` with `reply_parameters.message_id` equal to their message. The manager gets a message containing `התשובה של` and `מחר בבוקר`. A `wa_replies` row is `sent` with `wamid.R1`.
  - `reply to a copy sends again`: the manager replies to that copy, and Meta is called a second time.
  - `reply text with html`: the text `a < b & c` reaches Meta as is, and the manager's copy contains `a &lt; b &amp; c`.
  - `duplicate update sends once`: the same update posted twice gives one Meta call.
  - `window closed`: a 400 with `{"error":{"code":131047}}` gives the row `refused`/131047 and the notice text containing `24 שעות`.
  - `failed status twice notifies once`: post the webhook (signed with a test `WHATSAPP_APP_SECRET`) twice with `statuses:[{id:'wamid.R1', status:'failed', errors:[{code:131047}]}]`. The row is `failed`, and exactly one Telegram notice goes under the staff message.
  - `voice reply is not a draft`: a voice reply to a copy gives the `רק טקסט` notice, `order_drafts` count 0, and no Meta call.
  - `not a reply passes`: a plain text with no reply gives the draft path, which replies `bot.draft_not_configured` with `GEMINI_API_KEY` unset.
  - `baker passes`: a baker replying (copy forged for their chat) gives the draft path, not Meta.
  - `no number`: a copy with `waPhone` null gives the `לא גלוי` notice and no Meta call.
  - `copies stay in the forward's group`: the same inbound is forwarded to two groups. A reply in group A sends copies only to group A's chats.
- [ ] **Step 2: Run.** Expected: FAIL (handler missing: replies become drafts).
- [ ] **Step 3: Implement** per the behaviour above.
- [ ] **Step 4: Run** t4, then t1–t3. Expected: all PASS.
- [ ] **Step 5: Commit** `feat(whatsapp): answer a customer by replying to the forward in Telegram`.

### Task 5: The invitations

**Files:**
- Delete `src/lib/features.ts` and `src/lib/reminders.ts`, which is used only by the send route.
- Modify `src/app/api/reminders/send/route.ts`, `src/components/ui/SendReminderSheet.tsx`, `src/app/miniapp/customers/page.tsx`, `src/app/miniapp/customers/[id]/page.tsx`, and `src/lib/i18n.ts` (`reminders.select_all`: "בחירת הכל").
- Check `src/components/ui/ReminderLog.tsx`. A row without a label shows its occasion. Change it only if it doesn't.
- Test: `$S/replies/t5-invite.ts`.

**Interfaces:** consumes `CUSTOMER_TEMPLATES.inviteShabbat` and `inviteWeekStart` (Task 1). Produces `inviteTemplate(occasion: 'shabbat' | 'week_start'): string` in `customer-whatsapp.ts`.

- [ ] **Step 1: Write the failing test** (auth stub, fetch stub). Seed two customers, one opted out, each with one notifiable WhatsApp phone, plus one customer with no phone. `POST {occasion:'shabbat', customerIds:[a,b,c]}` asserts:
  - Meta's first call goes to `/marketing_messages` with `template.name:'order_invite_shabbat'` and no `components`;
  - the response is `{sent:1, failed:0, skippedOptOut:1, skippedNoPhone:1}`;
  - the `reminder_sends` row has `template_id` null and occasion `shabbat`;
  - `week_start` sends `order_invite_week`;
  - a body with `mediaId` still sends with no header component.
- [ ] **Step 2: Run.** Expected: FAIL (no active templates: 400).
- [ ] **Step 3: Implement.**
  - Remove the template query, the rotation and the media lookup.
  - Ungate the three entry points, keeping their `isAdmin` checks.
  - Select all toggles every selectable customer in `filtered`, opted-out excluded. It shows only in select mode, beside cancel.
  - Drop the sheet's image section and its media state.
  - Check UI with the frontend-design skill, mirroring the existing buttons.
- [ ] **Step 4: Run** t5 and all earlier tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(reminders): send the Shabbat and start-of-week invitations from the customer list`.

### Task 6: Docs and the gate

**Files:** `AGENTS.md`, the comment table in `src/lib/customer-whatsapp.ts`, memory notes.

- [ ] Update AGENTS.md's WhatsApp inbound paragraph. Replies go through `src/lib/wa-replies.ts`; forward copies are recorded; the handler runs before the drafts; failures come from statuses.
- [ ] Update the customer-templates paragraph: names, the payment slot, the paid version, the empty-setting fallback, the invitations, and `reminder_templates` no longer read.
- [ ] Run the gate:
  - `npx tsc --noEmit`, expecting 0 errors;
  - `npx eslint` on the changed files, expecting clean;
  - `$S/replies/build.sh`, expecting the build to succeed;
  - all t1–t5, expecting PASS.
- [ ] Commit `docs: customer replies, payment line and invitations`.
- [ ] Final review: one Opus reviewer over `git diff f598553..HEAD` with the spec, this plan and the Review Focus. Fix valid findings in one pass, each with a test that failed first.
- [ ] Push only after Meta approves all eight templates (check with `whatsapp_biz_list_templates`), and not Sunday or Wednesday before 10:00. Then send a push notification and give the owner their steps:
  1. Fill in the payment number.
  2. Test by hand.
  3. Approve archiving the replaced templates.
  4. Check the site's WhatsApp button.
