-- The bakery's bot can propose a new size, a size rename, and adding a size to a bread.
ALTER TYPE "change_proposal_kind" ADD VALUE IF NOT EXISTS 'new_size';--> statement-breakpoint
ALTER TYPE "change_proposal_kind" ADD VALUE IF NOT EXISTS 'size_name';--> statement-breakpoint
ALTER TYPE "change_proposal_kind" ADD VALUE IF NOT EXISTS 'bread_size';
