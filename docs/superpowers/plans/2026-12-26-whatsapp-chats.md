# WhatsApp conversations in the app (C) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One WhatsApp history per bakery and number, a conversations list and a chat screen in the mini app, with presence, seen-by, ticks, read receipts, invitations and Telegram kept in step.

**Architecture:**
- Three new tables: chats, messages, views. One store module writes them.
- The WhatsApp send layer takes a required chat context and records every send. The inbound handler stores every message inside B's claim. The status webhook moves ticks forward.
- Routes under `/api/chats` serve the list, a polling endpoint (messages, presence, seen-by, read marking) and the actions. The screens poll only while visible.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Drizzle on Neon (PGlite offline), grammy, WhatsApp Cloud API v26.0, lucide-react, Tailwind tokens already in the app.

**Spec:** `docs/superpowers/specs/2026-12-26-whatsapp-chats-design.md` (and B's, `docs/superpowers/specs/2026-12-26-customer-replies-design.md`).

## Global Constraints

- **Where the work happens:**
  - Work in the worktree `/Users/razielgershoni/development/just-an-orders-manager-chats`, branch `chats`.
  - Never touch the main checkout (B's push runs from it).
  - Never run `pnpm build`, `npm run build`, any `db:*` script, drizzle-kit, `scripts/migrate.ts` or `scripts/provision-schedules.ts`.
  - The database in `.env.local` is production: never use it.
- **Tests:**
  - Offline only, in the harness at `$S/chats` (`S=/private/tmp/claude-501/-Users-razielgershoni-development-just-an-orders-manager/210db9cb-6ed2-48f7-ad91-469826ed584c/scratchpad`).
  - Run: `$S/chats/run.sh <file>.ts`. Route tests that need the auth stub: `TSC=tsconfig.auth.json $S/chats/run.sh <file>.ts`.
  - A passing file prints `ALL PASS` last.
  - Tests never reach Meta or Telegram: stub `globalThis.fetch` for Meta, `stubTelegram()` for the bot.
- **The gate**, run from the worktree:
  - `npx tsc --noEmit` → 0 errors;
  - `npx eslint <changed files>` → clean;
  - `$S/chats/build.sh` → exit 0;
  - `$S/chats/all.sh` → every line `ALL PASS`.
- **Migration:** `drizzle/0046_wa_chats.sql` plus a journal entry (`idx` 46, `when` 1798400000000, `tag` "0046_wa_chats"). Every statement uses IF NOT EXISTS, split by `--> statement-breakpoint`.
- **Repo rules (AGENTS.md):**
  - DB only through `src/db/index.ts`;
  - every list query has `ORDER BY` with an id tie-break;
  - every caught error logged with a `[tag]` (`[wa-chats]` for this feature);
  - a screen whose load failed shows `LoadError`;
  - every user-facing string in `src/lib/i18n.ts` (Hebrew only), keys under `chats.`;
  - times shown in Israel time, 24-hour `HH:mm` (`src/lib/date-utils.ts`);
  - `dir="ltr"` on digits only;
  - lucide icons only, no emoji icons;
  - no hover-only UI;
  - mobile first;
  - light and dark from tokens.
- **Hebrew copy naming a staff member is gender-neutral:** "{names} בשיחה עכשיו", "{name} באמצע כתיבה", "נראה ע״י {list}". Never a gendered verb about staff or customers.
- **Access:**
  - Chat access is owner or manager of the chat's own group. Bakers and drivers get 403 on every `/api/chats` route, including media.
  - A chat id from another group answers 404.
- **The bot token never leaves the server.** The media route streams bytes; it never redirects to `api.telegram.org`.
- **The kitchen screen:** writes to `wa_chats`, `wa_chat_messages` and `wa_chat_views` never mark it stale. Every other write still does.
- **Refresh and text:**
  - Polling intervals: open chat 10 000 ms, list 30 000 ms, both paused while `document.hidden`. No timer for the nav count.
  - Presence: "here" means `last_seen_at` within 25 s; "writing" means `typing_at` within 15 s.
  - A staff text is at most 4096 characters (Meta's limit), checked before sending.
- **The window:** WhatsApp's free text lasts 24 h after `last_inbound_at`. Past it only the invitations (`inviteTemplate(occasion)` from `src/lib/customer-whatsapp.ts`).

## Review Focus

1. **A number saved in another format** ("050-123 4567", "+972 50-1234567", a pasted bidi mark) must link the chat to its customer. Test in Task 5: `list links a chat to a customer saved as +972 50-123-4567`.
2. **The same number from both directions** must be one chat: an automatic message sent to a customer saved as `050-1234567`, then that customer writing from wa_id `972501234567`. Test in Task 4: `outbound then inbound share one chat`.
3. **A baker or driver calling any chat route directly**, including media, is refused. Tests in Tasks 5 and 6: `baker gets 403 on …` for every route.
4. **Polling lifecycle:**
  - no overlapping requests;
  - stops while hidden;
  - one immediate refresh on return;
  - cleanup on unmount;
  - the chat's `afterId`/`since` survive a send.

  The scheduling decisions live in a pure `nextPollAction` tested in Task 7: `poll does not start while one is in flight` and `poll waits while hidden, fires once on return`.
5. **Bidi and RTL in bubbles:** numbers, prices and phone digits inside Hebrew text stay in order (`dir="ltr"` only on digits), and the customer is on the right. No runner can see this. The final reviewer reads `ChatBubble` and `ChatListRow` for it.

---

## Harness setup (controller, before Task 1; not a task)

- **Dependencies:** `cd /Users/razielgershoni/development/just-an-orders-manager-chats && pnpm install --frozen-lockfile`.
- **Copy the harness:** `cp -R $S/replies $S/chats`. In every file of `$S/chats` (`*.ts`, `*.json`, `*.sh`), replace these with `/Users/razielgershoni/development/just-an-orders-manager-chats`:
  - the main repo path, where it points at `src/`;
  - `R = '…'` in `pgdb.ts`;
  - the `cd` in `build.sh`.

  Keep `node_modules` mappings on the main repo (same lockfile), and keep run.sh's `tsx` from the main repo.
- **Auth stub:** add `$S/chats/mkstub.sh`, which regenerates `stub-api-utils.ts` from the worktree's `src/lib/api-utils.ts` by replacing `./telegram-auth` with `./stub-telegram-auth`. `run.sh` calls it first when `TSC=tsconfig.auth.json`.
- **B's tests** (t1–t6) are copied with the harness and must stay `ALL PASS` in `$S/chats`. `all.sh` lists every test file, B's and C's.
- **Check:** `$S/chats/all.sh` → 7 × `ALL PASS`.

---

### Task 1: Tables, migration, quiet write hook

**Files:**
- Modify: `src/db/schema.ts` (after `waReplies`)
- Create: `drizzle/0046_wa_chats.sql`; Modify: `drizzle/meta/_journal.json`
- Modify: `src/db/write-hook.ts`
- Test: `$S/chats/c1-schema.ts`

**Interfaces:**
- Produces, in `schema.ts`:

  `waChats`: `wa_chats`
  - `id` serial pk
  - `groupId` int not null → groups
  - `phone` varchar(32) null
  - `bsuid` varchar(128) null
  - `profileName` text null
  - `lastMessageAt` timestamptz null
  - `lastInboundAt` timestamptz null
  - `waitingSince` timestamptz null
  - `clearedBy` int null → users on delete set null
  - `clearedAt` timestamptz null
  - `createdAt` timestamptz default now
  - indexes: unique (`group_id`, `phone`); unique (`group_id`, `bsuid`); index (`group_id`, `last_message_at`)

  `waChatMessages`: `wa_chat_messages`
  - `id` serial pk
  - `chatId` int not null → wa_chats on delete cascade
  - `direction` varchar(4), typed `'in' | 'out' | 'note'`
  - `source` varchar(10), typed `'customer' | 'auto' | 'app' | 'telegram'`
  - `sentBy` int null → users on delete set null
  - `content` jsonb not null, `$type<ChatContent>()`
  - `tgFileId` varchar(256) null
  - `waMessageId` varchar(128) null
  - `status` varchar(12) null, typed `ChatStatus`
  - `errorCode` int null
  - `markedReadAt` timestamptz null
  - `createdAt` timestamptz default now
  - `updatedAt` timestamptz default now
  - indexes: unique (`chat_id`, `wa_message_id`); index (`wa_message_id`); index (`chat_id`, `id`)

  `waChatViews`: `wa_chat_views`
  - `chatId` → wa_chats on delete cascade
  - `userId` → users on delete cascade
  - primary key (`chat_id`, `user_id`)
  - `lastSeenAt` timestamptz not null
  - `typingAt` timestamptz null
  - `seenThroughId` int null
  - `seenThroughAt` timestamptz null

- `ChatContent` and `ChatStatus` are imported from `src/lib/wa-chat-types.ts`, created here with the types only:
  - `ChatStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'refused'`
  - `ChatContent` is the union:
    - `{kind:'text'; text}`
    - `{kind:'media'; media: MediaKind; mimeType; caption; filename; file: 'ready'|'too_big'|'unavailable'}`
    - `{kind:'location'; latitude; longitude; name; address}`
    - `{kind:'contacts'; lines: {name; phones: string[]}[]}`
    - `{kind:'reaction'; emoji}`
    - `{kind:'other'; type}`
    - `{kind:'template'; template: string; params: string[]}`
    - `{kind:'no_answer_needed'}`

  `MediaKind` is re-declared, not imported from the server module, so the file stays client-safe.
- Produces, in `write-hook.ts`: `isWriteSql(text)` returns false when every write target in the statement is one of `QUIET_TABLES = ['wa_chats','wa_chat_messages','wa_chat_views']`. The table name is read before the double-quote blanking, so quoted identifiers count.

- [ ] **Step 1: Write the failing test** `c1-schema.ts`:

```ts
check('migration 0046 creates wa_chats, wa_chat_messages, wa_chat_views', tables.includes('wa_chats') && tables.includes('wa_chat_messages') && tables.includes('wa_chat_views'));
check('0046 runs twice without error', rerunOk);
check('one chat per group and phone', dupInsertFailed);
check('same wamid allowed in two chats, not twice in one', sameInTwo && !twiceInOne);
check('quiet: insert into "wa_chat_views"', isWriteSql('insert into "wa_chat_views" ("chat_id") values ($1)') === false);
check('quiet: update "wa_chats" set', isWriteSql('update "wa_chats" set "waiting_since" = null') === false);
check('loud: update "orders" set', isWriteSql('update "orders" set "paid" = true') === true);
check('loud: CTE writing wa_chats and orders', isWriteSql('with a as (insert into "wa_chats" ("id") values (1) returning 1) update "orders" set "paid" = true') === true);
check('quiet even when a literal names another table', isWriteSql(`insert into "wa_chat_messages" ("content") values ('insert into "orders"')`) === false);
```

- [ ] **Step 2: Run** `$S/chats/run.sh c1-schema.ts`. Expected: FAIL (the tables are missing; the quiet cases return true).
- [ ] **Step 3: Implement** the schema, the migration and journal entry, the types file, and the `isWriteSql` change.
- [ ] **Step 4: Run** `c1-schema.ts` → `ALL PASS`. Run `all.sh` → all `ALL PASS`. Run `npx tsc --noEmit` → 0 errors.
- [ ] **Step 5: Commit** `feat(chats): tables for WhatsApp conversations; chat writes leave the kitchen screen alone`.

---

### Task 2: The chat store

**Files:**
- Create: `src/lib/wa-chat-store.ts`
- Modify: `src/lib/wa-chat-types.ts` (add `ChatContext`, `statusRank`)
- Modify: `src/app/api/whatsapp/webhook/route.ts` (statuses loop)
- Test: `$S/chats/c2-store.ts`

**Interfaces:**
- Consumes: Task 1 tables and types.
- Produces, in `wa-chat-types.ts`:
  - `type ChatSource = 'auto' | 'app' | 'telegram'`
  - `interface ChatContext { groupId: number; source: ChatSource; sentBy: number | null }`
  - `statusRank(s: ChatStatus): number`: sending 0, sent 1, delivered 2, read 3, failed 4, refused 5.
- Produces, in `wa-chat-store.ts` (server only):
  - `chatIdFor(groupId: number, key: { phone: string | null; bsuid: string | null }, profileName?: string | null): Promise<number>`
    - Find or create, by phone when given, else by bsuid. Insert with on-conflict-do-nothing, then select.
    - Updates `profile_name` when a non-null name differs.
    - Throws when both keys are null.
  - `recordOutbound(input: { chat: ChatContext; phone: string; content: ChatContent; result: { ok: true; messageId: string | null } | { ok: false; code: number | null } }): Promise<void>`
    - Never throws: it logs `[wa-chats] could not record a send` with the group and the last 4 digits.
    - Inserts an `out` row: status `sending` when ok, else `refused` with `error_code`, or `failed` when the code is null.
    - Sets `last_message_at`.
    - When ok and `source !== 'auto'`, it clears the waiting mark: `waiting_since` = null, `cleared_by` = sentBy, `cleared_at` = now.
  - `storeInbound(groupId: number, item: InboundItem, file: ForwardedFile | null): Promise<{ chatId: number }>`
    - Throws on DB error.
    - Inserts an `in` row with `source 'customer'`, the content mapped from `item.content`, and the media `file` state. On conflict (chat_id, wa_message_id) it does nothing.
    - Only when the row was new: sets `last_message_at`, `last_inbound_at` = now and the profile name. Unless the content is a reaction, `waiting_since` = coalesce(waiting_since, now) and `cleared_by`/`cleared_at` = null.
  - `setInboundFileId(waMessageId: string, tgFileId: string): Promise<void>` sets `tg_file_id` on every `in` row with that wamid. Never throws (logs).
  - `applyStatus(s: InboundStatus): Promise<void>`
    - Updates the row with `wa_message_id = s.messageId` only when `statusRank(new) > statusRank(old)` and the old status is not `read` or `refused`.
    - Sets `error_code` on failed, and `updated_at` = now.
    - An unknown id or status logs at info and returns. Never throws.
  - `markNoAnswerNeeded(chatId: number, userId: number): Promise<void>` clears waiting like a staff send, and inserts a `note` row `{kind:'no_answer_needed'}` with `source 'app'` and `sent_by`.
- Webhook: every status (not only `failed`) goes to `applyStatus`. `failed` also still goes to `handleReplyStatus`.

- [ ] **Step 1: Write the failing test** `c2-store.ts` (seed + `addCustomer`; build `InboundItem`s by hand):

```ts
check('chatIdFor finds the same chat twice', a === b);
check('chatIdFor by bsuid when phone is hidden', hiddenId !== a);
check('auto template send recorded, waiting untouched', row.direction === 'out' && row.source === 'auto' && chat.waitingSince !== null);
check('app text clears waiting with who', chat2.waitingSince === null && chat2.clearedBy === manager.id);
check('refused send recorded with code, waiting kept', refused.status === 'refused' && refused.errorCode === 131047 && chat3.waitingSince !== null);
check('recordOutbound never throws on a DB error', noThrow);
check('inbound text starts waiting, sets last_inbound_at', c.waitingSince !== null && c.lastInboundAt !== null);
check('inbound stored once when delivered twice', count === 1);
check('a reaction does not start waiting', r.waitingSince === null);
check('status moves forward: delivered then read', st === 'read');
check('late delivered does not overwrite read', st2 === 'read');
check('failed sets error code', f.status === 'failed' && f.errorCode === 131026);
check('unknown wamid status ignored without throwing', true);
check('no answer needed clears waiting and adds a note', n.waitingSince === null && note.content.kind === 'no_answer_needed');
check('setInboundFileId fills both groups\' rows', both.every((m) => m.tgFileId === 'F1'));
check('webhook passes a delivered status to the history', viaWebhook === 'delivered');
```

- [ ] **Step 2: Run** `$S/chats/run.sh c2-store.ts`. Expected: FAIL (the module is missing).
- [ ] **Step 3: Implement** `wa-chat-store.ts`, the type additions and the webhook change.
- [ ] **Step 4: Run** `c2-store.ts` → `ALL PASS`. Run `all.sh` → all `ALL PASS`. Run tsc → 0.
- [ ] **Step 5: Commit** `feat(chats): store chats, messages and delivery ticks`.

---

### Task 3: Every send records itself

**Files:**
- Modify: `src/lib/whatsapp.ts`
- Modify: `src/lib/notifications.ts` (`notifyCustomerWhatsApp`)
- Modify every caller:
  - `src/app/api/orders/route.ts`
  - `src/lib/order-status.ts`
  - `src/app/api/cron/recurring-reminder/route.ts`
  - `src/app/api/reminders/send/route.ts`
  - `src/lib/wa-replies.ts`
- Modify B's tests that call these functions (`$S/chats/t2-text.ts` and any other that fail to compile)
- Test: `$S/chats/c3-sends.ts`

**Interfaces:**
- Consumes: `ChatContext`, `recordOutbound`.
- Produces:
  - `sendWhatsAppTemplate(to, templateName, lang, params, headerImageUrl, opts: { marketing?: boolean; chat: ChatContext }): Promise<boolean>`. `opts` and `chat` are required, so the compiler finds every caller.
    - After Meta answers (ok or refused, or a thrown network error), it calls `recordOutbound` with `{kind:'template', template: templateName, params: params ?? []}` and the normalized phone.
    - It does not record when unconfigured, when outbound is disabled, or when the phone doesn't normalize.
  - `sendWhatsAppText(to: string, text: string, chat: ChatContext): Promise<WhatsAppTextResult>` records `{kind:'text', text}` the same way.
  - `markWhatsAppRead(waMessageId: string): Promise<boolean>` POSTs `{messaging_product:'whatsapp', status:'read', message_id}` to `messages`. It respects `outboundAllowed`, logs a refusal and returns false. Never throws.
  - `notifyCustomerWhatsApp(groupId: number, customerPhones: string[] | null, templateName: string, params?: string[])`.
- **Callers:**
  - order messages and the weekly reminder pass `source 'auto', sentBy null`;
  - invitations pass `source 'app', sentBy auth.dbUser.id`;
  - B's `handleStaffReply` passes `source 'telegram', sentBy replier.id`.

- [ ] **Step 1: Write the failing test** `c3-sends.ts` (Meta stubbed with `wamid.S{n}`):

```ts
check('template to 050-1234567 lands in chat 972501234567', chat.phone === '972501234567' && msg.content.template === 'order_ready_pickup_v2');
check('template params kept', JSON.stringify(msg.content.params) === JSON.stringify(['3 × כוסמין']));
check('wamid stored for ticks', msg.waMessageId === 'wamid.S1' && msg.status === 'sending');
check('refused template recorded as refused', r.status === 'refused');
check('outbound disabled records nothing', countAfterDisabled === countBefore);
check('text from app recorded with sender', t.source === 'app' && t.sentBy === manager.id);
check('telegram reply (handleStaffReply) recorded as telegram', tg.source === 'telegram' && tg.sentBy === owner.id);
check('markWhatsAppRead posts status read', metaBodies.some((b) => b.status === 'read' && b.message_id === 'wamid.IN1'));
check('a failed history insert does not fail the send', sendOk === true);
```

- [ ] **Step 2: Run** `$S/chats/run.sh c3-sends.ts`. Expected: FAIL (missing parameters, no rows).
- [ ] **Step 3: Implement** the signature changes and update every caller (tsc lists them). Update B's tests' calls to the new signatures without changing what they assert.
- [ ] **Step 4: Run** `c3-sends.ts` → `ALL PASS`. Run `all.sh` → all `ALL PASS`. Run tsc → 0. Run eslint on the changed files → clean.
- [ ] **Step 5: Commit** `feat(chats): every WhatsApp send is kept in its chat`.

---

### Task 4: Incoming messages into the history, and "open chat" on the forward

**Files:**
- Modify: `src/lib/whatsapp-inbound-handler.ts`
- Modify: `src/lib/notifications.ts`:
  - `WhatsAppForwardTarget.chatId`;
  - `planForward` keyboard;
  - `sendForwardedFile` and `deliverForward` return the file id;
  - `notifyWhatsAppMessage` returns `fileId`.
- Modify: `src/lib/i18n.ts` (`notify.wa_open_chat`)
- Test: `$S/chats/c4-inbound.ts`

**Interfaces:**
- Consumes: `storeInbound`, `setInboundFileId`, `chatIdFor` (via storeInbound).
- Produces:
  - `WhatsAppForwardTarget = { groupId; customers; chatId: number }`.
  - `notifyWhatsAppMessage(...)` returns `{ sent: number; failed: number; fileId: string | null }`. `fileId` is the Telegram file reference of the first file message that went out: the largest `photo` size, else `video` / `voice` / `audio` / `document` `.file_id`.
  - The forward's keyboard: a webApp button `t('notify.wa_open_chat')` ('פתח שיחה') → `${siteBaseUrl()}/miniapp/chats/${chatId}`. It is followed, in its own row, by the existing "open customer" button when exactly one customer matched.
- **Handler order:**
  1. claim;
  2. targets;
  3. `loadFile`;
  4. `storeInbound` for each target group, keeping its chatId;
  5. forward;
  6. `setInboundFileId` when there is a fileId;
  7. `markForwarded`.

  A throw anywhere before step 7 releases the claim, as today.

- [ ] **Step 1: Write the failing test** `c4-inbound.ts` (signed webhook POSTs as in `t4-replies.ts`; the Telegram stub returns `photo: [{file_id:'small'},{file_id:'BIG'}]` for `sendPhoto`):

```ts
check('text message stored in the customer\'s chat', m.content.text === 'אפשר גם כוסמין?' && m.direction === 'in');
check('delivered twice, stored once', count === 1);
check('number in two groups: one chat in each', chatsForNumber.length === 2);
check('unknown number goes to the public group', unknown.groupId === publicGroup);
check('forward carries an open-chat button with the chat id', btnUrl.endsWith(`/miniapp/chats/${chatId}`));
check('open-customer button kept when one customer matched', hasCustomerBtn);
check('photo: largest Telegram file id kept', photoMsg.tgFileId === 'BIG');
check('outbound then inbound share one chat', chatAfterReply === chatOfTemplate);
check('history insert failing releases the claim and answers 500', res.status === 500 && claimGone);
```

- [ ] **Step 2: Run** `$S/chats/run.sh c4-inbound.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `c4-inbound.ts` → `ALL PASS`. Run `all.sh` → all `ALL PASS` (t3/t4 still pass with the new keyboard and return shape). Run tsc → 0.
- [ ] **Step 5: Commit** `feat(chats): incoming WhatsApp messages kept per chat; forward opens the chat`.

---

### Task 5: Reading chats: list, count, poll, presence, seen-by, read receipts

**Files:**
- Create: `src/lib/wa-chat-read.ts`
- Modify: `src/lib/wa-chat-types.ts` (view types, `previewText`)
- Modify: `src/lib/api-utils.ts` (`denyUnlessManager`)
- Create:
  - `src/app/api/chats/route.ts` (GET)
  - `src/app/api/chats/waiting-count/route.ts`
  - `src/app/api/chats/[id]/poll/route.ts`
  - `src/app/api/chats/[id]/messages/route.ts` (GET older page; Task 6 adds POST)
- Modify: `src/lib/i18n.ts`
- Test: `$S/chats/c5-read.ts` (auth stub)

**Interfaces:**
- Consumes: Task 1 tables; `markWhatsAppRead`; `localPhoneDisplay`, `normalizePhoneNumber`.
- Produces:
  - `denyUnlessManager(auth: AuthContext, groupId: number): Response | null`: 403 unless the role in `groupId` is owner or manager.
  - Types in `wa-chat-types.ts`:
    - `ChatCustomer { id: number; name: string; optOut: boolean }`
    - `ChatListItem { id; display: string; saved: boolean; hidden: boolean; preview: string; lastMessageAt: string | null; waiting: boolean }`
    - `ChatMessageView { id; direction; source; sentByName: string | null; content: ChatContent; hasFile: boolean; status: ChatStatus | null; errorCode: number | null; createdAt: string }`. `tgFileId` never reaches the client.
    - `ChatPoll { serverTime: string; chat: ChatHeader; messages: ChatMessageView[]; others: { name: string; typing: boolean }[]; seenBy: { name: string; at: string }[] }`
    - `ChatHeader { id; phone: string | null; display: string; profileName: string | null; customers: ChatCustomer[]; windowClosesAt: string | null; waiting: boolean }`
  - `previewText(content: ChatContent): string`, client-safe, through `t()`: text first line, the caption or the media kind's name, template label, location, contacts, reaction, not supported.
  - In `wa-chat-read.ts`:
    - `customersByNumber(groupId): Promise<Map<string, ChatCustomer[]>>`: active customers' phones, keyed by `normalizePhoneNumber(phone)`, ordered by customer id.
    - `listChats(groupId): Promise<ChatListItem[]>`: every chat with at least one message, newest `last_message_at` first, then id desc. Display rule:
      - the customers' names joined ' / ';
      - else the profile name (`saved:false`);
      - else `localPhoneDisplay` or `+digits`;
      - for a bsuid-only chat, `t('chats.hidden_number')` with `hidden:true`.
    - `waitingCount(groupId): Promise<number>`
    - `pollChat(chatId, groupId, user: { id: number }, input: { afterId: number | null; since: string | null; typing: boolean }): Promise<ChatPoll | null>`. Null when the chat is not in the group. It:
      1. upserts the view: `last_seen_at` now, `typing_at` now when typing, else null;
      2. sets `seen_through_id`/`seen_through_at` to the latest `in` message when it is newer;
      3. claims and marks read: `update … set marked_read_at = now() where chat_id = ? and direction = 'in' and marked_read_at is null and id <= latestIn returning`. When rows came back, it calls `markWhatsAppRead(latest in wamid)` once;
      4. returns the messages: `afterId` null gives the newest 100 in id order; otherwise `id > afterId or updated_at > since`, in id order;
      5. returns `others`: views of other users within 25 s, typing within 15 s, ordered by user id;
      6. returns `seenBy`: other users whose `seen_through_id` ≥ the latest `in` id, with `seen_through_at`;
      7. returns `windowClosesAt = last_inbound_at + 24 h`.
    - `olderMessages(chatId, groupId, beforeId: number): Promise<ChatMessageView[] | null>`: 100 before, in id order.
- **Routes** (all `withGroup` + `denyUnlessManager`):
  - `GET /api/chats` → `{ chats }`
  - `GET /api/chats/waiting-count` → `{ count }`
  - `POST /api/chats/[id]/poll`, body zod `{ afterId: int | null, since: string | null, typing: boolean }` → `ChatPoll` or 404
  - `GET /api/chats/[id]/messages?beforeId=` → `{ messages }` or 404

- [ ] **Step 1: Write the failing test** `c5-read.ts`:

```ts
check('list newest first', list[0].id === newerChat);
check('list links a chat to a customer saved as +972 50-123-4567', list.find((c) => c.id === chatA)!.display === 'דנה');
check('number on two customers shows both names', twoNames.display === 'דנה / יוסי');
check('unsaved shows the WhatsApp name, saved:false', unsaved.saved === false && unsaved.display === 'מיכל');
check('waiting count', count === 2);
check('first poll: newest 100 in order', p1.messages.length === 100 && p1.messages[0].id < p1.messages[99].id);
check('next poll: only new and updated', p2.messages.map((m) => m.id).join() === `${newMsg}` + (tickChanged ? `,${tickChanged}` : ''));
check('others: the manager sees the owner, not themself', pm.others.map((o) => o.name).join() === 'Owner');
check('typing shows within 15 s', pm.others[0].typing === true);
check('seen by lists who opened after the last message', p3.seenBy.map((s) => s.name).join() === 'Owner');
check('read marked at Meta once for two viewers', readPosts === 1);
check('window closes 24 h after the last customer message', p1.chat.windowClosesAt === expectedIso);
check('tgFileId never in the answer', !JSON.stringify(p1).includes('BIG'));
check('chat of another group: 404', other.status === 404);
check('baker gets 403 on GET /api/chats', bakerList.status === 403);
check('baker gets 403 on poll', bakerPoll.status === 403);
check('baker gets 403 on waiting-count', bakerCount.status === 403);
check('baker gets 403 on older messages', bakerOlder.status === 403);
```

- [ ] **Step 2: Run** `TSC=tsconfig.auth.json $S/chats/run.sh c5-read.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `c5-read.ts` → `ALL PASS`. Run `all.sh` → all `ALL PASS`. Run tsc → 0. Run eslint → clean.
- [ ] **Step 5: Commit** `feat(chats): chat list, live poll with presence, seen-by and read receipts`.

---

### Task 6: Acting on chats: new chat, send, no answer needed, invitations by number, media

**Files:**
- Create: `src/lib/wa-chat-send.ts`
- Modify: `src/app/api/chats/route.ts` (POST)
- Modify: `src/app/api/chats/[id]/messages/route.ts` (POST)
- Create: `src/app/api/chats/[id]/no-answer/route.ts`
- Create: `src/app/api/chats/[id]/media/[messageId]/route.ts`
- Modify: `src/app/api/reminders/send/route.ts` (accept `phone`)
- Modify: `src/lib/notifications.ts` (export `staffChatIds`, `waSenderLine`)
- Modify: `src/lib/i18n.ts`
- Test: `$S/chats/c6-act.ts` (auth stub)

**Interfaces:**
- Consumes: `chatIdFor`, `markNoAnswerNeeded`, `sendWhatsAppText`/`sendWhatsAppTemplate` with `ChatContext`, `notifyWhatsAppReplied`, `recordForwardCopies`, `customersByNumber`.
- Produces:
  - `staffChatIds(groupId: number): Promise<string[]>`: owners' and managers' Telegram chat ids, in user-id order.
  - `waSenderLine(sender: InboundItem['sender'], customers: {id; name}[]): string`: the existing `senderLine`, exported.
  - `parseChatNumber(input: string): string | null`, in `wa-chat-types.ts` (client-safe):
    - `normalizePhoneNumber(input)`;
    - else digits of `/^\+[1-9]\d{7,14}$/` after stripping spaces and dashes and bidi marks;
    - else null.
  - `sendChatText(chatId: number, groupId: number, user: { id: number; name: string; telegramId: string }, text: string): Promise<{ ok: true } | { ok: false; code: number | null; reason: 'not_found' | 'hidden_number' | 'too_long' | 'refused' }>`
    - Refuses over 4096 characters before sending.
    - Sends with `{ groupId, source: 'app', sentBy: user.id }`.
    - On ok, copies best-effort (logged, never fails the send) to `staffChatIds(groupId)` minus the user's own Telegram id, through `notifyWhatsAppReplied`. The copies are recorded as forward copies with `inboundMessageId` = the chat's latest `in` wamid; with no `in` message there are no copies.
- **Routes** (all `withGroup` + `denyUnlessManager`):
  - `POST /api/chats` `{ phone }`: `parseChatNumber`, then `chatIdFor`; answers `{ id }`. A bad number gets 400 with code `bad_number`.
  - `POST /api/chats/[id]/messages` `{ text: string min 1 max 4096 }`: `sendChatText`, answering `{ ok }` or `{ ok:false, code, reason }` with 200. A missing chat gets 404.
  - `POST /api/chats/[id]/no-answer`: `markNoAnswerNeeded`, answering `{ ok: true }`.
  - `GET /api/chats/[id]/media/[messageId]`:
    - the message must be in that chat, in that group, with a `tg_file_id`; otherwise 404;
    - `getBot().api.getFile(fileId)`, then fetch `https://api.telegram.org/file/bot${token}/${file_path}` server-side and stream the body with `content-type` (the message's mime, else upstream) and `cache-control: private, max-age=86400`;
    - Telegram's "file is too big" gets 413 with code `too_big`;
    - other failures get 502, logged without the URL.
  - `POST /api/reminders/send` also accepts `{ occasion, phone }`:
    - `parseChatNumber`;
    - the group's phone rows for that number;
    - any matching customer opted out → `skippedOptOut: 1`;
    - a matching row with `has_whatsapp` false → `skippedNoPhone: 1`;
    - else send with `{ marketing: true, chat: { groupId, source: 'app', sentBy } }`;
    - `reminder_sends` gets a row only when a phone row matched.

    The existing `customerIds`/`phoneId` paths pass the same chat context.

- [ ] **Step 1: Write the failing test** `c6-act.ts`:

```ts
check('new chat by 050-1234567 makes chat 972501234567', newChat.phone === '972501234567');
check('new chat with junk: 400 bad_number', junk.status === 400);
check('send text: Meta got it, history has it signed', meta.at(-1).text === 'בטח!' && last.source === 'app' && last.sentBy === manager.id);
check('send text: owner gets a Telegram copy, sender does not', copiesTo.includes('1001') && !copiesTo.includes('1002'));
check('the Telegram copy is a forward copy (reply continues)', !!(await findForwardCopy('1001', copyMsgId)));
check('send text over 4096: refused before Meta', tooLong.reason === 'too_long' && metaCallsBefore === meta.length);
check('hidden-number chat: refused', hidden.reason === 'hidden_number');
check('window closed: refused with 131047', closed.ok === false && closed.code === 131047);
check('no answer needed clears waiting', after.waitingSince === null);
check('invitation by number to unsaved: sent, no reminder_sends row', inv.sent === 1 && sendsRows === 0);
check('invitation by number of opted-out customer: skipped', optOut.skippedOptOut === 1);
check('media streams bytes with type', media.status === 200 && media.headers.get('content-type') === 'image/jpeg');
check('media answer never contains the bot token', !(await media.clone().text()).includes('123:fake') && !media.headers.get('location'));
check('media of another group\'s message: 404', foreign.status === 404);
check('media too big at Telegram: 413 too_big', big.status === 413);
check('baker gets 403 on POST /api/chats', b1.status === 403);
check('baker gets 403 on send', b2.status === 403);
check('baker gets 403 on no-answer', b3.status === 403);
check('baker gets 403 on media', b4.status === 403);
```

- [ ] **Step 2: Run** `TSC=tsconfig.auth.json $S/chats/run.sh c6-act.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `c6-act.ts` → `ALL PASS`. Run `all.sh` → all `ALL PASS` (t5 invitations still pass). Run tsc → 0. Run eslint → clean.
- [ ] **Step 5: Commit** `feat(chats): start a chat, answer, mark no answer needed, invite by number, view files`.

---

### Task 7: The conversations tab and list screen

**Files:**
- Create: `src/hooks/useVisiblePolling.ts` (with the pure `nextPollAction`)
- Modify: `src/hooks/useApi.ts` (`apiBlob`)
- Modify: `src/components/ui/BottomNav.tsx`, `src/app/miniapp/layout.tsx`
- Create: `src/app/miniapp/chats/page.tsx`
- Create: `src/components/chats/ChatListRow.tsx`, `src/components/chats/NewChatSheet.tsx`
- Modify: `src/lib/i18n.ts`
- Test: `$S/chats/c7-polling.ts`

**Interfaces:**
- Consumes: `GET /api/chats`, `GET /api/chats/waiting-count`, `POST /api/chats`, `ChatListItem`, `parseChatNumber`.
- Produces:
  - `nextPollAction(state: { inFlight: boolean; hidden: boolean; dueAt: number; now: number; wasHidden: boolean }): 'wait' | 'fire'`. It fires when not in flight and not hidden, and either due or just unhidden.
  - `useVisiblePolling(fn: () => Promise<void>, intervalMs: number, deps: unknown[]): { refreshNow: () => void }`:
    - one request at a time;
    - paused while `document.hidden`;
    - fires once on `visibilitychange` back to visible;
    - cleans up on unmount;
    - `refreshNow` is used after a send.
  - `apiBlob(path: string): Promise<Blob>`, the same headers as `apiFetch`; a non-ok answer throws with `status` and `code` as `apiFetch` does.
  - `BottomNav`:
    - owners and managers see five tabs: home, orders, customers, chats (`/miniapp/chats`, lucide `MessagesSquare`, label `nav.chats` 'שיחות'), settings;
    - drivers unchanged;
    - bakers keep the four tabs;
    - the chats tab shows a small count badge when `count > 0`, fetched on mount and whenever `pathname` changes; a failed fetch is logged and shows no badge;
    - `TabKey` adds `'chats'`.
- **List screen:**
  - a header with "+ שיחה חדשה";
  - a search box filtering client-side by display name or digits;
  - rows from `ChatListRow`: a waiting dot, the name, "(לא שמור)" in gender-neutral wording when `!saved`, the preview, and the time (`HH:mm` today, 'אתמול', else short weekday plus `d/M`, Israel time);
  - an empty state when there are no chats;
  - `LoadError` on a failed load, with retry;
  - `useVisiblePolling` at 30 000 ms;
  - a row opens `/miniapp/chats/[id]`.
- `NewChatSheet` is a bottom sheet:
  - a number field (`inputMode="tel"`, `dir="ltr"`, 16 px font so iOS doesn't zoom) whose button calls `POST /api/chats` and navigates, with an error for `bad_number`;
  - under it, a customer search over `GET /api/customers` (already loaded by the app's existing route) listing each matching customer's WhatsApp numbers (`hasWhatsapp`). Tapping one does the same as the button with that number.
- The visual design goes through the frontend-design skill, mirroring the existing list rows (`DocketRow`, customer rows) and tokens.

- [ ] **Step 1: Write the failing test** `c7-polling.ts` (pure function only):

```ts
check('poll does not start while one is in flight', nextPollAction({ inFlight: true, hidden: false, dueAt: 0, now: 1, wasHidden: false }) === 'wait');
check('poll waits while hidden', nextPollAction({ inFlight: false, hidden: true, dueAt: 0, now: 1, wasHidden: false }) === 'wait');
check('poll fires once on return', nextPollAction({ inFlight: false, hidden: false, dueAt: 99, now: 1, wasHidden: true }) === 'fire');
check('poll fires when due', nextPollAction({ inFlight: false, hidden: false, dueAt: 1, now: 1, wasHidden: false }) === 'fire');
check('poll waits before due', nextPollAction({ inFlight: false, hidden: false, dueAt: 5, now: 1, wasHidden: false }) === 'wait');
```

- [ ] **Step 2: Run** `$S/chats/run.sh c7-polling.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the hook, `apiBlob`, the nav, the list screen and the sheet (frontend-design skill).
- [ ] **Step 4: Run** `c7-polling.ts` → `ALL PASS`. Run tsc → 0, eslint → clean, `$S/chats/build.sh` → exit 0.
- [ ] **Step 5: Commit** `feat(chats): conversations tab and list`.

---

### Task 8: The chat screen

**Files:**
- Create: `src/app/miniapp/chats/[id]/page.tsx`
- Create, in `src/components/chats/`:
  - `ChatBubble.tsx`
  - `ChatComposer.tsx`
  - `ChatInviteBar.tsx`
  - `ChatPresence.tsx`
  - `ChatMedia.tsx`
  - `SaveCustomerSheet.tsx`
- Modify: `src/lib/i18n.ts` (template labels `chats.tpl.<template name>` for every name in `CUSTOMER_TEMPLATES`, and generic `chats.tpl.other`)
- Test: `$S/chats/c8-view.ts` (pure helpers)

**Interfaces:**
- Consumes:
  - `POST /api/chats/[id]/poll`, `GET /api/chats/[id]/messages?beforeId=`;
  - `POST /api/chats/[id]/messages`, `POST /api/chats/[id]/no-answer`;
  - `POST /api/reminders/send {occasion, phone}`, `POST /api/customers {name, phone}`;
  - `apiBlob`, `useVisiblePolling`, the Task 5 types.
- Produces, as pure helpers in `src/lib/wa-chat-view.ts` (client-safe):
  - `mergeMessages(current: ChatMessageView[], incoming: ChatMessageView[]): ChatMessageView[]`: by id, incoming wins, sorted by id.
  - `signature(m: ChatMessageView): string`:
    - `'{name} · מהאפליקציה'` or `'{name} · מטלגרם'`;
    - `t('chats.auto')` for `auto`;
    - '' for the customer.
  - `presenceLine(others: {name; typing}[]): string | null`:
    - typing first: '{name} באמצע כתיבה';
    - else '{names} בשיחה עכשיו', the names joined with ', ' and ' ו' before the last;
    - null when empty.
  - `seenLine(seenBy: {name; at}[]): string | null`: 'נראה ע״י דנה 07:05, אבי 08:10', times in Israel `HH:mm`.
  - `composerMode(chat: ChatHeader, now: Date): 'text' | 'invite' | 'invite_opted_out' | 'hidden'`:
    - hidden when `phone` is null;
    - text when `windowClosesAt > now`;
    - `invite_opted_out` when any customer is opted out;
    - else invite.
  - `templateLabel(template: string): string`: `t('chats.tpl.<name>')`, falling back to `t('chats.tpl.other')`.
- **Screen:**
  - **Header:** back arrow; name; "פתח לקוח" per matched customer (→ `/miniapp/customers/[id]`), or "שמירה כלקוח" when none (opens `SaveCustomerSheet`: name prefilled from the profile name, the number shown in `localPhoneDisplay`, save posts `POST /api/customers` and refreshes); the presence line under it.
  - **"Earlier messages":** a "הודעות קודמות" button at the top loads older pages.
  - **Bubbles:** the customer on the right, the bakery on the left (Hebrew WhatsApp).
    - Each shows its time, its signature, and for `out` a tick icon from lucide (`Clock` sending, `Check` sent, `CheckCheck` delivered, `CheckCheck` in the primary colour read, `CircleAlert` failed or refused with the reason through B's wording: `wa.reply_window_closed`, `wa.reply_failed`, `wa.reply_not_sent`).
    - Template rows show `templateLabel` and the params small.
    - `note` rows are a centred small line ("{name}: אין צורך במענה").
    - Media through `ChatMedia`: `apiBlob` to an object URL, revoked on unmount. An image is inline; voice and audio get `<audio controls>`, with a download link alongside so the iPhone in-app browser still has a way when OGG won't play; video `<video controls>`; a document a named download. `413`/`404`/no file gets the "no copy" line.
    - The seen line goes under the last `in` message.
  - **Bottom:** `ChatComposer` (textarea, 16 px, max 4096 with a counter near the limit, send disabled while empty or sending, an optimistic `sending` bubble replaced by the next poll, failure shown under it), or `ChatInviteBar` (two buttons for Shabbat and the start of the week, a line on why, disabled with the opt-out note), or the hidden-number note. "אין צורך במענה" shows when `chat.waiting`.
  - **Refresh:** `useVisiblePolling` at 10 000 ms sends `{afterId, since, typing: composer has text}`, and `refreshNow()` after a send.
  - **Failures:** `LoadError` when the first poll failed; a later failed poll keeps the screen and logs.
- The design goes through the frontend-design skill with the app's tokens (no new palette). It must be readable in light and dark.

- [ ] **Step 1: Write the failing test** `c8-view.ts`:

```ts
check('merge replaces by id and keeps order', mergeMessages([m1, m2], [m2b, m3]).map((m) => m.id + m.status).join() === '1sent,2read,3sending');
check('signature from the app', signature(appMsg) === 'דנה · מהאפליקציה');
check('signature from Telegram', signature(tgMsg) === 'אבי · מטלגרם');
check('presence: two people', presenceLine([{ name: 'דנה', typing: false }, { name: 'אבי', typing: false }]) === 'דנה ואבי בשיחה עכשיו');
check('presence: three people', presenceLine([{ name: 'דנה', typing: false }, { name: 'אבי', typing: false }, { name: 'רות', typing: false }]) === 'דנה, אבי ורות בשיחה עכשיו');
check('presence: typing wins', presenceLine([{ name: 'דנה', typing: false }, { name: 'אבי', typing: true }]) === 'אבי באמצע כתיבה');
check('seen line in Israel time', seenLine([{ name: 'דנה', at: '2026-12-27T05:05:00Z' }]) === 'נראה ע״י דנה 07:05');
check('composer text inside the window', composerMode(openChat, now) === 'text');
check('composer invite after 24 h', composerMode(closedChat, now) === 'invite');
check('composer opted out', composerMode(optedOutClosed, now) === 'invite_opted_out');
check('composer hidden number', composerMode(hiddenChat, now) === 'hidden');
check('every customer template has a label', Object.values(CUSTOMER_TEMPLATES).every((n) => templateLabel(n) !== t('chats.tpl.other')));
```

- [ ] **Step 2: Run** `$S/chats/run.sh c8-view.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the helpers, then the screen and components (frontend-design skill).
- [ ] **Step 4: Run** `c8-view.ts` → `ALL PASS`. Run tsc → 0, eslint → clean, `build.sh` → exit 0.
- [ ] **Step 5: Commit** `feat(chats): the chat screen`.

---

### Task 9: WhatsApp buttons open the chat; docs

**Files:**
- Create: `src/hooks/useOpenChat.ts`
- Modify:
  - `src/app/miniapp/customers/page.tsx` (`openWhatsApp`)
  - `src/components/customers/PhonePicker.tsx` (optional `onPick`)
  - `src/app/miniapp/customers/[id]/page.tsx` (the WhatsApp anchor)
  - `AGENTS.md` (a new bullet after "WhatsApp inbound")
  - `README.md` (one feature line)
- Test: `$S/chats/c9-open.ts`

**Interfaces:**
- Consumes: `POST /api/chats`, `useGroup().activeGroupRole`.
- Produces:
  - `useOpenChat(): { openChat: (phone: string) => Promise<void>; opening: boolean }`. It posts `{ phone }`, navigates with `router.push('/miniapp/chats/' + id)`, and shows a `friendlyError` toast on failure.
  - `chatButtonTarget(role: GroupRole | null): 'chat' | 'wa'`, in `src/lib/wa-chat-view.ts`: `'chat'` for owner and manager, `'wa'` otherwise.
- **Behaviour:**
  - On the customer list, `openWhatsApp(c)` for owner/manager calls `openChat(number)` for a single number. `PhonePicker` gets `onPick={(p) => openChat(p.phone)}`, rendering buttons instead of `wa.me` links when `onPick` is given.
  - On the customer screen the anchor becomes a button calling `openChat(p.phone)` for admins (`isAdmin`), and stays the `wa.me` link for everyone else.
  - The deliveries screen is untouched.
- **AGENTS.md bullet:**
  - the tables;
  - one store (`src/lib/wa-chat-store.ts`) and one read module (`src/lib/wa-chat-read.ts`);
  - "every WhatsApp send passes a `ChatContext`, which records it";
  - the quiet tables in the write hook;
  - polling only while visible;
  - media through Telegram file ids, streamed by `/api/chats/[id]/media/[messageId]`;
  - owners and managers only;
  - the spec path.

  README gets one line.

- [ ] **Step 1: Write the failing test** `c9-open.ts`:

```ts
check('owner opens the chat', chatButtonTarget('owner') === 'chat');
check('manager opens the chat', chatButtonTarget('manager') === 'chat');
check('baker keeps wa.me', chatButtonTarget('baker') === 'wa');
check('driver keeps wa.me', chatButtonTarget('driver') === 'wa');
```

- [ ] **Step 2: Run** `$S/chats/run.sh c9-open.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the hook, the helper, the three button changes and the docs.
- [ ] **Step 4: Run** `c9-open.ts` → `ALL PASS`. Run `all.sh` → every file `ALL PASS`. Run tsc → 0, eslint → clean, `build.sh` → exit 0.
- [ ] **Step 5: Commit** `feat(chats): WhatsApp buttons open the bakery chat for owners and managers; docs`.
