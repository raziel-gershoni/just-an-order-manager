-- The bakery's bot can propose a new bread, a bread rename, and turning a bread on or off.
ALTER TYPE "change_proposal_kind" ADD VALUE IF NOT EXISTS 'new_bread';--> statement-breakpoint
ALTER TYPE "change_proposal_kind" ADD VALUE IF NOT EXISTS 'bread_name';--> statement-breakpoint
ALTER TYPE "change_proposal_kind" ADD VALUE IF NOT EXISTS 'bread_active';
