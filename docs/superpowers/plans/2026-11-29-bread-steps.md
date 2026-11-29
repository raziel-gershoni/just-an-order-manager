# "Don't forget" steps per bread: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to carry out this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give each bread type an ordered list of step + purpose pairs. Edit it in the catalogue, show it at the top of each kitchen-screen day for the breads on that day's orders, and let the bakery MCP read it and propose changes.

**Architecture:**
- A new table, `bread_type_steps`.
- A pure module (`src/lib/bread-steps.ts`) with the limits and validation, shared by the UI, the route and the MCP.
- One write, `saveBreadSteps` in `catalog-writes.ts`, and one read, `loadBreadSteps` in `src/lib/bread-steps-db.ts`.
- The kitchen loader adds a per-day `steps` field. A new kitchen-only component renders it.
- A new proposal kind, `bread_steps`, reuses the engine unchanged.

**Tech stack:** Next.js 16, React 19, TypeScript, Drizzle on Neon (neon-http, no transactions), zod/v4, Tailwind and shadcn-style UI in the mini app, `mcp-handler`.

**Spec:** `docs/superpowers/specs/2026-11-29-bread-steps-design.md`. Read it first. This plan argues from it.

## Global constraints

- **Never touch the owner's database.**
  - Never run `pnpm build`/`npm run build`, any `db:*` script, drizzle-kit, `scripts/migrate.ts` or provision-schedules.
  - `.env.local` holds the production `DATABASE_URL`, and nothing may use it.
  - Every test runs on PGlite through the harness below.
- **pnpm** is the repo's package manager. Never run `npm install` in the repo.
- **Strings:** every user-facing string is a Hebrew key in `src/lib/i18n.ts`, written as native Hebrew. Tool descriptions and API/MCP error texts are English.
- **The repo is public.** No real names, phones or ids in code, tests, docs or commits.
- **Logging:** every caught error is logged with a tag (`[bread-steps]`). MCP logs carry ids only, never step text.
- **Ordering:** steps are always ordered by `sort_order, id`, and breads by `bread_types.sort_order, id`.
- **Limits** (from `src/lib/bread-steps.ts`, defined once):
  - `MAX_BREAD_STEPS = 10`, `MAX_STEP_LENGTH = 120`, `MAX_PURPOSE_LENGTH = 200`;
  - both halves are required after trimming;
  - no control or format characters (`hasControlChars` from `src/lib/text-checks.ts`);
  - an empty list is valid.
- **The printed sheet must not change.** Don't touch `buildPrintSheet`, `PrintSheet`, `SheetParts.tsx`, `sheet-css.ts` or `src/app/print/**`.
- **One write path:** the mini-app route and the MCP `apply` both call `saveBreadSteps`.
- **The offline harness** is in `$S/steps/`, where `$S` is the session scratchpad directory the controller gives you.
  - Run a test with `$S/steps/run.sh <file.ts>`. `pgdb.ts` exports `migrate()`, `db` (Drizzle pg-proxy over PGlite, with `execute`) and `pg`.
  - Tests are tsx scripts with `assert` from `node:assert/strict`, wrapped in `async function main()`, and they exit non-zero on failure.
  - Put each task's tests in `$S/steps/t<N>-*.ts`, never in the repo.
  - Import bare npm modules by the repo's `node_modules` path. `next/server` is mapped to `next-server-stub.ts` (`after()`, plus `flush()`).
  - For route tests, add a per-test tsconfig that maps `@/lib/api-utils` to a stub. The stub keeps `jsonResponse`/`errorResponse` semantics, and its `withAuth(handler)` calls the handler with a settable auth `{ memberships: [...] }`.
- **Gate after each task:** `cd <repo> && npx tsc --noEmit && pnpm lint`, both clean.
- **Commits:** commit on `main` after each task, and don't push (the controller pushes once at the end). Commit messages are conventional. Each ends with these two lines:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01CQkBxFKHQNxmwV3fjqC8tX
  ```

## Review focus

1. **The same bread on several orders of one day** is listed once in that day's box, with its steps once. *Test in Task 3.*
2. **A bread with steps but no recipe, and the recipe switch off** (`kitchen_show_recipe = false`): the box still shows. *Test in Task 3.*
3. **Maximum-length texts** (120 + 200 characters, Hebrew with digits like "250°") wrap inside the box at 390 px width, with no horizontal scroll, in light and dark. *Screenshot in Task 3.*
4. **In the editor**, a fully blank row is dropped before saving, while a half-filled row blocks the save with a Hebrew message. *Test in Task 2.*
5. **Another bakery's bread id** gets 404 from the PUT route, 404 from `saveBreadSteps`, and "not found" from `propose_bread_steps`. Nothing is written. *Tests in Tasks 1, 2 and 4.*

---

### Task 1: Table, migration, validation, read and write

**Files:**
- Modify: `src/db/schema.ts`. Add the `breadTypeSteps` table next to `breadRecipeIngredients`, and add `'bread_steps'` to `proposalKindEnum`.
- Create: `drizzle/0040_bread_steps.sql`.
- Modify: `drizzle/meta/_journal.json`. Append `{ "idx": 40, "version": "7", "when": 1794400000000, "tag": "0040_bread_steps", "breakpoints": true }`, and no snapshot.
- Create: `src/lib/bread-steps.ts`. It is pure and safe for the client bundle: no `@/db` import.
- Create: `src/lib/bread-steps-db.ts`, server-only.
- Modify: `src/lib/catalog-writes.ts`.
- Test: `$S/steps/t1-store.ts`.

**Interfaces:**
- **Produces, in `src/lib/bread-steps.ts`:**
  - `export interface BreadStep { step: string; purpose: string }`
  - `export const MAX_BREAD_STEPS = 10; MAX_STEP_LENGTH = 120; MAX_PURPOSE_LENGTH = 200;`
  - `export const breadStepsInputSchema`, a zod/v4 schema: `z.array(z.object({ step: z.string(), purpose: z.string() }))`. It checks shape only; the rules live in validate.
  - `export type BreadStepsError = { code: 'too_many' } | { code: 'blank' | 'too_long' | 'control'; index: number; field: 'step' | 'purpose' };`
  - `export function validateBreadSteps(input: BreadStep[]): { ok: true; steps: BreadStep[] } | { ok: false; error: BreadStepsError; message: string }`. It trims both halves, keeps the order, and checks in this order: count first, then each row in index order with `step` before `purpose`, and within a field blank, then too long, then control. `message` is English, for the API and Claude, and names the 1-based row.
- **Produces, in `src/lib/bread-steps-db.ts`:** `export async function loadBreadSteps(groupId: number, breadTypeIds: number[]): Promise<Map<number, BreadStep[]>>`. It scopes by joining `bread_types.group_id = groupId`, orders by `bread_type_id, sort_order, id`, and leaves breads with no steps out of the map. An empty id list returns an empty map with no query.
- **Produces, in `src/lib/catalog-writes.ts`:** `export async function saveBreadSteps(groupId: number, breadTypeId: number, steps: BreadStep[]): Promise<WriteResult>`.
  - It runs `validateBreadSteps` itself; a failure gives `{ ok: false, status: 400, error: message }`.
  - It answers 404 `'Bread type not found'` when the bread isn't in the group.
  - An empty list is a plain `DELETE FROM bread_type_steps WHERE bread_type_id = …`.
  - Otherwise it is one statement, `WITH cleared AS (DELETE …) INSERT … VALUES …`, with `sort_order` set to the index.

- [ ] **Step 1: Write the failing test `t1-store.ts`.**
  - Migrate PGlite. Seed two groups: group A with breads A1 and A2, group B with bread B1.
  - Assert the following:
    - `validateBreadSteps([{step:'  preheat ', purpose:' rise '}])` gives `{ok:true, steps:[{step:'preheat', purpose:'rise'}]}`.
    - 11 rows give `error.code === 'too_many'`.
    - `{step:'x', purpose:'   '}` at index 2 gives `{code:'blank', index:2, field:'purpose'}`.
    - A 121-character step gives `too_long`.
    - A step with `\n` gives `control`.
    - An empty list gives `{ok:true, steps:[]}`.
    - `saveBreadSteps(A, A1, [s1, s2])` gives `{ok:true}`. Then `loadBreadSteps(A, [A1, A2])` has A1 equal to `[s1, s2]` in order, and has no A2 key.
    - Saving again with `[s2]` leaves exactly `[s2]`. This is the second consecutive save through the CTE.
    - Saving `[]` leaves no A1 key.
    - `saveBreadSteps(A, B1, [s1])` gives `{ok:false, status:404}`, and B1 still has no rows.
    - `loadBreadSteps(A, [B1])` is empty even after B1 gets steps through `saveBreadSteps(B, B1, …)`.
    - `saveBreadSteps(A, A1, elevenRows)` gives a 400, and the previous rows are unchanged.
    - Deleting bread A1 with SQL cascades its steps away.
- [ ] **Step 2: Run `$S/steps/run.sh $S/steps/t1-store.ts`.** Expect a failure: the modules or the table don't exist yet.
- [ ] **Step 3: Write the schema, the migration and the journal entry.**
  - The migration starts with a `--` comment block saying what the table is for.
  - The table: `CREATE TABLE IF NOT EXISTS "bread_type_steps"`, with columns:
    - `id serial PRIMARY KEY`;
    - `bread_type_id integer NOT NULL REFERENCES "bread_types"("id") ON DELETE CASCADE`;
    - `sort_order integer NOT NULL DEFAULT 0`;
    - `step varchar(120) NOT NULL`;
    - `purpose varchar(200) NOT NULL`.
  - Then `CREATE INDEX IF NOT EXISTS "bread_type_steps_bread_idx" ON "bread_type_steps" ("bread_type_id")`. It is not unique.
  - Then `ALTER TYPE "change_proposal_kind" ADD VALUE IF NOT EXISTS 'bread_steps';`.
  - Separate the statements with `--> statement-breakpoint`.
- [ ] **Step 4: Write `bread-steps.ts`, `bread-steps-db.ts` and `saveBreadSteps`, following the interfaces above.**
- [ ] **Step 5: Run the test and the gate.** The test passes, and `npx tsc --noEmit && pnpm lint` are clean.
- [ ] **Step 6: Commit.** Message: `feat(catalog): bread steps table and one write path`.

### Task 2: Catalogue route and editing section

**Files:**
- Modify: `src/app/api/groups/[id]/bread-types/[typeId]/route.ts`. Its GET adds `steps: BreadStep[]`, read through `loadBreadSteps(groupId, [typeId])`, as `[]` when the bread has none.
- Create: `src/app/api/groups/[id]/bread-types/[typeId]/steps/route.ts`.
  - It exposes `PUT`.
  - Parse the path the way the sibling route does.
  - Any member of the group may save (the spec's "same people as the recipe"). A non-member gets 403 `'Not a member'`.
  - The body is `{ steps }`, parsed with `breadStepsInputSchema`; a bad shape gets 400.
  - It calls `saveBreadSteps(groupId, typeId, steps)` and answers `{ ok: true, steps: <trimmed list> }`, or `errorResponse(error, status)`.
  - Log failures as `[bread-steps]`.
- Create: `src/components/catalog/sections/StepsSection.tsx`.
- Modify: `src/components/catalog/BreadSheet.tsx`.
  - Add `'steps'` to `SectionKey`, the `dirty` record, `markDirty` and `dirtyLabels`.
  - Render the section right after the recipe section, for every role, bakers included.
  - Feed it `breadType.steps` from the sheet's existing load, and put `onSaved` back into that loaded data.
- Modify: `src/lib/i18n.ts`. Add the `catalog.steps_*` keys in the catalog block.
- Test: `$S/steps/t2-route.ts` (route) and `$S/steps/t2-section.ts` (the pure draft helper below).

**Interfaces:**
- **Consumes:** everything Task 1 produces.
- **Produces, in `StepsSection.tsx`:**
  - `export function StepsSection(props: { groupId: number; typeId: number; open: boolean; onToggle: () => void; steps: BreadStep[]; onSaved: (steps: BreadStep[]) => void; onDirtyChange: (dirty: boolean) => void })`.
  - It also exports the pure helper `export function draftToSave(rows: BreadStep[]): { ok: true; steps: BreadStep[] } | { ok: false; error: BreadStepsError }`, which drops rows where both halves are blank after trimming and then runs `validateBreadSteps`.

**UI:**
- Use `SectionCard`, with the title `t('catalog.steps_title')`, which is "לא לשכוח". The summary shows the step count, or nothing when there are none.
- A one-line hint under the title, `catalog.steps_hint`, says they show on the kitchen screen on every day this bread is baked.
- Each row has a step input with `maxLength={MAX_STEP_LENGTH}` and a purpose input below it with `maxLength={MAX_PURPOSE_LENGTH}`. Both have Hebrew placeholders: `catalog.steps_step_ph` and `catalog.steps_purpose_ph`.
- Each row has up and down arrows (`ChevronUp`/`ChevronDown`, `h-6 w-6` ghost icon buttons, as in `catalog/page.tsx`) that swap the row with its neighbour in the draft, plus a `Trash2` delete button.
- The `Plus` add button (`catalog.steps_add`) is disabled at `MAX_BREAD_STEPS`.
- Dirty means the JSON of the draft differs from the JSON of the prop.
- **Save:**
  - Run `draftToSave` first. On failure, show `toast.error` with a Hebrew message per code: `catalog.steps_err_blank` (with `{n}` as the 1-based row), `catalog.steps_err_too_many`, `catalog.steps_err_too_long` and `catalog.steps_err_control`.
  - Then `PUT /groups/${groupId}/bread-types/${typeId}/steps`.
  - On success, call `onSaved(reply.steps)` and `toast.success(t('catalog.saved'))`.
  - Otherwise show `toast.error(friendlyError(e, t('catalog.save_failed')))`.
- Inputs use font size ≥ 16 px, so iOS doesn't zoom on focus. The section has no horizontal overflow at 360 px.

- [ ] **Step 1: Write the failing tests.**
  - **`t2-section.ts`:**
    - `draftToSave([{step:'',purpose:''},{step:'a',purpose:'b'}])` gives `{ok:true, steps:[{step:'a',purpose:'b'}]}`.
    - `draftToSave([{step:'a',purpose:''}])` gives `{ok:false, error:{code:'blank', index:0, field:'purpose'}}`.
    - Every `catalog.steps_*` key the component uses resolves through `t()` to a string that isn't the key itself.
  - **`t2-route.ts`** (PGlite plus the auth stub):
    - A member of group A doing `PUT` on A1 with two steps gets 200, and the GET detail then returns `steps` in order.
    - A role `baker` member gets 200.
    - A non-member gets 403.
    - A PUT on A's path with B's bread id gets 404, and nothing is written.
    - A body of `{steps:'x'}` gets 400.
    - 11 steps get 400.
    - The GET detail for a bread with no steps returns `steps: []`.
- [ ] **Step 2: Run both.** Expect them to fail.
- [ ] **Step 3: Write the route, the GET change, `StepsSection`, the `BreadSheet` wiring and the i18n keys.**
- [ ] **Step 4: Run both tests and the gate.** They pass, and the gate is clean.
- [ ] **Step 5: Commit.** Message: `feat(catalog): edit a bread's don't-forget steps`.

### Task 3: Kitchen screen box

**Files:**
- Modify: `src/lib/kitchen-sheet.ts`.
  - Add `export interface KitchenBreadSteps { breadTypeId: number; name: string; steps: BreadStep[] }`.
  - Add `steps: KitchenBreadSteps[]` to `KitchenDay`.
  - In `loadKitchenData`, after the sheets are built, call `stepsForSheets(groupId, sheets)` and put the result on every day, including the asap card.
- Create, in the same file or `src/lib/kitchen-steps.ts` (server only): `export async function stepsForSheets(groupId: number, sheets: PrintSheet[]): Promise<KitchenBreadSteps[][]>`. The result runs parallel to `sheets`.
  - One query: distinct `(order_id, bread_type_id)` from `order_items` where `order_id IN (all sheets' order ids)`.
  - Then one `loadBreadSteps` call.
  - Then one query for those breads' `id, name, sort_order` in the group.
  - Each sheet gets the breads on its orders that have steps, ordered by `sort_order, id`, with no duplicates.
  - No order ids at all means no queries, and every entry is `[]`.
- Create: `src/components/kitchen/KitchenSteps.tsx`: `export function KitchenSteps({ breads, idPrefix }: { breads: KitchenBreadSteps[]; idPrefix: string })`. It renders nothing when `breads` is empty. Otherwise it renders a `<section className="steps" aria-labelledby={idPrefix + 'steps-h'}>` with the heading `t('kitchen.steps_title')` ("לא לשכוח"), and for each bread its name as a small heading, then its steps in order. Each step is in large type with its purpose smaller and softer under it.
- Modify: `src/components/kitchen/KitchenSheets.tsx`. In `DaySheet`, render `<KitchenSteps breads={day.steps} idPrefix={prefix} />` right after `</header>`, inside the orders branch and above `MixSection`. It ignores `showRecipe`.
- Modify: `src/app/kitchen/kitchen-css.ts`. Add rules scoped under `.kitchen .steps`, using the existing tokens only (`--ink`, `--ink-soft`, `--rule`, `--stamp`, `--flame`, `--paper`, `--ground`).
  - It must work in light and dark, through the existing `prefers-color-scheme` block.
  - The step text is about 20 px, the purpose about 16 px, the bread name about 15 px.
  - It should stand out from the sections below as guidance, not an alarm, so don't use `--flag` or red. The treatment is chosen through the frontend-design skill.
  - Long text wraps (`overflow-wrap: anywhere`).
- Modify: `src/lib/i18n.ts`. Add `kitchen.steps_title`.
- Test: `$S/steps/t3-kitchen.ts`, plus screenshots `$S/steps/shots/kitchen-steps-{light,dark}.png`.

**Interfaces:**
- **Consumes:** `loadBreadSteps` and `BreadStep` from Task 1.
- **Produces:** `KitchenDay.steps`, and the `KitchenBreadSteps` type (the client imports it type-only).

- [ ] **Step 1: Write the failing test `t3-kitchen.ts`.**
  - Seed one group with these breads:
    - X, with 2 steps;
    - Y, with 1 step and no recipe;
    - Z, with no steps.
  - Seed these orders:
    - today: an order with X and Z, a second order with X, and a delivered order with Y;
    - tomorrow: a cancelled order with X;
    - an undated open order with Y.
  - Call `loadKitchenData(groupId, today)` directly, which bypasses the cache wrapper. Mock or stub only what has to reach outside: the famcal/Shabbat read returns none.
  - With `asap_in_today = false`, assert:
    - the asap day's steps are `[Y]`;
    - today's steps are `[X, Y]` by sort order, with X once and its 2 steps in order;
    - tomorrow has no day, or a day with no steps;
    - Z never appears.
  - With `asap_in_today = true`: today's steps are `[X, Y]`, with Y once, and there is no asap day.
  - With `kitchen_show_recipe = false`, render `KitchenSheets` through `react-dom/server` and check the markup:
    - it contains `class="steps"`, before the bake section;
    - it contains every step and purpose text;
    - a day without stepped breads has no `class="steps"`.
- [ ] **Step 2: Run it.** Expect it to fail.
- [ ] **Step 3: Write `stepsForSheets`, the loader change, `KitchenSteps`, the `DaySheet` placement, the CSS and the i18n key.** Invoke the frontend-design skill for the box's look before writing the CSS.
- [ ] **Step 4: Run the test and the gate.** It passes, and the gate is clean.
- [ ] **Step 5: Take the screenshots.**
  - Use a fixture HTML: `renderToStaticMarkup` of `KitchenSheets` with one day holding two stepped breads, one at the maximum-length texts with Hebrew and "250°".
  - Include `SHEET_CSS + KITCHEN_CSS` inline. Use `dir="rtl" lang="he"`.
  - Capture headless Chrome at 390 px width, with `--virtual-time-budget=5000` and `--force-prefers-color-scheme` set light, then dark.
  - Look at both images. There should be no overflow, and the text must be readable in both themes.
- [ ] **Step 6: Commit.** Message: `feat(kitchen): don't-forget steps at the top of each day`.

### Task 4: MCP read and proposal

**Files:**
- Modify: `src/lib/mcp/reads.ts`. `BreadView` gains `steps: BreadStep[]`. `listBreads` fills it from one `loadBreadSteps(groupId, allIds)` call, as `[]` when a bread has none.
- Modify: `src/lib/proposals/types.ts`.
  - `ProposalKind` gains `'bread_steps'`.
  - Add `export const breadStepsProposalSchema = z.object({ breadTypeId: id, steps: breadStepsInputSchema })`.
  - Add the `ProposalInput` member.
- Modify: `src/lib/proposals/kinds.ts`.
  - Add `readBreadSteps(groupId, breadTypeId)`. It returns `MISSING` when `findBread` fails; otherwise the ordered, trimmed `BreadStep[]` (`[]` when none).
  - Add `prepareBreadSteps`, which runs in this order:
    1. `findBread`, or fail with `NOT_FOUND`;
    2. `validateBreadSteps`, or fail with its `message`;
    3. read `before`;
    4. fail with `ALREADY` when `sameBefore(before, after.steps)`;
    5. return `{ target:{breadTypeId}, before, after:{ steps }, summaryHe }`.
  - `KINDS.bread_steps = { prepare, readBefore: (g,t) => readBreadSteps(g, Number(t.breadTypeId)), apply: (g,t,after) => saveBreadSteps(g, Number(t.breadTypeId), (after as {steps: BreadStep[]}).steps) }`.
  - Add `breadStepsSummary(breadName, steps)`. Its lines are built with `fill`:
    - the title, `proposal.steps_title` with `{bread}`;
    - then one line per step, `proposal.steps_line` with `{n}`, `{step}` and `{purpose}`, numbered from 1;
    - or, for an empty list, the single line `proposal.steps_cleared`.
    - Lines are joined with `\n`.
- Modify: `src/lib/mcp/server.ts`.
  - Import the schema.
  - Register `propose('propose_bread_steps', 'Propose don\'t-forget steps', 'Replace one bread\'s whole list of don\'t-forget steps, in order. Each step is what to do plus why it matters (both required). An empty list removes all of them. Up to 10 steps; step up to 120 characters, purpose up to 200, no line breaks. ' + IDS, breadStepsProposalSchema, (args) => ({ kind: 'bread_steps', ...args }))`.
  - Extend the `list_breads` description: "…and its don't-forget steps (step + purpose, in order)".
  - Fix the header comment to five read tools and eight propose tools.
- Modify: `src/lib/i18n.ts`. Add `proposal.steps_title`, `proposal.steps_line` and `proposal.steps_cleared`.
- Modify:
  - `docs/superpowers/specs/2026-11-15-bakery-mcp-design.md`, with a dated 2026-11-29 addendum: the owner explicitly added bread steps to what the bot may read and propose;
  - `AGENTS.md`:
    - in the MCP bullet, add "and don't-forget steps" to the reads and the proposals;
    - add a new bullet for the steps feature: the table, `saveBreadSteps` as the one write, `loadBreadSteps` as the read, the kitchen box at the top of each day, not on the printed sheet, and the spec path.
- Test: `$S/steps/t4-mcp.ts`.

**Interfaces:**
- **Consumes:** Task 1's `validateBreadSteps`, `breadStepsInputSchema`, `saveBreadSteps`, `loadBreadSteps` and `BreadStep`.

- [ ] **Step 1: Write the failing test `t4-mcp.ts`.** Seed group A with bread A1 and group B with bread B1, then assert:
  - `listBreads(A)` gives every bread a `steps` field, with A1's in order after a `saveBreadSteps`.
  - `createProposal(A, {kind:'bread_steps', breadTypeId:A1, steps:[s1,s2]})` gives `ok`. Its `summaryHe` contains the bread name and both steps with their purposes, numbered 1 and 2. The row's `kind` is `'bread_steps'`.
  - The same list as the current one gives `ok:false` with `ALREADY`.
  - `breadTypeId: B1` gives `ok:false`, "not found".
  - 11 steps give `ok:false`, and no row is created.
  - **Approve.** Insert the owner membership with a Telegram id, then `decideProposal(A, id, ownerTgId, 'approve')` gives `applied`, and `loadBreadSteps` equals `[s1, s2]`.
  - **Stale.** Create a proposal, change A1's steps with `saveBreadSteps`, then approve: the outcome is `stale`, and the steps are unchanged.
  - **Clear.** Proposing `[]` has a summary with the `proposal.steps_cleared` text. Approving it leaves no steps.
  - A non-owner approving gives `not_owner`.
- [ ] **Step 2: Run it.** Expect it to fail.
- [ ] **Step 3: Write the reads, types, kind, tool, i18n keys and docs.**
- [ ] **Step 4: Run the test and the gate.** It passes, and the gate is clean.
- [ ] **Step 5: Commit.** Message: `feat(mcp): read and propose a bread's don't-forget steps`.

### Task 5 (controller): Final gate, review and ship

- [ ] **Re-run** all of `t1`–`t4`, and the gate.
- [ ] **Run `$S/steps/build.sh`** (offline `next build` against the fake database). It must pass.
- [ ] **Get one independent Opus review** of the whole diff against the spec and this plan. Fix every valid finding, and re-run the tests after the fixes.
- [ ] **Commit any fixes, then push `main`, and send a push notification.**
- [ ] **Update memory:** a project note for the feature, plus the MEMORY.md index line. Delete this plan file in a follow-up commit once it ships, per CLAUDE.md, and keep the spec.
