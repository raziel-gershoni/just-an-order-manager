-- The automatic recurring reminder sends one template fixed in code, so its
-- send rows no longer point at a reminder_templates row.
ALTER TABLE "reminder_sends" ALTER COLUMN "template_id" DROP NOT NULL;
