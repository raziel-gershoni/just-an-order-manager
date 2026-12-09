# MCP breads (add, rename, turn on or off) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The bakery's bot can propose a new bread (with the app's defaults, plus extra sizes with optional own prices), a bread rename, and turning a bread off or on, each applied only after the owner approves.

**Architecture:** Three shared writes in `src/lib/catalog-writes.ts` (`createBreadType`, `renameBread`, `setBreadActive`), used by the app's bread routes and by three new proposal kinds in `src/lib/proposals/kinds.ts`. Three new MCP tools in `src/lib/mcp/server.ts`, and `isDefault` on `list_breads`' sizes. It mirrors the size tools (commits c0dc06c..3e60c2f; read them for the pattern).

**Tech Stack:** Next.js 16, TypeScript, Drizzle on Neon (neon-http, no transactions), zod/v4, PGlite for offline tests.

**Spec:** `docs/superpowers/specs/2026-11-15-bakery-mcp-design.md`, section "Addendum 2026-12-09". It is the authority; read it first.

## Global Constraints

- **Never touch the production database.** `DATABASE_URL` in `.env.local` is production.
  - Never run `pnpm build`, `npm run build`, any `db:*` script, drizzle-kit or `scripts/migrate.ts`.
  - Tests are offline only: tsx scripts on PGlite in `H=/private/tmp/claude-501/-Users-razielgershoni-development-just-an-orders-manager/210db9cb-6ed2-48f7-ad91-469826ed584c/scratchpad/asaprw/` (Task 0 rebuilds the harness there; its `README.md` says how to run a test and how to assert a public-site purge).
- **Gate:**
  - `npx tsc --noEmit` and `pnpm lint` must be clean.
  - Never run the repo's build script. The controller runs the offline build.
- **pnpm only. No new dependencies in the repo.**
- **User-facing strings:** every one goes in `src/lib/i18n.ts`, in native Hebrew, exactly as given below. Errors returned to Claude are English, the way `kinds.ts` does it.
- **The repo is public:** no real names, phones or ids in code, tests or commits.
- **No silent failures:** every catch logs with a `[tag]`. Logs carry ids only, never names or prices.
- **Commits:**
  - Commit on the current branch `mcp-breads`. Never push, never merge.
  - End each message with exactly these two lines:
    - `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
    - `Claude-Session: https://claude.ai/code/session_01CQkBxFKHQNxmwV3fjqC8tX`
- **The app's behaviour doesn't change.** The duplicate-name check and the "size turned off" refusal are the bot's only. Routes keep their membership/role checks, responses and status codes.
- **Never create a second write path for a catalogue change** (AGENTS.md).

## Review Focus

1. **A listed size that is also a default size, with an own price.** Expected: the bread gets it once, in its default place, with the own price; never a duplicate-key error. Tested in Task 1 (write) and Task 2 (card).
2. **The app adds a bread when the bakery has no default sizes or no default additions** (an empty list must not produce broken SQL). Expected: the bread is created with no links and the 201 response is unchanged in shape. Tested in Task 1.
3. **A default size is turned off, or stops being a default, between proposal and approval.** Expected: stale, nothing written. Tested in Task 2.
4. **A rename approved after another bread took the name in the app.** Expected: stale, nothing written. Tested in Task 2.
5. **`PATCH /api/bread-types/[id]` with only badge/image fields, with `name` and `isActive` together, and the soft `DELETE`.** Expected: each still works and answers `{ breadType }` with the full updated row. Tested in Task 1.

---

### Task 0: Rebuild the offline harness

The harness used by the size work was cleared from the temp folder; only `$H/node_modules` (PGlite) survives.

**Files (all in `$H`, none in the repo):** `pgdb.ts`, stubs for `@/db`, `next/server`, `next/cache` (records purges), `tsconfig.json` with path mappings, `run.sh`, `fakeneon.cjs` + `build.sh` (offline `next build`), `README.md`, `h0-smoke.ts`.

- The old contents are recoverable from the session logs: `~/.claude/projects/-Users-razielgershoni-development-just-an-orders-manager/210db9cb-6ed2-48f7-ad91-469826ed584c/tool-results/bnjcmbgwc.txt` holds `cat` output of `run.sh`, `pgdb.ts` and others; the subagent transcripts under `.../210db9cb-6ed2-48f7-ad91-469826ed584c/subagents/` hold more (grep for `run-sizes.sh`, `fakeneon`, `next-cache-stub`, `build.sh`). Recover what you can; write the rest fresh.
- Requirements:
  - `pgdb.ts` applies every migration in `drizzle/` in journal order (statements split on `--> statement-breakpoint`).
  - `@/db` maps to a drizzle client on that PGlite with the repo schema; `next/cache`'s `revalidatePath` / `revalidateTag` push to an exported `purged` array instead of throwing; `unstable_cache` passes through; `next/server`'s `after` runs the callback.
  - `run.sh <file>` runs one tsx test with `DISABLE_OUTBOUND=1`, using the repo's `node_modules/.bin/tsx` and the harness tsconfig.
  - `build.sh` runs `npx next build` from the repo with `DATABASE_URL` pointed at a fake and `NODE_OPTIONS=--require fakeneon.cjs` (or the recovered equivalent) so no network is reached; it never runs migrations.
  - `h0-smoke.ts`: seeds a group, an owner user and membership, a size and a bread; makes a `size_price` proposal through `createProposal`, approves it through `decideProposal(groupId, id, ownerTelegramId, 'approve')`, asserts the price changed and a purge was recorded; asserts a non-owner's approve is refused. Later tasks copy its seeding.
- [ ] **Step 1:** Rebuild, then `zsh $H/run.sh $H/h0-smoke.ts` passes.
- [ ] **Step 2:** `zsh $H/build.sh` finishes `next build` successfully without network (report its last lines). No repo commit for this task.

### Task 1: Shared bread writes, routes use them

**Files:**
- Modify: `src/lib/catalog-writes.ts` (a `// ---- Breads ----` section)
- Modify: `src/app/api/groups/[id]/bread-types/route.ts` (POST)
- Modify: `src/app/api/bread-types/[id]/route.ts` (PATCH, soft DELETE)
- Test: `$H/b1-writes.ts`

**Interfaces it produces** (exact):

```ts
export type NewBreadSize = { breadSizeId: number; priceOverride: string | null };
export async function createBreadType(
  groupId: number,
  bread: { name: string; description?: string | null },
  sizes?: NewBreadSize[]
): Promise<{ ok: true; breadTypeId: number } | { ok: false; status: 400 | 404; error: string }>;
export async function renameBread(groupId: number, breadTypeId: number, name: string): Promise<WriteResult>;
export async function setBreadActive(groupId: number, breadTypeId: number, active: boolean): Promise<WriteResult>;
```

**`createBreadType`:**
- **One SQL statement** writes the bread, its size links and its addition links (a CTE: `INSERT ... RETURNING id` feeding the link inserts; raw `sql` via `db.execute`, as `createSize` does).
- The bread: `sort_order` = the bakery's max + 1, `is_active` true, `description` as given (null when absent).
- Size links, in this final order, `sort_order` 0..n-1:
  1. every size of the bakery with `is_default` and `is_active`, ordered by `sort_order`, then `id`;
  2. then each listed size that is not already in (1), in the order given.
  A listed size's `priceOverride` applies wherever it sits, including on a default size. Every other link has a null override.
- Addition links: every addition of the bakery with `is_default` and `is_active`, ordered by `sort_order`, then `id`, `sort_order` 0..n-1.
- Every listed size must be the bakery's and active; otherwise the statement writes nothing and the function returns `{ ok: false, status: 400, error: 'Size not found or turned off' }`. The guard is inside the statement (no partial write possible).
- Empty defaults or empty listed sizes must still produce valid SQL.
- Purges the public site.

**`renameBread` / `setBreadActive`:** update scoped to the group; a bread that isn't the bakery's returns `{ ok: false, status: 404, error: 'Bread type not found' }`; purge the public site. No duplicate-name check.

**Routes:**
- `POST /api/groups/[id]/bread-types`: calls `createBreadType(groupId, { name, description })`; then re-selects the bread and its links to answer the same 201 `{ breadType: { ...row, enabledSizes: [{ id, name, weightGrams, price, priceOverride, isActive }], enabledAdditions: [{ id, name, isActive }] } }`, links in their `sort_order`.
- `PATCH /api/bread-types/[id]`: `const { name, isActive, ...rest } = parsed.data`; `name` through `renameBread`, `isActive` through `setBreadActive`, `rest` through the generic update only when it has keys; then re-select the row and answer `{ breadType }`. The pattern is `PATCH /api/bread-sizes/[id]`.
- Soft `DELETE` (no `hard=true`): `setBreadActive(groupId, id, false)`, re-select, answer `{ breadType }`. Hard delete is untouched.

- [ ] **Step 1:** Write `b1-writes.ts`:
  - `createBreadType` with two default active sizes (A sort 1, B sort 0), one default *inactive* size, one non-default size C, one default addition and one non-default addition, listed sizes `[C (override '30.00'), A (override '25.00')]`: links are B(null), A('25.00'), C('30.00') in sort_order 0,1,2; only the default addition is linked; bread is active with sort_order = max+1; one purge recorded.
  - A listed size from another group, or a turned-off listed size: 400 and no new row in `bread_types`, `bread_type_sizes`, `bread_type_additions` (row counts).
  - A bakery with no default sizes and no default additions, no listed sizes: succeeds with no links.
  - `renameBread` and `setBreadActive` work and purge; a bread from another group returns 404 and changes nothing.
  - Import the three route modules and call their handlers with a stubbed auth (or call the shared functions plus a check that the routes import them, if the `withAuth` wrapper can't be driven offline; say which in the report): POST response shape; PATCH with only `badgeLabel`; PATCH with `name` + `isActive`; soft DELETE turns the bread off.
- [ ] **Step 2:** Run it and watch it fail. Implement. Run it and watch it pass. Then `npx tsc --noEmit` and `pnpm lint`.
- [ ] **Step 3:** Commit: `refactor(catalog): shared createBreadType/renameBread/setBreadActive`.

### Task 2: Three proposal kinds

**Files:**
- Create: `drizzle/0043_mcp_breads.sql`: three `ALTER TYPE "change_proposal_kind" ADD VALUE IF NOT EXISTS '<kind>';` for `new_bread`, `bread_name`, `bread_active`, separated by `--> statement-breakpoint`, with a one-line comment like 0042's. Journal entry idx 43, `"version": "7"`, `"when": 1795200000000`, tag `0043_mcp_breads`, `"breakpoints": true`.
- Modify: `src/db/schema.ts` (`proposalKindEnum` gets the three values)
- Modify: `src/lib/proposals/types.ts` (schemas, `ProposalKind`, `ProposalInput`)
- Modify: `src/lib/proposals/kinds.ts` (three handlers in `KINDS`, a `// ---- new_bread, bread_name, bread_active ----` section)
- Modify: `src/lib/i18n.ts`
- Test: `$H/b2-kinds.ts`, through `createProposal` / `decideProposal` like `h0-smoke.ts`

**Schemas** (`id` and `price` are the file's existing helpers):
```ts
export const newBreadProposalSchema = z.object({
  name: z.string().trim().min(1).max(255),
  sizes: z.array(z.object({ breadSizeId: id, price: price.optional() })).max(50).optional(),
});
export const breadNameProposalSchema = z.object({ breadTypeId: id, name: z.string().trim().min(1).max(255) });
export const breadActiveProposalSchema = z.object({ breadTypeId: id, active: z.boolean() });
```

**Shared rules:** scoped to the bakery; use the file's helpers (`fail`, `NOT_FOUND`, `ALREADY`, `MISSING`, `priceStr`, `money`, `tooBig`, `OVER_MAX`, `BAD_PRICE`, `fill`, `canonicalOverridePrice`, `hasControlChars`). Bread name taken = another bread of the bakery (on or off; not `exceptId`) with `lower(trim(name)) = lower(trim(input))`, a `breadNameTaken(groupId, name, exceptId?)` helper like `sizeNameTaken`.

English errors (exact):
- `BREAD_NAME_TAKEN = 'A bread with that name already exists (if it is turned off, propose_bread_active can turn it back on)'`
- `'Bread name cannot contain line breaks or control characters'`
- `'The same size is listed twice'`
- `'That size is turned off in the app; turn it on there first'` (reuse the size tools' text)
- `` `That bread is already turned ${active ? 'on' : 'off'}` ``

**`new_bread`:**
- **Refused:** control characters; name taken; a size listed twice; a listed size that isn't the bakery's (`NOT_FOUND`); a turned-off listed size; a bad or too-large price.
- **target:** `{ name, breadSizeIds: number[] }` (listed ids, in order).
- **before** (and `readBefore`, recomputed from the target):
  `{ nameTaken: false, listed: [{ id, name, price: priceStr, active }] | gone entries as { id, missing: true }, defaultSizes: [{ id, name, price: priceStr }] (active defaults in order), defaultAdditions: [{ id, name }] (active defaults in order) }`.
- **after:** `{ name, sizes: [{ breadSizeId, priceOverride }] }`, `priceOverride` = `canonicalOverridePrice(price, sizePrice)` with `''` → `null`; listed sizes only.
- **apply:** `createBreadType(groupId, { name }, sizes)`.
- **Card** (`summaryHe`, lines joined by `\n`):
  1. `proposal.new_bread`;
  2. `proposal.new_bread_sizes` with `{sizes}` = the final list of Task 1's order (defaults, then listed non-defaults), each `{size name} ₪{money(applying price)}`, plus `proposal.bread_size_own` (` (מחיר הגודל ₪{base})`) when it has an own price, joined by `, `; or `proposal.new_bread_no_sizes` when the list is empty;
  3. `proposal.new_bread_additions` with `{names}` joined by `, `, only when there are default additions.

**`bread_name`:**
- **Refused:** control characters; the bread isn't the bakery's (`NOT_FOUND`); the same name as now, exact (`ALREADY`); name taken by another bread.
- **target** `{ breadTypeId, name }`; **before** `{ name: current, nameTaken: false }`; **after** `{ name }`; **apply** `renameBread`.
- **Card:** `proposal.bread_name`.

**`bread_active`:**
- **Refused:** not the bakery's (`NOT_FOUND`); already in that state.
- **target** `{ breadTypeId }`; **before** `{ name, active: current }`; **after** `{ active }`; **apply** `setBreadActive`.
- **Card:** `proposal.bread_off` when `active` is false, `proposal.bread_on` when true.

**i18n** (exact text, next to the size keys):
```
'proposal.new_bread': 'לחם חדש: {name}',
'proposal.new_bread_sizes': 'גדלים: {sizes}',
'proposal.new_bread_no_sizes': 'בלי גדלים',
'proposal.new_bread_additions': 'תוספות: {names}',
'proposal.bread_name': 'שם הלחם: {from} ← {to}',
'proposal.bread_off': 'השבתת {bread}: לא יוצג בטופס ההזמנה ובאתר',
'proposal.bread_on': 'הפעלת {bread}: יחזור לטופס ההזמנה ולאתר',
```

- [ ] **Step 1:** Write `b2-kinds.ts`. For each kind: the exact card text; every refusal (nothing stored in `change_proposals`); a non-owner can't approve; approve applies it (check the rows); each stale case in the spec is refused at approval and writes nothing. Also:
  - Review Focus 1: card for a listed default size with own price, e.g. `גדלים: גדול ₪30, קטן ₪25 (מחיר הגודל ₪22), בינוני ₪28`, and approval gives one link per size.
  - Review Focus 3: a default size turned off, and (separately) made non-default, after proposing → stale.
  - Review Focus 4: another bread renamed to the proposed name after proposing → stale.
  - A name taken only by a turned-off bread is refused with `BREAD_NAME_TAKEN`.
  - `new_bread_no_sizes` and the absent additions line.
- [ ] **Step 2:** Run it and watch it fail. Implement. Run it and watch it pass. Then `npx tsc --noEmit` and `pnpm lint`.
- [ ] **Step 3:** Commit: `feat(mcp): new_bread, bread_name and bread_active proposals`.

### Task 3: MCP tools, isDefault, docs

**Files:**
- Modify: `src/lib/mcp/reads.ts`: `SizeView` gains `isDefault: boolean` (from `bread_sizes.is_default`); `listBreads().sizes` carries it.
- Modify: `src/lib/mcp/server.ts`:
  - three `propose(...)` tools, after the size tools: `propose_new_bread` ('Propose a new bread'), `propose_bread_name` ('Propose a bread name'), `propose_bread_active` ('Propose turning a bread off or on');
  - descriptions in the style of the size tools, with `IDS` (and `MONEY` for `propose_new_bread`). They must say:
    - new bread: created on (so on the order form and website at once), at the end of the list, with every active default size (`isDefault` in `list_breads` sizes) and the bakery's default additions; `sizes` adds more, each with an optional own price (leaving it out means the size's price applies); a listed default size keeps its place; turned-off sizes can't be listed; a name another bread has is refused, turned-off breads included; after approval use `propose_recipe`, `propose_bread_steps` and `propose_deal` for the new bread;
    - rename: shows everywhere, past orders included; a taken name is refused;
    - on/off: off removes the bread from the order form and the website and keeps its orders, recipe, sizes and prices;
    - all three: deleting a bread, removing a size from a bread, a bread's additions, website badge/photo, order and description are not available here.
  - the `list_breads` description mentions `isDefault` on sizes;
  - the header comment's propose-tool count goes from eleven to fourteen.
- Modify: `AGENTS.md`, the MCP bullet: "...don't-forget steps and sizes (add, rename, add to a bread)" becomes "...don't-forget steps, sizes (add, rename, add to a bread) and breads (add, rename, turn off or on)".
- Modify: the spec's addendum only if the build changed a stated detail (say so in the report).
- Test: `$H/b3-mcp.ts`: `listBreads(...).sizes` carries `isDefault` correctly for a default and a non-default size; if feasible, a JSON-RPC `tools/list` through `mcpHandlerForGroup(groupId)` lists the three new tools (if `mcp-handler` can't run offline, say so and skip that part).

- [ ] **Step 1:** Write the test, run it and watch it fail, implement, run it and watch it pass. Then `npx tsc --noEmit` and `pnpm lint`.
- [ ] **Step 2:** Commit: `feat(mcp): bread tools and isDefault on sizes`.
