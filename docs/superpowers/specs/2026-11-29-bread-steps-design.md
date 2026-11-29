# "Don't forget" steps per bread — design

Date: 2026-11-29. Status: draft for owner approval.

## Why

The baker sometimes misses a preparation step for a bread. For example, she forgets to preheat the oven to the right temperature for one bread type. Sometimes she skips a step on purpose because it seems unimportant, and remembers when it's already too late and the bread isn't perfect. She says the kitchen screen helps a lot. The owner says the editing part is easy; the hard part is when and how the steps are shown.

## What it is (owner's decisions)

- Each bread type gets a short, ordered list of **steps**. Each step is a **step + purpose** pair: what to do, and why it matters. Example: "preheat the oven to 250°, an hour before" with "otherwise it won't rise in the oven". The purpose is there because steps get skipped when they seem insignificant.
- The steps are **shown on the kitchen screen**, in each day's sheet, as their own box at the **top of the day** (above mixing). The box lists only the breads baked that day, each with its steps in order: the step large, the purpose smaller under it.
- They are **edited in the catalogue**, on that bread's sheet, as a new section that saves on its own like the other sections.
- **MCP:** the bakery's AI bot can read every bread's steps and propose changes. Nothing changes until the owner approves the card, as with recipes and prices today.

## Non-goals (left out for now; the owner agreed to start with the above)

- Telegram messages (the morning message, the day-before prep reminder).
- The printed sheet (`/print/orders`). It stays exactly as it is.
- Alarms or reminders at a set time ("preheat now"). There are no bake times in the system.
- General notes that aren't tied to a bread type.
- Ticking a step off as done. The kitchen screen stays view-only.

## Anti-goals

- The steps must not turn into a wall of text that she stops reading. The design keeps each bread's list short and only shows the breads baked that day.
- The printed sheet and the order flow must not change.

## How it works

### Data

- A new table, `bread_type_steps`:
  - `id` serial;
  - `bread_type_id`, referencing `bread_types.id` with `ON DELETE CASCADE`, so a hard-deleted bread takes its steps along and the bread-type delete route needs no change;
  - `sort_order`;
  - `step` text;
  - `purpose` text.
  - There is no unique index on (`bread_type_id`, `sort_order`), so the replace can be the same one-statement delete+insert CTE that `saveRecipe` uses (see the memory note on why the CTE breaks on unique-indexed tables).
- The migration is `drizzle/0040_bread_steps.sql`, with a hand-added `_journal.json` entry (no snapshot), following the repo convention. It also adds the proposal kind: `ALTER TYPE "change_proposal_kind" ADD VALUE IF NOT EXISTS 'bread_steps'`. `proposalKindEnum` in `schema.ts` gains the value.
- Steps are always read `ORDER BY sort_order, id`.

**Limits (my call):**
- Up to 10 steps per bread.
- The step is 1–120 characters and the purpose is 1–200 characters, both trimmed.
- No line breaks or control characters (reuse `hasControlChars`).
- **Both halves are required**, because "step + purpose" was the owner's phrase and the purpose is what keeps a step from being skipped.
- An empty list is allowed; it means the bread has no steps.

### One write path

- `catalog-writes.ts` gets:
  - `breadStepsInputSchema` (zod), plus a pure `validateBreadSteps`;
  - `saveBreadSteps(groupId, breadTypeId, steps): Promise<WriteResult>`.
- `saveBreadSteps` checks that the bread belongs to the group, and answers 404 otherwise. It then replaces the whole list in one statement. An empty list is a plain `DELETE`, because `VALUES` can't be empty.
- The mini-app route and the approved MCP proposal both call it; there is no second path.
- The kitchen copy goes stale on its own through the write hook (`src/db/write-hook.ts` is table-agnostic), so the screen picks up an edit on its next poll, within about 30 s.

### Catalogue editing

- A new section in `BreadSheet` (`src/components/catalog/sections/`), placed right after the recipe section. Its Hebrew title is "לא לשכוח"; a short Hebrew hint under it says the steps appear on the kitchen screen on every day this bread is baked.
- Each row has a step field, a purpose field (as two lines of one row, so both fit a phone's width), up/down arrows to reorder, and a delete button. An "add step" button appends a row and is disabled at 10.
- The section follows the existing per-section pattern:
  - a draft seeded from the loaded data;
  - a dirty flag, which feeds the unsaved-changes guard;
  - `SectionCard`'s save button;
  - `toast` with `friendlyError` on failure.
  - A half-filled row (only one half typed) blocks the save, with a clear message.
- **Loading:** the bread detail GET (`/api/groups/[id]/bread-types/[typeId]`) adds `steps`. If the sheet's load fails, the existing `LoadError` already covers the whole sheet.
- **Saving:** a PUT route calls `saveBreadSteps`.
- **Who may edit (my call):** the same people who may edit the recipe. The route mirrors the recipe route's `authorize(..., { allowBaker: true })`, because the steps are the baker's own working knowledge.

### Kitchen screen

- `loadKitchenData` (`src/lib/kitchen-sheet.ts`) adds a `steps` field to each `KitchenDay`. It is plain JSON (`{ breadTypeId, name, steps: { step, purpose }[] }[]`), built inside the cached loader, so it shares the `kitchen` tag and the deploy epoch.
- **Which breads count for a day:** the bread types in that day's `sheet.orders`, found by order id through `order_items.bread_type_id`. So it follows exactly the same rules as the rest of the sheet:
  - cancelled orders never count;
  - delivered orders still count on their dated day;
  - בהקדם orders count in their own card or inside today, whichever the bakery's switch says.
- A bread that has since been hidden (inactive) but is still on that day's orders keeps its steps on the screen, since the sheet still shows the order (my call).
- Only breads with at least one step appear. They are ordered like the catalogue (`bread_types.sort_order, id`), and steps by `sort_order, id`. This takes one query for the day's bread types and one for their steps, for all days together, not one per day.
- **Placement:**
  - The box goes in `KitchenSheets.tsx`'s `DaySheet`, right under the day header and above mixing.
  - It shows whether or not the recipe switch hides mixing.
  - A day with no orders, or with no stepped breads, shows no box.
- **Look:**
  - The box is a new kitchen-only component. It does not go in `SheetParts`, so the print page is untouched.
  - Its styles go in `kitchen-css.ts`, scoped under `.kitchen`, using the existing tokens, in both light and dark.
  - Each bread's name is a small heading. Each step is in large type (about the size of the bake lines), with its purpose smaller and softer under it.
  - It should stand out from the sections under it so she notices it, but read as guidance, not an alarm, so it is not red. The exact treatment is left to the builder, through the frontend-design skill, within the existing palette.
- **Shabbat:** no change. The Shabbat screen replaces the whole sheet, as today.

### MCP

- `list_breads` (`src/lib/mcp/reads.ts`) adds `steps: { step, purpose }[]` to each bread, in order. It is fed by one extra ordered query. The tool description says so.
- **The new propose tool is `propose_bread_steps`.** It replaces one bread's whole list: `{ breadTypeId, steps: { step, purpose }[] }`, where an empty list removes all of them. It validates with the same `validateBreadSteps` rules as the mini app.
- **The new proposal kind is `bread_steps`, in `types.ts` and `kinds.ts`:**
  - `prepare` rejects an unknown bread and answers "already the current value" when nothing changes.
  - `readBefore` re-reads the bread's list in order. Here order matters, unlike the recipe's stale check.
  - `apply` calls `saveBreadSteps`.
  - The stale check, single use, the owner-only decision and the 7-day expiry all stay the engine's own, unchanged.
- **The card text (`summaryHe`, my call):** a title naming the bread, then the **full proposed list**, numbered, each step with its purpose. Ten short lines at most, so the owner sees exactly what the screen will show. Removing every step says so in one line. All of it goes through `i18n.ts` keys and `fill`.
- **Docs:**
  - a dated addendum to `docs/superpowers/specs/2026-11-15-bakery-mcp-design.md`, saying the owner explicitly added steps to the bot's reach;
  - the MCP bullet in AGENTS.md;
  - the header comment in `server.ts`, which counts the tools.

### Strings and logging

- Every user-facing string is a Hebrew key in `src/lib/i18n.ts`, written as native Hebrew. Tool descriptions are English, as with the other tools.
- Every caught error is logged with a tag (`[bread-steps]`). The MCP keeps its existing `[mcp]` lines and logs ids only, never the step text.

## Verification

- There is no test runner; the gate is `npx tsc --noEmit`, `eslint` and `npx next build`. Never the build script, which migrates production.
- Offline proof uses the PGlite harness with all migrations applied (memory: `reference_pglite_harness`), in the scratchpad, never against the owner's database. It covers:
  - the save (twice in a row, plus an empty list);
  - the 404 for another group's bread;
  - the kitchen day's steps for dated, delivered, cancelled and בהקדם orders, with the switch both ways;
  - the proposal's prepare, stale and apply steps.
- Fixture screenshots of the kitchen box, light and dark, at phone width.
- The owner tests manually in production after the push.

## Left to the builder

- Route paths and file names, as long as they follow the existing patterns.
- The kitchen box's exact visual treatment (through frontend-design), and the Hebrew copy for hints, placeholders and errors.
- Whether the purpose field is an input or a small textarea, as long as line breaks can't be saved.
