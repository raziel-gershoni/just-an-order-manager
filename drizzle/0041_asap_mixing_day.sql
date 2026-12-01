-- בהקדם orders get a mixing day: the day the bakers mix the dough. The baking
-- day is mixing_day + 1 (see bakeDay in src/lib/asap.ts). Who answered and
-- when is kept so a note can name them. groups.asap_in_today stays for now
-- (no DROP COLUMN); the code stops reading it.
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "mixing_day" date;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "mixing_answered_by" integer REFERENCES "users"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "mixing_answered_at" timestamp with time zone;
