# Staff messages Implementation Plan

> **For agentic workers:** executed by a Workflow (Sonnet implementers and reviewers, one Opus final review). Steps use checkbox (`- [ ]`) syntax.

**Goal:** The owner's copy says who else got each message; bakers get fewer, better-timed messages; money stays with owner and managers; the 06:00 run skips rest days; the kitchen screen highlights approvals and puts mixing weights under the orders.

**Architecture:** All staff Telegram sends already go through `sendEach` in `src/lib/notifications.ts`; the who-got-it line is added there once (plus the WhatsApp forward and the 📦 redraw, which have their own send/edit). Audiences change at the call sites (`getRecipientsByRole` roles). A new 12:00 cron reuses the approval nudge. The baker's day message is one pure text builder used by the prep cron.

**Tech Stack:** Next.js 16 route handlers, Drizzle, grammy, QStash schedules declared in `scripts/provision-schedules.ts`.

**Spec:** `docs/superpowers/specs/2026-12-17-staff-messages-design.md`

## Global Constraints

- PRODUCTION database in `.env.local`: never connect to it, never load `.env.local` in a test, never run `pnpm build`/`npm run build`, any `db:*` script, drizzle-kit, `scripts/migrate.ts` or `scripts/provision-schedules.ts`.
- Tests never reach a live service. Harness: `$S/kprev` (PGlite with every migration in `pgdb.ts`, `seed.ts`, `run.sh` runs tsx with `DISABLE_OUTBOUND=1` and the harness `tsconfig.json`). `$S` = `/private/tmp/claude-501/-Users-razielgershoni-development-just-an-orders-manager/210db9cb-6ed2-48f7-ad91-469826ed584c/scratchpad`. To observe Telegram sends: set `process.env.TELEGRAM_BOT_TOKEN='123:fake'`, install a grammy API transformer on `getBot().api.config.use(...)` that records `(method, payload)` and returns a fake `{ ok: true, result: { message_id: n } }` (or `{ ok: false, error_code: 403, description: 'blocked' }` for chosen chat ids) so no call leaves the process, replace `globalThis.fetch` with a function that throws, and only then set `process.env.DISABLE_OUTBOUND = ''` inside the test process. Never set it empty before the transformer is installed.
- Gate: `npx tsc --noEmit`; `pnpm lint`; offline build: `cd <repo> && DISABLE_OUTBOUND=1 DATABASE_URL='postgres://u:p@fake.test/db' NODE_OPTIONS="--require $S/kprev/fakeneon.cjs" npx next build > $S/build.log 2>&1; echo exit $?`.
- pnpm only. Every user-facing string through `src/lib/i18n.ts`, native Hebrew, exactly as given below. No real names/phones/ids in code, tests committed to the repo, or commit messages (the repo is public).
- Every caught error logged with a `[tag]`; no empty catches.
- Keep scope tight: no settings, no switches, no rewrites of working code beyond what a task names. Remove code the change leaves unused (functions, i18n keys).
- Commits on `main`, one per task, message `<type>(<area>): ...`, ending with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01CQkBxFKHQNxmwV3fjqC8tX`. Never push.
- Test scripts live in `$S/staffmsg/` (not in the repo).

## Review Focus

1. A recipient whose send fails (blocked bot) must not stop the owner's copy, and must appear in `לא הגיע אל`.
2. The owner alone (no other recipient) gets no line, and non-owner copies never carry it.
3. The 📦 delivered redraw must keep the owner's line and still skip a redraw when nothing changed.
4. A bakery whose today is a rest day gets nothing from the 06:00 and 12:00 runs, but the 05:30 refresh still writes its times.
5. With the kitchen recipe switch off, the day message and the לישה reply still carry the weights (nothing is lost from Telegram).

---

### Task 1: Who got it (owner's copy)

**Files:** Modify `src/lib/notifications.ts`, `src/lib/order-buttons.ts`, `src/lib/i18n.ts`.

**Interfaces — produces:**
- `Recipient` gains `name: string` and `isOwner: boolean`; `getRecipientsByRole` selects `users.name` and sets `isOwner` from `group_members.role === 'owner'`.
- `export function recipientsLine(reached: string[], missed: string[], lang: Lang): string` returns `''` when both are empty, else a blank-line-led block: `<i>נשלח גם אל: A, B</i>` and/or `<i>לא הגיע אל: C</i>` (names HTML-escaped, `, ` separated, order kept; the reached line first).
- i18n: `'notify.sent_also': 'נשלח גם אל: {names}'`, `'notify.not_reached': 'לא הגיע אל: {names}'` (English entries alongside, matching the file's pattern).

- [ ] Test `$S/staffmsg/t1.ts`: seed a group with an owner, two bakers, a manager. (a) `notifyPendingApproval`-style send to `['baker']`: the bakers' calls come before the owner's; bakers' texts have no `נשלח גם אל`; the owner's text ends with `נשלח גם אל: <baker1>, <baker2>`. (b) baker2's chat fails (403): the owner's text has `נשלח גם אל: <baker1>` and `לא הגיע אל: <baker2>`; returned `sent`/`failed` counts unchanged in meaning. (c) owner-only recipients (`notifyMemberJoined`): no line. (d) `recipientsLine([], [], 'he') === ''`. (e) 📦: `notifyOrderDelivered` then a payment change that triggers the redraw: the owner's edited text still ends with the line naming the manager; a second refresh with no change makes no edit call. (f) WhatsApp forward to owner + manager: the owner's last `sendMessage` text ends with the line and is ≤ 4096 characters, also for a body near the limit; the manager's copy has no line.
- [ ] Run it; it fails.
- [ ] Implement: in `sendEach`, send to non-owners first (`Promise.allSettled`, as now), then the owner(s) with `recipientsLine` of the others appended to `message.text` (after the text, keep the keyboard). In the 📦 redraw (`updateDeliveredMessage` and its caller), when the row's chat is the group owner, append `recipientsLine` of the other recorded copies of that order (their users' names; reached only) before comparing and editing; the stored `content` comparison must stay stable (compare the same basis that was stored at send). In `notifyWhatsAppMessage`, the owner's job runs after the others and its last text part gets the line, splitting or trimming so no part exceeds Telegram's limits (reuse `TG_TEXT_LIMIT`).
- [ ] Run the test; it passes. Remove one key line (the owner-last ordering, the line append) and see it fail; restore.
- [ ] `npx tsc --noEmit`, `pnpm lint` clean. Commit `feat(notify): the owner's copy names who else got it`.

### Task 2: Audiences, rest days, the 12:00 approvals run, weekly summary

**Files:** Modify `src/lib/order-nudges.ts`, `src/lib/notifications.ts`, `src/app/api/cron/morning-reminder/route.ts`, `src/app/api/cron/weekly-summary/route.ts`, `src/app/api/cron/shabbat-refresh/route.ts`, `scripts/provision-schedules.ts`, `src/lib/i18n.ts` if needed. Create `src/app/api/cron/approval-reminder/route.ts`.

**Interfaces — produces:**
- `sendPendingApprovalNudge(groupId: number, audience: 'office' | 'kitchen')` and `notifyPendingApproval(groupId, audience, pending, more)`: `'office'` → `getRecipientsByRole(groupId, ['manager'])`, `'kitchen'` → `['baker']`.
- `notifyOverdueOrders` → `['manager']`.
- `export function weeklySummaryText(data: { delivered: number; turnover: number; debtors: { name: string; owed: number }[] }, lang: Lang): string` (same text as the route builds today) and `export async function notifyWeeklySummary(groupId: number, data): Promise<{ sent: number; failed: number }>` → `['manager']` through `sendToRecipients`. The route keeps its queries, calls this, and no longer imports `getBot`/`outbound`.
- `export async function isRestDay(groupId: number, day: string): Promise<boolean>` in `src/lib/rest-days.ts` (wraps `restDays(groupId, day, day)`).
- Schedule entry `{ id: 'razei-approval-reminder', path: '/api/cron/approval-reminder', cron: 'CRON_TZ=Asia/Jerusalem 0 12 * * *', what: 'awaiting-approval list for the bakers (not on rest days)' }`; morning entry's `what` updated (no baking summary, rest days skipped).

- [ ] Test `$S/staffmsg/t2.ts` (fake bot as in Global Constraints; owner, baker, manager, driver; a pending order ahead, an overdue order, an unpaid order delivered 8+ days ago): (a) morning cron handler (call the exported `POST` with `Authorization: Bearer <CRON_SECRET set in the test>`) on a non-rest day: approval list to owner + manager only; overdue to owner + manager only; with no order baking today (the baking summary leaves this cron in Task 3), the baker gets nothing from this run. (b) Same on a rest day (seed `shabbat_times` so today is inside a stretch, or use a Saturday with no stored times): no Telegram calls at all. (c) approval-reminder `POST`: approval list to owner + baker (owner last, line names the baker); on a rest day nothing; with nothing pending nothing; unauthorized → 401. (d) weekly-summary `POST`: owner + manager get it (with debts), baker and driver get nothing. (e) shabbat-refresh on a rest day with a coverage gap: no warning sent (famcal fetch faked to fail so stored times are kept; assert no Telegram call), on a non-rest day the warning goes to owner + manager.
- [ ] Run; fails. Implement. Run; passes. Mutate (send overdue to bakers again; drop the rest-day check) and see each fail; restore.
- [ ] tsc, lint clean. Commit `feat(notify): approvals at noon for bakers, money and overdue to the office, quiet rest-day mornings`.

### Task 3: The bakers' day message and the shorter לישה reply

**Files:** Modify `src/lib/notifications.ts`, `src/lib/day-digest.ts`, `src/app/api/cron/prep-reminder/route.ts`, `src/app/api/cron/morning-reminder/route.ts`, `src/app/api/bot/route.ts` (the `mixingReplyText` call), `src/lib/i18n.ts`.

**Interfaces:**
- Consumes `getKitchenShowRecipe(groupId)` from `src/lib/asap.ts`.
- `export async function todayBake(groupId: number, today: string): Promise<{ lines: BakeLine[]; recipeBlock?: string } | null>` in `day-digest.ts` (today's baking orders, answered בהקדם included, no unanswered ones; null when none). `morningBake` and `sendMorningSummary` are removed with their now-unused i18n keys.
- `export function dayMessageText(parts: { today: { lines: BakeLine[]; recipeBlock?: string } | null; tomorrow: { date: string; lines: BakeLine[]; prep: PrepLine[] } | null; weightsOnScreen: boolean }, lang: Lang): string | null` (null when both parts are null) and `export async function sendDayMessage(groupId, parts): Promise<{ sent: number; failed: number }>` → `['baker']`. The prep-reminder route sends one day message per slot: the morning slot (`hour < 12`) with `today` and `tomorrow`, the evening slot with `tomorrow` only. `sendPrepReminder` is replaced by it.
- Today part text, exactly:
  ```
  🍞 <b>אופים היום</b>
  <bread>: <n> כיכרות        (one line per bread, existing breadTotalLines shape)
  <b>סה"כ היום:</b> <n> כיכרות
  <i>הפירוט והמשקלות במסך המטבח</i>      (weightsOnScreen)
  ```
  When `!weightsOnScreen`: the recipe block (if any) after the total, and the last line `<i>הפירוט במסך המטבח</i>`. The tomorrow part follows after a blank line and is exactly today's `prepReminderText` output.
- `mixingReplyText(kind, bake, recipeBlock, lang, weightsOnScreen: boolean)`: for `'mix'`, when `weightsOnScreen` the recipe block is replaced by `<i>משקלות הלישה במסך המטבח</i>`; the fallback to bread lines when there is no prep and no block is unchanged.
- i18n: `'notify.today_title': 'אופים היום'`, `'notify.today_total': 'סה"כ היום'`, `'notify.on_screen_weights': 'הפירוט והמשקלות במסך המטבח'`, `'notify.on_screen': 'הפירוט במסך המטבח'`, `'mixing.weights_on_screen': 'משקלות הלישה במסך המטבח'`.

- [ ] Test `$S/staffmsg/t3.ts`: pure `dayMessageText` cases (today+tomorrow; today only; tomorrow only; both null → null; weights off with a recipe block → block present and `הפירוט במסך המטבח`; no customer names anywhere); DB cases: an unanswered בהקדם order is not in `todayBake`, an answered one baking today is; the prep-reminder `POST` at a morning hour sends one day message to owner + baker (plus the בהקדם question when one is unanswered) and the morning cron sends no baking summary; at the evening slot only the tomorrow part; `mixingReplyText('mix', …, true)` has the screen line and no recipe block, `false` keeps the block. Hour control: make `israelHour` deterministic in the test (e.g. fake timers or an injectable clock already used in the repo; do not edit production code just for the test unless a tiny seam is needed and named in the report).
- [ ] Run; fails. Implement. Run; passes. Mutate (ignore `weightsOnScreen`; include unanswered בהקדם) and see each fail; restore.
- [ ] tsc, lint clean. Commit `feat(notify): one short day message for the bakers, pointing to the kitchen screen`.

### Task 4: Kitchen screen — approvals band and mixing weights under the orders

**Files:** Modify `src/components/kitchen/KitchenScreen.tsx`, `src/app/kitchen/kitchen-css.ts`, `src/components/kitchen/KitchenSheets.tsx`. The printed sheet (`src/app/print/orders/`) must not change.

- [ ] Invoke the `frontend-design:frontend-design` skill first. Constraints: the waiting-for-approval count is its own block in the dock, in the screen's amber `--flame` (tinted ground made with `color-mix` over `--paper`, a solid amber top edge, count noticeably larger than the overdue line, ink-coloured text with AA contrast in light and dark). Not red, no motion. The overdue part keeps its current quiet style. The `notify.open_orders_tab` hint stays once, under both. Strings unchanged.
- [ ] `DaySheet` order: header, בהקדם caveat, `KitchenSteps`, `BakeSection`, orders, then `MixSection` (when `showRecipe`). Check `sheet-css.ts`/`kitchen-css.ts` for selectors that assume the old order (adjacent-sibling margins, `:first-child`) and fix only what breaks.
- [ ] Screenshots with the kprev harness (`shots.ts`, Chrome headless, `preferredColorScheme` 1 = light, 0 = dark) into `$S/staffmsg/shots/`: a busy day with 2 awaiting and 1 overdue (light and dark), only awaiting, only overdue, a day card scrolled to show orders above לישה. Look at each image; fix anything that looks wrong (contrast, wrapping, the band hiding the last order).
- [ ] tsc, lint clean. Commit `feat(kitchen): approvals stand out; mixing weights under the orders`.

### Task 5: Docs

**Files:** `AGENTS.md`, `docs/superpowers/specs/2026-12-17-staff-messages-design.md` only if the build forced a deviation (say so in the report).

- [ ] AGENTS.md: the prep-reminder bullet (one day message: today short and pointing to the screen, tomorrow's prep; the 12:00 approvals run; rest days skip the 06:00 run), the kitchen-screen bullet (mixing weights under the orders; approvals band), and one line in the notifications area: every staff message's owner copy ends with who else got it (`recipientsLine`, owner sent last). Keep each change to a sentence or two in the file's style.
- [ ] Commit `docs: staff message schedule`.
