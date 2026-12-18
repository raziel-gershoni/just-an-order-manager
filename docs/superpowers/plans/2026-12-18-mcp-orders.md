# MCP orders read Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A read-only `get_orders` tool on the bakery MCP that lists a day's, a date range's or the open orders with customer names, lines, status and payment, from the print sheet's own loader.

**Architecture:** `buildPrintSheet` (`src/lib/print-sheet.ts`) stays the one order loader. It gains `isRecurring` per order, and a shared `bakingDays` query (moved out of `loadKitchenData`). `getOrders` in `src/lib/mcp/reads.ts` validates the input, calls the sheet once per day (or once for open), and copies a fixed list of fields by name. `src/lib/mcp/server.ts` registers it as a read tool.

**Tech Stack:** Next.js 16, TypeScript, Drizzle ORM, `mcp-handler`, zod/v4.

**Spec:** `docs/superpowers/specs/2026-11-15-bakery-mcp-design.md`, section "Addendum 2026-12-18: reading orders".

## Global Constraints

- **Never touch production.** `DATABASE_URL` in `.env.local` is production.
  - Never run `pnpm build`, `npm run build`, any `db:*` script, drizzle-kit, `scripts/migrate.ts` or `scripts/provision-schedules.ts`.
  - Tests run only in PGlite, through the harness `$S/kprev`.
  - `S=/private/tmp/claude-501/-Users-razielgershoni-development-just-an-orders-manager/210db9cb-6ed2-48f7-ad91-469826ed584c/scratchpad`.
- **Tests** live in `$S/mcporders/` (create it). They run with `$S/kprev/run.sh $S/mcporders/<file>.ts` and import `../kprev/seed` and `../kprev/pgdb`. Follow `$S/staffmsg/t1.ts` for the `check(name, ok)` pattern, the PASS/FAIL lines, and the final exit code.
- **Gate:**
  - `npx tsc --noEmit`
  - `pnpm lint`
  - the offline build: `DATABASE_URL=postgresql://u:p@fake.test/db NODE_OPTIONS=--require=$S/kprev/fakeneon.cjs npx next build`, with the output sent to `$S/mcporders/build.log`. Expected: exit 0.
- **pnpm only.**
- **The repo is public:** no real names, phones or ids in code, tests committed to the repo, docs or commits. Tests in the scratchpad may use the seed's made-up names.
- **No new migration.**
- **The tool's errors to Claude are English.** Throw `ToolInputError` from `src/lib/mcp/reads.ts`.
- **Money** is a string with two decimals (`money(n)` in `reads.ts`).
- **Dates** come only from `todayStr()` and `addDaysStr()` in `src/lib/date-utils.ts`, never `new Date()`.
- **Each commit ends with:**
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01CQkBxFKHQNxmwV3fjqC8tX
  ```
- **Don't change** the print sheet's output (other than the added field), the kitchen screen's output, or any other MCP tool.

## Review Focus

1. **A customer with a phone and address on a delivery order.** The returned order must not carry `phone`, `address` or any key outside the whitelist. Test: o2 "whitelist".
2. **An unpaid order partly paid in advance.** `owed` must be the total less the payment, not the total. A paid order must show `"0.00"`. Test: o2 "owed".
3. **The 31-day boundary.** `from` to `to` spanning exactly 31 days (to = from + 30) is accepted; 32 days is refused. Test: o2 "range cap".
4. **An impossible date such as `2026-02-30` or `2026-2-3`.** It is refused, never turned into today. Test: o2 "bad date".
5. **Another bakery's orders on the same day.** They never appear. Test: o2 "isolation".

---

### Task 1: Shared loader: `bakingDays` and `isRecurring`

**Files:**
- Modify: `src/lib/print-sheet.ts` (`PrintOrder`, `buildPrintSheet`'s select and mapping, the new `bakingDays`)
- Modify: `src/lib/kitchen-sheet.ts:88-94` (use `bakingDays`)
- Test: `$S/mcporders/o1.ts`

**Interfaces:**
- Produces:
  - `export async function bakingDays(groupId: number, from: string, to: string | null): Promise<string[]>` in `src/lib/print-sheet.ts`.
    - It returns the distinct baking days (`bakeDayText`) of the bakery's non-cancelled orders with `bakeDay >= from` and, when `to` is set, `<= to`.
    - Days are ascending `YYYY-MM-DD`; nulls are dropped.
    - It is the query `loadKitchenData` has today, with the upper bound added.
  - `PrintOrder.isRecurring: boolean` (from `orders.isRecurring`).

- [ ] **Step 1: Write `o1.ts`.** Seed with `seed(1, 3)` (one order per day, today and the next 2 days). Then add rows with `pg.query`:
  - an order for today + 5;
  - a cancelled order alone on today + 7;
  - an answered בהקדם order: `delivery_type 'asap'`, `delivery_date` null, `mixing_day` today + 9, so its baking day is today + 10;
  - an order on today + 1 in `otherGroupId`, which needs its own customer;
  - set `is_recurring = true` on the seed's today order.

  Checks:
  - `bakingDays(g, today, null)` deep-equals `[today, +1, +2, +5, +10]`;
  - `bakingDays(g, addDaysStr(today, 1), addDaysStr(today, 5))` deep-equals `[+1, +2, +5]`. This is the inclusive bounds case;
  - `bakingDays(g, +6, +8)` deep-equals `[]`. That window holds only the cancelled day;
  - `bakingDays(otherGroupId, today, null)` deep-equals `[+1]`;
  - `(await buildPrintSheet(g, today)).orders[0].isRecurring === true`, and the order on +1 is `false`;
  - `(await loadKitchenData(g, today)).days.map(d => d.date)` deep-equals `bakingDays(g, today, null)`.

- [ ] **Step 2: Run** `$S/kprev/run.sh $S/mcporders/o1.ts`. Expected: it fails to import `bakingDays`, or `isRecurring` is undefined.

- [ ] **Step 3: Implement `bakingDays`.** Add `isRecurring` to the select, to `PrintOrder` (with a one-line doc comment) and to the mapping. Replace the inline distinct query in `loadKitchenData` with `bakingDays(groupId, today, null)`, keeping its comment about ordering by the text form.

- [ ] **Step 4: Run o1 again.** Expected: every line PASS, exit 0. Then run `npx tsc --noEmit`. Expected: no errors.

- [ ] **Step 5: Commit.** Message: `refactor(print-sheet): shared baking-days query; orders carry isRecurring`.

### Task 2: `get_orders` read tool

**Files:**
- Modify: `src/lib/mcp/reads.ts`: a new `// ---- get_orders ----` section after `get_sales`.
- Modify: `src/lib/mcp/server.ts`:
  - register the tool after `get_sales`;
  - the header comment "five read tools" becomes the real count. Count the `read(` calls; `get_bread_steps` may exist.
- Modify: `AGENTS.md`, the "AI bot access (MCP)" bullet:
  - the read list gains "orders by baking day (customer name, lines, status, paid and owed; never phones or addresses)";
  - after the existing spec path, add "the orders read: the 2026-12-18 addendum".
- Test: `$S/mcporders/o2.ts`

**Interfaces:**
- Consumes: `bakingDays`, `buildPrintSheet`, `PrintOrder.isRecurring` (Task 1).
- Produces:
  ```ts
  export interface OrderView {
    id: number; customer: string; bakeDay: string | null; deliveryDate: string | null;
    asap: boolean; delivery: boolean; status: string; recurring: boolean;
    paid: boolean; total: string; owed: string; notes: string | null;
    items: { item: string; qty: number }[];
  }
  export async function getOrders(
    groupId: number,
    args: { day?: string; from?: string; to?: string; open?: boolean }
  ): Promise<{ from: string | null; to: string | null; orders: OrderView[] }>
  ```

Rules, from the spec:
- **One way at a time:**
  - `day` alone;
  - `from` with `to`;
  - `open: true` alone;
  - nothing at all, which means `day: 'today'`.
- **Refused with `ToolInputError`:**
  - any mix of ways;
  - `from` without `to`, or the reverse;
  - `open: false`;
  - `to` before `from`;
  - a range longer than 31 days. `to = addDaysStr(from, 30)` is the longest accepted;
  - a date that isn't a real calendar date in `YYYY-MM-DD`. Check the strict `^\d{4}-\d{2}-\d{2}$` pattern, then that `date-fns` `parseISO` is valid and formats back to the same string.
- **`day` presets:**
  - `today` is `todayStr()`;
  - `tomorrow` is `addDaysStr(todayStr(), 1)`;
  - `yesterday` is `addDaysStr(todayStr(), -1)`.
- **Days to load:**
  - a day: `[day]`, without calling `bakingDays`;
  - a range: `bakingDays(groupId, from, to)`;
  - open: `buildPrintSheet(groupId, null)` once.
- **Response `from` and `to`:** a day gives both the day; a range gives `from` and `to` as given; open gives both null.
- **Field mapping.** Each order is built field by field, never by spreading the `PrintOrder`:
  - `customer` from `customerName`;
  - `asap` from `isAsap`;
  - `delivery` from `isDelivery`;
  - `recurring` from `isRecurring`;
  - `total` is `money(total)`;
  - `owed` is `money(paid ? 0 : due)`;
  - `items` is `items.map(l => ({ item: l.label, qty: l.qty }))`.
- **Order:** sheets in day order, each sheet's orders in its own order.

Tool registration:
- **Name and title:** `read('get_orders', 'Get orders', …)`.
- **Zod schema:** `z.object({ day: z.string().optional(), from: z.string().optional(), to: z.string().optional(), open: z.boolean().optional() })`.
- **The description tells Claude:**
  - the three ways and the default of today;
  - that a day means the baking day, with delivered orders kept and cancelled ones left out;
  - that open means not delivered or cancelled, including בהקדם orders with no day yet (`bakeDay` null);
  - the 31-day cap;
  - what each status means (`pending` = waiting for approval);
  - that `owed` is what's left to collect;
  - that `items` are in the staff's Hebrew wording;
  - that phones and addresses are not available;
  - the `MONEY` sentence.

- [ ] **Step 1: Write `o2.ts`.** Seed with `seed(2, 2)`. Then add with `pg.query`:
  - give one seed customer a `customer_phones` row and an address and city;
  - set one of that customer's orders to `is_delivery = true`;
  - set another order to `paid = true`;
  - give a third order, which is unpaid, a `payments` row: `payment_type 'payment'`, amount 10, `order_id` set;
  - a delivered order and a cancelled order on today − 3;
  - an unanswered בהקדם order: `asap`, no `delivery_date`, no `mixing_day`;
  - an order today in `otherGroupId`.

  Expected totals come from `calculateOrderTotal(id)`, never hard-coded. Checks:
  - **"whitelist":** every returned order's `Object.keys` sorted deep-equals the 13 `OrderView` keys sorted. `JSON.stringify(result)` contains neither the phone nor the address text.
  - **"owed":**
    - the paid order shows `"0.00"`;
    - the prepaid order shows `money(total - 10)`;
    - an untouched order shows `money(total)`.
  - **"today default":** `getOrders(g, {})` deep-equals `getOrders(g, { day: 'today' })`. Its `from` and `to` are today; its ids are exactly the seed's today ids, in `buildPrintSheet(g, today)` order.
  - **"presets":** `day: 'tomorrow'` gives the +1 ids, and `from === addDaysStr(today, 1)`.
  - **"range":** `{ from: today − 3, to: today + 1 }` gives:
    - first the delivered order on −3, then today's, then +1's (days ascending);
    - no cancelled order;
    - `from` and `to` echoed as given.
  - **"range cap":**
    - `{ from: today, to: addDaysStr(today, 30) }` resolves;
    - `to: addDaysStr(today, 31)` throws `ToolInputError`.
  - **"bad date":** each of these throws `ToolInputError`:
    - `day: '2026-02-30'`, `day: '2026-2-3'`, `day: 'next week'`;
    - `{ from: '2026-13-01', to: '2026-13-02' }`.
  - **"modes":** each of these throws `ToolInputError`:
    - `{ day: 'today', from: today, to: today }`;
    - `{ from: today }`, `{ to: today }`;
    - `{ open: false }`, `{ open: true, day: 'today' }`;
    - `{ from: today, to: addDaysStr(today, -1) }`.
  - **"open":** `{ open: true }` gives `from: null, to: null`, and:
    - it includes the unanswered בהקדם order with `bakeDay === null` and `asap === true`;
    - it excludes the delivered and cancelled orders;
    - its ids equal `buildPrintSheet(g, null).orders` ids in order.
  - **"isolation":** no result of any call above contains the other group's order id.
  - **"tool":** call through the MCP server:
    - `const h = mcpHandlerForGroup(g)`;
    - POST JSON-RPC (`initialize` first if the handler requires it, then `tools/list`, then `tools/call` `get_orders` with `{ day: 'today' }` and with `{ day: 'bad' }`);
    - headers `content-type: application/json` and `accept: application/json, text/event-stream`;
    - parse the `data:` line if the reply is SSE.

    Expect:
    - `tools/list` holds `get_orders` with `annotations.readOnlyHint === true`;
    - the good call's text parses to `{ from, to, orders }`;
    - the bad call has `isError: true` and its text names the date problem.

- [ ] **Step 2: Run** `$S/kprev/run.sh $S/mcporders/o2.ts`. Expected: `getOrders` is not exported.

- [ ] **Step 3: Implement `getOrders` and `OrderView`** in `reads.ts`, then register the tool in `server.ts` and update the header comment and `AGENTS.md`.

- [ ] **Step 4: Run** o2, then o1 again. Expected: every line PASS, exit 0 for both. Then run the gate from Global Constraints. Expected: tsc clean, lint clean, build exit 0.

- [ ] **Step 5: Commit.** Message: `feat(mcp): get_orders reads a day's, a range's or the open orders`.
