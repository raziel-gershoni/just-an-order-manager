-- "Don't forget" steps per bread: a short ordered list of a step and the reason
-- for it, shown on the kitchen screen. Tenancy comes from the bread type, and
-- the list is replaced whole by saveBreadSteps (src/lib/catalog-writes.ts).
-- The enum value lets the bakery's bot propose a change to the list.
CREATE TABLE IF NOT EXISTS "bread_type_steps" (
  "id" serial PRIMARY KEY NOT NULL,
  "bread_type_id" integer NOT NULL REFERENCES "bread_types"("id") ON DELETE CASCADE,
  "sort_order" integer NOT NULL DEFAULT 0,
  "step" varchar(120) NOT NULL,
  "purpose" varchar(200) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bread_type_steps_bread_idx" ON "bread_type_steps" ("bread_type_id");
--> statement-breakpoint
ALTER TYPE "change_proposal_kind" ADD VALUE IF NOT EXISTS 'bread_steps';
